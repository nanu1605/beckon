/**
 * Times as the user means them: by the clock on their wall. The model writes them down as "2026-12-25T16:00", without a time
 * zone. How the clocks change in summer is known to Node, so nothing of it stands here.
 */

/** "2026-12-25T16:00", perhaps with seconds, which do not count. */
const LOCAL = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?$/;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const REPEATS = ["daily", "weekdays", "weekly", "monthly", "yearly"] as const;
export type Repeat = (typeof REPEATS)[number];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** A date and a time as numbers that can be calculated with, as if they were in UTC. Undefined if there is no such day or time. */
const read = (local: string): Date | undefined => {
  const found = LOCAL.exec(local.trim());
  if (!found) return undefined;
  const [year, month, day, hour, minute] = found.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day && hour < 24 && minute < 60 ? at : undefined;
};
const write = (at: Date): string => at.toISOString().slice(0, 16);

/** To make one of these takes a hundred times as long as to ask it. With 200 reminders that come every day, the whole server would stand still for a second. */
const clocks = new Map<string, Intl.DateTimeFormat>();
/** There are more names than zones, because small and capital letters are the same. */
const MOST_CLOCKS = 100;
const clockOf = (timeZone: string): Intl.DateTimeFormat => {
  const known = clocks.get(timeZone);
  if (known) return known;
  const made = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (clocks.size >= MOST_CLOCKS) clocks.delete(clocks.keys().next().value!);
  clocks.set(timeZone, made);
  return made;
};

/** What the clocks in this time zone show at a moment, as numbers that can be calculated with. */
const shown = (moment: Date, timeZone: string): Date => {
  const parts = clockOf(timeZone).formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((one) => one.type === type)!.value);
  return new Date(Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second")));
};

/** "2026-12-25T16:00", as the user's clock shows a moment. */
export const localOf = (moment: Date, timeZone: string): string => write(shown(moment, timeZone));

/** The moment at which the user's clock shows this. In spring, an hour is left out, and a time in it comes an hour later. */
const momentAt = (clock: Date, timeZone: string): Date => {
  const before = (at: number): number => clock.getTime() - (shown(new Date(at), timeZone).getTime() - at);
  const [one, other] = [before(clock.getTime()), before(before(clock.getTime()))];
  return new Date([other, one].find((at) => shown(new Date(at), timeZone).getTime() === clock.getTime()) ?? Math.max(one, other));
};

/** Undefined if this is no date with a time. */
export const momentOf = (local: string, timeZone: string): Date | undefined => {
  const clock = read(local);
  return clock && momentAt(clock, timeZone);
};

const isWorkday = (day: Date): boolean => day.getUTCDay() !== 0 && day.getUTCDay() !== 6;

/** So many months later. The 31st becomes the last day of a shorter month, and the 31st again in a longer one. */
const monthsLater = (from: Date, months: number): Date => {
  const [year, month] = [from.getUTCFullYear(), from.getUTCMonth() + months];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(from.getUTCDate(), last), from.getUTCHours(), from.getUTCMinutes()));
};

/** The next time after a moment, of something that came first at `begins` and has been repeated since. */
export const nextAfter = (begins: string, repeat: Repeat, timeZone: string, after: Date): Date | undefined => {
  const first = read(begins);
  if (!first) return undefined;
  const now = shown(after, timeZone);
  const months = repeat === "monthly" ? 1 : repeat === "yearly" ? 12 : 0;
  const days = repeat === "weekly" ? 7 : 1;
  // It starts a little too early, because the clocks can have been changed since.
  const passed = months ? ((now.getUTCFullYear() - first.getUTCFullYear()) * 12 + now.getUTCMonth() - first.getUTCMonth()) / months : (now.getTime() - first.getTime()) / (days * DAY);
  for (let count = Math.max(0, Math.floor(passed) - 1), tries = 0; tries < 12; count += 1, tries += 1) {
    const clock = months ? monthsLater(first, count * months) : new Date(first.getTime() + count * days * DAY);
    if (repeat === "weekdays" && !isWorkday(clock)) continue;
    const moment = momentAt(clock, timeZone);
    if (moment > after) return moment;
  }
  return undefined;
};

