import { addressed, type FirstWords, inHindiLetters, isTitle, type Phrase } from "./first-words.ts";
import type { ProviderUsage } from "./provider.ts";
import type { Services } from "./services.ts";
import { joined, withoutLead, withoutTail } from "./sound.ts";
import { speakable } from "./speakable.ts";

/** Phrases that are made at the same time. The first turn may need the connections too. */
const AT_ONCE = 2;
const LIMIT_MS = 15_000;

/** The first words in the voice of one conversation. */
export interface Ready {
  /** One that fits. The phrases take turns. Nothing if it has not been made yet, and then the answer simply begins later. */
  pick(kind: Phrase, hindi: boolean): { text: string; sound: Uint8Array } | undefined;
  /** An earlier reply without them. The model must not learn to write them itself. */
  without(reply: string): string;
}

/** Words that are spoken beforehand, once for all conversations with a voice. */
export class ReadyWords {
  readonly #services: Services;
  readonly #phrases: FirstWords;
  readonly #spent: (usage: ProviderUsage) => void;
  /** By voice, language and text. */
  readonly #made = new Map<string, Promise<Uint8Array | undefined>>();

  constructor(services: Services, phrases: FirstWords, spent: (usage: ProviderUsage) => void) {
    this.#services = services;
    this.#phrases = phrases;
    this.#spent = spent;
  }

  /** What is not there yet is made in the background. */
  of(voice: string, address: string): Ready {
    // A first name would need phrases of its own for every user.
    const title = isTitle(address) ? address : "";
    const mine = (hindi: boolean): Record<Phrase, string[]> => {
      const all = this.#phrases[hindi ? "hindi" : "english"];
      return Object.fromEntries(Object.entries(all).map(([kind, list]) => [kind, list.map((phrase) => addressed(phrase, hindi ? inHindiLetters(title) : title))])) as Record<Phrase, string[]>;
    };
    const [english, hindi] = [mine(false), mine(true)];
    const sounds = new Map<string, Uint8Array>();
    // The first turn can come before all are there. So the languages take turns, and a second phrase for the same comes last.
    const lists = (Object.keys(english) as Phrase[]).flatMap((kind) => [english, hindi].map((phrases) => phrases[kind].map((text) => ({ text, hindi: phrases === hindi }))));
    const jobs = Array.from({ length: Math.max(...lists.map(({ length }) => length)) }, (_, i) => lists.flatMap((list) => list[i] ?? [])).flat();
    const work = async (): Promise<void> => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const key = JSON.stringify([voice, job.hindi, job.text]);
        const made = this.#made.get(key) ?? this.#speak(voice, job.text, job.hindi).catch(() => (job.hindi ? undefined : this.#speak(voice, job.text, false, true))).catch(() => undefined);
        this.#made.set(key, made);
        const sound = await made;
        if (sound) sounds.set(job.text, sound);
        // The next conversation tries again.
        else if (this.#made.get(key) === made) this.#made.delete(key);
      }
    };
    for (let i = 0; i < AT_ONCE; i += 1) void work();

    const used = new Map<string, number>();
    return {
      pick(kind, inHindi) {
        const there = (inHindi ? hindi : english)[kind].filter((text) => sounds.has(text));
        const key = `${kind} ${inHindi}`;
        const count = used.get(key) ?? 0;
        used.set(key, count + 1);
        const text = there[count % there.length];
        return text === undefined ? undefined : { text, sound: sounds.get(text)! };
      },
      without: (reply) => this.#without(reply, title),
    };
  }

  /** The user can have changed the form of address. Without any, a phrase such as "Yes." could as well be the answer. */
  #without(reply: string, title: string): string {
    const known = [title, "sir", "ma'am", "boss"].flatMap((name) => [name, inHindiLetters(name)]).flatMap((title) => [this.#phrases.english, this.#phrases.hindi].flatMap(({ thanks: _, approval: __, ...phrases }) => Object.values(phrases).flat().map((phrase) => addressed(phrase, title))));
    let rest = reply;
    // "One moment, sir. I'm checking now." are two of them.
    for (let i = 0; i < 2; i += 1) rest = rest.slice(known.find((phrase) => rest.startsWith(phrase))?.length ?? 0).trimStart();
    return rest;
  }

  /** The first conversation can begin at once, so the quick host is asked. The other one would speak Hindi with another voice. */
  async #speak(voice: string, text: string, hindi: boolean, again = false): Promise<Uint8Array> {
    const job = this.#services.speak({ text: speakable(text, hindi), voice, hindi, soon: true }, { signal: AbortSignal.timeout(LIMIT_MS), again });
    try {
      const pieces: Uint8Array[] = [];
      for await (const piece of withoutLead(job)) pieces.push(piece);
      return withoutTail(joined(pieces));
    } finally {
      const usage = job.usage();
      if (usage) this.#spent(usage);
    }
  }
}
