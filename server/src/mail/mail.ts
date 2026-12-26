import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MailConfig } from "../config.ts";
import { Problem } from "../lib/problem.ts";

/** One e-mail. The id stops the service from sending it twice when a request is repeated. */
interface Mail {
  id: string;
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** False if no service is set up. Then nobody can sign in by e-mail. */
  readonly works: boolean;
  readonly perDay: number;
  sendCode(to: string, code: string, minutes: number, id: string): Promise<void>;
  /** Tells the user about a new device (17.4). */
  sendNewDevice(to: string, device: { kind: "pc" | "phone"; name: string }, at: Date, timeZone: string, id: string): Promise<void>;
}

/** Hands an e-mail to a service. Any service will do, as long as it takes these four fields (12.2). */
type Send = (mail: Mail) => Promise<void>;

const resend = (key: string, from: string, replyTo: string | undefined, url = "https://api.resend.com/emails"): Send => async ({ id, to, subject, text }) => {
  const answer = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": id },
    body: JSON.stringify({ from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  await answer.body?.cancel();
  if (!answer.ok) throw new Error(`The e-mail service answered with ${answer.status}`);
};

const folder = (path: string): Send => async ({ id, to, subject, text }) => {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, `${id}.txt`), `To: ${to}\nSubject: ${subject}\n\n${text}\n`);
};

export const createMailer = (config: MailConfig, send?: Send): Mailer => {
  const { how, from, replyTo, perDay } = config;
  const deliver = send ?? (how.kind === "resend" ? resend(how.key, from, replyTo) : how.kind === "folder" ? folder(how.folder) : undefined);

  const post: Send = async (mail) => {
    if (!deliver) throw new Problem(503, "no_mail", "Signing in by e-mail is not set up yet. Sign in with Google instead.");
    try {
      await deliver(mail);
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(502, "mail_failed", "The e-mail could not be sent. Try again in a minute, or sign in with Google.");
    }
  };

  return {
    works: deliver !== undefined,
    perDay,
    sendCode: (to, code, minutes, id) => post({
      id, to, subject: `${code} is your Beckon code`,
      text: `Your code to sign in to Beckon is ${code}.\n\nIt works for ${minutes} minutes. Nobody from Beckon will ever ask you for it.\n\nIf you did not ask for a code, you can ignore this e-mail.`,
    }),
    sendNewDevice: (to, device, at, timeZone, id) => {
      const thing = device.kind === "pc" ? "PC" : "phone";
      const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeStyle: "short", timeZone }).format(at);
      return post({
        id, to, subject: `Beckon: signed in on a new ${thing}`,
        text: `Your Beckon account was signed in on a new ${thing}: ${device.name}, on ${when}.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, open Beckon on your own ${thing} and sign in again. That signs the other one out. Then change the password of your e-mail or Google account.`,
      });
    },
  };
};
