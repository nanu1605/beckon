import type { MemoryParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult, Fact } from "../../../shared/generated/typescript/protocol.ts";
import type { Database } from "../db/database.ts";
import { Problem } from "../lib/problem.ts";
import { bestOf, find, meansAll } from "./match.ts";
import { asRead, asWritten, inTurns, type Reader, typed } from "./reader.ts";
import { count, cut, done, not } from "./results.ts";

/** What the assistant remembers about the user for good (10.3, action 31). Only what they have asked for, or said yes to. */

interface Row { id: string; text: string; created_at: Date }

const MOST = 200;
const LONGEST = 300;
/** What stands in many facts, and tells none from another. */
const IN_ALL = ["user", "i", "we", "remember", "remembered", "fact", "facts", "memory", "you", "know", "what", "yaad", "baat"];
/** So many go into every conversation. The others are there when the user asks for them. */
const IN_CONTEXT = 40;

/** Digits in a row, as they are written in groups. */
const DIGITS = /\d(?:[ -]?\d)+/g;
/** The check digit of payment cards. */
const isCard = (digits: string): boolean => digits.length >= 13 && digits.length <= 19 && [...digits].reverse().reduce((sum, digit, i) => sum + (i % 2 ? (Number(digit) * 2 > 9 ? Number(digit) * 2 - 9 : Number(digit) * 2) : Number(digit)), 0) % 10 === 0;
const SECRET_WORD = /(?<![\p{L}\p{M}])(?:passwords?|passcode|pass ?phrase|pass ?key|[mt]-?pin|pin(?: ?code| number)?|otp|cvv|cvc|(?:security|secret|atm|locker|door|gate|lock|unlock|entry|safe|recovery|backup|phone|mobile|laptop|pc|computer|tablet) (?:ka |ki |unlock |lock )?code|code (?:of|for) (?:the |my )?(?:phone|mobile|laptop|pc|computer|tablet|locker|door|gate|safe)|(?:ka|my|ki|gmail|google|facebook|instagram|bank|netflix|email|account) pass|(?:secret|api|security|recovery|wi-?fi|wifi|router) (?:ka |ki )?key|(?:wi-?fi|router) (?:ka |ki )?pass|pass(?=\s*(?:is|hai|है|=|:)?\s*(?:\S*\p{L}\S*\d|\S*\d\S*\p{L}|\d{6}))|पासवर्ड|पासकोड|एमपिन|टीपिन|पिन|ओटीपी|सीवीवी)(?![\p{L}\p{M}])/iu;
const ID_WORD = /(?<![\p{L}\p{M}])(?:aadha+r|pan(?: card| number)?|passport|voter|licen[cs]e|dl(?: number| no)?|driving|ssn|social security|आधार|पैन|पासपोर्ट)(?![\p{L}\p{M}])/iu;

/** With these words alone around it, a secret word says nothing secret: "I always forget my PIN", "I use a password manager". */
const HARMLESS = new Set(
  ("a an the i me my mine we our he his she her they their user user's users of for to in on at by with without from and or but not no never always often sometimes every each all any some same different new old strong weak long short " +
    "is are was were be has have had do does did don't doesn't can can't cannot could should would will want wants wanted wish wishes need needs like likes use uses used using keep keeps kept store stores stored save saves saved write writes wrote written " +
    "note notes noted share shares shared tell tells told give gives ask asks asked say says said forget forgets forgot forgotten remember remembers remembered remind change changes changed changing reset resets update updates updated lose loses lost " +
    "manager app apps account accounts wifi wi fi gmail email mail google facebook instagram bank atm card phone mobile laptop pc computer router office home work website websites online it them this that these those day days week weeks month months year years time times once twice " +
    "separate paper diary notebook drawer safe " +
    "mera meri mere main mujhe hum hamara user ka ki ke ko se me mein par aur ya hai hain tha thi ho hota hoti nahi nahin na mat hamesha baar har roz mahine mahina saal bhool bhul jata jati jaata jaati jaya karo karta karti karna badal badalta badalti badalna yaad rakhna rakhta rakhti rehta rehti " +
    "मेरा मेरी मेरे मैं मुझे हम हमारा का की के को से में पर और या है हैं था थी हो होता होती नहीं ना मत हमेशा बार हर रोज़ रोज महीने महीना साल भूल जाता जाती करो करता करती करना बदल बदलता बदलती बदलना याद रखना रखता रखती रहता रहती").split(" "));

/** One of them is "every three months". Three or more can be a PIN: "four eight two one". */
const NUMBERS = new Set(("zero one two three four five six seven eight nine ten twelve ek teen char chaar paanch panch chhe chhah saat aath nau das shunya " +
  "एक दो तीन चार पाँच पांच छह छः सात आठ नौ दस शून्य ज़ीरो जीरो").split(" "));

