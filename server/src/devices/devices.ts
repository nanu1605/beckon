import { randomBytes } from "node:crypto";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { Device, DeviceInfo } from "../../../shared/generated/typescript/protocol.ts";
import type { Client, Database } from "../db/database.ts";
import { hashOf } from "../auth/sessions.ts";
import { Problem } from "../lib/problem.ts";

const TICKET_MINUTES = 10;

/** `signedOut` are the devices whose connection has to end now. */
export type Placed =
  | { kind: "placed"; deviceId: string; isNew: boolean; isFirst: boolean; signedOut: string[] }
  | { kind: "taken"; ticket: string; otherDevice: string; movesLeft: number; signedOut: string[] };

interface Row { id: string; installation: string; name: string; active: boolean }

/**
 * An account has one PC and one phone (12.3). A device that comes back is recognised by its installation. Every other new one
 * counts as a move, and only a few moves are allowed in 30 days, so that an account cannot be shared.
 */
export const placeDevice = async (client: Client, userId: string, device: DeviceInfo, movesAllowed: number, move = false): Promise<Placed> => {
  if ((device.platform === "windows") !== (device.kind === "pc")) throw new Problem(400, "bad_request", "The app sent something the server does not understand. Update the app.");
  // The row of the user is the lock: two sign-ins at the same time wait for each other.
  await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
  // The same PC can only be signed in to one account.
  const { rows: others } = await client.query<{ id: string }>("UPDATE devices SET removed_at = now(), removed_because = 'signed_out' WHERE installation = $1 AND user_id <> $2 AND removed_at IS NULL RETURNING id", [device.installation, userId]);
  const signedOut = others.map(({ id }) => id);

  // The one in use, or else the newest one. Two moves at the same moment can leave the one in use with the older date.
  const { rows } = await client.query<Row>("SELECT id, installation, name, removed_at IS NULL AS active FROM devices WHERE user_id = $1 AND kind = $2 ORDER BY removed_at IS NULL DESC, created_at DESC LIMIT 1", [userId, device.kind]);
  const last = rows[0];
  if (last?.installation === device.installation) {
    await client.query("UPDATE devices SET name = $2, app_version = $3, platform = $4, last_seen_at = now(), removed_at = NULL, removed_because = NULL WHERE id = $1", [last.id, device.name, device.app_version, device.platform]);
    return { kind: "placed", deviceId: last.id, isNew: false, isFirst: false, signedOut: [...signedOut, last.id] };
  }

  if (last) {
    // The very first device of an account is not a move.
    const { rows: [count] } = await client.query<{ moves: number }>(
      `SELECT count(*)::int AS moves FROM (SELECT created_at FROM devices WHERE user_id = $1 AND kind = $2 ORDER BY created_at OFFSET 1) AS later WHERE created_at > now() - interval '30 days'`, [userId, device.kind]);
    const movesLeft = Math.max(0, movesAllowed - count!.moves);
    if (last.active && !move) {
      const ticket = randomBytes(24).toString("base64url");
      await client.query("INSERT INTO pending_moves (hash, user_id, device, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))", [hashOf(ticket), userId, JSON.stringify(device), TICKET_MINUTES]);
      return { kind: "taken", ticket, otherDevice: last.name, movesLeft, signedOut };
    }
    if (movesLeft === 0) {
      const thing = device.kind === "pc" ? "PC" : "phone";
      throw new Problem(403, "no_moves_left", `${SHORT_NAME} has been moved to another ${thing} ${movesAllowed} times in the last 30 days. Go on with the ${thing} you used last, or wait until the first of these moves is 30 days old.`);
    }
    await client.query("UPDATE devices SET removed_at = now(), removed_because = 'moved' WHERE id = $1 AND removed_at IS NULL", [last.id]);
  }
  const { rows: made } = await client.query<{ id: string }>(
    "INSERT INTO devices (user_id, kind, platform, installation, name, app_version) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [userId, device.kind, device.platform, device.installation, device.name, device.app_version]);
  return { kind: "placed", deviceId: made[0]!.id, isNew: true, isFirst: !last, signedOut: [...signedOut, ...(last?.active ? [last.id] : [])] };
};

/** Takes the ticket of a sign-in that waits for "Move Beckon to this PC?". It works once. */
export const takeTicket = async (client: Client, ticket: string): Promise<{ userId: string; device: DeviceInfo } | undefined> => {
  const { rows } = await client.query<{ user_id: string; device: DeviceInfo; over: boolean }>("DELETE FROM pending_moves WHERE hash = $1 RETURNING user_id, device, expires_at <= now() AS over", [hashOf(ticket)]);
  const row = rows[0];
  return row && !row.over ? { userId: row.user_id, device: row.device } : undefined;
};

export const listDevices = async (database: Database, userId: string, askingDevice: string): Promise<Device[]> => {
  const { rows } = await database.query<Omit<Device, "last_seen_at" | "this_device"> & { last_seen_at: Date }>(
    "SELECT id, kind, platform, name, app_version, last_seen_at FROM devices WHERE user_id = $1 AND removed_at IS NULL ORDER BY kind", [userId]);
  return rows.map((row) => ({ ...row, last_seen_at: row.last_seen_at.toISOString(), this_device: row.id === askingDevice }));
};

/** Signs a device out for good. Its tokens stop working at once, because every request asks for the device. */
export const removeDevice = async (database: Database, userId: string, deviceId: string, because: "removed" | "signed_out"): Promise<boolean> => {
  const { rowCount } = await database.query("UPDATE devices SET removed_at = now(), removed_because = $3 WHERE id = $1 AND user_id = $2 AND removed_at IS NULL", [deviceId, userId, because]);
  return rowCount === 1;
};
