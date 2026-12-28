import { randomUUID } from "node:crypto";
import type { MemoryParameters, RemindersParameters, RoutinesParameters } from "../../../shared/generated/typescript/actions.ts";
import type { ActionResult, Source, WebSource } from "../../../shared/generated/typescript/protocol.ts";
import type { Log } from "../lib/log.ts";
import { isHindi } from "../voice/language.ts";
import { romanise } from "../lib/romanise.ts";
import type { Kind } from "../usage/usage.ts";
import type { ProviderUsage, ToolDefinition } from "../voice/provider.ts";
import type { Activity } from "./activity.ts";
import { type Action, actionOf, TOOLS, wrongWith } from "./catalogue.ts";
import type { Facts } from "./facts.ts";
import type { Helpers } from "./helpers.ts";
import { fromOutside, isNamedBy, isYes, plainAddress, siteOf, wantsEnter } from "./outside.ts";
import { wantsMore } from "./more.ts";
import type { Reminders } from "./reminders.ts";
import type { Content, Requests } from "./requests.ts";
import { count, cut, done, not } from "./results.ts";
import type { Routine, Routines } from "./routines.ts";
import { addressOf } from "./sites.ts";

/** Something that the assistant wants done, and who has asked for it. */
export interface Wish {
  userId: string;
  timeZone: string;
  city?: string | undefined;
  /** The conversation it belongs to. A routine that runs by itself has an id of its own. */
  conversationId: string;
  source: Source;
  /** The name of the tool, as the model knows it, and what it has written for it. */
  tool: string;
  parameters: Record<string, unknown>;
  unreadable?: true;
  /** What the user has said or typed in this turn, and everything before it that is still known. */
  words: string;
  before: string;
  /** The user reads Hindi in Roman letters (7.3). */
  roman: boolean;
  /** Text from outside is in play (10.4). */
  outside: boolean;
  /** Addresses that a search of the server has brought. */
  links: ReadonlySet<string>;
  signal?: AbortSignal;
  /** Something was paid for. */
  spent: (kind: Kind, provider: string, usage: ProviderUsage) => void;
}

export interface Outcome {
  result: ActionResult;
  /** The user has to approve it first, and this brings how it has ended. */
  later?: Promise<ActionResult>;
  /** The answer in finished words. The user wants nothing else, so it can be spoken as it is. */
  say?: string;
  /** The result holds text from outside. */
  outside?: true;
  /** For the screen: where an answer comes from. */
  sources?: WebSource[];
  /** How long the user had waited when it was done, as the PC has measured it. */
  waitedMs?: number;
}

export interface DeskParts {
  log: Log;
  requests: Requests;
  /** The PC of a user that can act now. */
  pcOf(userId: string): string | undefined;
  activity: Activity;
  reminders: Reminders;
  facts: Facts;
  routines: Routines;
  helpers: Helpers;
}

/**
 * The model writes Hindi in its own letters, because the voices need that. Whatever the user reads in a chat, a note or an email is in the
 * letters that they have chosen. A document in Hindi stays as it is, and so does anything that they want "in Hindi".
 */
const READ_BY_THE_USER: Record<string, string[]> = { type_text: ["text"], clipboard: ["text"], "create.note": ["title", "text", "append_to"], "create.email_draft": ["subject", "body"] };
const IN_HINDI = /hindi|devanagari|हिंदी|हिन्दी|देवनागरी/iu;
/** Most files have names in Roman letters, also those of a "बिजली का बिल". */
const LOOKED_FOR: Record<string, string[]> = { "files.find": ["query"], "app.open": ["name"], "app.close": ["name"], "app.switch": ["name"] };
const inRoman = (parameters: Record<string, unknown>, names: string[] = []): Record<string, unknown> =>
  Object.fromEntries(Object.entries(parameters).map(([name, value]) => [name, names.includes(name) && typeof value === "string" ? romanise(value) : value]));

const finished = (words: string, say: string): { say?: string } => (wantsMore(words) ? {} : { say });

/** Of these, a routine that has run by itself tells the user something. */
const TELLS = new Set(["web.live_answer", "reminders", "memory", "pc.status", "pc.slow", "files.find"]);

/** More than this in a minute is no wish of a user (17.4). */
const MOST_IN_A_MINUTE = 60;
/** What the user has been asked, before something is remembered while text from outside is in play, counts for this long. */
const ASKED_MS = 3 * 60_000;
/** If the user wants something done with a document or a copied text, it goes into the conversation as it is, up to this many letters. */
const SHORT_TEXT = 6_000;

