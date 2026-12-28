import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ServerToApp, SessionStartTrigger, SignedIn } from "../../../shared/generated/typescript/protocol.ts";
import { packSound, type SoundFrame } from "../../../shared/generated/typescript/sound.ts";
import type { VoiceChooser } from "../../src/conversation/conversation.ts";
import type { ErrorKind } from "../../src/voice/provider.ts";
import type { MockVoice } from "../standins/voice.ts";
import { connect, type Line, pc, signedIn, type TestServer, wait } from "./server.ts";

/** Chooses between stand-ins: the first one that is not said to be down. */
export interface Chooser extends VoiceChooser {
  reports: ({ provider: string } & ({ ok: true; answerMs?: number } | { ok: false; kind: ErrorKind }))[];
  down: Set<string>;
  /** So many failures in a row switch over. */
  patience: number;
}

export const choose = (...voices: MockVoice[]): Chooser => {
  const [reports, down]: [Chooser["reports"], Set<string>] = [[], new Set()];
  let failures = 0;
  return {
    reports, down, patience: 1,
    pick(anyway = false) {
      const at = voices.findIndex(({ id }) => !down.has(id));
      return at >= 0 ? { provider: voices[at]!, backup: at > 0 } : anyway ? { provider: voices[0]!, backup: false } : "down";
    },
    report(provider, result) {
      reports.push({ provider, ...result });
      failures = result.ok ? 0 : failures + 1;
      if (failures >= this.patience) [failures] = [0, down.add(provider)];
    },
    async write(instructions, text) {
      const { provider } = this.pick() as Exclude<ReturnType<VoiceChooser["pick"]>, "down">;
      return { ...(await provider.write(instructions, text, AbortSignal.timeout(1_000))), provider: provider.id };
    },
    voiceId: (provider, character) => `${character} at ${provider}`,
  };
};

const PIECE_MS = 20;

/** An app that talks. */
export class Talker {
  readonly line: Line;
  readonly account: SignedIn;
  session = "";
  turn = 0;
  #pieces = 0;

  constructor(line: Line, account: SignedIn) {
    this.line = line;
    this.account = account;
  }

  /** With version 2 of the action list, the app can also do something. */
  static async on(server: TestServer, email: string, catalogue?: number): Promise<Talker> {
    const account = await signedIn(server, email, pc());
    return new Talker(await connect(server, account, undefined, catalogue), account);
  }

  start(trigger: SessionStartTrigger = "hotkey", about?: string): void {
    this.session = randomUUID();
    this.turn = 0;
    this.#pieces = 0;
    this.line.send({ type: "session.start", session_id: this.session, trigger, codec: "pcm16", push_to_talk: false, ...(about ? { about } : {}) });
  }

  async ready(trigger?: SessionStartTrigger): Promise<this> {
    this.start(trigger);
    await this.until("session.ready");
    return this;
  }

  /** Sends sound, without its end. */
  speak(ms: number, quiet = false): void {
    for (let i = 0; i < ms / PIECE_MS; i += 1) {
      const frame: SoundFrame = { session_id: this.session, turn: this.turn, number: this.#pieces++, codec: "pcm16", ...(quiet ? { quiet } : {}), sound: new Uint8Array(PIECE_MS * 32) };
      this.line.socket.send(packSound(frame));
    }
  }

  /** The user says something, and is silent for 600 ms. */
  say(ms = 1_000): void {
    this.turn += 1;
    this.speak(ms);
    this.speak(600, true);
    this.end();
  }

  end(silenceMs = 600): void { this.line.send({ type: "speech.end", session_id: this.session, turn: this.turn, silence_ms: silenceMs }); }

  interrupt(heardMs: number, turn = this.turn): void { this.line.send({ type: "interrupt", session_id: this.session, turn, heard_ms: heardMs }); }

  leave(): void { this.line.send({ type: "session.end", session_id: this.session }); }

  type(text: string): void { this.line.send({ type: "text.input", text }); }

  /** Waits for a message of this session that fits, and returns it. */
  async until<T extends ServerToApp["type"]>(type: T, fits: (message: Extract<ServerToApp, { type: T }>) => boolean = () => true): Promise<Extract<ServerToApp, { type: T }>> {
    const mine = (message: ServerToApp): boolean => !("session_id" in message) || message.session_id === undefined || message.session_id === this.session;
    for (let tries = 0; tries < 300; tries += 1) {
      const found = this.line.received.findLast((message) => message.type === type && mine(message) && fits(message as Extract<ServerToApp, { type: T }>));
      if (found) return found as Extract<ServerToApp, { type: T }>;
      await wait(10);
    }
    return assert.fail(`No "${type}" came that fits, only: ${this.kinds().join(", ") || "nothing"}`);
  }

  /** The reply of a turn is complete. */
  async replied(turn = this.turn): Promise<void> { await this.until("state", (m) => m.turn === turn && (m.state === "listening" || m.state === "idle")); }

  /** What has come, in short. */
  kinds(): string[] {
    return this.line.received.map((m) => (m.type === "state" ? `${m.state}${m.turn === undefined ? "" : `(${m.turn})`}` : m.type === "caption" ? `${m.who}${m.final ? "!" : ""}: ${m.text}` : m.type === "notice" ? `notice ${m.kind}` : m.type === "error" ? `error ${m.code}` : m.type));
  }

  /** Milliseconds of sound that have come for a turn. */
  heardMs(turn = this.turn): number { return this.line.sounds.filter((s) => s.session_id === this.session && s.turn === turn).reduce((sum, { sound }) => sum + sound.length / 48, 0); }

  close(): void { this.line.socket.close(); }
}
