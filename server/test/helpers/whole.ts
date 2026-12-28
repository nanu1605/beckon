import type { Helpers } from "../../src/actions/helpers.ts";
import type { VoiceProvider } from "../../src/voice/provider.ts";
import { type OpenRouterStandIn, type Script, startOpenRouter } from "../standins/openrouter.ts";
import type { MockVoice } from "../standins/voice.ts";
import { connectTo, WHOLE } from "../voice/helpers/chain.ts";
import { FakePc } from "./pc.ts";
import { startServer, type TestServer } from "./server.ts";
import { choose, type Chooser, Talker } from "./talk.ts";

/** The product's server with its real voice chain. Only the company behind it is played, and the PC. */
export interface Whole {
  server: TestServer;
  helpers: Helpers;
  user(script: Script): Promise<{ me: Talker; pc: FakePc; company: OpenRouterStandIn }>;
  stop(): Promise<void>;
}

export const startWhole = async (): Promise<Whole> => {
  let chooser: Chooser;
  let number = 0;
  const companies: OpenRouterStandIn[] = [];
  const whole: Whole = {
    helpers: {},
    server: await startServer({ resultMs: 400 }, {
      voices: { pick: (...a) => chooser.pick(...a), report: (...a) => chooser.report(...a), write: (...a) => chooser.write(...a), voiceId: () => WHOLE.voices.sterling },
      helpers: { live: (asked) => whole.helpers.live!(asked), eyes: (asked) => whole.helpers.eyes!(asked), reader: async (asked) => whole.helpers.reader!(asked) },
    }),
    async user(script) {
      whole.helpers = {};
      const company = await startOpenRouter(script);
      companies.push(company);
      const provider: VoiceProvider = connectTo(company, { settings: { say_when_done: WHOLE.say_when_done, looks_up: WHOLE.looks_up, first_words: WHOLE.first_words } });
      chooser = choose(provider as unknown as MockVoice);
      const me = await Talker.on(whole.server, `whole-${(number += 1)}@example.com`, 2);
      return { me, pc: new FakePc(me.line), company };
    },
    async stop() { await whole.server.stop(); for (const company of companies) await company.close(); },
  };
  await whole.server.database.query("UPDATE settings SET value = value || '{\"typed_chat\": true, \"voice\": true, \"actions\": true}' WHERE key = 'features'");
  return whole;
};

/** What the user has heard in the last turn. */
export const lastHeard = (me: Talker): string | undefined => me.line.received.flatMap((one) => (one.type === "caption" && one.who === "assistant" && one.final ? [one.text] : [])).at(-1);
/** What they have read. */
export const panels = (me: Talker): string[] => me.line.received.flatMap((one) => (one.type === "answer.panel" && one.text ? [one.text] : []));
/** What the model was sent in its last request, without the instructions. */
export const told = (company: OpenRouterStandIn): string => JSON.stringify((company.of("think").at(-1)!.body.messages as object[]).slice(1));
