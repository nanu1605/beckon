/**
 * Asks Google, the email service and the companies of the voice whether they accept the keys of this server.
 * infra/staging/set-up.sh shows the answers, so that a wrong key does not come to light only when somebody needs it.
 */
import { randomUUID } from "node:crypto";
import { createGoogle, type GoogleSettings } from "./auth/google.ts";
import { type MailConfig, readConfig } from "./config.ts";
import { Problem } from "./lib/problem.ts";
import { Refused, resend } from "./mail/mail.ts";
import { STANDARD_VOICE } from "./voice/settings.ts";
import { failureOf } from "./voice/services.ts";
import { type Company, createProvider } from "./voice/voices.ts";

/** Google looks at the client ID and the secret first, and then at the code. So a made-up code shows whether they are right. */
export const checkGoogle = async (settings: GoogleSettings | undefined): Promise<string> => {
  if (!settings) return "missing";
  const code = await createGoogle(settings)({ code: "made-up", codeVerifier: "0".repeat(43), redirectUri: "http://127.0.0.1:50000/callback", nonce: "" })
    .then(() => "nothing", (error: unknown) => (error instanceof Problem ? error.code : "an error"));
  switch (code) {
    case "google_invalid_grant": return "works";
    case "google_invalid_client": return "does not work: Google does not know this client ID, or the secret does not belong to it";
    case "google_unreachable": return "does not work: Google can't be reached from this machine";
    default: return `not certain: Google answered with ${code}`;
  }
};

/** Sends an email to the address that the service has for tests. Nobody reads it. */
export const checkMail = async ({ how, from, replyTo }: MailConfig, url?: string): Promise<string> => {
  if (how.kind !== "resend") return "missing";
  try {
    await resend(how.key, from, replyTo, url)({ id: randomUUID(), to: "delivered@resend.dev", subject: "Test", text: "This server can send emails." });
    return "works";
  } catch (error) {
    return `does not work: ${error instanceof Refused ? error.message : "the email service can't be reached from this machine"}`;
  }
};

/** Hears, thinks and speaks once, for next to nothing. It shows whether the key is right, and mostly also whether there is money left. */
export const checkVoice = async (company: Company, key: string | undefined, url?: string): Promise<string> => {
  if (!key) return "missing";
  try {
    await createProvider(company, STANDARD_VOICE, { key, ...(url ? { url } : {}) }).check(AbortSignal.timeout(15_000));
    return "works";
  } catch (error) {
    const { kind, code } = failureOf(error);
    switch (kind) {
      case "auth": return "does not work: the company does not know this key";
      case "quota": return "does not work: there is no money left in the account, or the limit of the key is reached";
      case "network": case "timeout": return "does not work: the company can't be reached from this machine";
      default: return `not certain: the company answered with ${code}`;
    }
  }
};

if (import.meta.main) {
  const { google, mail, voiceKeys } = readConfig(process.env);
  const checks = { google: checkGoogle(google), mail: checkMail(mail), openrouter: checkVoice("openrouter", voiceKeys.openrouter), together: checkVoice("together", voiceKeys.together) };
  for (const [name, check] of Object.entries(checks)) console.log(`${name} ${await check}`);
}
