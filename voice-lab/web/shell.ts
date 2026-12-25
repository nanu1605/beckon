import type { SetupReply } from "../src/contract.ts";
import type { Assets } from "./assets.ts";

/** What every tab gets from the page around it. */
export interface Shell {
  setup: SetupReply;
  assets: Assets;
  /** While something runs, the other tabs are locked and leaving the page asks first. */
  busy(running: boolean): void;
  /** Leaving the page also asks first while a result could not be saved. */
  unsaved(waiting: boolean): void;
}

export interface Tab {
  element: HTMLElement;
  show?(): void | Promise<void>;
  hide?(): void;
}
