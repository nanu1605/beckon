import type { RoutineStep } from "../../../shared/generated/typescript/protocol.ts";

/**
 * The steps of a routine (10.3, action 32): which actions make sense there, what one can say about each of them, and how each of them is told in
 * words. It holds no page, so that a test can compare it with the action list and with the rules of the server.
 */

/** What is typed or chosen for a step, all as text. */
export type Values = Record<string, string>;
export type Field =
  | { key: string; name: string; kind: "text"; hint: string; longest: number }
  | { key: string; name: string; kind: "percent" }
  | { key: string; name: string; kind: "choice"; choices: { value: string; text: string }[] };
type Parameters = RoutineStep["parameters"];

export interface Kind {
  /** What it is called in the list. */
  name: string;
  action: string;
  fields: Field[];
  /** What a new one begins with. */
  first: Values;
  write: (values: Values) => Parameters;
  /** Undefined if these are not the parameters of this kind. Then the step is shown in words, and stays as it is. */
  read: (parameters: Parameters) => Values | undefined;
  says: (values: Values) => string;
}

const text = (parameters: Parameters, key: string): string | undefined => { const value = parameters[key]; return typeof value === "string" ? value : undefined; };
/** Whether it says these things and nothing else, so that nothing is left out when one sees it. */
const only = (parameters: Parameters, ...keys: string[]): boolean => Object.keys(parameters).every((key) => keys.includes(key));
const quoted = (words: string): string => `“${words.trim()}”`;

/** One thing to type. */
const typed = (key: string, name: string, hint: string, longest = 200): Field => ({ key, name, kind: "text", hint, longest });
const plain = (name: string, action: string, says: string): Kind => ({ name, action, fields: [], first: {}, write: () => ({}), read: (parameters) => (only(parameters) ? {} : undefined), says: () => says });

const MEDIA = { play: "Play", pause: "Pause", next: "Next title", previous: "Title before", stop: "Stop" };
const PLACES = { youtube: "YouTube", youtube_music: "YouTube Music", spotify: "Spotify" };
const AREAS = { screen: "The screen", window: "The window in front", all_screens: "All screens" };
const choices = (all: Record<string, string>): { value: string; text: string }[] => Object.entries(all).map(([value, words]) => ({ value, text: words }));
const isOne = (all: Record<string, string>, value: string | undefined): value is string => value !== undefined && Object.hasOwn(all, value);

const percent = (name: string, action: string, says: string, first: string): Kind => ({
  name, action, fields: [{ key: "level", name: "Percent", kind: "percent" }], first: { level: first },
  write: ({ level = first }) => ({ level: Number(level) }),
  read: (parameters) => (only(parameters, "level") && typeof parameters["level"] === "number" ? { level: String(parameters["level"]) } : undefined),
  says: ({ level = first }) => `${says} ${level}%`,
});

/** An address if it looks like one, and otherwise the name of a site, which the PC knows or looks up. */
const isAddress = (words: string): boolean => /^(https?:\/\/)?[^\s/]+\.[^\s]{2,}$/i.test(words.trim());

