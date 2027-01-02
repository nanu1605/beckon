import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import WebSocket from "ws";
import type { DeviceInfo, ServerToApp, SignedIn, SignInResult } from "../../../shared/generated/typescript/protocol.ts";
import { readSound, type SoundFrame } from "../../../shared/generated/typescript/sound.ts";
import { type App, createApp, type Parts } from "../../src/app.ts";
import type { Helpers } from "../../src/actions/helpers.ts";
import type { VoiceChooser } from "../../src/conversation/conversation.ts";
import type { Planning } from "../../src/tasks/start.ts";
import { type Database, openDatabase } from "../../src/db/database.ts";
import { migrate } from "../../src/db/migrate.ts";
import { createLog } from "../../src/lib/log.ts";
import { createMailer } from "../../src/mail/mail.ts";
import { startDatabase, type TestDatabase } from "./postgres.ts";

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Plays Google: gives tokens for codes, and publishes the keys that they are signed with. */
export interface FakeGoogle {
  clientId: string;
  /** What Google will say about the next code. The code to send is the return value. */
  willSay(claims: JWTPayload & Record<string, unknown>, options?: { key?: "own" | "foreign"; expired?: boolean }): string;
  /** The verifier and the other fields that the last exchange held. */
  lastExchange(): URLSearchParams | undefined;
  tokenUrl: string;
  keysUrl: string;
  stop(): Promise<void>;
}

