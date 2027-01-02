import { randomUUID } from "node:crypto";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest, LogController } from "fastify";
import type { ActivityPage, AppConfig, ChangeReminder, ChangeSettings, DeviceKind, Devices, EmailStart, EmailStarted, EmailVerify, ErrorAnswer, FactsPage, GoogleSignIn, Me, MoveDevice, NewReminder, Refresh, RoutinesPage, SignInResult, Tokens, WriteFact, WriteRoutine } from "../../shared/generated/typescript/protocol.ts";
import { PROTOCOL_VERSION } from "../../shared/generated/typescript/protocol.ts";
import { type Actions, createActions } from "./actions/actions.ts";
import type { Helpers } from "./actions/helpers.ts";
import type { Lists } from "./actions/lists.ts";
import type { Planning } from "./tasks/start.ts";
import { createCodes } from "./auth/codes.ts";
import { createGoogle, type GoogleSettings } from "./auth/google.ts";
import { type Caller, createSessions } from "./auth/sessions.ts";
import { Briefing } from "./conversation/briefing.ts";
import type { VoiceChooser } from "./conversation/conversation.ts";
import { Conversations } from "./conversation/conversations.ts";
import { type Client, type Database, inTransaction } from "./db/database.ts";
import { listDevices, placeDevice, removeDevice, takeTicket } from "./devices/devices.ts";
import { Gateway, LONGEST_MESSAGE } from "./gateway/gateway.ts";
import { type Log } from "./lib/log.ts";
import { Problem } from "./lib/problem.ts";
import { body, lenient, schemas, strict } from "./lib/schemas.ts";
import { createSettings } from "./lib/settings.ts";
import { placeOfCloudflare, visitor } from "./lib/visitor.ts";
import type { Mailer } from "./mail/mail.ts";
import { planOf } from "./plans/plans.ts";
import { UsageBook } from "./usage/usage.ts";
import { changeSettings, findOrCreateUser, type Identity, readUser } from "./users/users.ts";

declare module "fastify" {
  interface FastifyRequest { caller: Caller | undefined }
  /** `open` routes answer without a sign-in. */
  interface FastifyContextConfig { open?: boolean }
}

export interface Parts {
  database: Database;
  log: Log;
  mailer: Mailer;
  tokenKey: Buffer;
  google: GoogleSettings | undefined;
  /** Without it, the assistant can neither talk nor answer, and says so. */
  voices?: VoiceChooser | undefined;
  /** Other models and services that some actions need. Without them, these say that they do not work. */
  helpers?: Helpers | undefined;
  /** What does longer tasks. Without it, the assistant says that it can't do them. */
  planning?: Planning | undefined;
  /** Hears once a day that the money for all users together is used up. */
  onCap?: (inr: number) => void;
  /** Hears which settings in the database do not count, because they can't be. */
  onWrongSettings?: (which: string) => void;
  build: string;
  /** Only the tests change these. */
  limits?: { perAddress?: number; signIns?: number; codesADay?: number; refreshes?: number; perUser?: number; silentMs?: number; closeMs?: number; settingsMs?: number; usageMs?: number; resultMs?: number; routineMs?: number; changes?: number; looks?: number | undefined };
}

export interface App {
  http: FastifyInstance;
  gateway: Gateway;
  actions: Actions | undefined;
  /** From now on the health check says "stopping", so that nobody sends new requests. */
  beginStopping(): void;
}

const MINUTE = 60_000;
/** A document of 50 pages, or a picture of the screen (10.3). */
const LONGEST_CONTENT = 3 * 1024 * 1024;

