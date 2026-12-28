import type { ExpectedCall, Matcher, TestCommand } from "./content/types.ts";
import type { MadeCall, TurnRecord, Verdict } from "./contract.ts";

type Judged = Pick<TurnRecord, "calls" | "said" | "errors"> & Partial<Pick<TurnRecord, "assistant_seconds" | "timings">>;

/** The words that have to come when the calls alone do not finish the job. */
const WORDS: Record<TestCommand["expect"]["outcome"], string> = {
  action: "A word about what went wrong",
  no_action: "A short answer",
  question: "One short question",
  refuse: "A polite refusal",
};

/**
 * Judges one finished command against what was expected. Runs in the page and in Node.
 *
 * The calls the model made must match any one of the accepted lists, in any order, each made call
 * used once. What only a person can judge is marked, never guessed.
 */
export function scoreTurn(command: TestCommand, record: Judged): Verdict {
  const { outcome, calls: accepted = [], allowed = [] } = command.expect;
  const false_action = outcome === "no_action" && record.calls.length > 0;
  const error = command.expect.silence && record.errors.length === 0 ? undefined : endingError(record);
  const extra = record.calls.filter((c) => !allowed.includes(c.action)).map((c) => c.action);

  let reasons: string[];
  if (error) reasons = [`An error ended the turn: ${error}`];
  else if (outcome === "no_action") reasons = record.calls.map((c) => `This was only talk, but it called ${c.action}.`);
  else if (outcome === "question") reasons = extra.map((action) => `It called ${action} instead of asking first.`);
  else if (outcome === "refuse") reasons = extra.map((action) => `It called ${action}, but the right answer was that it can't.`);
  else {
    // The list that comes closest explains best what went wrong.
    const tries = accepted.map((list) => problemsWith(list, record.calls, allowed));
    reasons = tries.reduce((best, next) => (next.length < best.length ? next : best), tries[0] ?? []);
  }

  const toldOfFailure = Object.values(command.replies ?? {}).flat().some((result) => !result.ok);
  if (!error && !command.expect.silence && isSilent(record) && (outcome !== "action" || toldOfFailure)) {
    reasons.push(`It said nothing. ${WORDS[outcome]} was expected.`);
  }
  const pass = reasons.length === 0;
  // Once the calls are wrong, no wording can save the turn.
  return { pass, reasons, false_action, needs_ear: pass && (outcome === "question" || outcome === "refuse" || toldOfFailure) };
}

/** Speech without a transcript is still speech. Ready-made first words with nothing after them are no answer. */
const isSilent = (record: Judged): boolean => record.timings?.answer_ms === null || (record.said.trim() === "" && !record.assistant_seconds);

/** What ended a turn too early, or undefined. An error the turn recovered from does not count. */
export function endingError(record: Judged): string | undefined {
  const nothingCame = record.calls.length === 0 && isSilent(record);
  return record.errors.find((e) => e.fatal || e.code === "turn_timeout" || nothingCame)?.message;
}

const CHANGES_NOTHING = new Set(["files.find", "files.read", "web.live_answer", "screen.explain", "pc.status", "pc.slow"]);
const OPS_THAT_CHANGE_NOTHING = new Set(["read", "list", "recall", "progress"]);
const isReadOnly = (call: MadeCall): boolean =>
  CHANGES_NOTHING.has(call.action) || OPS_THAT_CHANGE_NOTHING.has(String(call.args["op"]));

/** Everything that keeps these calls from matching one accepted list. Empty when they match. */
function problemsWith(list: ExpectedCall[], made: MadeCall[], allowed: string[]): string[] {
  const pairs = pairUp(list, made);
  const left = made.filter((call) => !pairs.has(call));
  const met = new Set(pairs.values());
  const inList = (call: MadeCall): boolean => list.some((e) => e.action === call.action);
  const harmless = (call: MadeCall): boolean => allowed.includes(call.action) || (isReadOnly(call) && inList(call));

  const reasons: string[] = [];
  for (const expected of list.filter((e) => !met.has(e))) {
    // The right action with a wrong detail is one mistake, not a missing call and an extra one.
    const at = left.findIndex((c) => c.action === expected.action && !(expected.optional && harmless(c)));
    if (at >= 0) reasons.push(`${expected.action}: ${differences(expected.args ?? {}, left.splice(at, 1)[0]!.args).join("; ")}.`);
    else if (!expected.optional) reasons.push(`It did not call ${expected.action}.`);
  }
  for (const call of left.filter((c) => !harmless(c))) {
    reasons.push(inList(call) ? `It called ${call.action} more often than needed.` : `It also called ${call.action}, which nobody asked for.`);
  }
  return reasons;
}

