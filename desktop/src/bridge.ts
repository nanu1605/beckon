import { Channel, invoke } from "@tauri-apps/api/core";
import type { ActivityItem, Character, Created, GreetingMode, HindiScript, TaskControlCommand, TaskStep, TaskUpdateState, WebSource } from "../../shared/generated/typescript/protocol.ts";

/**
 * Everything that a window can ask of the program behind it. The names are those of the commands in src-tauri/src/commands.rs,
 * and each window may call only the ones that it needs (src-tauri/capabilities). Tokens never come here.
 */

/** What the orb shows (15.6). */
export type Mode = "idle" | "listening" | "working" | "speaking";

/** The conversation, as the windows show it. */
export interface Talking {
  mode: Mode;
  /** The user has switched the microphone off. */
  muted: boolean;
  /** Somebody speaks, or the microphone is open. */
  live: boolean;
  /** The microphone is open, also while the assistant works or speaks. */
  microphone: boolean;
  /** What the user is saying, and what the assistant says. */
  hears: string;
  says: string;
}

/** The three shortcuts of 7.9. */
export type ShortcutName = "talk" | "mute" | "stop";

export interface Preferences {
  // These belong to the user, and are the same on all devices.
  character: Character;
  /** How the assistant addresses the user. Empty for not at all. */
  address: string;
  /** The user's first name, if it is known. */
  name: string | null;
  greeting: GreetingMode;
  hindi_script: HindiScript;
  /** For the weather. Empty as long as nobody has said it. */
  city: string;
  // These belong to this PC.
  /** Whether the microphone stays open for a moment after a reply. */
  follow_up: boolean;
  sounds: boolean;
  /** The devices that the user has picked. Null for the ones that Windows uses. */
  microphone: Device | null;
  speaker: Device | null;
  /** Where an email opens that the assistant has written. */
  email: "program" | "gmail" | "outlook" | "outlook_work";
}

export interface Device { id: string; name: string }

/** What the user is asked to approve (10.4). */
export interface Question {
  id: string;
  /** One line in plain words. */
  text: string;
  /** Everything that it is about. */
  details: string[];
  /** What "Always allow" would cover. Null if it is not offered. */
  always: string | null;
  /** Why it is asked in any case, or what to know about it. */
  note: string | null;
  /** Opening a program is more than moving a file. */
  dangerous: boolean;
}
/** Something that happens in a few seconds, unless the user cancels it. `text` goes on with "in 5 seconds". */
export interface Countdown { id: string; text: string; seconds: number }
export type Card = ({ kind: "question" } & Question) | ({ kind: "countdown" } & Countdown);

/** A longer task (11.4). The server does it, and this PC shows how far it is. */
export interface Task {
  id: string;
  title: string;
  /** The label of a step that is done is in the past tense already. */
  steps: TaskStep[];
  /** The step that it is at, counted from 1. 0 as long as there is no plan. */
  current: number;
  state: TaskUpdateState;
  /** What the user is asked, why it waits, or what has come of it. */
  text: string | null;
  /** What it has made, the most important first. */
  created: Created[];
  can_undo: boolean;
  /** The user has closed its card beside the orb. The main window shows it all the same. */
  closed: boolean;
}
/** What one can do in the bubble that says how a task has ended. `open` is the first thing that it has made. */
export interface Outcome { id: string; text: string; open: Created | null; can_undo: boolean }

/** What the user can allow for good (10.4). */
export type Kind = "move" | "recycle" | "power";
/** The folders of Windows in which the assistant may work from the start (10.5). */
export type UsualFolder = "desktop" | "documents" | "downloads" | "pictures" | "music" | "videos";
export interface Rules {
  always: { kind: Kind; covers: string }[];
  usual: { which: UsualFolder; name: string; on: boolean }[];
  /** The paths of the folders that the user has added. */
  added: string[];
}

/** A file or a folder that was found. The path stays with the program. */
export interface Found { reference: string; name: string; folder: string; is_folder: boolean }

/** One line of the page "Activity". `can_undo` is known only to this PC. */
export type Line = ActivityItem & { can_undo: boolean };
/** `old`: there is no connection, so this is what was there the last time. */
export interface Lines { items: Line[]; more: boolean; old: boolean }

/** The pages of the main window so far. */
export type MainPage = "home" | "activity";