const inWords = (seconds: number): string => (seconds < 120 ? `${seconds} seconds` : seconds < 7_200 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.ceil(seconds / 3_600)} hours`);

export const createApp = async ({ database, log, mailer, tokenKey, google, voices, helpers = {}, planning, onCap, onWrongSettings, build, limits = {} }: Parts): Promise<App> => {
  const http = Fastify({
    loggerInstance: log,
    logController: new LogController({ disableRequestLogging: true }), // its own lines hold whole addresses and error texts
    genReqId: () => randomUUID(),
    trustProxy: ["loopback", "uniquelocal"], // the proxy in front, on the same machine. Nobody else may say who is asking
    bodyLimit: LONGEST_MESSAGE,
    requestTimeout: 30_000,
    connectionTimeout: 60_000,
    return503OnClosing: true,
  });
  for (const schema of schemas) http.addSchema(schema);
  http.setValidatorCompiler(({ schema, httpPart }) => (httpPart === "body" ? strict : lenient).compile(schema as object));
  http.decorateRequest("caller", undefined);

  const settings = createSettings(database, limits.settingsMs, (which) => {
    log.error({}, "server.settings_wrong");
    onWrongSettings?.(which);
  });
  const sessions = createSessions(database, tokenKey, (deviceId) => signOut(deviceId));
  const codes = createCodes(database, mailer, tokenKey);
  const checkGoogle = google ? createGoogle(google) : undefined;
  const usage = new UsageBook(database, log, settings, onCap);
  // Without the voice, nobody asks for an action.
  const actions = voices && createActions({ database, log, usage, helpers, planning, sendNow: (deviceId, message) => gateway.sendNow(deviceId, message), pcOf: (userId, catalogue) => gateway.pcOf(userId, catalogue), byHand: async (userId, what, outside) => conversations?.happened(userId, what, outside), knowsAnew: (userId) => conversations?.knowsAnew(userId), resultMs: limits.resultMs, routineMs: limits.routineMs });
  const briefing = new Briefing({ helpers, log, pay: (userId, provider, used) => void usage.writeCost(userId, undefined, "greeting", provider, used).catch((err: unknown) => log.error({ err }, "greeting.not_paid")) });
  const conversations: Conversations | undefined = voices && new Conversations({
    database, log, settings, usage, voices, send: (deviceId, message) => gateway.send(deviceId, message), sendSound: (deviceId, bytes) => gateway.sendSound(deviceId, bytes), way: (deviceId) => gateway.way(deviceId),
    desk: actions?.desk, announcements: actions?.announcements, briefing, forgetWords: async (userId) => actions?.forgetWords(userId),
  });
  /** What a feature needs has to be there too, not only its switch. */
  const featuresNow = async (): Promise<Record<string, boolean>> => {
    const { features } = await settings();
    return { ...features, ...(conversations ? {} : { voice: false, typed_chat: false, actions: false }), ...(conversations && planning ? {} : { tasks: false }) };
  };

  const gateway = new Gateway({
    log,
    ...(limits.silentMs ? { silentMs: limits.silentMs } : {}),
    async welcome({ userId }) {
      const [{ user, settings: mine }, left, features, { min_app_version, acting, conversation: { silence_ms, follow_up_ms } }] = await Promise.all([readUser(database, userId), usage.left(userId), featuresNow(), settings()]);
      // `breaks` is no switch: a server from before 0.4.1 refuses `turn.heard` with the numbers of these, so the app waits until it is told.
      return { user, settings: mine, ...left, listening: { silence_ms, follow_up_ms }, acting, features: { ...features, breaks: true }, min_app_version };
    },
    // The device may have been signed out while it was connecting, and the token was checked before.
    async onHello({ deviceId, sessionId }, { app_version }) {
      const { rows: [device] } = await database.query<{ kind: DeviceKind }>("UPDATE devices d SET last_seen_at = now(), app_version = $3 FROM sessions s WHERE d.id = $1 AND s.id = $2 AND s.device_id = d.id AND s.ended_at IS NULL AND d.removed_at IS NULL RETURNING d.kind", [deviceId, sessionId, app_version]);
      return device?.kind;
    },
    async onMessage(caller, message, send, sentAt) {
      const features = await featuresNow();
      switch (message.type) {
        case "text.input":
          if (features["typed_chat"]) return conversations!.hear(caller, message);
          return send({ type: "answer.panel", text: "Your message has reached the server. I can't answer yet: the assistant is not set up here.", sources: [], suggestions: [] });
        case "session.start":
          if (features["voice"]) return conversations!.hear(caller, message);
          send({ type: "notice", kind: "voice_down", text: "I can't talk yet: the voice is not set up on this server." });
          return send({ type: "state", session_id: message.session_id, state: "idle" });
        case "speech.end": case "interrupt": case "session.end": case "turn.heard": case "pc.status": return conversations?.hear(caller, message);
        case "action.result": case "action.progress": case "approval.open": case "approval.resolved": case "reminder.shown": case "reminder.answer": case "activity.report": return actions?.hear(caller, message, sentAt);
        case "task.control":
          if (planning) return actions?.hear(caller, message, sentAt);
          return send({ type: "error", code: "not_yet", message: "This server can't do longer tasks.", about: message.id });
        // The phone comes with a later version.
        default: send({ type: "error", code: "not_yet", message: "This version of the server can't do that yet.", about: message.id });
      }
    },
    onSound: (caller, frame) => conversations?.sound(caller, frame),
    onReady: (caller) => void actions?.ready(caller).catch((err: unknown) => log.error({ err, device: caller.deviceId }, "actions.failed")),
    onGone: (caller) => conversations?.gone(caller),
  });

  const signOut = (deviceId: string): void => {
    gateway.signOut(deviceId);
    actions?.gone(deviceId);
  };

  // An app that stays connected overnight has to hear that the minutes of a new day are there (8.9).
  const tellUsage = async (): Promise<void> => {
    for (const { userId, deviceId } of gateway.callers()) gateway.send(deviceId, { type: "usage", usage: (await usage.left(userId)).usage });
  };
  const nowAndThen = setInterval(() => void tellUsage().catch((err: unknown) => log.warn({ err }, "usage.not_told")), limits.usageMs ?? 15 * MINUTE);
  nowAndThen.unref();
  http.addHook("onClose", async () => clearInterval(nowAndThen));

  // Plugins first: they only see routes that are added after them.
  await http.register(helmet, { contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  await http.register(rateLimit, { global: false });
  await http.register(websocket, {
    options: { maxPayload: LONGEST_MESSAGE, perMessageDeflate: false },
    errorHandler(err, socket, request) {
      log.warn({ err, ...(request.caller ? { device: request.caller.deviceId } : {}) }, "gateway.socket_error");
      socket.terminate();
    },
    preClose(done) {
      const { websocketServer } = http;
      for (const socket of websocketServer.clients) socket.close(1012, "restart");
      const late = setTimeout(() => { for (const socket of websocketServer.clients) socket.terminate(); }, limits.closeMs ?? 5_000);
      websocketServer.close(() => { clearTimeout(late); done(); });
    },
  });

  const limit = (max: number, timeWindow: number, keyGenerator: (request: FastifyRequest) => string = visitor) => {
    const check = http.createRateLimit({ max, timeWindow, keyGenerator });
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const result = await check(request);
      if (result.isAllowed || !result.isExceeded) return;
      reply.header("retry-after", result.ttlInSeconds);
      throw new Problem(429, "too_many_requests", `Too many tries. Try again in ${inWords(result.ttlInSeconds)}.`);
    };
  };
  const signIns = limit(limits.signIns ?? 20, 10 * MINUTE);
  // The codes of a day are few and for everybody, so one address must not use them all up.
  const codesADay = limit(limits.codesADay ?? 20, 24 * 60 * MINUTE);
  const refreshes = limit(limits.refreshes ?? 60, 10 * MINUTE);
  const perUser = limit(limits.perUser ?? 120, MINUTE, (request) => request.caller!.userId);
  // Nobody changes more than this by hand in a minute, and each change leaves something in the database.
  const changes = limit(limits.changes ?? 60, MINUTE, (request) => request.caller!.userId);

  http.addHook("onRequest", limit(limits.perAddress ?? 300, MINUTE));
  http.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.config.open || request.is404) return;
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.authorization ?? "")?.[1];
    request.caller = token ? await sessions.who(token) : undefined;
    if (!request.caller) throw new Problem(401, "sign_in_again", "Please sign in again.");
    await perUser(request, reply);
  });

  http.addHook("onResponse", async (request, reply) => {
    if (request.routeOptions.url === "/health" && reply.statusCode === 200) return;
    log.info({ reqId: request.id, method: request.method, route: request.routeOptions.url ?? "unknown", status: reply.statusCode, ms: Math.round(reply.elapsedTime), ...(request.caller ? { device: request.caller.deviceId } : {}) }, "http.done");
  });

  http.setErrorHandler<FastifyError | Problem>((err, request, reply) => {
    const own = err instanceof Problem;
    const status = own ? err.statusCode : "validation" in err && err.validation ? 400 : err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) log.error({ err, reqId: request.id }, "http.failed");
    const answer: ErrorAnswer = {
      error: own ? { code: err.code, message: err.message }
        : status >= 500 ? { code: "server_error", message: "Something went wrong on our side. Try again in a minute." }
        : { code: "bad_request", message: "The app sent something the server does not understand. Update the app." },
    };
    return reply.code(status).send(answer);
  });
  http.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "not_found", message: "There is nothing here." } } satisfies ErrorAnswer));

  let stopping = false;
  let checked = { at: 0, ok: false };
  http.get("/health", { config: { open: true } }, async (_request, reply) => {
    if (Date.now() - checked.at > 2_000) checked = { at: Date.now(), ok: await database.query({ text: "SELECT 1", query_timeout: 1_500 } as { text: string }).then(() => true, () => false) };
    const status = stopping ? "stopping" : checked.ok ? "ok" : "database_down";
    return reply.code(status === "ok" ? 200 : 503).header("cache-control", "no-store").send({ status, build });
  });

  http.get("/v1/app/config", { config: { open: true }, schema: { response: { 200: body("app_config") } } }, async (): Promise<AppConfig> => {
    const [{ min_app_version }, features] = await Promise.all([settings(), featuresNow()]);
    return { min_app_version, protocol_version: PROTOCOL_VERSION, features, email_sign_in: mailer.works, ...(google ? { google_client_id: google.clientId } : {}) };
  });

  /** The last steps of every sign-in: the account, the device and the tokens. */
  const signIn = async (find: (client: Client) => Promise<{ userId: string; isNew: boolean }>, device: GoogleSignIn["device"], move = false): Promise<SignInResult> => {
    const { device_moves_in_30_days } = await settings();
    const result = await inTransaction(database, async (client) => {
      const { userId, isNew } = await find(client);
      const placed = await placeDevice(client, userId, device, device_moves_in_30_days, move);
      if (placed.kind === "taken") return { placed };
      const tokens = await sessions.start(client, userId, placed.deviceId);
      await client.query("INSERT INTO audit_log (event, user_id, device_id) VALUES ($1, $2, $3)", [placed.isNew ? "new_device" : "signed_in", userId, placed.deviceId]);
      const { user, settings: mine } = await readUser(client, userId);
      return { placed, tokens, user, isNew, timeZone: mine.time_zone };
    });
    const { placed } = result;
    for (const id of placed.signedOut) signOut(id);
    if (placed.kind === "taken") return { type: "device_taken", ticket: placed.ticket, other_device: placed.otherDevice, moves_left: placed.movesLeft };
    const { tokens, user, isNew, timeZone } = result as Extract<typeof result, { tokens: Tokens }>;
    // An email that fails must not stop the sign-in, which has already happened.
    if (placed.isNew && !isNew && mailer.works) {
      mailer.sendNewDevice(user.email, device, new Date(), timeZone, placed.deviceId).catch((err: unknown) => log.warn({ err, device: placed.deviceId }, "auth.mail_failed"));
    }
    return { type: "signed_in", tokens, device_id: placed.deviceId, user, new_account: isNew };
  };
  const byIdentity = (identity: Identity, adult: boolean) => (client: Client) => findOrCreateUser(client, identity, adult);
  const signInAnswer = { response: { 200: body("sign_in_result") } };

  http.post<{ Body: GoogleSignIn }>("/v1/auth/google", { config: { open: true }, onRequest: signIns, schema: { body: body("google_sign_in"), ...signInAnswer } }, async ({ body: b }) => {
    if (!checkGoogle) throw new Problem(503, "no_google", "Signing in with Google is not set up yet. Sign in with a code by email instead.");
    const { subject, email, ownsAddress, name } = await checkGoogle({ code: b.code, codeVerifier: b.code_verifier, redirectUri: b.redirect_uri, nonce: b.nonce });
    return signIn(byIdentity({ provider: "google", subject, email, ownsAddress, name }, b.adult_confirmed), b.device);
  });

  http.post<{ Body: EmailStart }>("/v1/auth/email/start", { config: { open: true }, onRequest: [signIns, codesADay], schema: { body: body("email_start"), response: { 200: body("email_started") } } }, async ({ body: b }): Promise<EmailStarted> => {
    const { codeId, expiresInSeconds, resendAfterSeconds } = await codes.start(b.email);
    return { code_id: codeId, expires_in_seconds: expiresInSeconds, resend_after_seconds: resendAfterSeconds };
  });

  http.post<{ Body: EmailVerify }>("/v1/auth/email/verify", { config: { open: true }, onRequest: signIns, schema: { body: body("email_verify"), ...signInAnswer } }, async ({ body: b }) => {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(b.code_id)) throw new Problem(401, "code_expired", "This code no longer works. Ask for a new one.");
    const email = await codes.verify(b.code_id, b.code);
    return signIn(byIdentity({ provider: "email", subject: email.toLowerCase(), email, ownsAddress: true, name: undefined }, b.adult_confirmed), b.device);
  });

  http.post<{ Body: MoveDevice }>("/v1/devices", { config: { open: true }, onRequest: signIns, schema: { body: body("move_device"), ...signInAnswer } }, async ({ body: b }) => {
    const pending = await inTransaction(database, (client) => takeTicket(client, b.ticket));
    if (!pending) throw new Problem(401, "sign_in_again", "This took too long. Please sign in again.");
    return signIn(async () => ({ userId: pending.userId, isNew: false }), pending.device, true);
  });

  http.post<{ Body: Refresh }>("/v1/auth/refresh", { config: { open: true }, onRequest: refreshes, schema: { body: body("refresh"), response: { 200: body("tokens") } } }, ({ body: b }) => sessions.refresh(b.refresh_token));

  const leave = async (caller: Caller, deviceId: string, because: "removed" | "signed_out"): Promise<boolean> => {
    const removed = await removeDevice(database, caller.userId, deviceId, because);
    if (removed) {
      signOut(deviceId);
      await database.query("INSERT INTO audit_log (event, user_id, device_id) VALUES ($1, $2, $3)", [`device_${because}`, caller.userId, deviceId]);
    }
    return removed;
  };

  http.post("/v1/auth/signout", async ({ caller }, reply) => {
    await leave(caller!, caller!.deviceId, "signed_out");
    return reply.code(204).send();
  });

  http.get("/v1/me", { schema: { response: { 200: body("me") } } }, async ({ caller }): Promise<Me> => {
    const [{ user, settings: mine }, plan] = await Promise.all([readUser(database, caller!.userId), planOf(database, caller!.userId)]);
    return { user, plan, settings: mine };
  });

  http.patch<{ Body: ChangeSettings }>("/v1/me", { schema: { body: body("change_settings"), response: { 200: body("me") } } }, async ({ caller, body: b }): Promise<Me> => {
    await changeSettings(database, caller!.userId, b);
    if (b.time_zone !== undefined) await actions?.moved(caller!.userId, (await readUser(database, caller!.userId)).settings.time_zone);
    conversations?.settingsHaveChanged(caller!.userId);
    const [{ user, settings: mine }, plan] = await Promise.all([readUser(database, caller!.userId), planOf(database, caller!.userId)]);
    return { user, plan, settings: mine };
  });

  http.get("/v1/devices", { schema: { response: { 200: body("devices") } } }, async ({ caller }): Promise<Devices> => ({ devices: await listDevices(database, caller!.userId, caller!.deviceId) }));

  http.delete<{ Params: { id: string } }>("/v1/devices/:id", { schema: { params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } } }, async ({ caller, params }, reply) => {
    if (!(await leave(caller!, params.id, "removed"))) throw new Problem(404, "not_found", "This device is not signed in any more.");
    return reply.code(204).send();
  });

  // What belongs to the result of an action and is too large for a message. It is used once and written down nowhere (12.10).
  await http.register(async (scope) => {
    scope.addContentTypeParser(["text/plain", "image/jpeg", "image/png"], { parseAs: "buffer", bodyLimit: LONGEST_CONTENT }, (_request, bytes, done) => done(null, bytes));
    const asked = { params: { type: "object", required: ["id"], properties: { id: { type: "string", maxLength: 64 } } }, querystring: { type: "object", properties: { about: { type: "string", maxLength: 400 } } } };
    scope.post<{ Params: { id: string }; Querystring: { about?: string }; Body: Buffer }>("/v1/actions/:id/content", { bodyLimit: LONGEST_CONTENT, schema: asked }, async ({ caller, params, query: { about }, headers, body: bytes }, reply) => {
      const known = Buffer.isBuffer(bytes) && (await actions?.content(caller!, params.id, { type: String(headers["content-type"]).split(";")[0]!, bytes, ...(about ? { about } : {}) }));
      if (!known) throw new Problem(404, "not_asked", "Nobody has asked for this, or it comes too late.");
      return reply.code(204).send();
    });
  });

  http.get<{ Querystring: { before?: number } }>("/v1/activity", { schema: { querystring: { type: "object", properties: { before: { type: "integer", minimum: 1 } } }, response: { 200: body("activity_page") } } }, async ({ caller, query }): Promise<ActivityPage> =>
    actions?.activity(caller!.userId, query.before) ?? { items: [], more: false });

  http.delete("/v1/activity", async ({ caller }, reply) => {
    await actions?.forgetActivity(caller!.userId);
    return reply.code(204).send();
  });

  // Reminders, routines, what is remembered, and what was used stay as they are. A longer task that is still open keeps what it was asked for until it is over.
  http.delete("/v1/conversations", async ({ caller }, reply) => {
    await conversations?.forget(caller!.userId);
    return reply.code(204).send();
  });

  // The user's own lists (13.4). Nobody can reach those of somebody else: an id that is not among one's own is not there.
  const lists = (): Lists => {
    if (!actions) throw new Problem(503, "not_yet", "This does not work here yet: the assistant is not set up on this server.");
    return actions.lists;
  };
  const one = { params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } };
  /** What comes in, and what goes out. */
  const schemaOf = (takes: string | undefined, gives: string): object => ({ ...(takes ? { body: body(takes) } : {}), response: { 200: body(gives) } });
  type One = { Params: { id: string } };

  /** To read a whole list is work for the server, and a page asks for it only when something has changed. */
  const looks = (most: number): ReturnType<typeof limit> => limit(limits.looks ?? most, MINUTE, (request) => request.caller!.userId);

  http.get("/v1/reminders", { preHandler: looks(60), schema: schemaOf(undefined, "reminders_page") }, ({ caller }) => lists().reminders(caller!.userId));
  http.post<{ Body: NewReminder }>("/v1/reminders", { preHandler: changes, schema: schemaOf("new_reminder", "reminder") }, ({ caller, body: b }) => lists().addReminder(caller!.userId, b));
  http.patch<One & { Body: ChangeReminder }>("/v1/reminders/:id", { preHandler: changes, schema: { ...one, ...schemaOf("change_reminder", "reminder") } }, ({ caller, params, body: b }) => lists().changeReminder(caller!.userId, params.id, b));
  http.delete<One>("/v1/reminders/:id", { preHandler: changes, schema: one }, async ({ caller, params }, reply) => {
    await lists().deleteReminder(caller!.userId, params.id);
    return reply.code(204).send();
  });

  http.get("/v1/memories", { preHandler: looks(60), schema: schemaOf(undefined, "facts_page") }, async ({ caller }): Promise<FactsPage> => ({ facts: await lists().facts(caller!.userId) }));
  http.post<{ Body: WriteFact }>("/v1/memories", { preHandler: changes, schema: schemaOf("write_fact", "fact") }, ({ caller, body: b }) => lists().addFact(caller!.userId, b.text));
  http.patch<One & { Body: WriteFact }>("/v1/memories/:id", { preHandler: changes, schema: { ...one, ...schemaOf("write_fact", "fact") } }, ({ caller, params, body: b }) => lists().changeFact(caller!.userId, params.id, b.text));
  http.delete("/v1/memories", { preHandler: changes }, async ({ caller }, reply) => {
    await lists().deleteFacts(caller!.userId);
    return reply.code(204).send();
  });
  http.delete<One>("/v1/memories/:id", { preHandler: changes, schema: one }, async ({ caller, params }, reply) => {
    await lists().deleteFact(caller!.userId, params.id);
    return reply.code(204).send();
  });

  http.get("/v1/routines", { preHandler: looks(30), schema: schemaOf(undefined, "routines_page") }, async ({ caller }): Promise<RoutinesPage> => ({ routines: await lists().routines(caller!.userId) }));
  http.post<{ Body: WriteRoutine }>("/v1/routines", { preHandler: changes, schema: schemaOf("write_routine", "routine") }, ({ caller, body: b }) => lists().writeRoutine(caller!.userId, b));
  http.put<One & { Body: WriteRoutine }>("/v1/routines/:id", { preHandler: changes, schema: { ...one, ...schemaOf("write_routine", "routine") } }, ({ caller, params, body: b }) => lists().writeRoutine(caller!.userId, b, params.id));
  http.delete<One>("/v1/routines/:id", { preHandler: changes, schema: one }, async ({ caller, params }, reply) => {
    await lists().deleteRoutine(caller!.userId, params.id);
    return reply.code(204).send();
  });
  http.post<One>("/v1/routines/:id/run", { preHandler: changes, schema: { ...one, ...schemaOf(undefined, "routine_ran") } }, async ({ caller, params }) => {
    if (!(await featuresNow())["actions"]) throw new Problem(503, "not_now", "I can't do anything on the PC at the moment. Try again later.");
    return lists().run(caller!.userId, params.id);
  });

  http.get("/v1/connect", { websocket: true }, (socket, request) => gateway.accept(socket, request.caller!, placeOfCloudflare(request)));

  http.addHook("onClose", async () => {
    await actions?.stop();
    await conversations?.stop();
    gateway.stop();
  });
  await actions?.begin();
  return { http, gateway, actions, beginStopping: () => { stopping = true; } };
};
