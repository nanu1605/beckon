import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";

/** What an action did (10.1). `summary` is one plain sentence, from which the assistant speaks and which the page "Activity" shows. */
export const done = (summary: string, data: Record<string, unknown> = {}): ActionResult => ({ ok: true, code: "done", summary, data, undo_id: null });
export const not = (code: Exclude<ActionResult["code"], "done">, summary: string, data: Record<string, unknown> = {}): ActionResult => ({ ok: false, code, summary, data, undo_id: null });

/** "1 reminder", "2 reminders". */
export const count = (number: number, one: string, many = `${one}s`): string => `${number} ${number === 1 ? one : many}`;
/** Long texts are cut at a word. */
export const cut = (text: string, most: number): string => {
  const plain = text.replace(/\s+/g, " ").trim();
  return plain.length <= most ? plain : `${plain.slice(0, most - 1).replace(/\s+\S*$/, "")}…`;
};
