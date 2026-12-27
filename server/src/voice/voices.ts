import type { Character } from "../../../shared/generated/typescript/protocol.ts";
import type { Log } from "../lib/log.ts";
import { createChain, type Extras } from "./chain.ts";
import type { Access } from "./connection.ts";
import { createOpenRouter } from "./openrouter.ts";
import { type ErrorKind, type ProviderUsage, VoiceFailure, type VoiceProvider } from "./provider.ts";
import { failureOf } from "./services.ts";
import type { VoiceSettings } from "./settings.ts";
import { createTogether } from "./together.ts";

export type Company = keyof VoiceSettings["companies"];

/** The voice of one company, set up as the settings want it. */
export const createProvider = (company: Company, settings: VoiceSettings, access: Access, extras: Extras = {}): VoiceProvider => {
  const { openrouter, together } = settings.companies;
  const services = company === "openrouter" ? createOpenRouter(access, openrouter, extras) : createTogether(access, together);
  return createChain(company, services, { ...settings.chain, voices: settings.companies[company].voices }, extras);
};

/** How a turn went, or the try to begin a conversation. */
export type Result = { ok: true; /** Only if somebody has waited for it. */ answerMs?: number } | { ok: false; kind: ErrorKind };

export interface Switch {
  from: string;
  to: string;
  /** "auth", "quota" or "outage", "failures" or "slow" for several in a row, or "healthy" for the way back. */
  because: string;
}

export interface Voices {
  /** Who speaks in a new turn or conversation. "down" if nobody can. `anyway` for something typed: perhaps only the sound has gone, and then it can still be answered (8.7). */
  pick(anyway?: boolean): { provider: VoiceProvider; backup: boolean } | "down";
  report(providerId: string, result: Result): void;
  /** A text by the low-cost text model of whoever speaks now, or of the other one if that fails. */
  write(instructions: string, text: string): Promise<{ text: string; usage: ProviderUsage; provider: string }>;
  /** The company's own name for the voice of a character. */
  voiceId(providerId: string, character: Character): string;
  /** Begins to look after both of them, and stops it. */
  start(): void;
  stop(): void;
  /** Does what is due now. The timer calls it, and the tests do. */
  look(): Promise<void>;
}

export interface VoicesParts {
  main: VoiceProvider;
  /** Missing if there is no key for it. */
  reserve?: VoiceProvider | undefined;
  settings: VoiceSettings;
  log: Log;
  /** For the database and an email to the owner (8.7). */
  onSwitch?: (change: Switch) => void;
  /** One of them can't speak any more, and nobody takes over. If it is the reserve that was only waiting, `silent` is false. */
  onDown?: (provider: string, because: string, silent: boolean) => void;
  /** Milliseconds. Only the tests change it. */
  now?: () => number;
}

/** With these, the next turn would fail as well. */
const AT_ONCE: ReadonlySet<ErrorKind> = new Set(["auth", "quota", "outage"]);
/** These say nothing about the company: nobody spoke, or the request itself was not wanted. */
const NO_FAULT: ReadonlySet<ErrorKind> = new Set(["nothing_heard", "refused"]);
const LOOK_EVERY_MS = 5_000;
const CHECK_LIMIT_MS = 15_000;
const WRITE_LIMIT_MS = 30_000;

interface Health {
  provider: VoiceProvider;
  /** It can't speak now, as far as is known. */
  down: boolean;
  /** Turns and tries to connect that have failed one after another, checks that have, and slow answers. */
  failures: number;
  failedChecks: number;
  slow: number;
  /** All checks have been good since then. It is forgotten when it stops speaking, or when one fails. */
  healthySince: number | undefined;
  /** The last check, and the last good turn. */
  checkedAt: number;
  workedAt: number;
  checking: boolean;
}

/**
 * Which company speaks now (8.7). The reserve takes over when the main one fails, and the main one comes back when it has been
 * healthy for a while. What happens in turns counts more than a health check, because it is the real thing.
 */
