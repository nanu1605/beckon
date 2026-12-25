/** Recordings kept in the browser itself, so that closing the window loses nothing. */
import type { RecordingInfo, RecordingLabel, RecordingSet } from "../src/contract.ts";
import type { RecordingStore } from "./recordings.ts";

/** Kept apart, so that listing them does not load all the sound. */
const SOUNDS = "sounds";
const LABELS = "labels";

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = (): void => resolve(request.result);
    request.onerror = (): void => reject(new Error(`The browser could not use its storage (${request.error?.name}).`));
  });

let opening: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (!opening) {
    const request = indexedDB.open("beckon-recorder", 1);
    request.onupgradeneeded = (): void => {
      request.result.createObjectStore(SOUNDS);
      request.result.createObjectStore(LABELS);
    };
    opening = done(request);
  }
  return opening;
}

export const browserStore: RecordingStore = {
  async list() {
    return done((await open()).transaction(LABELS).objectStore(LABELS).getAll() as IDBRequest<RecordingInfo[]>);
  },

  async read(set, id) {
    const wav = await done((await open()).transaction(SOUNDS).objectStore(SOUNDS).get(`${set}/${id}`) as IDBRequest<Uint8Array | undefined>);
    if (!wav) throw new Error("This sentence is not recorded yet.");
    return wav;
  },

  async save(set: RecordingSet, id: string, wav: Uint8Array, label: RecordingLabel) {
    // Asks the browser not to clear this when the disk gets full. It may say no.
    void navigator.storage.persist();
    const change = (await open()).transaction([SOUNDS, LABELS], "readwrite", { durability: "strict" });
    change.objectStore(SOUNDS).put(wav, `${set}/${id}`);
    change.objectStore(LABELS).put({ set, id, label } satisfies RecordingInfo, `${set}/${id}`);
    await new Promise<void>((resolve, reject) => {
      change.oncomplete = (): void => resolve();
      change.onabort = (): void =>
        reject(new Error(change.error?.name === "QuotaExceededError" ? "The disk is full. Free some space, then try again." : `The browser could not store it (${change.error?.name}).`));
    });
  },
};
