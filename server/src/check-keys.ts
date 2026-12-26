/**
 * Asks Google and the email service whether they accept the keys of this server. infra/staging/set-up.sh shows the answers, so
 * that a wrong key does not come to light only when somebody signs in.
 */
import { randomUUID } from "node:crypto";
import { createGoogle, type GoogleSettings } from "./auth/google.ts";
import { type MailConfig, readConfig } from "./config.ts";
import { Problem } from "./lib/problem.ts";
import { Refused, resend } from "./mail/mail.ts";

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

if (import.meta.main) {
  const { google, mail } = readConfig(process.env);
  console.log(`google ${await checkGoogle(google)}`);
  console.log(`mail ${await checkMail(mail)}`);
}