const startGoogle = async (): Promise<FakeGoogle> => {
  const clientId = "test-client.apps.example";
  const own = await generateKeyPair("RS256");
  const foreign = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(own.publicKey)), kid: "own", alg: "RS256", use: "sig" };
  const answers = new Map<string, { claims: JWTPayload & Record<string, unknown>; key: "own" | "foreign"; expired: boolean }>();
  let last: URLSearchParams | undefined;
  const server = createServer((request, response) => {
    void (async () => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/keys") return response.end(JSON.stringify({ keys: [jwk] }));
      let text = "";
      for await (const chunk of request) text += String(chunk);
      last = new URLSearchParams(text);
      if (last.get("client_id") !== clientId || last.get("client_secret") !== "test-secret") { response.statusCode = 401; return response.end(JSON.stringify({ error: "invalid_client" })); }
      const answer = answers.get(last.get("code") ?? "");
      if (!answer) { response.statusCode = 400; return response.end(JSON.stringify({ error: "invalid_grant" })); }
      answers.delete(last.get("code")!);
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ iss: "https://accounts.google.com", aud: clientId, email_verified: true, ...answer.claims })
        .setProtectedHeader({ alg: "RS256", kid: "own" }).setIssuedAt(answer.expired ? now - 7200 : now).setExpirationTime(answer.expired ? now - 3600 : now + 3600)
        .sign(answer.key === "own" ? own.privateKey : foreign.privateKey);
      response.end(JSON.stringify({ id_token: token, access_token: "unused" }));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    clientId, tokenUrl: `${base}/token`, keysUrl: `${base}/keys`,
    lastExchange: () => last,
    willSay(claims, { key = "own", expired = false } = {}) {
      const code = randomBytes(12).toString("hex");
      answers.set(code, { claims, key, expired });
      return code;
    },
    stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

export interface Mail { id: string; to: string; subject: string; text: string }

export interface TestServer {
  app: App;
  url: string;
  database: Database;
  postgres: TestDatabase;
  google: FakeGoogle;
  mails: Mail[];
  /** Makes the email service fail. */
  breakMail(broken: boolean): void;
  log: string[];
  stop(): Promise<void>;
}

export const TOKEN_KEY = randomBytes(32);

export const startServer = async (limits: Parts["limits"] = {}, { mailPerDay = 1_000, voices, helpers, planning, on }: { mailPerDay?: number; voices?: VoiceChooser; helpers?: Helpers; planning?: Planning; on?: TestDatabase } = {}): Promise<TestServer> => {
  const [postgres, google] = await Promise.all([on ?? startDatabase(), startGoogle()]);
  await migrate(postgres.url);
  const log: string[] = [];
  const logger = createLog({ write: (line) => { log.push(line); } });
  const database = openDatabase(postgres.url, () => undefined);
  const mails: Mail[] = [];
  let broken = false;
  const mailer = createMailer({ how: { kind: "none" }, from: "", replyTo: undefined, perDay: mailPerDay }, async (mail) => {
    if (broken) throw new Error("The email service is down");
    mails.push(mail);
  });
  const app = await createApp({
    database, log: logger, mailer, tokenKey: TOKEN_KEY, build: "test", voices, helpers, planning,
    google: { clientId: google.clientId, clientSecret: "test-secret", tokenUrl: google.tokenUrl, keysUrl: google.keysUrl },
    limits: { perAddress: 100_000, signIns: 100_000, codesADay: 100_000, refreshes: 100_000, perUser: 100_000, changes: 100_000, looks: 100_000, settingsMs: 0, ...limits },
  });
  const url = await app.http.listen({ port: 0, host: "127.0.0.1", listenTextResolver: () => "server.listening" });
  return {
    app, url, database, postgres, google, mails, log,
    breakMail: (now) => { broken = now; },
    stop: async () => {
      const sweep = setInterval(() => app.http.server.closeIdleConnections(), 20);
      await app.http.close();
      clearInterval(sweep);
      await database.end();
      await Promise.all([on ? undefined : postgres.stop(), google.stop()]);
    },
  };
};

export interface Answer<T> { status: number; body: T; headers: Headers }

export const call = async <T = { error: { code: string; message: string } }>(server: TestServer, method: string, path: string, body?: unknown, token?: string): Promise<Answer<T>> => {
  const response = await fetch(`${server.url}${path}`, {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T, headers: response.headers };
};

export const pc = (name = "OFFICE-PC", installation = randomBytes(12).toString("hex")): DeviceInfo => ({ installation, kind: "pc", platform: "windows", name, app_version: "0.1.0" });
export const phone = (name = "Pixel", installation = randomBytes(12).toString("hex")): DeviceInfo => ({ installation, kind: "phone", platform: "android", name, app_version: "0.1.0" });

export const codeFor = (server: TestServer, email: string): string => /^(\d{6}) is your/.exec(server.mails.findLast((mail) => mail.to === email && mail.subject.includes("code"))!.subject)![1]!;

/** Signs in with a code by email, as the app does. */
export const signInByMail = async (server: TestServer, email: string, device: DeviceInfo, adult = true): Promise<Answer<SignInResult>> => {
  // The next code for the same address would have to wait for a minute.
  await server.database.query("UPDATE email_codes SET created_at = created_at - interval '2 hours' WHERE lower(email) = lower($1)", [email]);
  const started = await call<{ code_id: string }>(server, "POST", "/v1/auth/email/start", { email });
  if (started.status !== 200) throw new Error(`No code: ${started.status} ${JSON.stringify(started.body)}`);
  return call<SignInResult>(server, "POST", "/v1/auth/email/verify", { code_id: started.body.code_id, code: codeFor(server, email), device, adult_confirmed: adult });
};

export const signedIn = async (server: TestServer, email: string, device: DeviceInfo): Promise<SignedIn> => {
  const { status, body } = await signInByMail(server, email, device);
  if (status !== 200 || body.type !== "signed_in") throw new Error(`Not signed in: ${status} ${JSON.stringify(body)}`);
  return body;
};

export const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

export const signInByGoogle = (server: TestServer, claims: JWTPayload & Record<string, unknown>, device: DeviceInfo, options: { key?: "own" | "foreign"; expired?: boolean; nonce?: string; adult?: boolean } = {}): Promise<Answer<SignInResult>> => {
  const nonce = randomBytes(16).toString("hex");
  const code = server.google.willSay({ nonce: options.nonce ?? nonce, ...claims }, options);
  return call<SignInResult>(server, "POST", "/v1/auth/google", { code, code_verifier: pkce().verifier, redirect_uri: "http://127.0.0.1:51234/callback", nonce, device, adult_confirmed: options.adult ?? true });
};

/** An app on the line. */
export class Line {
  readonly socket: WebSocket;
  readonly received: ServerToApp[] = [];
  readonly sounds: SoundFrame[] = [];
  readonly closed: Promise<number>;
  #number = 0;

  constructor(server: TestServer, token?: string, headers: Record<string, string> = {}) {
    this.socket = new WebSocket(`${server.url.replace("http", "ws")}/v1/connect`, { headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    this.socket.on("message", (data, isBinary) => {
      if (isBinary) this.sounds.push(readSound(data as Buffer)!);
      else this.received.push(JSON.parse((data as Buffer).toString("utf8")) as ServerToApp);
    });
    this.closed = new Promise((resolve) => this.socket.on("close", (code) => resolve(code)));
    this.socket.on("error", () => undefined);
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("unexpected-response", (_request, response) => reject(new Error(`refused with ${response.statusCode}`)));
    });
  }

  /** Sends a message and returns its id. */
  send(message: Record<string, unknown>): string {
    this.#number += 1;
    const id = `from-app-${String(this.#number).padStart(4, "0")}`;
    this.socket.send(JSON.stringify({ id, v: 1, ts: new Date().toISOString(), ...message }));
    return id;
  }

  /** Version 1 of the action list is that of an app that can't do anything yet. */
  hello(deviceId: string, lastMessageId?: string, catalogue = 1): string {
    return this.send({ type: "hello", device_id: deviceId, app_version: "0.2.0", platform: "windows", codecs: ["pcm16"], catalogue_version: catalogue, ...(lastMessageId ? { last_message_id: lastMessageId } : {}) });
  }

  async next<T extends ServerToApp["type"]>(type: T, after = 0): Promise<Extract<ServerToApp, { type: T }>> {
    for (let tries = 0; tries < 200; tries += 1) {
      const found = this.received.slice(after).find((message) => message.type === type);
      if (found) return found as Extract<ServerToApp, { type: T }>;
      await wait(10);
    }
    throw new Error(`No "${type}" came, only: ${this.received.map((message) => message.type).join(", ") || "nothing"}`);
  }
}

export const connect = async (server: TestServer, account: SignedIn, lastMessageId?: string, catalogue?: number): Promise<Line> => {
  const line = new Line(server, account.tokens.access_token);
  await line.opened();
  line.hello(account.device_id, lastMessageId, catalogue);
  await line.next("welcome");
  return line;
};
