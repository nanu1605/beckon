/** Everything the page asks the lab server for. The addresses are listed at the end of contract.ts. */
import type { SocketLike } from "../src/client/driver.ts";
import type { Character, ClipInfo, Rating, RecordingSet, RunFile, RunInfo, SetupReply } from "../src/contract.ts";
import { blob } from "./dom.ts";
import type { RecordingStore } from "./recordings.ts";

let askPassword: () => Promise<void> = () => Promise.reject(new Error("Sign in first."));
/** How to ask for the password. The server forgets who signed in when it is restarted. */
export const onSignedOut = (ask: () => Promise<void>): void => void (askPassword = ask);

const GONE = "The lab server does not answer. Check your internet connection, then try again. When the lab has been started again, it has a new address (step 5 of the guide).";

async function call(method: string, path: string, body?: BodyInit, type?: string): Promise<Response> {
  for (;;) {
    let reply: Response;
    try {
      reply = await fetch(`/api/${path}`, { method, ...(body === undefined ? {} : { body }), ...(type ? { headers: { "content-type": type } } : {}) });
    } catch {
      throw new Error(GONE);
    }
    if (reply.ok) return reply;
    if (reply.status !== 401 || path === "login") throw new Error(await reason(reply));
    await askPassword();
  }
}

/** The server explains itself in plain words. */
async function reason(reply: Response): Promise<string> {
  const said = (await reply.json().catch(() => null)) as { error?: unknown } | null;
  if (typeof said?.error === "string") return said.error;
  // What lies between answers for itself when it finds nobody there.
  return reply.status >= 502 ? GONE : `The lab server refused this (${reply.status}). Reload the page and try again.`;
}

const get = async <T>(path: string): Promise<T> => (await call("GET", path)).json() as Promise<T>;
const send = (method: string, path: string, value: unknown): Promise<Response> => call(method, path, JSON.stringify(value), "application/json");
const sendWav = (method: string, path: string, wav: Uint8Array): Promise<Response> => call(method, path, blob(wav, "audio/wav"), "audio/wav");
const recording = (set: RecordingSet, id: string): string => `recordings/${set}/${encodeURIComponent(id)}`;

let lastSave: Promise<void> = Promise.resolve();

export const api = {
  login: async (password: string): Promise<void> => void (await send("POST", "login", { password })),
  logout: async (): Promise<void> => void (await call("POST", "logout")),
  setup: (): Promise<SetupReply> => get("setup"),

  runs: (): Promise<RunInfo[]> => get("runs"),
  run: (id: string): Promise<RunFile> => get(`runs/${encodeURIComponent(id)}`),
  /** A run with the same id replaces the old one. One after the other, so that an old copy never wins. */
  saveRun: (run: RunFile): Promise<void> => {
    const saved = lastSave.then(async () => void (await send("POST", "runs", run)));
    lastSave = saved.catch(() => {});
    return saved;
  },

  ratings: (): Promise<Rating[]> => get("ratings"),
  rate: async (rating: Rating): Promise<void> => void (await send("POST", "ratings", rating)),

  clips: (): Promise<ClipInfo[]> => get("clips"),
  saveClip: async (about: { candidate: string; voice: string; character: Character; said: string }, wav: Uint8Array): Promise<void> =>
    void (await sendWav("POST", `clips?${new URLSearchParams(about)}`, wav)),
};

/** Recordings that live on the lab server. */
export const serverStore: RecordingStore = {
  list: () => get("recordings"),
  read: async (set, id) => new Uint8Array(await (await call("GET", `${recording(set, id)}.wav`)).arrayBuffer()),
  async save(set, id, wav, label) {
    // The server forgets the old label when a new recording arrives, so the label goes second.
    await sendWav("PUT", `${recording(set, id)}.wav`, wav);
    await send("PUT", `${recording(set, id)}.json`, label);
  },
};

/** The cast is about shared memory, which a browser socket cannot send and nothing here uses. */
export const openSocket = (): SocketLike => new WebSocket(`${location.origin.replace(/^http/, "ws")}/lab`) as SocketLike;