/** The PIN code of a place has six digits, and is no secret. */
const POSTAL = /(?<![\p{L}\p{M}])pin ?codes?(?![\p{L}\p{M}])\D{0,20}\d{3} ?\d{3}(?!\d)/giu;

/** Passwords, card numbers and ID numbers are never stored (10.3). "My PIN is 4821" has one, and "I always forget my PIN" has none. */
export const isSecret = (whole: string): boolean => {
  const text = whole.replace(POSTAL, " ");
  const numbers = (text.match(DIGITS) ?? []).map((found) => found.replace(/\D/g, ""));
  // One digit that was misheard makes it no other number.
  if (numbers.some((digits) => isCard(digits) || (digits.length >= 13 && digits.length <= 19 && /(?<![\p{L}\p{M}])(?:cards?|credit|debit|atm|visa|rupay|कार्ड|क्रेडिट|डेबिट)(?![\p{L}\p{M}])/iu.test(text)))) return true;
  if (/(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/i.test(text)) return true; // a PAN
  const together = text.replace(/[ -]/g, "");
  if (ID_WORD.test(text) && (/\d{6,}/.test(together) || /[A-Z]{5}\d{4}[A-Z]/i.test(together))) return true;
  // Like an Aadhaar number. A telephone number can have twelve digits too.
  if (numbers.some((digits) => digits.length === 12) && !/phone|mobile|call|whatsapp|\+ ?91|फ़?ोन|मोबाइल/iu.test(text)) return true;
  if (!SECRET_WORD.test(text)) return false;
  // People say a password in every order: "mera wifi ka password tiger hai", "tiger is my password". So any word that is not known to be
  // harmless could be it. One refusal too many costs less than a password that stands in every later conversation.
  const others = text.replace(new RegExp(SECRET_WORD.source, "giu"), " ").toLowerCase().normalize("NFC").replaceAll("\u2019", "'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
  const spoken = others.filter((word) => NUMBERS.has(word)).length;
  return spoken >= 3 || others.some((word) => !HARMLESS.has(word) && !NUMBERS.has(word));
};

/** Two facts that differ only in their signs are the same. */
const plain = (one: string): string => one.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
/** Why something can't be remembered, whoever asks for it. `all` is what is remembered already. */
const wrongWith = (fact: string, all: Row[]): "secret" | "known" | "full" | undefined =>
  isSecret(fact) ? "secret" : all.some(({ text }) => plain(text) === plain(fact)) ? "known" : all.length >= MOST ? "full" : undefined;
/** The same for the page, where the user reads what to do about it. */
const ON_THE_PAGE = {
  secret: [400, "I never store passwords, PINs, card numbers or ID numbers. Leave that part out."],
  known: [409, "I remember that already."],
  full: [409, `I already remember ${MOST} things. Delete some of them first.`],
} as const;
const problem = (wrong: keyof typeof ON_THE_PAGE): Problem => new Problem(ON_THE_PAGE[wrong][0], wrong, ON_THE_PAGE[wrong][1]);
const gone = (): Problem => new Problem(404, "not_found", "This is not there any more.");

export class Facts {
  readonly #database: Database;
  readonly #onChange: (userId: string) => void;

  constructor(database: Database, onChange: (userId: string) => void = () => undefined) {
    this.#database = database;
    this.#onChange = onChange;
  }

  async act(userId: string, { op, text = "" }: MemoryParameters, asked: boolean): Promise<ActionResult> {
    const fact = cut(text, LONGEST);
    if ((op === "remember" || op === "forget") && !fact) return not("needs_choice", `It is not clear what to ${op}. Ask the user.`);
    switch (op) {
      case "remember": return this.#remember(userId, fact, asked);
      case "recall": return this.#recall(userId, fact);
      case "forget": return this.#forget(userId, fact);
      case "list": return this.#recall(userId, "");
    }
  }

  async #remember(userId: string, fact: string, asked: boolean): Promise<ActionResult> {
    switch (wrongWith(fact, await this.all(userId))) {
      case "secret": return not("not_supported", "It was not saved, because passwords, PINs, card numbers and ID numbers are never stored.");
      case "known": return done("That is remembered already.", { fact });
      case "full": return not("failed", `There are already ${MOST} things to remember. Some have to be forgotten first.`);
      case undefined:
    }
    await this.#insert(userId, fact, asked);
    return done("It is remembered.", { fact });
  }

  async #insert(userId: string, fact: string, asked: boolean): Promise<Row> {
    const { rows } = await this.#database.query<Row>("INSERT INTO memories (user_id, text, source) VALUES ($1, $2, $3) RETURNING id, text, created_at", [userId, fact, asked ? "asked" : "confirmed"]);
    this.#onChange(userId);
    return rows[0]!;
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
    const { sure, near } = everything ? { sure: all, near: [] } : find(about, all, ({ text }) => text, IN_ALL);
    const meant = sure.length > 0 ? sure : near;
    if (meant.length === 0) return not("not_found", "Nothing is remembered about that.");
    // What only comes near is not what was meant, and what is forgotten does not come back.
    if (sure.length === 0) return not("needs_choice", `Nothing was forgotten. ${meant.length === 1 ? "Only this comes near. Ask whether it is meant." : "These come near. Ask which one is meant."}`, { options: meant.slice(0, 10).map(({ text }) => text) });
    if (meant.length > 1 && !everything) return not("needs_choice", `${meant.length} things fit. Nothing was forgotten. Ask which one is meant.`, { options: meant.slice(0, 10).map(({ text }) => text) });
    await this.#database.query("DELETE FROM memories WHERE user_id = $1 AND id = ANY($2)", [userId, meant.map(({ id }) => id)]);
    this.#onChange(userId);
    // The page "Activity" keeps this sentence for 30 days, so what was forgotten does not stand in it.
    return done(everything ? (meant.length === 1 ? "The one thing that was remembered is forgotten." : `All ${meant.length} things are forgotten.`) : "It is forgotten.", everything ? {} : { forgotten: cut(meant[0]!.text, 120) });
  }

  async all(userId: string): Promise<Row[]> {
    const { rows } = await this.#database.query<Row>("SELECT id, text, created_at FROM memories WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2", [userId, MOST]);
    return rows;
  }

  /** For every conversation (A.4). */
  async forContext(userId: string): Promise<string[]> { return (await this.all(userId)).slice(0, IN_CONTEXT).map(({ text }) => text); }

  // -- By hand, on the page "Memory" (13.4) ---------------------------------------------------------

  async page(userId: string, reader: Reader): Promise<Fact[]> { return inTurns(await this.all(userId), (one) => onThePage(one, reader)); }

  /** `told` is what the assistant has to know of it. What is there already is not written down twice. */
  async add(userId: string, text: string, reader: Reader): Promise<{ fact: Fact; told?: string }> {
    const fact = typed(text, LONGEST);
    if (!plain(fact)) throw new Problem(400, "no_text", "Write down what I should remember.");
    const all = await this.all(userId);
    const wrong = wrongWith(fact, all);
    if (wrong === "known") return { fact: onThePage(all.find((one) => plain(one.text) === plain(fact))!, reader) };
    if (wrong) throw problem(wrong);
    return { fact: onThePage(await this.#insert(userId, fact, true), reader), told: `You have just written down something for me to remember: "${quoted(fact)}".` };
  }

  async change(userId: string, id: string, text: string, reader: Reader): Promise<{ fact: Fact; told?: string }> {
    const all = await this.all(userId);
    const was = all.find((one) => one.id === id);
    if (!was) throw gone();
    const fact = asWritten(text, was.text, LONGEST, reader);
    if (fact === was.text) return { fact: onThePage(was, reader) };
    if (!plain(fact)) throw new Problem(400, "no_text", "Write down what I should remember, or delete it.");
    const wrong = wrongWith(fact, all.filter((one) => one !== was));
    if (wrong) throw problem(wrong);
    const { rows } = await this.#database.query<Row>("UPDATE memories SET text = $3 WHERE user_id = $1 AND id = $2 RETURNING id, text, created_at", [userId, id, fact]);
    if (!rows[0]) throw gone();
    this.#onChange(userId);
    return { fact: onThePage(rows[0], reader), told: `You have just corrected something that I remember about you, and now it is: "${quoted(fact)}".` };
  }

  /** What was forgotten is not named, because this sentence stays in the conversation for 30 days. */
  async remove(userId: string, id: string): Promise<{ told: string }> {
    const { rowCount } = await this.#database.query("DELETE FROM memories WHERE user_id = $1 AND id = $2", [userId, id]);
    if (!rowCount) throw gone();
    this.#onChange(userId);
    return { told: "You have just deleted one of the things that I remembered about you, so I do not use it any more." };
  }

  async removeAll(userId: string): Promise<{ told?: string }> {
    const { rowCount } = await this.#database.query("DELETE FROM memories WHERE user_id = $1", [userId]);
    if (!rowCount) return {};
    this.#onChange(userId);
    return { told: "You have just deleted everything that I remembered about you, so I do not use any of it any more." };
  }
}

const quoted = (text: string): string => text.replaceAll('"', "'");
const onThePage = ({ id, text, created_at }: Row, reader: Reader): Fact => ({ id, text: asRead(text, LONGEST, reader), created_at: created_at.toISOString() });
