import type { Settings } from "../../../shared/generated/typescript/protocol.ts";
import type { Headline, Helpers, Spent, Weather } from "../actions/helpers.ts";
import { cut } from "../actions/results.ts";
import { localOf } from "../actions/when.ts";
import type { Log } from "../lib/log.ts";
import { PerMinute } from "../lib/per-minute.ts";
import { FROM_OUTSIDE } from "./announcements.ts";
import { oneLine } from "./prompt.ts";

/**
 * The weather and one headline for the first greeting of a day (7.4). Both are looked up once for everybody who wants the same, and kept for
 * a while. Nobody waits for them longer than a moment: what is not there by then is left out, and the next one finds it.
 */

const KEEP_MS = 2 * 60 * 60_000;
/** Whatever was wrong, it is not asked again at once. Otherwise a page that is down would be paid for with every greeting. */
const FAILED_MS = 10 * 60_000;
/** A city is what somebody has typed. So there can be many, and the oldest ones go. */
const MOST_KEPT = 500;
const LONGEST_CITY = 80;
/** So often in a day, something is looked up for one user. Usually it is once for each of the two, and only an app that somebody has changed wants more. */
const MOST_A_DAY = 4;
const DAY_MS = 24 * 60 * 60_000;

interface Entry<T> { until: number; value: T | undefined }

/** Keeps what was found under a name. Whoever wants the same while it is being looked up waits for the same answer. */
export class Kept<T> {
  readonly #known = new Map<string, Entry<T>>();
  readonly #coming = new Map<string, Promise<T | undefined>>();

  /** Whether it is known, or is being looked up already. */
  knows(name: string, now = performance.now()): boolean { return this.#coming.has(name) || now < (this.#known.get(name)?.until ?? -Infinity); }

  get(name: string, find: () => Promise<T | undefined>, onFailed: (error: unknown) => void, now: () => number = () => performance.now()): Promise<T | undefined> {
    const known = this.#known.get(name);
    if (known && now() < known.until) return Promise.resolve(known.value);
    const coming = this.#coming.get(name);
    if (coming) return coming;
    const work = (async () => {
      const value = await Promise.resolve().then(find).catch((error: unknown) => void onFailed(error));
      this.#coming.delete(name);
      this.#known.delete(name); // the newest one stands at the end
      this.#known.set(name, { until: now() + (value === undefined ? FAILED_MS : KEEP_MS), value });
      if (this.#known.size > MOST_KEPT) this.#known.delete(this.#known.keys().next().value!);
      return value;
    })();
    this.#coming.set(name, work);
    return work;
  }
}

export interface BriefingParts {
  helpers: Pick<Helpers, "weather" | "headline">;
  log: Log;
  /** Whoever is greeted when it is looked up pays for it. So nobody can spend more with it than they may spend in a day. */
  pay(userId: string, ...spent: Parameters<Spent>): void;
}

/** Nobody wants the headlines of another country. So far, the app is only for India, and somebody elsewhere gets those of the world. */
const countryOf = (timeZone: string): string => (timeZone === "Asia/Kolkata" ? "India" : "the world");

const SKY: Record<Weather["sky"], string> = { clear: "clear sky", sunny: "sunny", cloudy: "cloudy", rainy: "rain", stormy: "thunderstorms", foggy: "fog", hazy: "haze", snowy: "snow", windy: "windy" };
/** In words of the server. No word of a page stands in it but the name of the site, so the conversation is not marked (17.2). */
const weatherInWords = (city: string, { low, high, sky, rain, site }: Weather): string =>
  `The weather in ${city} today, according to ${site}: ${SKY[sky]}, ${low === high ? `${low} degrees` : `between ${low} and ${high} degrees`}${rain && sky !== "rainy" && sky !== "stormy" ? ", and rain is likely" : ""}.`;
const headlineInWords = ({ text, site }: Headline): string => `A headline of today, according to ${site}: "${text}" ${FROM_OUTSIDE}`;

export class Briefing {
  readonly #parts: BriefingParts;
  readonly #weather = new Kept<Weather>();
  readonly #headlines = new Kept<Headline>();
  readonly #looked = new PerMinute(MOST_A_DAY, DAY_MS);

  constructor(parts: BriefingParts) { this.#parts = parts; }

  /** What there is to say after `waitMs` at the latest. The rest is still looked up, for whoever comes next. */
  async for(userId: string, { city, time_zone: timeZone, greeting_weather, greeting_news }: Settings, waitMs: number): Promise<{ weather?: string; headline?: string }> {
    const { helpers, log, pay } = this.#parts;
    const spent: Spent = (...used) => pay(userId, ...used);
    const failed = (err: unknown): void => log.warn({ err }, "greeting.not_found");
    const place = cut(oneLine(city ?? ""), LONGEST_CITY);
    const country = countryOf(timeZone);
    // "Today" is the day by the clock of the user. What was found before midnight, or for somebody far away, is about another one.
    const today = localOf(new Date(), timeZone).slice(0, 10);
    const [cityToday, countryToday] = [`${today} ${place.toLowerCase()}`, `${today} ${country}`];
    /** What others have found is there for everybody. Whoever has had enough looked up starts nothing new, and that is no failure for the others. */
    const may = (kept: Kept<unknown>, name: string): boolean => kept.knows(name) || this.#looked.allows(userId);
    const weather = greeting_weather && place && helpers.weather && may(this.#weather, cityToday) ? this.#weather.get(cityToday, () => helpers.weather!({ city: place, timeZone, spent }), failed) : undefined;
    const headline = greeting_news && helpers.headline && may(this.#headlines, countryToday) ? this.#headlines.get(countryToday, () => helpers.headline!({ country, timeZone, spent }), failed) : undefined;
    const late = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => late.resolve(undefined), waitMs);
    const [found, news] = await Promise.all([Promise.race([weather, late.promise]), Promise.race([headline, late.promise])]);
    clearTimeout(timer);
    return { ...(found ? { weather: weatherInWords(place, found) } : {}), ...(news ? { headline: headlineInWords(news) } : {}) };
  }
}