export const createVoices = ({ main: mainProvider, reserve: reserveProvider, settings, log, onSwitch, onDown, now = () => performance.now() }: VoicesParts): Voices => {
  const { failures_in_a_row, slow_answer_ms, slow_in_a_row, check_ms, retry_main_ms, healthy_for_ms } = settings.switching;
  const healthOf = (provider: VoiceProvider): Health => ({ provider, down: false, failures: 0, failedChecks: 0, slow: 0, healthySince: undefined, checkedAt: -Infinity, workedAt: -Infinity, checking: false });
  const main = healthOf(mainProvider);
  const reserve = reserveProvider && healthOf(reserveProvider);
  let speaking = main;
  let timer: NodeJS.Timeout | undefined;
  if (!reserve) log.warn({}, "voice.no_reserve");

  const turnTo = (to: Health, because: string): void => {
    const from = speaking;
    speaking = to;
    [to.down, to.failures, to.slow, from.healthySince] = [false, 0, 0, undefined];
    log.warn({ code: `${to.provider.id}.${because}` }, "voice.switched");
    try { onSwitch?.({ from: from.provider.id, to: to.provider.id, because }); } catch (err) { log.error({ err }, "voice.switch_not_told"); }
  };

  /** It can't go on with this one. The other one takes over if there is one that works. */
  const leave = (health: Health, because: string, down: boolean): void => {
    const news = down && !health.down;
    if (news) log.warn({ code: `${health.provider.id}.${because}` }, "voice.down");
    health.down = down;
    [health.healthySince, health.failures, health.slow] = [undefined, 0, 0];
    const other = health === main ? reserve : main;
    if (health === speaking && other && !other.down) turnTo(other, because);
    else if (news) {
      try { onDown?.(health.provider.id, because, health === speaking); } catch (err) { log.error({ err }, "voice.fault_not_told"); }
    }
  };

  const fail = (health: Health, kind: ErrorKind, inARow: number): void => {
    health.healthySince = undefined;
    if (AT_ONCE.has(kind)) leave(health, kind, true);
    else if (inARow >= failures_in_a_row) leave(health, "failures", true);
  };

  const recover = (health: Health): void => {
    if (health.down) log.info({ code: health.provider.id }, "voice.up");
    health.down = false;
    health.healthySince ??= now();
    if (health === speaking) return;
    // Whoever is well takes over at once from one that is not. The main one comes back from the reserve only when it has been well for a while.
    if (speaking.down) turnTo(health, "healthy");
    else if (health === main && now() - health.healthySince >= healthy_for_ms) turnTo(main, "healthy");
  };

  const check = async (health: Health): Promise<void> => {
    health.checking = true;
    health.checkedAt = now();
    try {
      await health.provider.check(AbortSignal.timeout(CHECK_LIMIT_MS));
      health.failedChecks = 0;
      recover(health);
    } catch (error) {
      health.failedChecks += 1;
      fail(health, failureOf(error).kind, health.failedChecks);
    } finally {
      health.checking = false;
    }
  };

  const voices: Voices = {
    pick(anyway = false) {
      // With nobody else there, only a try can show whether it works again.
      if (speaking.down && reserve && !anyway) return "down";
      return { provider: speaking.provider, backup: speaking !== main };
    },

    report(providerId, result) {
      const health = [main, reserve].find((one) => one?.provider.id === providerId);
      if (!health) return;
      if (!result.ok) {
        if (NO_FAULT.has(result.kind)) return;
        health.failures += 1;
        health.slow = 0;
        return fail(health, result.kind, health.failures);
      }
      [health.failures, health.workedAt, health.down] = [0, now(), false];
      if (result.answerMs === undefined) return;
      health.slow = result.answerMs > slow_answer_ms ? health.slow + 1 : 0;
      // Only the main one. If both are slow, the voice would go back and forth. It returns when the main one is well again.
      if (health === main && health.slow >= slow_in_a_row) leave(health, "slow", false);
    },

    async write(instructions, text) {
      const others = speaking === main ? reserve : main;
      let failure: unknown = new VoiceFailure("outage", "all_down");
      for (const health of [speaking, others]) {
        if (!health) continue;
        try {
          return { ...(await health.provider.write(instructions, text, AbortSignal.timeout(WRITE_LIMIT_MS))), provider: health.provider.id };
        } catch (error) {
          failure = error;
          voices.report(health.provider.id, { ok: false, kind: failureOf(error).kind });
        }
      }
      throw failure;
    },

    voiceId: (providerId, character) => settings.companies[providerId as Company].voices[character],

    async look() {
      await Promise.all([main, reserve].map(async (health) => {
        if (!health || health.checking) return;
        const every = health === main && speaking !== main && !speaking.down ? retry_main_ms : check_ms;
        // A good turn is a better proof than any check.
        if (now() - Math.max(health.checkedAt, health.workedAt) >= every) await check(health);
      }));
    },

    start() {
      if (timer) return;
      const look = (): void => void voices.look().catch((err: unknown) => log.error({ err }, "voice.check_failed"));
      timer = setInterval(look, Math.min(LOOK_EVERY_MS, check_ms));
      timer.unref();
      look();
    },

    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
  return voices;
};
