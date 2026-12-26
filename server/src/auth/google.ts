import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";
import { Problem } from "../lib/problem.ts";

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  /** Only the tests set these, to put a stand-in in the place of Google. */
  tokenUrl?: string;
  keysUrl?: string;
}

export interface GoogleAccount {
  /** Google's own name for the account. It never changes, unlike the e-mail address. */
  subject: string;
  email: string;
  /** Google itself hands out this address, so whoever has the account has the address too. */
  ownsAddress: boolean;
  name: string | undefined;
}

export interface GoogleSignIn {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  nonce: string;
}

const refuse = (code: string): Problem => new Problem(401, code, "Signing in with Google did not work. Try again.");

/** Exchanges the code that the app got through the browser, and checks who it is (spec 12.2). */
export const createGoogle = (settings: GoogleSettings): ((signIn: GoogleSignIn) => Promise<GoogleAccount>) => {
  const keys = createRemoteJWKSet(new URL(settings.keysUrl ?? "https://www.googleapis.com/oauth2/v3/certs"));

  const exchange = async ({ code, codeVerifier, redirectUri }: GoogleSignIn): Promise<string> => {
    let answer: Response;
    try {
      answer = await fetch(settings.tokenUrl ?? "https://oauth2.googleapis.com/token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({
          grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri, client_id: settings.clientId, client_secret: settings.clientSecret,
        }),
      });
    } catch {
      throw new Problem(502, "google_unreachable", "Google can't be reached at the moment. Try again in a minute, or sign in by e-mail.");
    }
    const body = (await answer.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
    if (!answer.ok || typeof body.id_token !== "string") throw refuse(typeof body.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? `google_${body.error}` : "google_refused");
    return body.id_token;
  };

  return async (signIn) => {
    const token = await exchange(signIn);
    let payload: JWTPayload & { nonce?: unknown; email?: unknown; email_verified?: unknown; hd?: unknown; given_name?: unknown };
    try {
      ({ payload } = await jwtVerify(token, keys, {
        issuer: ["https://accounts.google.com", "accounts.google.com"], audience: settings.clientId, algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub"], clockTolerance: 30,
      }));
    } catch {
      throw refuse("google_token"); // the library's own error may hold the whole token
    }
    const { sub, nonce, email, email_verified, hd, given_name } = payload;
    if (nonce !== signIn.nonce) throw refuse("google_nonce");
    if (!sub || typeof email !== "string" || email_verified !== true) throw new Problem(403, "google_address", "Google has not confirmed the e-mail address of this account. Sign in with a code by e-mail instead.");
    return { subject: sub, email, ownsAddress: /@gmail\.com$/i.test(email) || typeof hd === "string", name: typeof given_name === "string" ? given_name.slice(0, 80) : undefined };
  };
};