/** Runs what the model has called: here, or on the user's PC. Everything goes into the page "Activity" (10.4, 12.1). */
export class Desk {
  readonly #parts: DeskParts;
  readonly #counts = new Map<string, { since: number; count: number }>();
  /** The exact words that a user was asked about, by conversation. */
  readonly #asked = new Map<string, { what: string; at: number }>();

  constructor(parts: DeskParts) { this.#parts = parts; }

  get tools(): ToolDefinition[] { return TOOLS; }

  /** Whether there is a PC that can do something now. Without it, the assistant can only talk. */
  mayAct(userId: string): boolean { return this.#parts.pcOf(userId) !== undefined; }

  /** What there is to say about today in a greeting (7.4). */
  today(userId: string, timeZone: string): Promise<string[]> { return this.#parts.reminders.today(userId, timeZone); }

  /** What the assistant has to know in every conversation (A.4). */
  async known(userId: string): Promise<{ facts: string[]; routines: { name: string; phrases: string[] }[] }> {
    const [facts, routines] = await Promise.all([this.#parts.facts.forContext(userId), this.#parts.routines.all(userId)]);
    return { facts, routines: routines.map(({ name, phrases }) => ({ name, phrases })) };
  }

  /** The user says stop: what waits for an approval or counts down is cancelled. */
  cancel(userId: string): void { this.#parts.requests.cancel(userId); }

  /** It never fails: whatever goes wrong is a result, from which the assistant speaks. */
  async run(wish: Wish): Promise<Outcome> {
    const action = actionOf(wish.tool);
    if (!action) return { result: not("not_supported", "There is no such action, so nothing was done.") };
    // Nothing has happened, so this is nobody's activity. The model gets another chance.
    const wrong = wish.unreadable ? "they are no JSON" : wrongWith(action, wish.parameters);
    if (wrong) return { result: not("failed", `Nothing was done, because the parameters do not fit: ${wrong}.`) };
    if (this.#tooMany(wish.userId)) return { result: not("failed", "Nothing was done, because these were too many actions in a short time.") };
    let outcome: Outcome;
    try {
      outcome = action.runs_on === "server" ? await this.#here(action, wish) : await this.#there(action, wish);
    } catch (err) {
      this.#parts.log.error({ err, code: action.id }, "actions.failed");
      outcome = { result: not("failed", "Something went wrong on the server, so it was not done.") };
    }
    // How it ends is what counts. Until the user has approved it, nothing has happened.
    void (outcome.later ?? Promise.resolve(outcome.result)).then((result) => this.#parts.activity.write(wish.userId, wish.source, action.id, result)).catch((err: unknown) => this.#parts.log.error({ err }, "actions.not_written"));
    return outcome;
  }

  #tooMany(userId: string): boolean {
    const now = performance.now();
    const known = this.#counts.get(userId);
    const counted = known && now - known.since < 60_000 ? known : { since: now, count: 0 };
    counted.count += 1;
    this.#counts.set(userId, counted);
    return counted.count > MOST_IN_A_MINUTE;
  }

  // -- Here -------------------------------------------------------------------------------------

  async #here({ id }: Action, wish: Wish): Promise<Outcome> {
    const { reminders, facts, routines } = this.#parts;
    const { userId, timeZone, parameters } = wish;
    switch (id) {
      case "reminders": return { result: await reminders.act(userId, timeZone, parameters as unknown as RemindersParameters) };
      case "memory": {
        const fact = parameters as unknown as MemoryParameters;
        const question = fact.op === "remember" ? this.#mustAsk(wish, `remember: ${fact.text}`, `"${cut(fact.text ?? "", 200)}"`) : undefined;
        return { result: question ?? (await facts.act(userId, fact, !isYes(wish.words))) };
      }
      case "routines": {
        const routine = parameters as unknown as RoutinesParameters;
        if (routine.op === "run") return this.#runByName(wish, routine.name ?? "");
        const question = routine.op === "create" || routine.op === "update" ? this.#mustAsk(wish, `routine: ${JSON.stringify([routine.name, routine.schedule, routine.steps])}`, `the routine ${cut(routine.name ?? "", 60)} with ${(routine.steps ?? []).map(({ action }) => action).join(", ")}`) : undefined;
        return { result: question ?? (await routines.act(userId, timeZone, routine)) };
      }
      case "web.live_answer": return this.#lookUp(wish, String(parameters["question"]));
      default: return { result: not("not_supported", "This does not work yet.") };
    }
  }

  /**
   * A hidden order in a text could have something false remembered for good, or make a routine. So as long as such text is in play, the
   * user first hears what exactly is to be saved, and says yes to it.
   */
  #mustAsk({ outside, conversationId, words }: Wish, what: string, shown: string): ActionResult | undefined {
    if (!outside) return undefined;
    const asked = this.#asked.get(conversationId);
    this.#asked.delete(conversationId);
    if (asked?.what === what && performance.now() - asked.at < ASKED_MS && isYes(words)) return undefined;
    this.#asked.set(conversationId, { what, at: performance.now() });
    return not("needs_choice", `Nothing is saved yet. Ask the user whether exactly this is to be saved, in these words: ${shown}. After a yes, call this again with the same words.`);
  }

  async #lookUp({ userId, timeZone, city, words, spent }: Wish, question: string): Promise<Outcome> {
    const { live } = this.#parts.helpers;
    if (!live) return { result: not("not_supported", "Looking things up on the web does not work here yet.") };
    const answer = await live({ userId, question, hindi: isHindi(words), timeZone, city, spent: (provider, usage) => spent("live", provider, usage) });
    if (!("say" in answer)) return { result: answer };
    const { say, sources, found } = answer;
    const data = { ...fromOutside(say, "the web"), sources: sources.map(({ title, url }) => ({ name: title, link: url })) };
    return { result: found ? done(`Found an answer from ${count(sources.length, "source")}.`, data) : not("not_found", "The web did not give an answer.", data), ...finished(words, say), outside: true, sources };
  }

  // -- Routines ---------------------------------------------------------------------------------

  async #runByName(wish: Wish, name: string): Promise<Outcome> {
    const found = await this.#parts.routines.find(wish.userId, name);
    return "ok" in found ? { result: found } : this.routine(found, wish);
  }

  /** A routine at its time. Returns what the user should hear about it, if there is anything. */
  async atItsTime(routine: Routine, late: boolean, user: Pick<Wish, "timeZone" | "city" | "roman" | "spent">): Promise<string | undefined> {
    const { activity } = this.#parts;
    const why = late ? "the server was off at its time" : this.mayAct(routine.user_id) ? undefined : "the PC was not connected";
    if (why) {
      await activity.write(routine.user_id, "routine", "routines", not("offline", `The routine ${routine.name} did not run, because ${why}.`));
      return undefined;
    }
    const { result } = await this.routine(routine, { ...user, userId: routine.user_id, conversationId: `routine-${randomUUID()}`, source: "routine", words: "", before: "", outside: false, links: new Set() });
    await activity.write(routine.user_id, "routine", "routines", result);
    const results = result.data["results"] as { action: string; ok: boolean }[];
    return results.some(({ action, ok }) => !ok || TELLS.has(action)) ? JSON.stringify(results.filter(({ action, ok }) => !ok || TELLS.has(action))) : undefined;
  }

  /** Runs one action after another. One that fails does not hold up the others. */
  async routine({ name, steps }: Routine, wish: Omit<Wish, "tool" | "parameters">): Promise<Outcome> {
    const results: { action: string; result: ActionResult }[] = [];
    let [outside, waits] = [false, 0];
    for (const { action, parameters } of steps) {
      const outcome = await this.run({ ...wish, source: "routine", tool: action.replaceAll(".", "_"), parameters, outside: wish.outside || outside });
      outside ||= outcome.outside ?? false;
      if (outcome.later) waits += 1;
      results.push({ action, result: outcome.result });
    }
    const worked = results.filter(({ result }) => result.ok).length;
    const missed = results.filter(({ result }) => !result.ok && result.code !== "waiting_for_user");
    const data = { results: results.map(({ action, result: { ok, summary, data } }) => ({ action, ok, summary, ...(Object.keys(data).length ? { data } : {}) })) };
    const summary = `The routine ${name} ran: ${worked === steps.length ? `all ${count(steps.length, "action")} worked` : `${worked} of ${count(steps.length, "action")} worked`}.${waits ? ` ${count(waits, "action")} still ${waits === 1 ? "needs" : "need"} the user's approval on the card.` : ""}${missed[0] ? ` ${missed[0].result.summary}` : ""}`;
    return { result: worked === 0 && !waits ? not("failed", summary, data) : done(summary, data), ...(outside ? { outside } : {}) };
  }

  // -- On the PC --------------------------------------------------------------------------------

  async #there(action: Action, asked: Wish): Promise<Outcome> {
    const pc = this.#parts.pcOf(asked.userId);
    if (!pc) return { result: not("offline", "The PC is not connected, so it was not done.") };
    const roman = [...(LOOKED_FOR[action.id] ?? []), ...(asked.roman && !IN_HINDI.test(asked.words) ? (READ_BY_THE_USER[action.id] ?? []) : [])];
    const wish = roman.length ? { ...asked, parameters: inRoman(asked.parameters, roman) } : asked;
    switch (action.id) {
      case "web.open": return this.#open(pc, wish);
      case "web.search_play": return this.#play(pc, wish);
      case "app.open": return this.#ask(pc, action.id, wish, wish.parameters, { mustAsk: this.#mustAskFor(String(wish.parameters["target"] ?? ""), wish) });
      case "type_text": return this.#type(pc, wish, String(asked.parameters["text"]));
      case "system.media": {
        const outcome = await this.#ask(pc, action.id, wish, wish.parameters);
        // What a song or a film is called comes from a stranger.
        const { title, ...data } = outcome.result.data;
        return typeof title === "string" ? { ...outcome, result: { ...outcome.result, data: { ...data, ...fromOutside(title, "the player") } } } : outcome;
      }
      case "screen.explain": return this.#look(pc, wish);
      case "files.read": return this.#read(pc, action.id, wish, "a document");
      case "clipboard": return wish.parameters["op"] === "read" ? this.#read(pc, action.id, wish, "the clipboard") : this.#ask(pc, action.id, wish, wish.parameters);
      default: return this.#ask(pc, action.id, wish, wish.parameters);
    }
  }

  /** Sends it to the PC. If the user has to approve it, that is the result for now. */
  async #ask(pc: string, action: string, { userId, conversationId, source, outside }: Wish, parameters: Record<string, unknown>, more: { mustAsk?: string | undefined; onContent?: (content: Content, signal: AbortSignal) => Promise<ActionResult | undefined> } = {}): Promise<Outcome & { content?: Content }> {
    const first = await this.#parts.requests.ask(pc, { userId, conversationId, source, action, parameters, outside, ...more });
    if ("approval" in first) {
      return { result: not("waiting_for_user", "Nothing is done yet: the user has to approve it on the card on the screen, by holding the button. A spoken yes does not count.", { approval: true }), later: first.later };
    }
    const { result, content, waitedMs } = first;
    return { result, ...(content ? { content } : {}), ...(waitedMs === undefined ? {} : { waitedMs }) };
  }

  /** An address can carry away what was read before. So the user has to have named it, or a search has brought it, or they are asked (17.2). */
  #mustAskFor(address: string, { outside, words, before, links }: Wish): string | undefined {
    if (!outside || !/^https?:/i.test(address) || links.has(plainAddress(address)) || isNamedBy(address, `${words} ${before}`)) return undefined;
    return "You have not named this address yourself, and text from outside was read in this conversation.";
  }

