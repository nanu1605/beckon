import { setImmediate as breathe } from "node:timers/promises";
import { romanise } from "../lib/romanise.ts";
import { cut } from "./results.ts";

/**
 * What a page shows of the user's own texts, and what comes back from it (7.3, 13.4). The model writes Hindi in its own letters, because the
 * voices need that, and most users read it in Roman ones. So an edit that leaves a text as it was shown must not change what is kept.
 */

export interface Reader {
  timeZone: string;
  /** The user reads Hindi in Roman letters. */
  roman: boolean;
}

/**
 * A page asks for the same texts again and again, and to write Hindi in Roman letters is work. So what was read lately is kept for a moment:
 * a few megabytes at most, and nothing for long, because the user can have deleted it since.
 */
const KEEP_MS = 10 * 60_000;
const MOST_LETTERS = 1_000_000;
/** What was asked for last stands at the end. */
const read = new Map<string, { roman: string; at: number }>();
let letters = 0;
let sweep: NodeJS.Timeout | undefined;
const forget = (): void => {
  for (const [text, { at }] of read) {
    if (letters <= MOST_LETTERS && performance.now() - at < KEEP_MS) break;
    read.delete(text);
    letters -= text.length;
  }
  if (read.size > 0 && !sweep) sweep = setTimeout(() => { sweep = undefined; forget(); }, KEEP_MS).unref();
};
export const inRoman = (text: string): string => {
  const known = read.get(text);
  const roman = known?.roman ?? romanise(text);
  if (roman === text) return text; // no Hindi stands in it
  if (known) read.delete(text);
  else letters += text.length;
  read.set(text, { roman, at: performance.now() });
  forget();
  return roman;
};

/** So long a piece of work may keep everybody else waiting. */
const AT_ONCE_MS = 5;
/** One after the other, and others get their turn in between: nobody's voice may stand still for the long list of somebody else. */
export const inTurns = async <T, R>(all: T[], work: (one: T) => R): Promise<R[]> => {
  const done: R[] = [];
  let since = performance.now();
  for (const one of all) {
    done.push(work(one));
    if (performance.now() - since < AT_ONCE_MS) continue;
    await breathe();
    since = performance.now();
  }
  return done;
};

/** As it stands on the page. It may need more room in Roman letters, and the app has to be able to send back what it has shown. */
export const asRead = (text: string, most: number, { roman }: Reader): string => (roman ? cut(inRoman(text), most) : text);

/** One line of what the user has typed on a page. The database takes no zero byte. */
export const typed = (text: string, most: number): string => cut(text.replace(/\p{Cc}+/gu, " "), most);

/** What the user wants to stand there now: the text as it was, if they have left it as they read it. */
export const asWritten = (sent: string, was: string, most: number, reader: Reader): string => {
  const text = typed(sent, most);
  return text === asRead(was, most, reader) ? was : text;
};
