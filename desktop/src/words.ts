import type { Repeat } from "../../shared/generated/typescript/protocol.ts";
import type { AppState, Help, Meters } from "./bridge.ts";

/** What the windows say about times, sizes and the user. It holds no page, so that a test can read it. */

export const CHARACTER = { sterling: "Sterling", vesper: "Vesper" };
export const OFFLINE = "I'm offline. I'll be back when the connection returns.";
/** What the button under a message says that can help. */
export const HELPS: Record<Help, string> = { privacy: "Open Windows settings", microphone: "Choose a microphone", folders: "Choose the folders", shortcuts: "Change the shortcut" };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const two = (number: number): string => String(number).padStart(2, "0");

/** "4:00 PM", as everywhere in the app. */
export const clockOf = (at: Date): string => `${at.getHours() % 12 || 12}:${two(at.getMinutes())} ${at.getHours() < 12 ? "AM" : "PM"}`;
/** "16:00" of a field for times, as people read it. */
export const clockIn = (time: string): string => { const [hour = 0, minute = 0] = time.split(":").map(Number); return clockOf(new Date(2000, 0, 1, hour, minute)); };
/** "2026-12-25T16:00", by the clock of the user. */
export const localOf = (at: Date): string => `${dateOf(at)}T${two(at.getHours())}:${two(at.getMinutes())}`;
export const dateOf = (at: Date): string => `${String(at.getFullYear()).padStart(4, "0")}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
/** How many midnights lie between the two. */
export const daysTo = (at: Date, now: Date): number => Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY);

/** "Today", "Yesterday", "Friday, 8 January", with the year if it is another one. */
export const dayOf = (at: Date, now: Date): string => {
  const near = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" }[daysTo(at, now)];
  return near ?? at.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
};
/** The same inside a sentence: "today at 4:00 PM". */
export const momentOf = (at: Date, now: Date): string => { const day = dayOf(at, now); return `${Math.abs(daysTo(at, now)) <= 1 ? day.toLowerCase() : day} at ${clockOf(at)}`; };
/** "7 January 2027" */
export const longDate = (at: Date): string => at.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

export const REPEATS: Record<Repeat, string> = { daily: "Every day", weekdays: "Every weekday", weekly: "Every week", monthly: "Every month", yearly: "Every year" };

/** What is left of a timer: "9:05", or "1:02:09". */
export const leftOf = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  const [hours, minutes, rest] = [Math.floor(seconds / 3_600), Math.floor((seconds % 3_600) / 60), seconds % 60];
  return hours ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
};
/** How long a timer runs in all: "10 minutes", "1 hour 30 minutes". */
export const lengthOf = (seconds: number): string => {
  const parts = ([[Math.floor(seconds / 3_600), "hour"], [Math.floor((seconds % 3_600) / 60), "minute"], [seconds % 60, "second"]] as const).filter(([many]) => many > 0);
  return parts.map(([many, one]) => `${many} ${one}${many === 1 ? "" : "s"}`).join(" ");
};
/** "48 KB", in the steps that File Explorer has. */
export const sizeOf = (bytes: number): string => (bytes < 1_024 * 1_024 ? `${Math.max(1, Math.ceil(bytes / 1_024))} KB` : `${(bytes / 1_024 / 1_024).toFixed(1)} MB`);

/** The greeting by the real time of day (16.1). Nobody says "Good night" when somebody comes. */
export const greetingAt = (now: Date, address: string): string => {
  const hour = now.getHours();
  return `Good ${hour >= 4 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening"}${address ? `, ${address}` : ""}.`;
};

/** "Trial, 5 days left", "Standard plan". */
export const planOf = (plan: AppState["plan"], now: Date): string => {
  if (!plan) return "";
  if (plan.id === "none") return "No plan";
  if (plan.id !== "trial") return `${plan.name} plan`;
  const left = plan.ends_at ? Math.ceil((new Date(plan.ends_at).getTime() - now.getTime()) / DAY) : 0;
  return left > 0 ? `${plan.name}, ${left} ${left === 1 ? "day" : "days"} left` : plan.name;
};

