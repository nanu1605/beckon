import assert from "node:assert/strict";
import type { ActivityPage } from "../../../shared/generated/typescript/protocol.ts";
import type { Helpers } from "../../src/actions/helpers.ts";
import type { Parts } from "../../src/app.ts";
import type { Planning } from "../../src/tasks/start.ts";
import { createMockVoice, type MockVoice, type Script } from "../standins/voice.ts";
import { FakePc } from "./pc.ts";
import type { TestDatabase } from "./postgres.ts";
import { call, startServer, type TestServer, wait } from "./server.ts";
import { choose, type Chooser, Talker } from "./talk.ts";

export interface Told { summary: string; ok: boolean; code: string; data: Record<string, unknown> }

/** A server, and people who talk to an app that can do something. The voice, the PC and the other models are played. */
export interface Acting {
  server: TestServer;
  /** The voice of the last one that was made with `user`. */
  readonly voice: MockVoice;
  /** Decides who speaks, and whether somebody who has failed is asked once more. */
  readonly chooser: Chooser;
  /** What the other models do in the running test. */
  helpers: Helpers;
  /** Somebody who talks to an app that can do something, unless it knows an older list of actions. */
  user(script: Script, catalogue?: number): Promise<[Talker, FakePc]>;
  /** What the model has been told about its calls. */
  results(): Told[];
  /** What the voice was given to say as it is. */
  said(): (string | undefined)[];
  activity(me: Talker): Promise<ActivityPage>;
  /** Nobody has asked the voice for something that it does not allow. */
  fine(): void;
}

export const startActing = async (planning?: Planning, on?: TestDatabase, limits: Parts["limits"] = {}): Promise<Acting> => {
  let voice: MockVoice;
  let chooser: Chooser;
  let number = 0;
  const server = await startServer({ resultMs: 400, ...limits }, {
    voices: { pick: (...a) => chooser.pick(...a), report: (...a) => chooser.report(...a), write: (...a) => chooser.write(...a), voiceId: (...a) => chooser.voiceId(...a) },
    helpers: {
      live: (asked) => acting.helpers.live!(asked), eyes: (asked) => acting.helpers.eyes!(asked), reader: async (asked) => acting.helpers.reader!(asked), extract: async (asked) => acting.helpers.extract!(asked),
      weather: async (asked) => acting.helpers.weather?.(asked), headline: async (asked) => acting.helpers.headline?.(asked),
      video: (asked) => (acting.helpers.video ? acting.helpers.video(asked) : Promise.resolve(undefined)),
    },
    ...(planning ? { planning } : {}), ...(on ? { on } : {}),
  });
  await server.database.query("INSERT INTO price_table VALUES ('mock', '{\"input_text\": 1, \"output_text\": 2}', 'made up', now()) ON CONFLICT DO NOTHING");
  await server.database.query("UPDATE settings SET value = value || '{\"typed_chat\": true, \"voice\": true, \"actions\": true}' WHERE key = 'features'");
  const acting: Acting = {
    server,
    get voice() { return voice; },
    get chooser() { return chooser; },
    helpers: {},
    async user(script, catalogue = 2) {
      acting.helpers = {};
      voice = createMockVoice(script);
      chooser = choose(voice);
      const me = await Talker.on(server, `acts-${(number += 1)}@example.com`, catalogue || undefined);
      return [me, new FakePc(me.line)];
    },
    results: () => voice.sessions.at(-1)!.results.map(({ result }) => result),
    said: () => voice.sessions.at(-1)!.results.map(({ say }) => say),
    activity: async (me) => (await call<ActivityPage>(server, "GET", "/v1/activity", undefined, me.account.tokens.access_token)).body,
    fine: () => assert.deepEqual(voice.problems, []),
  };
  return acting;
};

/** Looks again until it is so. */
export const eventually = async (check: () => Promise<void> | void): Promise<void> => {
  for (let tries = 0; ; tries += 1) try { return await check(); } catch (error) { if (tries > 150) throw error; await wait(10); }
};