export interface AppState {
  /** Who is signed in. */
  account: { email: string; character: Character } | null;
  /** Whether the server can be reached. */
  online: boolean;
  /** Whether the assistant can talk. Without that, one can only type. */
  can_talk: boolean;
  talking: Talking;
  /** The shortcuts, key by key, such as ["Ctrl", "Alt", "Space"]. `problem` says why one does not work. */
  shortcuts: Record<ShortcutName, { keys: string[]; problem: string | null }>;
  preferences: Preferences;
  /** What the user has always allowed, and the folders. */
  rules: Rules;
  page: MainPage;
  /** Voice minutes: what is left today, and what the plan gives for a day. */
  minutes: { left: number; of: number } | null;
  /** Whether the main window may let the desktop shine through. */
  glass: boolean;
  /** Whether a graphics card draws. Without one, half of the pictures have to be enough. */
  graphics: boolean;
  /** Why the user has to sign in again. */
  signed_out: string | null;
  /** A few words beside the orb. */
  nudge: string | null;
  /** If they say how a task has ended. */
  outcome: Outcome | null;
  /** What waits for the user, beside the orb. */
  card: Card | null;
  /** The longer task that runs, waits, or has just ended. */
  task: Task | null;
  /** The assistant looks at the screen now. */
  looking: boolean;
  /** What the last answer is about: files that were found, and the pages from which it comes. */
  found: Found[];
  sources: WebSource[];
  version: string;
}

/** What the program tells the windows by itself. */
export type AppEvent =
  | { kind: "state"; state: AppState }
  /** The quick bar has just opened. Its answer can be this many pixels high. */
  | { kind: "opened"; longest_answer: number }
  /** The bar closes. Its page empties itself, and then asks for its window to be hidden. */
  | { kind: "closed" }
  /** The orb shows once that it is there, because a greeting would disturb now. */
  | { kind: "pulse" }
  /** The answer to something typed, or something that the user should know. `help` names what a button under it can do. */
  | { kind: "answer"; text: string; help?: Help | null }
  /** How loud it is now, from 0 to 1. About 50 times a second while somebody speaks. */
  | { kind: "level"; level: number }
  /** Something was done just now, for the page "Activity". */
  | { kind: "activity"; line: Line };

/** Opens the privacy settings of Windows, or the main window, where the microphone can be chosen. */
export type Help = "privacy" | "microphone";

export type SignInStep =
  | { step: "done" }
  /** The account has another PC. */
  | { step: "device_taken"; other_device: string; moves_left: number };

export interface Pressed { ctrl: boolean; alt: boolean; shift: boolean; win: boolean; alt_graph: boolean; code: string; key: string }

export interface CheckedShortcut {
  /** How it is saved. Missing as long as only Ctrl, Alt or Shift are pressed. */
  saved: string | null;
  keys: string[];
  verdict: { kind: "good" } | { kind: "careful"; text: string } | { kind: "refused"; text: string };
}

/** Commands fail with a text for the user. */
export const messageOf = (error: unknown): string => (typeof error === "string" ? error : "Something went wrong. Try again.");

/** Listens to the program. The present state comes at once. */
export const watch = (hear: (event: AppEvent) => void): void => {
  const channel = new Channel<AppEvent>();
  channel.onmessage = hear;
  void invoke("watch", { channel });
};

/** How this server lets people sign in. */
export const signInWays = (): Promise<{ google: boolean; email: boolean }> => invoke("sign_in_ways");
/** Opens the browser, and waits for it to come back. */
export const signInWithGoogle = (): Promise<SignInStep> => invoke("sign_in_with_google");
export const reopenBrowser = (): Promise<void> => invoke("reopen_browser");
export const cancelSignIn = (): Promise<void> => invoke("cancel_sign_in");
/** Sends a code to the address. Returns the seconds until another one can be sent. */
export const sendCode = (email: string): Promise<number> => invoke("send_code", { email });
export const signInWithCode = (code: string): Promise<SignInStep> => invoke("sign_in_with_code", { code });
export const moveHere = (): Promise<SignInStep> => invoke("move_here");
export const signOut = (): Promise<void> => invoke("sign_out");

/** While a new shortcut is being recorded, the present ones do nothing. */
export const recordShortcut = (on: boolean): Promise<void> => invoke("record_shortcut", { on });
export const checkShortcut = (name: ShortcutName, pressed: Pressed): Promise<CheckedShortcut> => invoke("check_shortcut", { name, pressed });
export const saveShortcut = (name: ShortcutName, saved: string): Promise<void> => invoke("save_shortcut", { name, saved });

