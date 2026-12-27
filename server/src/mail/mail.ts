import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import type { MailConfig } from "../config.ts";
import { Problem } from "../lib/problem.ts";

/** One email. The id stops the service from sending it twice when a request is repeated. */
interface Mail {
  id: string;
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** False if no service is set up. Then nobody can sign in by email. */
  readonly works: boolean;
  readonly perDay: number;
  sendCode(to: string, code: string, minutes: number, id: string): Promise<void>;
  /** Tells the user about a new device (17.4). */
  sendNewDevice(to: string, device: { kind: "pc" | "phone"; name: string }, at: Date, timeZone: string, id: string): Promise<void>;
  /** Tells the owner that something about the service has changed (8.7, 12.12). */
  sendAlert(to: string, subject: string, text: string, id: string): Promise<void>;
}

/** Hands an email to a service. Any service will do, as long as it takes these four fields (12.2). */
type Send = (mail: Mail) => Promise<void>;

/** The service has turned an email down. The text says why, in its own words. It can hold addresses, so it is not for the log. */
export class Refused extends Error {}

export const resend = (key: string, from: string, replyTo: string | undefined, url = "https://api.resend.com/emails"): Send => async ({ id, to, subject, text }) => {
  const answer = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": id },
    body: JSON.stringify({ from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (answer.ok) return void (await answer.body?.cancel());
  const { message } = (await answer.json().catch(() => ({}))) as { message?: unknown };
  throw new Refused(`the email service answered with ${answer.status}${typeof message === "string" ? `: ${message.replace(/[^ -~]+/g, " ").slice(0, 200)}` : ""}`);
};

const folder = (path: string): Send => async ({ id, to, subject, text }) => {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, `${id}.txt`), `To: ${to}\nSubject: ${subject}\n\n${text}\n`);
};

export const createMailer = (config: MailConfig, send?: Send): Mailer => {
  const { how, from, replyTo, perDay } = config;
  const deliver = send ?? (how.kind === "resend" ? resend(how.key, from, replyTo) : how.kind === "folder" ? folder(how.folder) : undefined);

  const post: Send = async (mail) => {
    if (!deliver) throw new Problem(503, "no_mail", "Signing in by email is not set up yet. Sign in with Google instead.");
    try {
      await deliver(mail);
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(502, "mail_failed", "The email could not be sent. Try again in a minute, or sign in with Google.");
    }
  };

  return {
    works: deliver !== undefined,
    perDay,
    sendCode: (to, code, minutes, id) => post({
      id, to, subject: `${code} is your ${SHORT_NAME} code`,
      text: `Your code to sign in to ${SHORT_NAME} is ${code}.\n\nIt works for ${minutes} minutes. Nobody from ${SHORT_NAME} will ever ask you for it.\n\nIf you did not ask for a code, you can ignore this email.`,
    }),
    sendAlert: (to, subject, text, id) => post({ id, to, subject: `${SHORT_NAME}: ${subject}`, text }),
    sendNewDevice: (to, device, at, timeZone, id) => {
      const thing = device.kind === "pc" ? "PC" : "phone";
      const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeStyle: "short", timeZone }).format(at);
      return post({
        id, to, subject: `${SHORT_NAME}: signed in on a new ${thing}`,
        text: `Your ${SHORT_NAME} account was signed in on a new ${thing}: ${device.name}, on ${when}.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, first change the password of your email or Google account. Then open ${SHORT_NAME} on your own ${thing} and sign in again.`,
      });
    },
  };
};
