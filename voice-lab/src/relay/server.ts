/**
 * The relay (spec 6.2): serves the page, keeps the recordings and results, and passes audio between
 * the page and the model being tested. The agreement it follows is in `contract.ts`.
 */
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { WebSocketServer } from "ws";
import { candidateStatus, loadCandidates, loadPrices, type Env } from "../config.ts";
import { loadCatalogue, loadCommands } from "../content/load.ts";
import type { SetupReply } from "../contract.ts";
import { createProvider } from "../providers/index.ts";
import { createMockProvider } from "../providers/mock.ts";
import { Guard, schemeOf } from "./auth.ts";
import { HttpError, readBody, readJson, sendJson } from "./http.ts";
import { LabSession, type LabContext, type ProviderFactory } from "./session.ts";
import { FILE_ID, Store } from "./store.ts";

export interface RelayOptions {
  /** 127.0.0.1 unless given. */
  host?: string;
  /** 8787 unless given. 0 takes any free port. */
  port?: number;
  password: string;
  /** Where recordings, results, ratings and clips are kept. */
  dataDir: string;
  /** The built page. */
  webDir: string;
  /** The provider keys, LAB_ALLOWED_HOSTS and LAB_SILENCE_MS. */
  env: Env;

  // For tests.
  createProvider?: ProviderFactory;
  actionDelayMs?: () => number;
  now?: () => number;
  log?: (line: string) => void;
  content?: Partial<Pick<LabContext, "candidates" | "prices" | "catalogue" | "commands">>;
}

export interface Relay {
  port: number;
  close(): Promise<void>;
}

const KB = 1024;
const MB = 1024 * KB;
/** The largest body for each kind of upload: two minutes of recording, and a very long test run. */
const LIMIT = { login: 4 * KB, note: 16 * KB, recording: 4 * MB, clip: 12 * MB, run: 32 * MB };

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const MINUTE = 60_000;
/** Every conversation costs money. The page needs one, and the commands on the server one each. */
const MOST_SESSIONS = 6;

/** The page may load and reach nothing but this relay, and no other website may show it in a frame. */
const headersFor = (host: string): Record<string, string> => ({
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    // Not every browser counts a WebSocket to the same address as 'self'.
    `connect-src 'self' ws://${host} wss://${host}`,
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "permissions-policy": "microphone=(self), camera=(), display-capture=(), geolocation=()",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "same-origin",
});

type Handler = (request: IncomingMessage, response: ServerResponse, ids: string[], query: URLSearchParams) => Promise<void> | void;

