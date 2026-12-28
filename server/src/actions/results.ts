import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";

/** What an action did (10.1). `summary` is one plain sentence, from which the assistant speaks and which the page "Activity" shows. */
export const done = (summary: string, data: Record<string, unknown> = {}): ActionResult => ({ ok: true, code: "done", summary, data, undo_id: null });
export const not = (code: Exclude<ActionResult["code"], "done">, summary: string, data: Record<string, unknown> = {}): ActionResult => ({ ok: false, code, summary, data, undo_id: null });

/** Nothing has happened, because the model has filled something in wrongly. It calls it again, and nobody else has to know. */
export const again = (summary: string): ActionResult => not("failed", summary, { again: true });
/** It has worked, and there is something about it that the user has to hear. The sentence that the model had ready does not say so (7.6). */
export const telling = (result: ActionResult): ActionResult => ({ ...result, data: { ...result.data, tell: true } });
/** Whether a result belongs into the page "Activity": something was done, or was wanted and not done. A question to the user is neither. */
export const isActivity = ({ code, data }: ActionResult): boolean => code !== "needs_choice" && data["again"] !== true;

/** The question is on the card now. */
export const needsApproval = ({ code, data }: ActionResult): boolean => code === "waiting_for_user" && data["approval"] === true;

/** Sentences that only tell the model how to go on. They stand at the end. More than their first word counts, because a file can be called "Offer letter.pdf". */
const HINT = /^(?:Ask (?:whether|which|what|the user|them)\b|Say so\b|Do not call it\b|Offer (?:to|a web search)\b|Look for (?:it|the files)\b|If it is a website\b|After a yes\b|Write (?:it like |")|Try again )/;
const OF_THE_USER: [RegExp, string][] = [
  [/\bthe user's\b/g, "your"], [/\bThe user's\b/g, "Your"], [/\bthe user has\b/g, "you have"], [/\bThe user has\b/g, "You have"], [/\bthe user is\b/g, "you are"], [/\bThe user is\b/g, "You are"],
  [/\bthe user was\b/g, "you were"], [/\bThe user was\b/g, "You were"], [/\bthe user stops\b/g, "you stop"], [/\bthe user finds\b/g, "you find"], [/\bThe user finds\b/g, "You find"],
  [/\bthe user does\b/g, "you do"], [/\bThe user does\b/g, "You do"], [/\bthe user wants\b/g, "you want"], [/\bthe user works\b/g, "you work"], [/\bthe user asks\b/g, "you ask"], [/\bthe user themselves\b/g, "you"],
  [/\bThe user\b/g, "You"], [/\bthe user\b/g, "you"], [/\bThey can\b/g, "You can"], [/\bthey can\b/g, "you can"], [/\bthey have\b/g, "you have"], [/\bfor it themselves\b/g, "for it yourself"],
];
/** A summary speaks to the model about the user, and says what it can do next. This is what the user themselves reads. The app has the same for what it shows by itself. */
export const forTheUser = (summary: string): string => {
  const said = summary.split(/(?<=\. )/);
  while (said.length > 1 && HINT.test(said.at(-1)!)) said.pop();
  return OF_THE_USER.reduce((text, [theirs, yours]) => text.replace(theirs, yours), said.join("").trimEnd());
};

/** "1 reminder", "2 reminders". */
export const count = (number: number, one: string, many = `${one}s`): string => `${number} ${number === 1 ? one : many}`;
/** Long texts are cut at a word. */
export const cut = (text: string, most: number): string => {
  const plain = text.replace(/\s+/g, " ").trim();
  return plain.length <= most ? plain : `${plain.slice(0, most - 1).replace(/\s+\S*$/, "")}…`;
};
