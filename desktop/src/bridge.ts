import { Channel, invoke } from "@tauri-apps/api/core";
import type { Character } from "../../shared/generated/typescript/protocol.ts";

/**
 * Everything that a window can ask of the program behind it. The names are those of the commands in src-tauri/src/commands.rs,
 * and each window may call only the ones that it needs (src-tauri/capabilities). Tokens never come here.
 */

export interface AppState {
  /** Who is signed in. */
  account: { email: string; character: Character } | null;
  /** Whether the server can be reached. */
  online: boolean;
  /** The shortcut for Talk, key by key, such as ["Ctrl", "Alt", "Space"]. `problem` says why it does not work. */
  talk: { keys: string[]; problem: string | null };
  /** Whether the main window may let the desktop shine through. */
  glass: boolean;
  /** Why the user has to sign in again. */
  signed_out: string | null;
  /** A few words beside the orb. */
  nudge: string | null;
  version: string;
}

/** What the program tells the windows by itself. */
export type AppEvent =
  | { kind: "state"; state: AppState }
  /** The quick bar has just opened. Its answer can be this many pixels high. */
  | { kind: "opened"; longest_answer: number }
  /** The bar closes. Its page empties itself, and then asks for its window to be hidden. */
  | { kind: "closed" }
  | { kind: "answer"; text: string };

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
export const checkShortcut = (pressed: Pressed): Promise<CheckedShortcut> => invoke("check_shortcut", { pressed });
export const saveTalkShortcut = (saved: string): Promise<void> => invoke("save_talk_shortcut", { saved });

export const minimiseMain = (): Promise<void> => invoke("minimise_main");
export const maximiseMain = (): Promise<void> => invoke("maximise_main");
export const closeMain = (): Promise<void> => invoke("close_main");

export const openQuickBar = (): Promise<void> => invoke("open_quick_bar");
export const closeQuickBar = (): Promise<void> => invoke("close_quick_bar");
export const hideQuickBar = (): Promise<void> => invoke("hide_quick_bar");
/** How high the bar is together with the answer under it, so that the window ends where they end. */
export const sizeQuickBar = (height: number): Promise<void> => invoke("size_quick_bar", { height });
export const ask = (text: string): Promise<void> => invoke("ask", { text });

export const openMain = (): Promise<void> => invoke("open_main");
/** Lets the orb follow the mouse until the button is released. */
export const dragOrb = (): Promise<void> => invoke("drag_orb");
/** The button is up again. The program mostly notices by itself, but not while a program with more rights is in front. */
export const dropOrb = (): Promise<void> => invoke("drop_orb");
/** How large the words of the bubble are. It appears as soon as the program knows. */
export const sizeNudge = (width: number, height: number): Promise<void> => invoke("size_nudge", { width, height });