export async function createRelay(options: RelayOptions): Promise<Relay> {
  const { env, webDir } = options;
  const now = options.now ?? Date.now;
  const write = options.log ?? console.log;
  const log = (line: Record<string, unknown>): void => write(JSON.stringify({ at: new Date(now()).toISOString(), ...line }));
  const silenceMs = Number(env.LAB_SILENCE_MS || 600);
  if (!(silenceMs >= 0 && silenceMs <= 10_000)) throw new Error("LAB_SILENCE_MS must be a number of milliseconds from 0 to 10000.");

  const context: LabContext = {
    candidates: options.content?.candidates ?? loadCandidates(),
    prices: options.content?.prices ?? loadPrices(),
    catalogue: options.content?.catalogue ?? loadCatalogue(),
    commands: options.content?.commands ?? loadCommands(),
    env,
    // Only the stand-in is told which command is coming. A real model has to hear it.
    createProvider:
      options.createProvider ??
      ((candidate, keys, command) => (candidate.id === "mock" ? createMockProvider(candidate, { get command() { return command(); } }) : createProvider(candidate, keys))),
    actionDelayMs: options.actionDelayMs ?? ((): number => 100 + Math.random() * 200),
    now,
    log,
  };
  const store = await Store.open(options.dataDir);
  const guard = new Guard(options.password, env.LAB_ALLOWED_HOSTS ?? "", now, () => log({ event: "too_many_wrong_passwords" }));

  // -- /api -----------------------------------------------------------------------------------

  const setup = (): SetupReply => ({
    candidates: context.candidates.map((candidate) => candidateStatus(candidate, env)).filter((c) => c.ready || !c.optional),
    commands: context.commands,
    prices: context.prices,
    defaults: { silence_ms: silenceMs, address: "sir" },
  });
  const done = (response: ServerResponse, headers: Record<string, string> = {}): void => {
    response.writeHead(204, { "cache-control": "no-store", ...headers }).end();
  };
  const sendWav = (response: ServerResponse, bytes: Buffer | null): void => {
    if (!bytes) throw new HttpError(404, "There is no such recording.");
    response.writeHead(200, { "content-type": "audio/wav", "content-length": bytes.length, "cache-control": "no-store" }).end(bytes);
  };

  const open: [method: string, path: RegExp, handler: Handler][] = [
    ["GET", /^\/api\/health$/, (_, response) => sendJson(response, 200, { ok: true })],
    ["POST", /^\/api\/login$/, async (request, response) => {
      const body = (await readJson(request, LIMIT.login)) as { password?: unknown } | null;
      done(response, { "set-cookie": guard.login(body?.password, request) });
    }],
  ];
  // Recordings carry the id of their command, which never holds a dot. So a name with its ending cannot be mistaken for one.
  const recording = (ending: string): RegExp => new RegExp(`^/api/recordings/(clean|noise)/([a-z0-9-]{1,100})${ending}$`);
  const needsLogin: typeof open = [
    ["POST", /^\/api\/logout$/, (request, response) => {
      const login = guard.loginOf(request);
      for (const [session, opener] of sessions) if (opener === login) session.end("signed_out", "You have signed out.");
      done(response, { "set-cookie": guard.logout(request) });
    }],
    ["GET", /^\/api\/setup$/, (_, response) => sendJson(response, 200, setup())],
    ["GET", /^\/api\/recordings$/, async (_, response) => sendJson(response, 200, await store.recordings())],
    ["GET", recording("\\.wav"), async (_, response, [set, id]) => sendWav(response, await store.recording(set!, id!))],
    ["PUT", recording("\\.wav"), async (request, response, [set, id]) => {
      await store.saveRecording(set!, id!, await readBody(request, LIMIT.recording));
      done(response);
    }],
    ["PUT", recording("\\.json"), async (request, response, [set, id]) => {
      await store.saveLabel(set!, id!, await readJson(request, LIMIT.note));
      done(response);
    }],
    ["DELETE", recording(""), async (_, response, [set, id]) => {
      await store.deleteRecording(set!, id!);
      done(response);
    }],
    ["GET", /^\/api\/runs$/, async (_, response) => sendJson(response, 200, await store.runs())],
    ["POST", /^\/api\/runs$/, async (request, response) => sendJson(response, 201, await store.saveRun(await readJson(request, LIMIT.run)))],
    ["GET", new RegExp(`^/api/runs/(${FILE_ID})$`), async (_, response, [id]) => {
      const run = await store.run(id!);
      if (!run) throw new HttpError(404, "There is no result with this name.");
      sendJson(response, 200, run);
    }],
    ["GET", /^\/api\/ratings$/, async (_, response) => sendJson(response, 200, await store.ratings())],
    ["POST", /^\/api\/ratings$/, async (request, response) => sendJson(response, 201, await store.addRating(await readJson(request, LIMIT.note)))],
    ["GET", /^\/api\/clips$/, async (_, response) => sendJson(response, 200, await store.clips())],
    ["POST", /^\/api\/clips$/, async (request, response, _ids, query) => {
      const given = (name: string): string => query.get(name) ?? "";
      const about = { candidate: given("candidate"), voice: given("voice"), character: given("character"), said: given("said") };
      const known = context.candidates.find((c) => c.id === about.candidate)?.voices.some((v) => v.id === about.voice);
      if (!known) throw new HttpError(400, "The lab server does not know this model or voice. Load the page again.");
      sendJson(response, 201, await store.addClip(about, new Date(now()), await readBody(request, LIMIT.clip)));
    }],
    ["GET", new RegExp(`^/api/clips/(${FILE_ID})\\.wav$`), async (_, response, [id]) => sendWav(response, await store.clip(id!))],
    ["GET", /^\/api\/backup\.zip$/, async (_, response) => {
      const name = `voice-lab-${new Date(now()).toISOString().slice(0, 10)}.zip`;
      response.writeHead(200, {
        "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store",
      });
      await pipeline(store.backup(), response);
    }],
  ];

  async function serveApi(request: IncomingMessage, response: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const method = request.method === "HEAD" ? "GET" : request.method;
    const find = (routes: typeof open): typeof open => routes.filter(([, pattern]) => pattern.test(path));
    const matching = find(open);
    if (matching.length === 0) {
      if (!guard.loggedIn(request)) throw new HttpError(401, "Log in first.");
      matching.push(...find(needsLogin));
    }
    if (matching.length === 0) throw new HttpError(404, "The lab server has nothing at this address.");
    const route = matching.find(([wanted]) => wanted === method);
    if (!route) throw new HttpError(405, "This cannot be done here.", { allow: matching.map(([wanted]) => wanted).join(", ") });
    await route[2](request, response, route[1].exec(path)!.slice(1), query);
  }

  // -- The page -------------------------------------------------------------------------------

  async function servePage(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "This cannot be done here.", { allow: "GET, HEAD" });
    const parts = (path === "/" ? "/index.html" : path).slice(1).split("/");
    // Plain names only, none starting with a dot, so a path can never climb out of the folder.
    const plain = parts.every((part) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part));
    const file = join(webDir, ...parts);
    const info = plain ? await stat(file).catch(() => null) : null;
    if (!info?.isFile()) {
      const notBuilt = 'The page has not been built. Run "node scripts/build-web.ts" in voice-lab, then load this again.';
      throw new HttpError(404, path === "/" ? notBuilt : "There is no such page.");
    }
    // The browser asks each time and gets the file only when it has changed: the speech files are large.
    const etag = `"${info.size.toString(36)}-${Math.trunc(info.mtimeMs).toString(36)}"`;
    const headers = { etag, "cache-control": "no-cache" };
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, headers).end();
      return;
    }
    response.writeHead(200, { ...headers, "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": info.size });
    if (request.method === "HEAD") response.end();
    else await pipeline(createReadStream(file), response);
  }

  // -- Every request --------------------------------------------------------------------------

  const server = createServer(async (request, response) => {
    try {
      if (!guard.hostAllowed(request)) {
        throw new HttpError(403, "The voice lab does not answer to this address. Open the one from step 5 of the guide, or add the name to LAB_ALLOWED_HOSTS.");
      }
      for (const [name, value] of Object.entries(headersFor(request.headers.host!))) response.setHeader(name, value);
      const reads = request.method === "GET" || request.method === "HEAD";
      // Under its public name the page is only for https. Without it, somebody on the way could read the password.
      if (request.headers["x-forwarded-proto"] === "http") {
        if (!reads) throw new HttpError(403, "Open the page with https:// in front of its address.");
        response.writeHead(308, { location: `https://${request.headers.host}${request.url}` }).end();
        return;
      }
      if (schemeOf(request) === "https") response.setHeader("strict-transport-security", "max-age=86400");
      if (!reads && !guard.originAllowed(request)) throw new HttpError(403, "This request came from another website, so it was refused.");
      const { path, query } = address(request);
      if (path.startsWith("/api/")) await serveApi(request, response, path, query);
      else await servePage(request, response, path);
    } catch (error) {
      answerFault(request, response, error);
    }
  });

  function answerFault(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    const known = error instanceof HttpError;
    // When the other side has gone away there is nobody to tell, and nothing is wrong here.
    if (!known && !request.socket.destroyed) {
      // Without what follows the "?", which holds the words of a reply that is being kept.
      log({ event: "http_fault", method: request.method, path: request.url?.split("?")[0], code: faultCode(error) });
    }
    if (response.headersSent || request.socket.destroyed) {
      response.destroy();
      return;
    }
    if (known) sendJson(response, error.status, { error: error.message }, error.headers);
    else sendJson(response, 500, { error: "Something went wrong in the lab server. Try again. If it keeps happening, look at its log." });
  }

  // -- /lab -----------------------------------------------------------------------------------

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MB });
  /** Each with the login that opened it. */
  const sessions = new Map<LabSession, string>();
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    const refuse = (status: string): void => {
      socket.once("finish", () => socket.destroy());
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!guard.hostAllowed(request) || !guard.originAllowed(request)) return refuse("403 Forbidden");
    if (request.url?.split("?")[0] !== "/lab") return refuse("404 Not Found");
    const login = guard.loginOf(request);
    if (login === null) return refuse("401 Unauthorized");
    if (sessions.size >= MOST_SESSIONS) return refuse("503 Service Unavailable");
    sockets.handleUpgrade(request, socket, head, (page) => {
      const session = new LabSession(page, context);
      sessions.set(session, login);
      page.on("close", () => sessions.delete(session));
    });
  });

  // Whoever stops reading or sending is dropped. A conversation has a time limit of its own.
  server.setTimeout(MINUTE);
  server.listen(options.port ?? 8787, options.host ?? "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    close: async (): Promise<void> => {
      const closed = once(server, "close");
      server.close();
      for (const session of sessions.keys()) session.end("relay_stopped", "The lab server was stopped. Start it again, then try again.");
      // A download that is still running, or a page that no longer answers, is not worth waiting for.
      const impatient = setTimeout(() => {
        server.closeAllConnections();
        for (const page of sockets.clients) page.terminate();
      }, 1000);
      await closed;
      clearTimeout(impatient);
    },
  };
}

function address(request: IncomingMessage): { path: string; query: URLSearchParams } {
  try {
    const url = new URL(`http://relay${request.url}`);
    return { path: decodeURIComponent(url.pathname), query: url.searchParams };
  } catch {
    throw new HttpError(400, "The lab server cannot read this address.");
  }
}

/** The kind of fault only. The message could hold a key, a file path or something that was said (spec 5.5). */
export function faultCode(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return typeof code === "string" ? code : typeof name === "string" ? name : "unknown";
}
