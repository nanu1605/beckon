/** The command line's connection to a running relay: the same addresses the page uses (contract.ts). */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { decodeWav } from "../audio/pcm.ts";
import type { Clip, SocketLike } from "../client/driver.ts";
import type { Env } from "../config.ts";
import type { RecordingInfo, RunFile, RunInfo } from "../contract.ts";

/** What a command gets from the terminal it runs in. */
export interface Io {
  env: Env;
  /** One line for the person who started the command. */
  say: (line: string) => void;
  /** Ends when that person presses Ctrl+C. The command finishes the turn, saves and stops. */
  signal: AbortSignal;
}

/** Something the person can put right. The message says what went wrong and what to do next. */
export class Problem extends Error {}

/** The relay's own folder, so that both agree when they run on one machine. */
export const dataDir = (env: Env): string => env.LAB_DATA || fileURLToPath(new URL("../../data", import.meta.url));

export class Lab {
  readonly #io: Io;
  readonly #address: string;
  #cookie = "";

  private constructor(io: Io, address: string) {
    this.#io = io;
    this.#address = address;
  }

  /** `relay` is an address such as http://localhost:8787. Without it, the relay on this machine is used. */
  static async login(io: Io, relay?: string): Promise<Lab> {
    const address = (relay ?? `http://localhost:${io.env.LAB_PORT || 8787}`).replace(/\/+$/, "");
    if (!URL.canParse(address) || !/^https?:/.test(address)) throw new Problem("--relay needs an address such as http://localhost:8787.");
    const password = io.env.LAB_PASSWORD;
    if (!password) {
      throw new Problem("LAB_PASSWORD is not set. Set it to the password of the test page, in the environment and not as an option, then run this again.");
    }
    const lab = new Lab(io, address);
    const reply = await lab.#ask("POST", "login", { password });
    lab.#cookie = reply.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
    return lab;
  }

  async get<T>(path: string): Promise<T> {
    return (await (await this.#ask("GET", path)).json()) as T;
  }

  /** Every saved result that fits, with all its turns. */
  async runs(wanted: (run: RunInfo) => boolean): Promise<RunFile[]> {
    const runs: RunFile[] = [];
    for (const { id } of (await this.get<RunInfo[]>("runs")).filter(wanted)) runs.push(await this.get<RunFile>(`runs/${encodeURIComponent(id)}`));
    return runs;
  }

  async clip({ set, id, label }: RecordingInfo): Promise<Clip> {
    if (!label) throw new Problem(`The recording ${id} is not finished: nothing says where its speech is. Play it once on the test page, or record it again.`);
    const wav = new Uint8Array(await (await this.#ask("GET", `recordings/${set}/${encodeURIComponent(id)}.wav`)).arrayBuffer());
    return { samples: decodeWav(wav).samples, speech_start_ms: label.speech_start_ms, speech_end_ms: label.speech_end_ms };
  }

  /** The relay replaces a result with the same id, so this can be called again as a run grows. */
  async saveRun(run: RunFile): Promise<void> {
    await this.#ask("POST", "runs", run);
  }

  /** The last save of a run. Measurements cost money, so they are kept even when the relay is gone. */
  async keepRun(run: RunFile): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.saveRun(run);
        this.#io.say(`Saved as ${run.id}.`);
        return;
      } catch (error) {
        if (attempt < 3) {
          await sleep(500);
          continue;
        }
        const folder = join(dataDir(this.#io.env), "runs");
        const path = join(folder, `${run.id}.json`);
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(path, JSON.stringify(run), { mode: 0o600 });
        this.#io.say(`The lab server did not take the results. ${(error as Error).message} They are kept in ${path}. If that is its own data folder, it finds them by itself.`);
        return;
      }
    }
  }

  openSocket(): SocketLike {
    const socket = new WebSocket(`${this.#address.replace(/^http/, "ws")}/lab`, { headers: { cookie: this.#cookie } });
    return socket as unknown as SocketLike;
  }

  async #ask(method: string, path: string, body?: unknown): Promise<Response> {
    let reply: Response;
    try {
      reply = await fetch(`${this.#address}/api/${path}`, {
        method,
        headers: { cookie: this.#cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new Problem(`Nothing answers at ${this.#address}. Check that the lab is running, or give its address with --relay.`);
    }
    if (reply.ok) return reply;
    // The relay explains itself in plain words.
    const said = (await reply.json().catch(() => null)) as { error?: unknown } | null;
    const why = typeof said?.error === "string" ? said.error : `The lab server answered with ${reply.status}.`;
    throw new Problem(path === "login" && reply.status === 401 ? `${why} It is read from LAB_PASSWORD.` : why);
  }
}