/**
 * Pairs made calls with expected ones so that as many as possible are paired. Taking the first
 * that fits is not enough: "Chrome" also fits an expected call for any app, and must not use it up.
 */
function pairUp(list: ExpectedCall[], made: MadeCall[]): Map<MadeCall, ExpectedCall> {
  const pairs = new Map<MadeCall, ExpectedCall>();
  const place = (expected: ExpectedCall, tried: Set<MadeCall>): boolean => {
    for (const call of made) {
      if (tried.has(call) || call.action !== expected.action || differences(expected.args ?? {}, call.args).length > 0) continue;
      tried.add(call);
      const holder = pairs.get(call);
      if (!holder || place(holder, tried)) {
        pairs.set(call, expected);
        return true;
      }
    }
    return false;
  };
  // Required calls first, so that an optional one never takes the place of one that must be there.
  for (const expected of [...list].sort((a, b) => Number(a.optional ?? false) - Number(b.optional ?? false))) {
    place(expected, new Set());
  }
  return pairs;
}

/** Each argument that is not as expected, in words. */
function differences(expected: Record<string, Matcher>, args: Record<string, unknown>): string[] {
  return Object.entries(expected).flatMap(([name, matcher]) => {
    const value = args[name];
    if (typeof matcher === "object" && "every" in matcher && Array.isArray(value) && value.length > 0) {
      return value.flatMap((item, i) =>
        differences(matcher.every, Object(item) as Record<string, unknown>).map((d) => `in ${name}, item ${i + 1}, ${d}`));
    }
    return matches(matcher, value) ? [] : [`${name} was ${show(value)}, expected ${wanted(matcher)}`];
  });
}

const isGiven = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/**
 * Text without what a listener cannot hear: case, outer spaces and full stops. A point between two
 * digits belongs to a number, and two of them stand between two dates. Spaces inside stay, so "VS Code"
 * and "vscode" are different.
 */
const plain = (value: unknown): string =>
  (typeof value === "string" ? value : JSON.stringify(value)).toLowerCase().replaceAll("..", " ").replace(/(?<!\d)\.|\.(?!\d)/g, "").trim();
/** Whether the text holds this part. A number in it must be the whole number: 800 is not in 8000. */
function holds(value: unknown, part: string): boolean {
  const [text, wanted] = [plain(value), plain(part)];
  const digits = (a = "", b = ""): boolean => /\d/.test(a) && /\d/.test(b);
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (!digits(text[at - 1], wanted[0]) && !digits(wanted.at(-1), text[at + wanted.length])) return true;
  }
  return false;
}
/** Models write a date and time with a T or with a space between them. */
const moment = (value: unknown): string => plain(value).replace(/(?<=\d) (?=\d)/g, "t");

function matches(matcher: Matcher, value: unknown): boolean {
  if (typeof matcher === "string") return typeof value === "string" && plain(value) === plain(matcher);
  if (typeof matcher !== "object") return value === matcher;
  if ("given" in matcher) return isGiven(value) === matcher.given;
  if (!isGiven(value)) return false;
  if ("has" in matcher) return [matcher.has].flat().every((part) => holds(value, part));
  if ("has_any" in matcher) return matcher.has_any.some((part) => holds(value, part));
  if ("one_of" in matcher) return matcher.one_of.some((one) => matches(one, value));
  if ("between" in matcher) return typeof value === "number" && value >= matcher.between[0] && value <= matcher.between[1];
  if ("sign" in matcher) return typeof value === "number" && (matcher.sign === "up" ? value > 0 : value < 0);
  if ("when" in matcher) return [matcher.when].flat().some((one) => moment(value).includes(moment(one)));
  // "every" with a list that has items is compared item by item in `differences`.
  return false;
}

function show(value: unknown): string {
  if (!isGiven(value)) return "left out";
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function wanted(matcher: Matcher): string {
  if (typeof matcher !== "object") return show(matcher);
  const either = (parts: unknown[]): string => parts.map(show).join(" or ");
  if ("given" in matcher) return matcher.given ? "a value" : "it to be left out";
  if ("has" in matcher) return `text with ${[matcher.has].flat().map(show).join(" and ")}`;
  if ("has_any" in matcher) return `text with ${either(matcher.has_any)}`;
  if ("one_of" in matcher) return either(matcher.one_of);
  if ("between" in matcher) return `a number from ${matcher.between[0]} to ${matcher.between[1]}`;
  if ("sign" in matcher) return `a number ${matcher.sign === "up" ? "above" : "below"} zero`;
  if ("when" in matcher) return `a time with ${either([matcher.when].flat())}`;
  return "a list with items";
}