/** When a routine runs by itself: "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once, such as "2026-12-25T16:00". */
export type Schedule = { once: string } | { days: number[]; hour: number; minute: number };

export const readSchedule = (text: string): Schedule | undefined => {
  if (read(text)) return { once: write(read(text)!) };
  const found = /^([a-z, ]+?) (\d{1,2}):(\d\d)$/.exec(text.trim().toLowerCase());
  if (!found) return undefined;
  const [, names, hour, minute] = found as unknown as [string, string, string, string];
  if (Number(hour) > 23 || Number(minute) > 59) return undefined;
  const all = [0, 1, 2, 3, 4, 5, 6];
  const days = names === "daily" || names === "every day" ? all : names === "weekdays" ? all.slice(1, 6) : names === "weekends" ? [0, 6] : names.split(/[, ]+/).filter(Boolean).map((name) => WEEKDAYS.indexOf(name.slice(0, 3)));
  return days.length === 0 || days.includes(-1) ? undefined : { days: [...new Set(days)].sort((a, b) => a - b), hour: Number(hour), minute: Number(minute) };
};

/** The next run after a moment. Undefined for one that was to run once, and whose time has passed. */
export const nextRun = (schedule: Schedule, timeZone: string, after: Date): Date | undefined => {
  if ("once" in schedule) {
    const moment = momentOf(schedule.once, timeZone)!;
    return moment > after ? moment : undefined;
  }
  const today = shown(after, timeZone);
  for (let more = 0; more < 9; more += 1) {
    const clock = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + more, schedule.hour, schedule.minute));
    if (!schedule.days.includes(clock.getUTCDay())) continue;
    const moment = momentAt(clock, timeZone);
    if (moment > after) return moment;
  }
  return undefined;
};

