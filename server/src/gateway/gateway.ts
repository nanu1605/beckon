import { randomBytes } from "node:crypto";
import type { WebSocket } from "@fastify/websocket";
import type { AppToServer, DeviceKind, HelloMessage, ServerToApp } from "../../../shared/generated/typescript/protocol.ts";
import { readSound, type SoundFrame } from "../../../shared/generated/typescript/sound.ts";
import type { Caller } from "../auth/sessions.ts";
import { isAppMessage } from "../lib/schemas.ts";
import type { Log } from "../lib/log.ts";
import { Outbox, type Outgoing } from "./outbox.ts";

/** Codes for a closed connection. The app shows nothing for 1012, and asks to sign in again for the first two. */
export const CLOSE = { signedOut: 4401, replaced: 4409, noHello: 4408, silent: 4410, tooMuch: 1008, restart: 1012 } as const;

export const LONGEST_MESSAGE = 64 * 1024;
const HELLO_MS = 10_000;
/** The app sends a sign of life every 20 seconds (12.4). After two and a half of them without any, it is gone. */
const SILENT_MS = 50_000;
const MESSAGES_IN_10_S = 100;
/** Somebody who speaks sends 50 pieces of sound a second. What was said before the voice was ready comes all at once. */
const SOUNDS_IN_10_S = 1_000;
const BAD_MESSAGES = 3;
/** A device that has not answered by then is not timed. */
const WAY_MS = 5_000;
/** A client that has stopped reading. More would only fill the memory. A long answer in sound has 3 megabytes in a minute. */
const LONGEST_QUEUE = 8 * 1024 * 1024;

export interface GatewayParts {
  log: Log;
  /** What the first answer holds: who is signed in, the plan and the settings. */
  welcome(caller: Caller): Promise<Omit<Extract<Outgoing, { type: "welcome" }>, "type" | "resumed">>;
  /** What kind of device it is, or nothing if it is not signed in any more. */
  onHello(caller: Caller, hello: HelloMessage): Promise<DeviceKind | undefined>;
  /** `sentAt` is when the app has written it, by the clock of this server: what was done without a connection arrives much later. */
  onMessage(caller: Caller, message: Exclude<AppToServer, { type: "hello" | "ping" }>, send: (message: Outgoing) => void, sentAt: Date): Promise<void> | void;
  onSound(caller: Caller, frame: SoundFrame): Promise<void> | void;
  /** The app has its welcome, and can hear everything else now. */
  onReady?(caller: Caller): void;
  /** The connection of a device has ended, and no other one has taken its place. */
  onGone(caller: Caller): void;
  silentMs?: number;
}

/** The way to a device and back. */
export interface Way {
  ms: number;
  /** The place of Cloudflare that it goes through, as three letters. Null if it does not. */
  through: string | null;
}

interface Connection {
  caller: Caller;
  socket: WebSocket;
  through: string | null;
  heardAt: number;
  greeted: boolean;
  /** The version of the action list that the app knows, if it is on a PC. */
  acts?: number;
  /** How far the clock of the device is behind this one, with the way of its first message. Many PCs show a wrong time. */
  behindMs: number;
}

/** The connections of all apps. Each device has one (12.4). */
export class Gateway {
  readonly #parts: GatewayParts;
  readonly #connections = new Map<string, Connection>();
  readonly #outboxes = new Map<string, { outbox: Outbox; usedAt: number }>();
  readonly #sweep: NodeJS.Timeout;

  constructor(parts: GatewayParts) {
    this.#parts = parts;
    const silentMs = parts.silentMs ?? SILENT_MS;
    this.#sweep = setInterval(() => {
      const now = Date.now();
      for (const { socket, heardAt } of this.#connections.values()) if (now - heardAt > silentMs) { socket.close(CLOSE.silent, "silent"); setTimeout(() => socket.terminate(), 2_000).unref(); }
      for (const [device, { usedAt }] of this.#outboxes) if (now - usedAt > 5 * 60_000 && !this.#connections.has(device)) this.#outboxes.delete(device);
    }, silentMs / 5);
    this.#sweep.unref();
  }

