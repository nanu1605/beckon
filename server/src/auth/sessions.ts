import { createHash, createHmac, randomBytes } from "node:crypto";
import { type JWTPayload, jwtVerify, SignJWT } from "jose";
import type { Tokens } from "../../../shared/generated/typescript/protocol.ts";
import { type Client, type Database, inTransaction } from "../db/database.ts";
import { Problem } from "../lib/problem.ts";

const ACCESS_SECONDS = 15 * 60;
const REFRESH_DAYS = 60;
/** The answer to a refresh can get lost. For this long the app may show the old token once more. It is longer than any pause of the app. */
const GRACE_SECONDS = 600;
const ISSUER = "beckon";
const TYPE = "at+jwt";

/** Who asks: a user on a device, in one session. */
export interface Caller {
  userId: string;
  deviceId: string;
  sessionId: string;
}

export interface Sessions {
  /** Starts a new session on a device and ends the ones before. */
  start(client: Client, userId: string, deviceId: string): Promise<Tokens>;
  /** Gives new tokens for the last refresh token. Whoever shows an older one has stolen it, and the device is signed out. */
  refresh(refreshToken: string): Promise<Tokens>;
  /** Reads an access token, and asks the database whether the session still goes on. */
  who(accessToken: string): Promise<Caller | undefined>;
}

const newToken = (): string => randomBytes(32).toString("base64url");
export const hashOf = (token: string): Buffer => createHash("sha256").update(token).digest();

export const createSessions = (database: Database, tokenKey: Buffer, onStolen: (deviceId: string) => void): Sessions => {
  const key = createHmac("sha256", tokenKey).update("access tokens").digest();
  const again = (): Problem => new Problem(401, "sign_in_again", "Please sign in again.");

  const access = ({ userId, deviceId, sessionId }: Caller): Promise<string> =>
    new SignJWT({ did: deviceId, sid: sessionId }).setProtectedHeader({ alg: "HS256", typ: TYPE }).setIssuer(ISSUER).setSubject(userId).setIssuedAt().setExpirationTime(`${ACCESS_SECONDS}s`).sign(key);

  const store = async (client: Client, sessionId: string): Promise<string> => {
    const token = newToken();
    await client.query("INSERT INTO refresh_tokens (hash, session_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [hashOf(token), sessionId, REFRESH_DAYS]);
    return token;
  };

  const tokens = async (caller: Caller, refreshToken: string): Promise<Tokens> => ({ access_token: await access(caller), expires_in_seconds: ACCESS_SECONDS, refresh_token: refreshToken });

  return {
    async start(client, userId, deviceId) {
      await client.query("UPDATE sessions SET ended_at = now() WHERE device_id = $1 AND ended_at IS NULL", [deviceId]);
      const { rows } = await client.query<{ id: string }>("INSERT INTO sessions (device_id) VALUES ($1) RETURNING id", [deviceId]);
      const sessionId = rows[0]!.id;
      return tokens({ userId, deviceId, sessionId }, await store(client, sessionId));
    },

    async refresh(refreshToken) {
      const hash = hashOf(refreshToken);
      const result = await inTransaction(database, async (client): Promise<{ caller: Caller; next: string } | { stolenFrom: string } | undefined> => {
        // The session is the lock: two requests with tokens of the same session wait for each other.
        const { rows } = await client.query<{ session_id: string; device_id: string; user_id: string; over: boolean }>(
          `SELECT s.id AS session_id, d.id AS device_id, d.user_id, s.ended_at IS NOT NULL OR d.removed_at IS NOT NULL AS over
           FROM refresh_tokens t JOIN sessions s ON s.id = t.session_id JOIN devices d ON d.id = s.device_id
           WHERE t.hash = $1 FOR UPDATE OF s`, [hash]);
        const session = rows[0];
        if (!session || session.over) return undefined;
        // The token itself is read only now, because another request may just have used it.
        const { rows: [token] } = await client.query<{ expired: boolean; used: boolean; superseded: boolean; in_grace: boolean; replaced_by: Buffer | null }>(
          `SELECT expires_at <= clock_timestamp() AS expired, used_at IS NOT NULL AS used, superseded_at IS NOT NULL AS superseded,
                  coalesce(used_at > clock_timestamp() - make_interval(secs => $2), false) AS in_grace, replaced_by
           FROM refresh_tokens WHERE hash = $1`, [hash, GRACE_SECONDS]);
        if (!token) return undefined;
        if (token.used || token.superseded) {
          const lost = token.in_grace && !token.superseded && token.replaced_by
            ? await client.query("UPDATE refresh_tokens SET superseded_at = now() WHERE hash = $1 AND used_at IS NULL AND superseded_at IS NULL", [token.replaced_by])
            : undefined;
          if (!lost?.rowCount) {
            await client.query("UPDATE sessions SET ended_at = now() WHERE id = $1", [session.session_id]);
            await client.query("UPDATE devices SET removed_at = now(), removed_because = 'token_reused' WHERE id = $1", [session.device_id]);
            await client.query("INSERT INTO audit_log (event, user_id, device_id) VALUES ('token_reused', $1, $2)", [session.user_id, session.device_id]);
            return { stolenFrom: session.device_id };
          }
        } else if (token.expired) return undefined;
        const next = await store(client, session.session_id);
        await client.query("UPDATE refresh_tokens SET used_at = coalesce(used_at, now()), replaced_by = $2 WHERE hash = $1", [hash, hashOf(next)]);
        return { caller: { userId: session.user_id, deviceId: session.device_id, sessionId: session.session_id }, next };
      });
      if (!result) throw again();
      if ("stolenFrom" in result) {
        onStolen(result.stolenFrom);
        throw again();
      }
      return tokens(result.caller, result.next);
    },

    async who(accessToken) {
      let payload: JWTPayload & { did?: unknown; sid?: unknown };
      try {
        ({ payload } = await jwtVerify(accessToken, key, { algorithms: ["HS256"], typ: TYPE, issuer: ISSUER, maxTokenAge: ACCESS_SECONDS, clockTolerance: 5, requiredClaims: ["sub", "exp", "did", "sid"] }));
      } catch {
        return undefined;
      }
      const { sub, did, sid } = payload;
      if (!sub || typeof did !== "string" || typeof sid !== "string") return undefined;
      const { rowCount } = await database.query({
        name: "session-goes-on",
        text: `SELECT 1 FROM sessions s JOIN devices d ON d.id = s.device_id JOIN users u ON u.id = d.user_id
               WHERE s.id = $1 AND d.id = $2 AND u.id = $3 AND s.ended_at IS NULL AND d.removed_at IS NULL AND u.deleted_at IS NULL`,
        values: [sid, did, sub],
      });
      return rowCount ? { userId: sub, deviceId: did, sessionId: sid } : undefined;
    },
  };
};