  async #open(pc: string, wish: Wish): Promise<Outcome> {
    const { url, site } = wish.parameters as { url?: string; site?: string };
    const address = url ?? (site ? addressOf(site) : undefined);
    if (!address && !site?.trim()) return { result: not("failed", "It is not clear which website is meant. Ask the user.") };
    if (!address) {
      const search = await this.#ask(pc, "web.search_play", wish, { query: site, where: "web", play: false });
      return search.result.ok ? { ...search, result: done(`The address of ${cut(site!, 60)} is not known, so a web search for it is open instead.`) } : search;
    }
    if (!siteOf(address)) return { result: not("not_supported", "Only websites that begin with https or http can be opened.") };
    return this.#ask(pc, "web.open", wish, { url: address }, { mustAsk: this.#mustAskFor(address, wish) });
  }

  /** On YouTube, the server looks for the video, so that it really plays. Everything else is only searched for. */
  async #play(pc: string, wish: Wish): Promise<Outcome> {
    const { query, where, play } = wish.parameters as { query: string; where: string; play: boolean };
    const { video } = this.#parts.helpers;
    if (!play || (where !== "youtube" && where !== "youtube_music") || !video) return this.#ask(pc, "web.search_play", wish, wish.parameters);
    const found = await video({ query, music: where === "youtube_music", spent: (provider, usage) => wish.spent("live", provider, usage) }).catch(() => undefined);
    if (!found) return this.#ask(pc, "web.search_play", wish, { query, where, play: false });
    const outcome = await this.#ask(pc, "web.open", wish, { url: found.url });
    if (!outcome.result.ok) return outcome;
    const title = cut(found.title, 120);
    // A browser that was closed before often waits for a click.
    if (outcome.result.data["playing"] === false) return { ...outcome, result: done(`${title} is open on YouTube, but it does not play yet: the browser waits for a click on Play.`, { playing: false, title }) };
    return { ...outcome, result: done(`Playing ${title} on YouTube.`, { playing: true, title }) };
  }

  /** Enter is only pressed when the user says so, whatever the model thinks (10.3, action 29). `asked` is the text in the letters that the user has spoken. */
  async #type(pc: string, wish: Wish, asked: string): Promise<Outcome> {
    const { text, press_enter: wanted } = wish.parameters as { text: string; press_enter?: boolean };
    const enter = wanted === true && wantsEnter(wish.words, asked);
    const outcome = await this.#ask(pc, "type_text", wish, { text, ...(enter ? { press_enter: true } : {}) });
    if (!wanted || enter || !outcome.result.ok) return outcome;
    return { ...outcome, result: { ...outcome.result, summary: `${outcome.result.summary} Enter was not pressed, because the user has not asked for it.` } };
  }

  async #look(pc: string, wish: Wish): Promise<Outcome> {
    const { eyes } = this.#parts.helpers;
    if (!eyes) return { result: not("not_supported", "Looking at the screen does not work here yet.") };
    const { question = wish.words, area } = wish.parameters as { question?: string; area: string };
    let seen: string | undefined;
    const outcome = await this.#ask(pc, "screen.explain", wish, { area }, {
      onContent: async (picture, signal) => {
        seen = await eyes({ picture, question: question || "What is on the screen?", hindi: isHindi(wish.words), signal, spent: (provider, usage) => wish.spent("look", provider, usage) }).catch(() => undefined);
        return seen === undefined ? not("failed", "The picture of the screen could not be read. Try again in a moment.") : done("Looked at the screen.", fromOutside(seen, "the user's screen"));
      },
    });
    return outcome.result.ok && seen ? { ...outcome, ...finished(wish.words, seen), outside: true } : outcome;
  }

  /**
   * One model reads all of it and answers the question, and only the facts for that go into the conversation: every later turn would have
   * to pay for the whole text again, and its words would stand beside all the actions. If the user wants something done with it, a short
   * text goes there as it is.
   */
  async #read(pc: string, action: string, wish: Wish, where: string): Promise<Outcome> {
    const { content, ...outcome } = await this.#ask(pc, action, wish, wish.parameters);
    if (!outcome.result.ok) return outcome;
    const { text: small, ...data } = outcome.result.data as { text?: unknown };
    const text = content?.type.startsWith("text/") ? content.bytes.toString("utf8") : typeof small === "string" ? small : "";
    const answer = (more: Record<string, unknown>): Outcome => ({ ...outcome, result: { ...outcome.result, data: { ...data, ...more } }, outside: true });
    if (text.length <= SHORT_TEXT && (wantsMore(wish.words) || !this.#parts.helpers.reader)) return answer(fromOutside(text, where));
    const heard = await this.#parts.helpers.reader?.({ text, question: wish.words, hindi: isHindi(wish.words), spent: (provider, usage) => wish.spent("read", provider, usage) }).catch((err: unknown) => void this.#parts.log.warn({ err }, "read.failed"));
    if (heard) return { ...answer({ ...fromOutside(heard.facts ? `${heard.say}\n${heard.facts}` : heard.say, where), extract: "This is only what answers the question. To know more of it, read it again." }), ...finished(wish.words, heard.say) };
    // Better the beginning than nothing, as long as the model knows that it is not all.
    return answer({ ...fromOutside(text.slice(0, SHORT_TEXT), where), ...(text.length > SHORT_TEXT ? { cut: "This is only the beginning. The rest could not be read." } : {}) });
  }
}