  get size(): number { return this.#connections.size; }

  isConnected(deviceId: string): boolean { return this.#connections.get(deviceId)?.greeted ?? false; }

  /** Sends a message to a device. If it is not connected, the message waits for a short while. */
  send(deviceId: string, message: Outgoing): void {
    const full = this.#outbox(deviceId).add(message);
    const connection = this.#connections.get(deviceId);
    if (connection?.greeted) this.#write(connection, full);
  }

  /** For what is worth nothing later, such as an action. Without a connection, it is not sent. Returns the id of the message. */
  sendNow(deviceId: string, message: Outgoing): string | undefined {
    const connection = this.#connections.get(deviceId);
    if (!connection?.greeted || connection.socket.readyState !== connection.socket.OPEN) return undefined;
    const full = this.#outbox(deviceId).add(message);
    this.#write(connection, full);
    return full.id;
  }

  /** The PC of a user that is connected now, and knows at least this version of the action list. */
  pcOf(userId: string, catalogue: number): string | undefined {
    for (const { caller, greeted, acts } of this.#connections.values()) if (caller.userId === userId && greeted && acts !== undefined && acts >= catalogue) return caller.deviceId;
    return undefined;
  }

  /** Everybody whose app is connected now. */
  callers(): Caller[] { return [...this.#connections.values()].map(({ caller }) => caller); }

  /** Times the way to a device and back. The app itself does nothing for it: its connection answers. */
  async way(deviceId: string): Promise<Way | undefined> {
    const connection = this.#connections.get(deviceId);
    if (!connection || connection.socket.readyState !== connection.socket.OPEN) return undefined;
    const { socket, through } = connection;
    const [mark, from, { promise, resolve }] = [randomBytes(8), performance.now(), Promise.withResolvers<Way | undefined>()];
    const back = (data: Buffer): void => { if (mark.equals(data)) resolve({ ms: performance.now() - from, through }); };
    const late = setTimeout(() => resolve(undefined), WAY_MS);
    socket.on("pong", back);
    socket.ping(mark);
    const way = await promise;
    clearTimeout(late);
    socket.off("pong", back);
    return way;
  }

  /** Sends a piece of sound. Without a connection it is lost, because nobody wants to hear it later. */
  sendSound(deviceId: string, bytes: Uint8Array): void {
    const connection = this.#connections.get(deviceId);
    if (!connection?.greeted || connection.socket.readyState !== connection.socket.OPEN) return;
    if (connection.socket.bufferedAmount > LONGEST_QUEUE) return connection.socket.terminate();
    connection.socket.send(bytes);
  }

  /** Ends the connection of a device that was signed out. */
  signOut(deviceId: string): void {
    this.#connections.get(deviceId)?.socket.close(CLOSE.signedOut, "signed out");
    this.#outboxes.delete(deviceId);
  }

  stop(): void { clearInterval(this.#sweep); }

  /** Takes over a new connection. Who it is was checked before. */
  accept(socket: WebSocket, caller: Caller, through: string | null = null): void {
    const { log } = this.#parts;
    const { deviceId } = caller;
    const connection: Connection = { caller, socket, through, heardAt: Date.now(), greeted: false, behindMs: 0 };
    this.#connections.get(deviceId)?.socket.close(CLOSE.replaced, "replaced");
    this.#connections.set(deviceId, connection);
    log.info({ device: deviceId }, "gateway.opened");

    const noHello = setTimeout(() => socket.close(CLOSE.noHello, "no hello"), HELLO_MS);
    let bad = 0;
    let counted = { from: Date.now(), messages: 0, sounds: 0 };

    const answer = (message: Outgoing): void => this.#write(connection, this.#outbox(deviceId).add(message));
    const refuse = (code: string, text: string, about?: string): void => {
      answer({ type: "error", code, message: text, ...(about ? { about } : {}) });
      bad += 1;
      if (bad >= BAD_MESSAGES) socket.close(CLOSE.tooMuch, "too many bad messages");
    };

    const take = async (message: AppToServer): Promise<void> => {
      if (message.type === "ping") return answer({ type: "pong", about: message.id });
      if (message.type === "hello") return this.#greet(connection, message, answer, () => clearTimeout(noHello));
      if (!connection.greeted) return refuse("hello_first", "The app has to say hello first.", message.id);
      const sentAt = new Date(Math.min(Date.now(), Date.parse(message.ts) + connection.behindMs));
      await this.#parts.onMessage(caller, message, (reply) => this.send(deviceId, reply), sentAt);
    };

    // Messages are worked on one after another, so that an answer never overtakes the one before.
    let queue = Promise.resolve();
    socket.on("message", (data, isBinary) => {
      const now = Date.now();
      connection.heardAt = now;
      if (now - counted.from > 10_000) counted = { from: now, messages: 0, sounds: 0 };
      counted[isBinary ? "sounds" : "messages"] += 1;
      if (counted.messages > MESSAGES_IN_10_S || counted.sounds > SOUNDS_IN_10_S) return socket.close(CLOSE.tooMuch, "too many messages");
      if (isBinary) {
        const frame = connection.greeted ? readSound(data as Buffer) : undefined;
        if (!frame) return refuse("bad_sound", "The app sent something the server does not understand. Update the app.");
        return void (queue = queue.then(() => (socket.readyState === socket.OPEN ? this.#parts.onSound(caller, frame) : undefined)).catch((err: unknown) => log.error({ err, device: deviceId }, "gateway.sound_failed")));
      }
      let message: unknown;
      try { message = JSON.parse((data as Buffer).toString("utf8")); } catch { return refuse("not_json", "The app sent something the server does not understand. Update the app."); }
      if (!isAppMessage(message)) return refuse("bad_message", "The app sent something the server does not understand. Update the app.");
      // A connection that is being closed gets nothing done any more, not even what was already waiting.
      queue = queue.then(() => (socket.readyState === socket.OPEN ? take(message) : undefined)).catch((err: unknown) => {
        log.error({ err, device: deviceId, code: message.type }, "gateway.message_failed");
        answer({ type: "error", code: "server_error", message: "Something went wrong on our side. Try again in a minute.", about: message.id });
      });
    });
    socket.on("error", (err) => log.warn({ err, device: deviceId }, "gateway.socket_error"));
    socket.on("close", (code) => {
      clearTimeout(noHello);
      if (this.#connections.get(deviceId) === connection) {
        this.#connections.delete(deviceId);
        this.#parts.onGone(caller);
      }
      log.info({ device: deviceId, code: String(code) }, "gateway.closed");
    });
  }

  async #greet(connection: Connection, hello: HelloMessage, answer: (message: Outgoing) => void, onDone: () => void): Promise<void> {
    const { caller, socket } = connection;
    if (hello.device_id !== caller.deviceId) return socket.close(CLOSE.signedOut, "another device");
    const kind = await this.#parts.onHello(caller, hello);
    if (!kind) return socket.close(CLOSE.signedOut, "signed out");
    const welcome = await this.#parts.welcome(caller);
    const missed = hello.last_message_id ? this.#outbox(caller.deviceId).since(hello.last_message_id) : undefined;
    onDone();
    connection.greeted = true;
    connection.behindMs = Date.now() - Date.parse(hello.ts);
    // What a device says about itself is not enough: a phone in the wrong hands would get everything that the PC is asked to do.
    if (kind === "pc") connection.acts = hello.catalogue_version;
    answer({ type: "welcome", ...welcome, resumed: missed?.complete ?? false });
    for (const message of missed?.messages ?? []) this.#write(connection, message);
    this.#parts.onReady?.(caller);
  }

  #outbox(deviceId: string): Outbox {
    const entry = this.#outboxes.get(deviceId) ?? { outbox: new Outbox(), usedAt: 0 };
    entry.usedAt = Date.now();
    this.#outboxes.set(deviceId, entry);
    return entry.outbox;
  }

  #write({ socket }: Connection, message: ServerToApp): void {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > LONGEST_QUEUE) return socket.terminate();
    socket.send(JSON.stringify(message));
  }
}