/** Such as "4:00 PM" today, "tomorrow at 4:00 PM", or "Friday, 1 January 2027, 4:00 PM". */
export const spoken = (moment: Date, timeZone: string, now: Date): string => {
  const [there, today] = [shown(moment, timeZone), shown(now, timeZone)];
  const hour = there.getUTCHours();
  const time = `${hour % 12 || 12}:${String(there.getUTCMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  const dayOf = (at: Date): number => Math.floor(at.getTime() / DAY);
  const ahead = dayOf(there) - dayOf(today);
  if (ahead === 0) return `today at ${time}`;
  if (ahead === 1) return `tomorrow at ${time}`;
  if (ahead === -1) return `yesterday at ${time}`;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(there)}, ${time}`;
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "9:00 AM", or "सुबह 9:00 बजे". */
const clockIn = (hour: number, minute: number, hindi: boolean): string => {
  const time = `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
  if (!hindi) return `${time} ${hour < 12 ? "AM" : "PM"}`;
  return `${hour < 4 ? "रात" : hour < 12 ? "सुबह" : hour < 16 ? "दोपहर" : hour < 20 ? "शाम" : "रात"} ${time} बजे`;
};

/** A time that the model has written, as it is said to the user. What is none stays as it stands there. */
export const timeInWords = (local: string, timeZone: string, now: Date, hindi: boolean): string => {
  const [there, today] = [read(local), shown(now, timeZone)];
  if (!there) return local;
  if (!hindi) return spoken(momentAt(there, timeZone), timeZone, now);
  const ahead = Math.floor(there.getTime() / DAY) - Math.floor(today.getTime() / DAY);
  const day = ahead === 0 ? "आज" : ahead === 1 ? "कल" : `${there.getUTCDate()} ${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long" }).format(there)} को`;
  return `${day} ${clockIn(there.getUTCHours(), there.getUTCMinutes(), true)}`;
};

/** When a routine runs by itself, as it is said to the user. */
export const scheduleInWords = (text: string, timeZone: string, now: Date, hindi: boolean): string => {
  const plan = readSchedule(text);
  if (!plan) return text;
  if ("once" in plan) return `${hindi ? "एक बार, " : "once, "}${timeInWords(plan.once, timeZone, now, hindi)}`;
  const { days, hour, minute } = plan;
  const names = days.map((day) => DAYS[day]!);
  const all = days.length === 7 ? (hindi ? "रोज़" : "every day") : days.join() === "1,2,3,4,5" ? (hindi ? "Monday से Friday" : "every weekday") : `${hindi ? "हर" : "every"} ${[names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(hindi ? " और " : " and ")}`;
  return hindi ? `${all} ${clockIn(hour, minute, true)}` : `${all} at ${clockIn(hour, minute, false)}`;
};

// -- Times in what people say -----------------------------------------------------------------------

const NUMBERS: Record<string, number> = Object.fromEntries(([
  ["a an one ek एक", 1], ["two do दो", 2], ["three teen तीन", 3], ["four char chaar चार", 4], ["five paanch panch पांच पाँच", 5], ["six chhe che chhah छह छः", 6], ["seven saat sat सात", 7], ["eight aath आठ", 8], ["nine nau नौ", 9], ["ten das दस", 10],
  ["eleven gyarah ग्यारह", 11], ["twelve barah baarah बारह", 12], ["fifteen pandrah पंद्रह पन्द्रह", 15], ["twenty bees बीस", 20], ["twenty-five pachees pachchees पच्चीस", 25], ["thirty tees तीस", 30], ["forty chaalis chalis चालीस", 40],
  ["forty-five paintaalis पैंतालीस", 45], ["fifty pachaas pachas पचास", 50], ["sixty saath साठ", 60], ["ninety nabbe नब्बे", 90], ["half aadha aadhe आधा आधे", 0.5],
] as [string, number][]).flatMap(([names, number]) => names.split(" ").map((name) => [name.normalize("NFC"), number])));
const UNITS: [string, number][] = [["seconds?|secs?|sekand|सेकंड|सेकेंड|सेकण्ड", 1], ["minutes?|mins?|minat|मिनट|मिनिट", 60], ["hours?|hrs?|ghante|ghanta|ghanton|घंटे|घंटा|घण्टे", 3_600], ["days?|din|दिन", 86_400]];
const amount = `\\d+(?:\\.\\d+)?|${Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join("|")}`;
const LENGTHS = new RegExp(`(?<![\\p{L}\\p{M}\\d])(${amount})(?: an?)?[ -]?(${UNITS.map(([names]) => names).join("|")})(?![\\p{L}\\p{M}])`, "giu");
const CLOCK = /(?<![\p{L}\p{M}\d])(?:(?:at |@ ?)?\d{1,2}(?:[:.]\d\d)? ?(?:a\.?m\.?|p\.?m\.?|o'?clock|baje|बजे)|(?:at )?\d{1,2}:\d\d|(?:at )?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|ek|do|teen|chaar|char|paanch|chhe|saat|aath|nau|das|gyarah|barah|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|ग्यारह|बारह) (?:o'?clock|baje|बजे|a\.?m\.?|p\.?m\.?))(?![\p{L}\p{M}])/giu;

/** How long, in seconds: "the ten-minute timer", "1 hour 30 minutes", "das minute wala". Undefined if nothing like it is said. */
export const secondsIn = (text: string): number | undefined => {
  const all = [...text.normalize("NFC").matchAll(LENGTHS)];
  if (all.length === 0) return undefined;
  return all.reduce((sum, [, number, unit]) => sum + (NUMBERS[number!.toLowerCase()] ?? Number(number)) * UNITS.find(([names]) => new RegExp(`^(?:${names})$`, "iu").test(unit!))![1], 0);
};
/** The same words without any length or time of day. */
export const withoutTimes = (text: string): string => text.normalize("NFC").replace(LENGTHS, " ").replace(CLOCK, " ");
