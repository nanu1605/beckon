import type { MemoryParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { bestOf, meansAll } from "./match.ts";
import { count, cut, done, not } from "./results.ts";

/** What the assistant remembers about the user for good (10.3, action 31). Only what they have asked for, or said yes to. */

interface Row { id: string; text: string }

const MOST = 200;
const LONGEST = 300;
/** So many go into every conversation. The others are there when the user asks for them. */
const IN_CONTEXT = 40;

/** Digits in a row, as they are written in groups. */
const DIGITS = /\d(?:[ -]?\d)+/g;
/** The check digit of payment cards. */
const isCard = (digits: string): boolean => digits.length >= 13 && digits.length <= 19 && [...digits].reverse().reduce((sum, digit, i) => sum + (i % 2 ? (Number(digit) * 2 > 9 ? Number(digit) * 2 - 9 : Number(digit) * 2) : Number(digit)), 0) % 10 === 0;
const SECRET_WORD = /(?<![\p{L}\p{M}])(?:passwords?|passcode|pass ?phrase|pin(?: ?code| number)?|otp|cvv|cvc|security code|secret key|api key|पासवर्ड|पिन|ओटीपी|सीवीवी)(?![\p{L}\p{M}])/iu;
const ID_WORD = /(?<![\p{L}\p{M}])(?:aadha+r|pan(?: card| number)?|passport|voter|licen[cs]e|ssn|social security|आधार|पैन|पासपोर्ट)(?![\p{L}\p{M}])/iu;

/** The PIN code of a place has six digits, and is no secret. */
const POSTAL = /(?<![\p{L}\p{M}])pin ?codes?(?![\p{L}\p{M}])\D{0,20}\d{3} ?\d{3}(?!\d)/giu;

/** Passwords, card numbers and ID numbers are never stored (10.3). "My PIN is 4821" has one, and "I always forget my PIN" has none. */
export const isSecret = (whole: string): boolean => {
  const text = whole.replace(POSTAL, " ");
  const numbers = (text.match(DIGITS) ?? []).map((found) => found.replace(/\D/g, ""));
  if (numbers.some(isCard)) return true;
  if (/(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/i.test(text)) return true; // a PAN
  if (ID_WORD.test(text) && /\d{6,}/.test(text.replace(/[ -]/g, ""))) return true;
  // Like an Aadhaar number. A telephone number can have twelve digits too.
  if (numbers.some((digits) => digits.length === 12) && !/phone|mobile|call|whatsapp|\+ ?91|फ़?ोन|मोबाइल/iu.test(text)) return true;
  if (!SECRET_WORD.test(text)) return false;
  // The secret itself stands behind the word: digits, or one word after "is", "hai" or a colon.
  return /\d{3,}/.test(text) || /(?:password|passcode|pass ?phrase|key|पासवर्ड)\S* (?:for .{1,40} )?(?:is|hai|:|=|है) *\S+/iu.test(text);
};

export class Facts {
  readonly #database: Database;

  constructor(database: Database) { this.#database = database; }

  async act(userId: string, { op, text = "" }: MemoryParameters, asked: boolean): Promise<ActionResult> {
    const fact = cut(text, LONGEST);
    if ((op === "remember" || op === "forget") && !fact) return not("failed", `It is not clear what to ${op}. Ask the user.`);
    switch (op) {
      case "remember": return this.#remember(userId, fact, asked);
      case "recall": return this.#recall(userId, fact);
      case "forget": return this.#forget(userId, fact);
      case "list": return this.#recall(userId, "");
    }
  }

  async #remember(userId: string, fact: string, asked: boolean): Promise<ActionResult> {
    if (isSecret(fact)) return not("not_supported", "It was not saved, because passwords, PINs, card numbers and ID numbers are never stored.");
    const all = await this.all(userId);
    const plain = (one: string): string => one.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
    if (all.some((one) => plain(one.text) === plain(fact))) return done("That is remembered already.", { fact });
    if (all.length >= MOST) return not("failed", `There are already ${MOST} things to remember. Some have to be forgotten first.`);
    await this.#database.query("INSERT INTO memories (user_id, text, source) VALUES ($1, $2, $3)", [userId, fact, asked ? "asked" : "confirmed"]);
    return done("It is remembered.", { fact });
  }

  async #recall(userId: string, about: string): Promise<ActionResult> {
    const all = await this.all(userId);
    const meant = about && !meansAll(about) ? bestOf(about, all, ({ text }) => text) : all;
    if (meant.length === 0) return not("not_found", all.length === 0 ? "Nothing is remembered yet." : "Nothing is remembered about that.");
    return done(`${count(meant.length, "thing is", "things are")} remembered${about && meant !== all ? " about that" : ""}.`, { facts: meant.slice(0, 50).map(({ text }) => text) });
  }

  async #forget(userId: string, about: string): Promise<ActionResult> {
    const all = await this.all(userId);
    const everything = meansAll(about);
    const meant = everything ? all : bestOf(about, all, ({ text }) => text);
    if (meant.length === 0) return not("not_found", "Nothing is remembered about that.");
    if (meant.length > 1 && !everything) return not("needs_choice", `${meant.length} things fit. Ask which one is meant.`, { options: meant.slice(0, 10).map(({ text }) => text) });
    await this.#database.query("DELETE FROM memories WHERE user_id = $1 AND id = ANY($2)", [userId, meant.map(({ id }) => id)]);
    return done(everything ? `All ${meant.length} things are forgotten.` : `"${cut(meant[0]!.text, 120)}" is forgotten.`);
  }

  async all(userId: string): Promise<Row[]> {
    const { rows } = await this.#database.query<Row>("SELECT id, text FROM memories WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2", [userId, MOST]);
    return rows;
  }

  /** For every conversation (A.4). */
  async forContext(userId: string): Promise<string[]> { return (await this.all(userId)).slice(0, IN_CONTEXT).map(({ text }) => text); }
}
