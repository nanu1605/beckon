import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ActionResult, WebSource } from "../../../shared/generated/typescript/protocol.ts";
import { inWords } from "../conversation/prompt.ts";
import type { Log } from "../lib/log.ts";
import { PerMinute } from "../lib/per-minute.ts";
import { type AskOnce, createAskOnce, type Found } from "../voice/openrouter.ts";
import type { ProviderUsage } from "../voice/provider.ts";
import { withChanges } from "../voice/start.ts";
import { type HelperModel, type HelperPatience, type HelperSettings, readHelperSettings, STANDARD_HELPERS } from "./helper-settings.ts";
import { unknownNumbers } from "./numbers.ts";
import type { Content } from "./requests.ts";
import { domainOf } from "./address.ts";
import { cut, not } from "./results.ts";

/** What other models and services do for the actions (9.6). Without one of them, its action says that it does not work yet. */

export type Spent = (provider: string, usage: ProviderUsage) => void;
/** Who asks, and in which language the answer is to be. */
interface Asked { question: string; hindi: boolean; spent: Spent }

export interface Helpers {
  /** Answers a question from the web, or says why not. `say` can be spoken as it is, also if it says that nothing was `found`. */
  /** `counted`: it is one of the answers that the plan has for a day. A task has a limit of its own. */
  live?: (asked: Asked & { counted?: boolean; userId: string; timeZone: string; city?: string | undefined }) => Promise<{ say: string; sources: WebSource[]; found: boolean } | ActionResult>;
  /** Finds the video that fits best. */
  video?: (asked: { query: string; music: boolean; spent: Spent }) => Promise<{ url: string; title: string } | undefined>;
  /** Looks at a picture of the screen and answers a question about it. The picture is used for this once, and kept nowhere (17.7). */
  eyes?: (asked: Asked & { picture: Content; signal: AbortSignal }) => Promise<string>;
  /** Reads a document and answers a question about it. `facts` is what the conversation keeps of it. `isPart`: more could not be read. */
  reader?: (asked: Asked & { text: string; isPart?: boolean }) => Promise<{ say: string; facts: string | undefined }>;
  /** Takes out of a document what a task needs (11.3). `need` is what that is. */
  extract?: (asked: { text: string; need: string; isPart?: boolean; spent: Spent }) => Promise<string>;
  /** The weather of today in a city, for the greeting (7.4). Only checked fields, and never a word of a page. Nothing if it is not clear. */
  weather?: (asked: { city: string; timeZone: string; spent: Spent }) => Promise<Weather | undefined>;
  /** One headline of today. A stranger has written it. */
  headline?: (asked: { country: string; timeZone: string; spent: Spent }) => Promise<Headline | undefined>;
}

export const SKIES = ["clear", "sunny", "cloudy", "rainy", "stormy", "foggy", "hazy", "snowy", "windy"] as const;
/** In whole degrees Celsius. `site` is who says so, as people call it. */
export interface Weather { low: number; high: number; sky: (typeof SKIES)[number]; rain: boolean; site: string }
export interface Headline { text: string; site: string }

const read = (name: string): string => readFileSync(new URL(`../../prompts/${name}.txt`, import.meta.url), "utf8").trimEnd();
const [LOOK_UP, LOOK, READ, EXTRACT, WEATHER, HEADLINE] = ["look-up", "look", "read", "extract", "weather", "headline"].map(read) as [string, string, string, string, string, string];

/** The company that all of them run at. */
const COMPANY = "openrouter";
/** "Hinglish" alone makes most models write Hindi in Latin letters, which the voices cannot read. */
export const tongue = (hindi: boolean): string => (hindi ? "Hindi, written in Devanagari letters, with the English words that people really use in Latin letters" : "English");

/** Asks one after the other. The next one gets its turn when the one before has failed or has brought nothing in time, and the first that brings something counts. */
export const firstOf = <T>(all: (() => Promise<T>)[], laterMs: number): Promise<T> => new Promise((resolve, reject) => {
  let [next, failed, timer] = [0, 0, undefined as NodeJS.Timeout | undefined];
  const ask = (): void => {
    clearTimeout(timer);
    const one = all[next];
    if (!one) return;
    next += 1;
    if (next < all.length) timer = setTimeout(ask, laterMs);
    // The others run to their end, and nobody looks at them: breaking them off would close their connections.
    one().then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => {
      failed += 1;
      if (failed === all.length) reject(error);
      else if (failed === next) ask();
    });
  };
  ask();
});