/** Changes one setting. It counts from the next words on. */
export const setPreference = <K extends keyof Preferences>(name: K, value: Preferences[K]): Promise<void> => invoke("set_preference", { change: { [name]: value } });
/** The microphones and speakers of this PC. */
export const soundDevices = (): Promise<Record<"microphones" | "speakers", Device[]>> => invoke("sound_devices");

export const minimiseMain = (): Promise<void> => invoke("minimise_main");
export const maximiseMain = (): Promise<void> => invoke("maximise_main");
export const closeMain = (): Promise<void> => invoke("close_main");

/** A click on the orb is the same as a tap on the shortcut: the bar opens and listens. */
export const openQuickBar = (): Promise<void> => invoke("open_quick_bar");
/** With Esc, the assistant falls silent too (13.2). */
export const closeQuickBar = (byEscape = false): Promise<void> => invoke("close_quick_bar", { byEscape });
/** The user has begun to type, so the microphone can close. */
export const tellTyping = (): Promise<void> => invoke("typing");
export const mute = (): Promise<void> => invoke("mute");
export const help = (what: Help): Promise<void> => invoke("help", { what });
export const hideQuickBar = (): Promise<void> => invoke("hide_quick_bar");
/** How high the bar is together with the answer under it, so that the window ends where they end. */
export const sizeQuickBar = (height: number): Promise<void> => invoke("size_quick_bar", { height });
export const ask = (text: string): Promise<void> => invoke("ask", { text });

/** The user has held the button, or has cancelled. */
export const answerQuestion = (id: string, answer: "once" | "always" | "cancel"): Promise<void> => invoke("answer_question", { id, answer });
/** What becomes of it comes with the next state of the task. */
export const controlTask = (id: string, command: TaskControlCommand): Promise<void> => invoke("control_task", { id, command });
/** The mouse or the keyboard is on the card of a task. As long as it is, one that has ended stays. */
export const keepTask = (on: boolean): Promise<void> => invoke("keep_task", { on });
/** The card of the task goes, and the task goes on. It comes back when the task needs the user or ends. */
export const closeTask = (): Promise<void> => invoke("close_task");
/** Gives the keyboard back to the window that the user worked in before they clicked on the card. */
export const leaveCard = (): Promise<void> => invoke("leave_card");
/** Takes back everything that a task has changed. The bubble beside the orb says what has come of it. */
export const undoTask = (id: string): Promise<void> => invoke("undo_task", { id });
/** A click on something that was found or made. The program checks it like every other request, and may ask on the card. */
export const openFound = (reference: string): Promise<void> => invoke("open_found", { reference });
/** Opens one of the pages from which the answer comes. */
export const openSource = (address: string): Promise<void> => invoke("open_source", { address });

export const goTo = (page: MainPage): Promise<void> => invoke("go_to", { page });
/** What was done, the newest first. `before` is the number of a line, for older ones. */
export const activity = (before?: number): Promise<Lines> => invoke("activity", { before });
/** Takes something back that was moved, renamed or sent to the Recycle Bin. Returns what came of it. */
export const undo = (id: string): Promise<string> => invoke("undo", { id });
/** The user does not want this kind to happen without a question any more. */
export const askAgain = (kind: Kind): Promise<void> => invoke("ask_again", { kind });
export const switchFolder = (which: UsualFolder, on: boolean): Promise<void> => invoke("switch_folder", { which, on });
/** Opens the window of Windows in which one chooses a folder. */
export const addFolder = (): Promise<void> => invoke("add_folder");
export const removeFolder = (path: string): Promise<void> => invoke("remove_folder", { path });

/** How large the words of the chip are. It appears as soon as the program knows. */
export const sizeChip = (width: number, height: number): Promise<void> => invoke("size_chip", { width, height });

/** How high the card beside the orb is. It appears as soon as the program knows. */
export const sizeCard = (height: number): Promise<void> => invoke("size_card", { height });

export const openMain = (): Promise<void> => invoke("open_main");
/** Lets the orb follow the mouse until the button is released. */
export const dragOrb = (): Promise<void> => invoke("drag_orb");
/** The button is up again. The program mostly notices by itself, but not while a program with more rights is in front. */
export const dropOrb = (): Promise<void> => invoke("drop_orb");
/** How large the words of the bubble are. It appears as soon as the program knows. */
export const sizeNudge = (width: number, height: number): Promise<void> => invoke("size_nudge", { width, height });