/** In the order in which they stand in the list. The names are the keys of a step that is being written. */
export const KINDS = {
  open_app: {
    name: "Open an app", action: "app.open", fields: [typed("name", "App", "Excel", 80)], first: { name: "" },
    write: ({ name = "" }) => ({ name: name.trim() }), read: (parameters) => (only(parameters, "name") && text(parameters, "name") !== undefined ? { name: text(parameters, "name")! } : undefined), says: ({ name = "" }) => `Open ${name}`,
  },
  close_app: {
    name: "Close an app", action: "app.close", fields: [typed("name", "App", "WhatsApp", 80)], first: { name: "" },
    write: ({ name = "" }) => ({ name: name.trim() }), read: (parameters) => { const name = text(parameters, "name"); return only(parameters, "name", "all_windows") && name !== undefined && name !== "this" ? { name } : undefined; }, says: ({ name = "" }) => `Close ${name}`,
  },
  desktop: {
    name: "Show the desktop", action: "app.minimise", fields: [], first: {}, write: () => ({ target: "all", state: "minimise" }),
    read: (parameters) => (only(parameters, "target", "state") && parameters["target"] === "all" && parameters["state"] === "minimise" ? {} : undefined), says: () => "Show the desktop",
  },
  website: {
    name: "Open a website", action: "web.open", fields: [typed("site", "Website", "gmail.com", 2_000)], first: { site: "" },
    write: ({ site = "" }) => { const words = site.trim(); return isAddress(words) ? { url: /^https?:\/\//i.test(words) ? words : `https://${words}` } : { site: words }; },
    read: (parameters) => { const site = text(parameters, "url") ?? text(parameters, "site"); return only(parameters, "url", "site") && Object.keys(parameters).length === 1 && site !== undefined ? { site } : undefined; },
    says: ({ site = "" }) => `Open ${site.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}`,
  },
  play: {
    name: "Play something", action: "web.search_play", fields: [typed("query", "What to play", "lo-fi beats"), { key: "where", name: "Where", kind: "choice", choices: choices(PLACES) }], first: { query: "", where: "youtube" },
    write: ({ query = "", where = "youtube" }) => ({ query: query.trim(), where, play: true }),
    read: (parameters) => { const [query, where] = [text(parameters, "query"), text(parameters, "where")]; return only(parameters, "query", "where", "play") && parameters["play"] === true && query !== undefined && isOne(PLACES, where) ? { query, where } : undefined; },
    says: ({ query = "", where = "youtube" }) => `Play ${quoted(query)} on ${PLACES[where as "youtube"]}`,
  },
  volume: percent("Set the volume", "system.volume", "Volume at", "30"),
  mute: {
    name: "Sound on or off", action: "system.volume", fields: [{ key: "mute", name: "Sound", kind: "choice", choices: [{ value: "yes", text: "Off" }, { value: "no", text: "On" }] }], first: { mute: "yes" },
    write: ({ mute }) => ({ mute: mute !== "no" }), read: (parameters) => (only(parameters, "mute") && typeof parameters["mute"] === "boolean" ? { mute: parameters["mute"] ? "yes" : "no" } : undefined), says: ({ mute }) => (mute === "no" ? "Sound on" : "Sound off"),
  },
  media: {
    name: "Play or pause", action: "system.media", fields: [{ key: "command", name: "What is playing", kind: "choice", choices: choices(MEDIA) }], first: { command: "play" },
    write: ({ command = "play" }) => ({ command }), read: (parameters) => { const command = text(parameters, "command"); return only(parameters, "command") && isOne(MEDIA, command) ? { command } : undefined; },
    says: ({ command = "play" }) => ({ play: "Play what was paused", pause: "Pause what is playing", next: "Play the next title", previous: "Play the title before", stop: "Stop what is playing" }[command as "play"]),
  },
  brightness: percent("Set the brightness", "system.brightness", "Brightness at", "60"),
  answer: {
    name: "Answer a question from the web", action: "web.live_answer", fields: [typed("question", "Question", "What is the weather in Pune today?", 500)], first: { question: "" },
    write: ({ question = "" }) => ({ question: question.trim() }), read: (parameters) => (only(parameters, "question") && text(parameters, "question") !== undefined ? { question: text(parameters, "question")! } : undefined), says: ({ question = "" }) => `Answer ${quoted(question)}`,
  },
  path: {
    name: "Open a folder or a file", action: "files.open", fields: [typed("path", "Folder or path", "Downloads, or D:\\Work\\Plan.xlsx", 1_000)], first: { path: "" },
    write: ({ path = "" }) => ({ path: path.trim().replace(/^"(.*)"$/, "$1") }), read: (parameters) => (only(parameters, "path") && text(parameters, "path") !== undefined ? { path: text(parameters, "path")! } : undefined), says: ({ path = "" }) => `Open ${path}`,
  },
  reminders: {
    name: "Tell me my reminders", action: "reminders", fields: [], first: {}, write: () => ({ op: "list" }), read: (parameters) => (only(parameters, "op") && parameters["op"] === "list" ? {} : undefined), says: () => "Tell me my reminders",
  },
  status: plain("Say how the PC is doing", "pc.status", "Say how the PC is doing"),
  screenshot: {
    name: "Take a screenshot", action: "system.screenshot", fields: [{ key: "area", name: "Of what", kind: "choice", choices: choices(AREAS) }], first: { area: "screen" },
    write: ({ area = "screen" }) => ({ area }), read: (parameters) => { const area = text(parameters, "area"); return only(parameters, "area") && isOne(AREAS, area) ? { area } : undefined; },
    says: ({ area = "screen" }) => ({ screen: "Take a screenshot", window: "Take a screenshot of the window in front", all_screens: "Take a screenshot of all screens" }[area as "screen"]),
  },
  lock: plain("Lock the PC", "system.lock", "Lock the PC"),
  sleep: plain("Let the PC sleep", "system.sleep", "Let the PC sleep"),
  power: {
    name: "Shut down or restart", action: "system.power", fields: [{ key: "mode", name: "What", kind: "choice", choices: [{ value: "shutdown", text: "Shut down" }, { value: "restart", text: "Restart" }] }], first: { mode: "shutdown" },
    write: ({ mode = "shutdown" }) => ({ mode }), read: (parameters) => { const mode = text(parameters, "mode"); return only(parameters, "mode") && (mode === "shutdown" || mode === "restart") ? { mode } : undefined; },
    says: ({ mode }) => (mode === "restart" ? "Restart the PC" : "Shut the PC down"),
  },
} satisfies Record<string, Kind>;
export type KindName = keyof typeof KINDS;
const kindOf = (name: KindName): Kind => KINDS[name];
export const KIND_NAMES = Object.keys(KINDS) as KindName[];

/** A step while it is being written. `kept` is how it came from the server: what nobody has touched goes back as it was. */
export interface Draft { key: number; kind: KindName | undefined; values: Values; kept?: RoutineStep }

let number = 0;
export const newStep = (kind: KindName): Draft => ({ key: (number += 1), kind, values: kindOf(kind).first });
export const readStep = (step: RoutineStep): Draft => {
  for (const kind of KIND_NAMES) {
    const values = kindOf(kind).action === step.action ? kindOf(kind).read(step.parameters) : undefined;
    if (values) return { key: (number += 1), kind, values, kept: step };
  }
  return { key: (number += 1), kind: undefined, values: {}, kept: step };
};
export const writeStep = ({ kind, values, kept }: Draft): RoutineStep => {
  if (kept && (!kind || JSON.stringify(kindOf(kind).read(kept.parameters)) === JSON.stringify(values))) return kept;
  return { action: kindOf(kind!).action, parameters: kindOf(kind!).write(values) };
};
/** What is missing, or undefined. */
export const wrongWith = ({ kind, values }: Draft): string | undefined => {
  if (!kind) return undefined;
  for (const field of kindOf(kind).fields) {
    const value = values[field.key]?.trim() ?? "";
    if (field.kind === "text" && !value) return `${kindOf(kind).name}: something is missing here.`;
    if (field.kind === "percent" && (!/^\d{1,3}$/.test(value) || Number(value) > 100)) return `${kindOf(kind).name}: write a number from 0 to 100.`;
  }
  return undefined;
};

// -- What can run at a set time -----------------------------------------------------------------------

/**
 * Nobody may be there at a set time. So nothing runs then that needs an approval, looks at the screen, reads the clipboard or a file, or types
 * (10.4, rule 5). The server has the same list and refuses them too (server/src/actions/routines.ts).
 */
export const NEEDS_YOU = new Set(["system.power", "files.move_rename", "files.delete", "system.screenshot", "screen.explain", "clipboard", "files.read", "type_text"]);
export const needsYou = (step: Draft): boolean => NEEDS_YOU.has(step.kind ? kindOf(step.kind).action : step.kept!.action);

// -- Every other action, in words ---------------------------------------------------------------------

const some = (parameters: Parameters, key: string, otherwise = ""): string => text(parameters, key)?.trim() || otherwise;
/** What a step does that was made by voice. The editor can't change these, so they are only told. */
const OTHERS: Record<string, (parameters: Parameters) => string> = {
  "app.open": (p) => `Open ${some(p, "target") ? `${some(p, "target")} in ` : ""}${some(p, "name", "an app")}${p["new_window"] === true ? " in a new window" : ""}`,
  "app.close": (p) => (some(p, "name") === "this" ? "Close the window in front" : `Close ${some(p, "name", "an app")}`),
  "app.switch": (p) => (some(p, "name") ? `Bring ${some(p, "name")} to the front` : p["direction"] === "previous" ? "Go back to the window before" : "Go to the next window"),
  "app.minimise": (p) => { const what = { this: "the window in front", all: "all windows" }[some(p, "target")] ?? some(p, "target", "a window"); return p["state"] === "maximise" ? `Make ${what} as large as it goes` : p["state"] === "restore" ? `Give ${what} its usual size` : `Minimise ${what}`; },
  "system.volume": (p) => { const by = Number(p["change"] ?? 0); return by ? `Volume ${by > 0 ? "up" : "down"} by ${Math.abs(by)}%` : "Change the volume"; },
  "system.media": () => "Play or pause",
  "system.brightness": (p) => { const by = Number(p["change"] ?? 0); return by ? `Brightness ${by > 0 ? "up" : "down"} by ${Math.abs(by)}%` : "Change the brightness"; },
  "system.bluetooth": (p) => `Bluetooth ${p["state"] === "off" ? "off" : "on"}`,
  "system.lock": () => "Lock the PC",
  "system.sleep": () => "Let the PC sleep",
  "system.power": (p) => (p["mode"] === "restart" ? "Restart the PC" : "Shut the PC down"),
  "system.screenshot": () => "Take a screenshot",
  "files.find": (p) => (some(p, "query") ? `Find files called ${quoted(some(p, "query"))}` : "Find files"),
  "files.open": () => "Open a file",
  "files.new_folder": (p) => `Make a folder called ${quoted(some(p, "name", "New folder"))}`,
  "files.move_rename": () => "Move or rename files",
  "files.delete": () => "Move files to the Recycle Bin",
  "files.read": () => "Read a document",
  "create.spreadsheet": (p) => `Make the Excel file ${quoted(some(p, "title", "Untitled"))}`,
  "create.document": (p) => `Write the document ${quoted(some(p, "title", "Untitled"))}`,
  "create.note": (p) => (some(p, "append_to") ? `Add to the note ${quoted(some(p, "append_to"))}` : some(p, "title") ? `Write the note ${quoted(some(p, "title"))}` : "Write a note"),
  "create.email_draft": (p) => `Draft the email ${quoted(some(p, "subject", "Untitled"))}`,
  "web.open": () => "Open a website",
  "web.search_play": (p) => { const where = { youtube: "on YouTube", youtube_music: "on YouTube Music", spotify: "on Spotify", maps: "on the map", images: "for pictures" }[some(p, "where")] ?? "on the web"; return `${p["play"] === true ? "Play" : "Search"} ${quoted(some(p, "query"))} ${where}`; },
  "web.live_answer": () => "Answer a question from the web",
  "web.research_report": (p) => `Write a report about ${quoted(some(p, "topic", "a topic"))}`,
  "screen.explain": () => "Look at the screen and explain it",
  clipboard: (p) => (p["op"] === "write" ? "Copy a text" : "Read what was copied"),
  type_text: () => "Type a text",
  reminders: (p) => ({ create: some(p, "text") ? `Set a reminder: ${some(p, "text")}` : "Set a timer", list: "Tell me my reminders", cancel: "Cancel a reminder", snooze: "Put a reminder off" }[some(p, "op")] ?? "Look at the reminders"),
  memory: (p) => ({ remember: `Remember ${quoted(some(p, "text"))}`, forget: "Forget something" }[some(p, "op")] ?? "Say what I remember"),
  routines: () => "Another routine",
  "pc.status": () => "Say how the PC is doing",
  "pc.slow": () => "Say what slows the PC down",
  "phone.send_screenshot": () => "Send a screenshot to the phone",
  "phone.send_file": () => "Send a file to the phone",
  start_task: (p) => `Do a longer task: ${some(p, "goal", "something")}`,
  "task.control": () => "Look after a longer task",
  undo_last: () => "Undo what was done last",
  "beckon.control": (p) => ({ open: "Open my window", switch_character: "Switch the character", quiet_mode: `Quiet mode ${p["state"] === "off" ? "off" : "on"}`, game_mode: `Game mode ${p["state"] === "off" ? "off" : "on"}`, mute_microphone: "Mute the microphone" }[some(p, "op")] ?? "Change a setting"),
};
/** Every action that can be told. A test compares it with the action list. */
export const TOLD = Object.keys(OTHERS);

/** What a step does, in a few words. */
export const inWords = (step: Draft | RoutineStep): string => {
  const draft = "action" in step ? readStep(step) : step;
  if (draft.kind) return kindOf(draft.kind).says(draft.values);
  const { action, parameters } = draft.kept!;
  return OTHERS[action]?.(parameters) ?? "Something that was set up by voice";
};