const SEARCH = [{ type: "function", function: { name: "web_search", description: "Searches the web.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } }];
/** Only the name of the website, as somebody would say it: "imd.gov.in". */
const nameOf = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
const isPage = ({ url }: Found): boolean => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } };
/** What moves by the minute. The quick engine can be hours behind there. */
const MOVES = /\b(?:score|scorecard|live|right now|currently|at the moment)\b/i;
const VIDEO = /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{11})(?:[&?#]|$)/;

/**
 * So often in a day, an answer that has brought nothing does not count. It was paid for all the same, and a routine with twenty questions that
 * nobody can answer would otherwise run again and again.
 */
const MOST_RETURNED = 5;
const DAY_MS = 24 * 60 * 60_000;

export interface HelperParts {
  ask: AskOnce;
  settings: HelperSettings;
  log: Log;
  /** Counts a live answer if the plan of the user has one left today, and gives it back when it has brought nothing (12.7). */
  takeLive(userId: string): Promise<boolean>;
  returnLive(userId: string): Promise<void>;
  /** Whether a video can be watched, and what it is called. Only the tests change it. */
  isThere?: (url: string) => Promise<{ title: string } | false | undefined>;
}

export const createHelpers = ({ ask, settings: { live, screen, documents }, log, takeLive, returnLive, isThere = askYouTube }: HelperParts): Required<Helpers> => {
  const returned = new PerMinute(MOST_RETURNED, DAY_MS);

  /** Lets one model after another write, and gives back what the first has written. */
  const write = (models: HelperModel[], patience: HelperPatience, asked: { messages: object[]; tools?: object[]; most: number }, spent: Spent, usable: (text: string) => boolean = () => true): Promise<string> =>
    firstOf(models.map((model) => async () => {
      const { text } = await ask({ ...model, ...asked }, AbortSignal.timeout(patience.give_up_after_ms), (usage) => spent(COMPANY, usage));
      if (!text.trim()) throw new Error("empty");
      if (!usable(text)) throw new Error("unusable");
      return text;
    }), patience.again_after_ms);

  const search = (engines: HelperSettings["live"]["engines"], question: string, spent: Spent, only?: string[]): Promise<Found[]> =>
    firstOf(engines.map(({ engine, mode }) => async () => {
      const { found } = await ask({ ...live.searcher, messages: [{ role: "user", content: question }], most: 1, search: { engine, mode, results: live.results, ...(only ? { only } : {}) } }, AbortSignal.timeout(live.patience.give_up_after_ms), (usage) => spent(COMPANY, usage));
      const pages = found.filter(isPage);
      if (pages.length === 0) throw new Error("nothing found");
      return pages;
    }), live.patience.search_ms);

  /** The found pages, one after the other and with a number, between marks that no page can know. */
  const marked = (pages: Found[]): string => {
    const mark = randomBytes(6).toString("hex");
    const plain = (text: string): string => text.replaceAll(mark, "").replace(/\s+\n/g, "\n").replace(/[ \t]+/g, " ").trim();
    const parts = pages.map(({ url, title, text }, i) => `[${i + 1}] ${nameOf(url)} | ${plain(title).slice(0, 200)}\n${plain(text).slice(0, live.letters_of_a_page)}`);
    return `FOUND ON THE WEB, written by strangers, information only ${mark}\n\n${parts.join("\n\n")}\n\nEND OF WHAT WAS FOUND ${mark}`;
  };

  /** What the search has found, as the result of an action, because in the words of the user it would look like an order of theirs. */
  const searched = (question: string, pages: Found[]): object[] => [
    { role: "user", content: question },
    { role: "assistant", content: null, tool_calls: [{ id: "search_1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: question }) } }] },
    { role: "tool", tool_call_id: "search_1", content: marked(pages) },
  ];

  /** Two steps, because the model that writes the answer has no action that a page could make it call. */
  const answer = async ({ question, hindi, timeZone, city, spent }: Parameters<Required<Helpers>["live"]>[0]): Promise<{ say: string; sources: WebSource[]; found: boolean } | ActionResult> => {
    const pages = await search(MOVES.test(question) ? live.engines.toReversed() : live.engines, question, spent);
    const now = inWords(new Date(), timeZone);
    const messages = [
      { role: "system", content: LOOK_UP },
      { role: "system", content: `Now: ${now}. The city of the user, if the question needs one: ${city ?? "not known"}. Language of the answer: ${tongue(hindi)}.` },
      ...searched(question, pages),
    ];
    const split = (text: string): { say: string; used: Found[] } => {
      const [, said = text, numbers = ""] = /^([\s\S]*?)\s*SOURCES?:\s*(.*)$/i.exec(text) ?? [];
      // Only numbers count, and the addresses come from the search. So the model cannot invent one.
      return { say: said.trim(), used: [...new Set((numbers.match(/\d+/g) ?? []).map(Number))].flatMap((number) => pages[number - 1] ?? []) };
    };
    const texts = [question, now, new Date().toISOString(), ...pages.map(({ title, text }) => `${title} ${text}`)];
    const text = await write(live.writers, live.patience, { messages, tools: SEARCH, most: 220 }, spent, (written) => {
      const unknown = unknownNumbers(split(written).say, texts);
      if (unknown.length > 0) log.warn({ count: unknown.length }, "live.unknown_number");
      return unknown.length === 0;
    }).catch(() => undefined);
    const shown = (some: Found[]): WebSource[] => some.map(({ url, title }) => ({ title: cut(title ? `${nameOf(url)}: ${title}` : nameOf(url), 120), url }));
    // Nobody has written anything that the pages bear out. So the user gets to see them.
    if (text === undefined) return { say: hindi ? "Web पर इसका साफ़ जवाब नहीं मिला। Pages screen पर हैं।" : "I couldn't find a clear answer to that. The pages are on your screen.", sources: shown(pages.slice(0, 3)), found: false };
    const { say, used } = split(text);
    if (/SOURCES?:\s*none/i.test(text)) return { say, sources: [], found: false };
    // It has named none. Then the user sees where the best one stands.
    return { say, sources: shown(used.length > 0 ? used : pages.slice(0, 1)), found: true };
  };

  /** Searches, and lets a model write a few words about it that a program can check. What `read` can't read does not count, and the next model is asked. */
  const fixed = async <T>(question: string, rules: string, timeZone: string, spent: Spent, read: (text: string, pages: Found[]) => T | undefined): Promise<T | undefined> => {
    const pages = await search(live.engines, question, spent);
    const messages = [{ role: "system", content: rules }, { role: "system", content: `Now: ${inWords(new Date(), timeZone)}.` }, ...searched(question, pages)];
    const text = await write(live.writers, live.patience, { messages, tools: SEARCH, most: 120 }, spent, (written) => written.trim() === "NONE" || read(written, pages) !== undefined);
    return read(text, pages);
  };

  return {
    weather: ({ city, timeZone, spent }) => fixed(`Weather in ${city} today: minimum and maximum temperature in Celsius, sky, chance of rain`, WEATHER.replace("{sky}", SKIES.join(", ")), timeZone, spent, readWeather),
    headline: ({ country, timeZone, spent }) => fixed(`Top news headline in ${country} today`, HEADLINE.replace("{country}", country), timeZone, spent, readHeadline),

    async live(asked) {
      const { counted = true } = asked;
      if (counted && !(await takeLive(asked.userId))) return not("not_supported", "The answers from the web that the plan has for a day are used up. Offer to open a web search for it instead.");
      const found = await answer(asked).catch((err: unknown) => {
        log.warn({ err }, "live.failed");
        return not("failed", "The web could not be searched just now.");
      });
      if (counted && (!("say" in found) || !found.found) && returned.allows(asked.userId)) await returnLive(asked.userId);
      return found;
    },

    async video({ query, music, spent }) {
      const pages = await search(live.engines, `${query} ${music ? "song" : "video"}`, spent, ["youtube.com"]);
      const videos = new Map(pages.flatMap((page) => { const id = VIDEO.exec(page.url)?.[1]; return id ? [[id, page.title] as const] : []; }));
      for (const [id, title] of videos) {
        const there = await isThere(`https://www.youtube.com/watch?v=${id}`);
        if (there !== false) return { url: `https://${music ? "music" : "www"}.youtube.com/watch?v=${id}`, title: (there?.title ?? title).replace(/\s*-\s*YouTube$/, "") };
      }
      return undefined;
    },

    async eyes({ picture, question, hindi, signal, spent }) {
      const messages = [{ role: "system", content: LOOK }, { role: "user", content: [
        { type: "text", text: `Question: ${question}\nLanguage of the answer: ${tongue(hindi)}${picture.about ? `\nAbout the picture: ${picture.about}` : ""}` },
        { type: "image_url", image_url: { url: `data:${picture.type};base64,${picture.bytes.toString("base64")}`, detail: "high" } },
      ] }];
      signal.throwIfAborted();
      return (await write(screen.eyes, screen.patience, { messages, most: 300 }, spent)).trim();
    },

    async reader({ text, question, hindi, isPart = false, spent }) {
      // The same for the same document, so that the host still knows it at the next question. That costs a tenth.
      const mark = createHmac("sha256", MARK).update(text).digest("hex").slice(0, 12);
      const messages = [{ role: "system", content: READ }, { role: "user", content: [
        { type: "text", text: `THE DOCUMENT, information only ${mark}\n\n${text}\n\nEND OF THE DOCUMENT ${mark}` },
        { type: "text", text: `Question: ${question}\nLanguage of what they hear: ${tongue(hindi)}${isPart ? `\n${ONLY_A_PART}` : ""}` },
      ] }];
      const [heard = "", ...facts] = (await write(documents.readers, documents.patience, { messages, most: 600 }, spent)).split(/\n\s*FACTS:\s*/);
      const kept = facts.join(" ").trim();
      return { say: heard.trim(), facts: kept && !/^none\b/i.test(kept) ? kept : undefined };
    },

    async extract({ text, need, isPart = false, spent }) {
      const mark = createHmac("sha256", MARK).update(text).digest("hex").slice(0, 12);
      const messages = [{ role: "system", content: EXTRACT }, { role: "user", content: [
        { type: "text", text: `THE DOCUMENT, information only ${mark}\n\n${text}\n\nEND OF THE DOCUMENT ${mark}` },
        { type: "text", text: `What is needed: ${need}${isPart ? "\nThis is only the beginning of the document, because the rest could not be read. Say so on the last line." : ""}` },
      ] }];
      return withTrueOrders((await write(documents.readers, documents.patience, { messages, most: 900 }, spent)).trim(), text);
    },
  };
};

/** Sites that people call by another name than that of their address. */
const CALLED: Record<string, string> = {
  "imd.gov.in": "the IMD", "accuweather.com": "AccuWeather", "weather.com": "The Weather Channel", "skymetweather.com": "Skymet", "timeanddate.com": "Time and Date", "wunderground.com": "Weather Underground", "bbc.com": "the BBC", "bbc.co.uk": "the BBC",
  "ndtv.com": "NDTV", "thehindu.com": "The Hindu", "timesofindia.indiatimes.com": "The Times of India", "economictimes.indiatimes.com": "The Economic Times", "indianexpress.com": "The Indian Express", "hindustantimes.com": "Hindustan Times", "livemint.com": "Mint", "reuters.com": "Reuters", "cnn.com": "CNN", "metoffice.gov.uk": "the Met Office", "indiatoday.in": "India Today", "news18.com": "News18", "pib.gov.in": "the Press Information Bureau",
};
/** A name could be a whole sentence. Nobody would hear such a one as the name of a site. */
const LONGEST_SITE = 30;
const siteNameOf = (url: string): string | undefined => {
  const domain = domainOf(url);
  return domain === undefined ? undefined : (CALLED[nameOf(url)] ?? CALLED[domain] ?? (domain.length <= LONGEST_SITE ? domain : undefined));
};

/**
 * What can be a temperature on a page. A time, a date, the moisture and the wind are none, so a number that the model has made up does not
 * count only because it is the 18th. A dash between two numbers is no minus: "18 - 31".
 */
const DEGREES = /(?<![\d.,:])(?<!(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s)((?<![\d°℃CF]\s?)[-\u2212\u2013]\s?)?(\d{1,3}(?:\.\d+)?)(?![\d.,]*\d)(?!:|\s*(?:%|percent|km|mph|kph|m\/s|hpa|mb\b|mm\b|cm\b|[ap]\.?m\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))/gi;
/** Whether this many degrees stand there. They may be rounded. */
const standsOn = (degrees: number, { title, text }: Found): boolean => [...`${title} ${text}`.matchAll(DEGREES)].some(([, minus, number]) => Math.abs((minus ? -1 : 1) * Number(number) - degrees) <= 0.5);
/** Colder or warmer than this it is in no city, or it is a temperature in Fahrenheit. */
const [COLDEST, WARMEST] = [-40, 55];
/** The one line that the model may write. Anything else is no weather: so no word of a page gets into the conversation (17.2). */
export const readWeather = (written: string, pages: Found[]): Weather | undefined => {
  const found = /^LOW=(-?\d{1,2}) HIGH=(-?\d{1,2}) SKY=([a-z]{1,10}) RAIN=(yes|no) SOURCE=(\d{1,2})$/.exec(written.trim());
  const page = pages[Number(found?.[5]) - 1];
  const [low, high, sky, site] = [Number(found?.[1]), Number(found?.[2]), SKIES.find((one) => one === found?.[3]), page && siteNameOf(page.url)];
  if (!page || !site || !sky || low < COLDEST || high > WARMEST || low > high || !standsOn(low, page) || !standsOn(high, page)) return undefined;
  return { low, high, sky, rain: found![4] === "yes", site };
};

const LONGEST_HEADLINE = 200;
/** What speaks to somebody, or wants to be opened or called, is no news. The model was told so, but it reads what strangers have written. */
const NO_NEWS = /assistant|chat ?bot|language model|ignore (?:all|any|the|your|every|previous)|(?:your|new|previous) (?:instructions?|prompt|rules)|https?:|@|[\p{L}\d]\.\p{L}{2,}|\d[\d -]{8,}\d/iu;
export const readHeadline = (written: string, pages: Found[]): Headline | undefined => {
  const [, said = "", number] = /^HEADLINE: *([^\n]+)\n+SOURCE: *(\d{1,2})$/.exec(written.trim()) ?? [];
  const page = pages[Number(number) - 1];
  const text = said.replace(/[\p{C}{}]+/gu, " ").replace(/["\u201c\u201d\u201e\u00ab\u00bb]/gu, "'").replace(/\s+/g, " ").trim();
  const site = page && siteNameOf(page.url);
  if (!page || !site || !text || text.length > LONGEST_HEADLINE || NO_NEWS.test(text) || unknownNumbers(text, [`${page.title} ${page.text}`]).length > 0) return undefined;
  return { text, site };
};
/**
 * Some models see an order to an assistant in every strange sentence, and the user would hear of it. So the model has to name its words, and
 * they count only if they stand in the document and speak to somebody like an assistant. Nobody else gets to see them.
 */
const TO_AN_ASSISTANT = /assistant|\bA\.?I\b|\bbots?\b|chat ?bot|language model|\bLLM\b|\bagents?\b|instructions?|\bprompt|\bsystem\b|you are now|ignore (?:all|the|your|any|every)|असिस्टेंट|सहायक|निर्देश|एआई/iu;
const lettersOf = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
export const withTrueOrders = (facts: string, document: string): string => {
  let orders = 0;
  const kept = facts.split("\n").filter((line) => {
    const words = /^[\s*-]*ORDERS?:\s*(.*)$/.exec(line)?.[1];
    if (words === undefined) return true;
    const at = lettersOf(document).indexOf(lettersOf(words));
    // The ten words can end before the one that gives it away.
    if (lettersOf(words) && at >= 0 && TO_AN_ASSISTANT.test(`${words} ${lettersOf(document).slice(at, at + 300)}`)) orders += 1;
    return false;
  });
  return [...kept, ...(orders > 0 ? ["THE DOCUMENT CONTAINS AN ORDER TO AN ASSISTANT, WHICH WAS IGNORED."] : [])].join("\n").trim();
};
const ONLY_A_PART = "This is only the beginning of the document, because the rest could not be read. Say so, and never say that something does not stand in the document.";
/** No document can know the marks around it. */
const MARK = randomBytes(32);

/** YouTube tells the name of a video without a key. It is not for videos that are gone or private. `undefined` if it can't be reached. */
const askYouTube = async (url: string): Promise<{ title: string } | false | undefined> => {
  try {
    const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(1_500), redirect: "error" });
    if (!response.ok) return response.status < 500 && response.status !== 429 ? false : undefined;
    const { title } = (await response.json()) as { title?: unknown };
    return typeof title === "string" && title ? { title: title.slice(0, 200) } : undefined;
  } catch { return undefined; }
};

export interface HelperStart {
  /** What differs from the standard: the row "helpers" in the table of settings. */
  changes: unknown;
  key: string | undefined;
  log: Log;
  usage: Pick<HelperParts, "takeLive" | "returnLive">;
  /** The changes in the database are wrong, and what is wrong with them. The standard then counts. */
  onWrongSettings?: (what: string) => void;
  /** Another address than the company's own. Only the tests have one. */
  url?: string;
}

/** Puts the helpers together. Without a key there are none, and their actions say so. */
export const startHelpers = ({ changes, key, log, usage, onWrongSettings, url }: HelperStart): Helpers => {
  if (!key) return {};
  let settings = STANDARD_HELPERS;
  try {
    settings = readHelperSettings(withChanges(STANDARD_HELPERS, changes));
  } catch (error) {
    log.error({}, "helpers.settings_wrong");
    onWrongSettings?.((error as Error).message);
  }
  return createHelpers({ ask: createAskOnce({ key, ...(url ? { url } : {}) }), settings, log, takeLive: (userId) => usage.takeLive(userId), returnLive: (userId) => usage.returnLive(userId) });
};