/** The server takes no longer form of address than this. */
export const LONGEST_ADDRESS = 40;
/** The name of the user as a form of address. It is never torn in the middle of a letter, and in Hindi one letter can be several signs. */
export const addressOf = (name: string): string => {
  let all = "";
  for (const { segment } of new Intl.Segmenter().segment(name.trim())) { if (all.length + segment.length > LONGEST_ADDRESS) break; all += segment; }
  return all.trim();
};

export interface Meter { name: string; percent: number; says: string; warns: boolean }
/** The bars of "Your PC" (16.1). Words and amber say together that something needs attention. */
export const metersOf = ({ battery, memory, disk }: Meters): Meter[] => [
  ...(battery ? [{ name: "Battery", percent: battery.percent, ...(battery.charging ? { says: `${battery.percent}%, charging`, warns: false } : battery.percent <= 20 ? { says: `${battery.percent}%, low`, warns: true } : { says: `${battery.percent}%`, warns: false }) }] : []),
  ...(memory === null ? [] : [{ name: "Memory", percent: memory, says: memory >= 92 ? `${memory}%, high` : `${memory}%`, warns: memory >= 92 }]),
  ...(disk ? [{ name: `${disk.name} drive`, percent: disk.percent, says: disk.percent >= 90 ? `${disk.percent}%, nearly full` : `${disk.percent}%`, warns: disk.percent >= 90 }] : []),
];

// -- When a routine runs by itself ------------------------------------------------------------------

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Monday first, as in the calendar. */
export const DAYS = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, name: WEEKDAY[day]!, short: WEEKDAY[day]!.slice(0, 3) }));

export type Schedule = { how: "never" } | { how: "days"; days: number[]; time: string } | { how: "once"; date: string; time: string };

/** Reads what the server has written, such as "weekdays 09:00", "mon,thu 18:30" or "2026-12-25T16:00". Undefined if it is none of these. */
export const readSchedule = (text: string | undefined): Schedule | undefined => {
  if (!text) return { how: "never" };
  const once = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)/.exec(text);
  if (once) return { how: "once", date: once[1]!, time: once[2]! };
  const found = /^([a-z, ]+?) (\d{1,2}):(\d\d)$/.exec(text.trim().toLowerCase());
  if (!found) return undefined;
  const [names, time] = [found[1]!, `${found[2]!.padStart(2, "0")}:${found[3]!}`];
  const days = names === "daily" || names === "every day" ? [0, 1, 2, 3, 4, 5, 6] : names === "weekdays" ? [1, 2, 3, 4, 5] : names === "weekends" ? [0, 6] : names.split(/[, ]+/).filter(Boolean).map((name) => WEEK.indexOf(name.slice(0, 3)));
  return days.length === 0 || days.includes(-1) ? undefined : { how: "days", days: [...new Set(days)].sort((a, b) => a - b), time };
};
export const writeSchedule = (schedule: Schedule): string | undefined => {
  if (schedule.how === "never") return undefined;
  if (schedule.how === "once") return `${schedule.date}T${schedule.time}`;
  const days = schedule.days.toSorted((a, b) => a - b);
  return `${days.length === 7 ? "daily" : days.join() === "1,2,3,4,5" ? "weekdays" : days.map((day) => WEEK[day]).join(",")} ${schedule.time}`;
};
/** "Every weekday at 9:00 AM" */
export const sayDays = (days: number[], time: string): string => {
  const names = DAYS.filter(({ day }) => days.includes(day)).map(({ name }) => name);
  const all = days.length === 7 ? "Every day" : names.join() === "Monday,Tuesday,Wednesday,Thursday,Friday" ? "Every weekday" : `Every ${[names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ")}`;
  return `${all} at ${clockIn(time)}`;
};
export const scheduleInWords = (text: string, now: Date): string => {
  const plan = readSchedule(text);
  if (!plan || plan.how === "never") return text;
  return plan.how === "once" ? `Once, ${momentOf(new Date(`${plan.date}T${plan.time}`), now)}` : sayDays(plan.days, plan.time);
};
