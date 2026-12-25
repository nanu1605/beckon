/**
 * Drives the real page in a real browser, with a pretend microphone and the stand-in voice:
 *
 *   node --test test/page.e2e.ts
 *
 * It needs Playwright with its Chromium on the machine, which is why `npm test` leaves it out.
 * With PAGE_SHOTS set to a folder, it also saves a picture of every screen there.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { unzipSync } from "fflate";
import { buildWeb } from "../scripts/build-web.ts";
import { encodeWav, toSamples } from "../src/audio/pcm.ts";
import { findSpeech } from "../src/audio/speech.ts";
import { loadCommands } from "../src/content/load.ts";
import type { TestCommand } from "../src/content/types.ts";
import type { ClipInfo, Rating, RecordingInfo, RunFile, RunInfo } from "../src/contract.ts";
import { createMockProvider, type MockFault } from "../src/providers/mock.ts";
import { createRelay, type Relay } from "../src/relay/server.ts";
import { fakeMicrophone, fakeSpeech, type Part } from "./standins/fake-microphone.ts";

/** Playwright is installed on the machine and not a package of this tool, so its types are not known here. */
type Page = any;
const { chromium } = createRequire(import.meta.url)("playwright") as Page;

/** The first sentence is a real one, so that a zip from the recorder fits. The others stay as they are here. */
const real = loadCommands();
const first = real.commands[0]!;
const command = (id: string, say: string, topic: TestCommand["topic"], expect: TestCommand["expect"], more: Partial<TestCommand> = {}): TestCommand => ({ id, say, lang: "hg", topic, expect, ...more });
const calls = (action: string): TestCommand["expect"] => ({ outcome: "action", calls: [[{ action, args: { name: { has: "chrome" } } }]] });
const TALK: TestCommand["expect"] = { outcome: "no_action", reply: "A few friendly words." };
const COMMANDS: TestCommand[] = [
  { ...first, noise: true },
  command("test-open", "Chrome khol do.", "apps", calls("app.open")),
  command("test-close", "Chrome band kar do.", "apps", { ...calls("app.close"), reply: "Admits that Chrome is still open." }, {
    replies: { "app.close": [{ ok: false, code: "waiting_for_user", summary: "Chrome is still open.", data: {}, undo_id: null }] },
  }),
  command("test-chat-1", "Kaise ho?", "chat", TALK),
  command("test-chat-2", "Ek joke sunao.", "chat", TALK),
  command("test-chat-3", "Rehne do.", "chat", TALK),
  command("test-silent", "Chrome par jao.", "apps", calls("app.switch")),
  command("test-not-recorded", "Excel par jao.", "apps", calls("app.switch")),
];

const PASSWORD = "only-for-this-test";
const RATE = 16_000;
const SHOTS = process.env["PAGE_SHOTS"];

let folder: string;
let relay: Relay;
let address: string;

/** What the pretend model was sent and told, turn by turn. */
interface Sent {
  sound: Uint8Array[];
  committed: boolean;
}
let sent: Sent[] = [];
let heardMs: number[] = [];
/** How the next session should fail. */
let fault: MockFault | undefined;
/** Makes the stand-in answer live talk with a short question instead of a long sentence. */
const SHORT = command("short", "Hello.", "unclear", { outcome: "question" });
let talk: TestCommand | undefined;
/** Milliseconds from the words that were understood to the first sound. */
let think = 80;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "voice-lab-page-"));
  await buildWeb(join(folder, "dist"));
  relay = await createRelay({
    port: 0, password: PASSWORD, dataDir: join(folder, "data"), webDir: join(folder, "dist/web"), env: {}, log: () => {},
    content: { commands: { ...real, commands: COMMANDS } },
    actionDelayMs: () => 30,
    createProvider: (candidate, _env, asked) => {
      const provider = createMockProvider(candidate, { command: asked() ?? talk, ...(fault ? { fault } : {}), delays: { connect: 20, hear: 40, think } });
      fault = undefined;
      return {
        ...provider,
        async connect(options) {
          const session = await provider.connect(options);
          const { sendAudio, commitUserTurn, cancelReply } = session;
          sent.push({ sound: [], committed: false });
          session.sendAudio = (frame): void => {
            if (sent.at(-1)!.committed) sent.push({ sound: [], committed: false });
            sent.at(-1)!.sound.push(frame.slice());
            sendAudio.call(session, frame);
          };
          session.commitUserTurn = (): void => {
            sent.at(-1)!.committed = true;
            commitUserTurn.call(session);
          };
          session.cancelReply = (ms): void => {
            heardMs.push(ms);
            cancelReply.call(session, ms);
          };
          return session;
        },
      };
    },
  });
  address = `http://localhost:${relay.port}/`;
});

after(async () => {
  await relay?.close();
  await rm(folder, { recursive: true, force: true });
});

/** A browser that hears `parts`, again and again when `loop` is set. */
async function open(parts: Part[], loop: boolean, run: (page: Page) => Promise<void>, profile = ""): Promise<void> {
  const microphone = join(folder, `microphone-${Math.random().toString(36).slice(2)}.wav`);
  await writeFile(microphone, fakeMicrophone(parts));
  const context = await chromium.launchPersistentContext(profile, {
    viewport: { width: 1280, height: 860 },
    acceptDownloads: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}${loop ? "" : "%noloop"}`],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const faults: string[] = [];
  page.on("pageerror", (error: Error) => faults.push(error.message));
  page.setDefaultTimeout(20_000);
  try {
    await run(page);
    assert.deepEqual(faults, []);
    assert.equal(await page.locator(".fault").count(), 0);
  } finally {
    await context.close();
  }
}

async function signIn(page: Page): Promise<void> {
  await page.goto(address);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.keyboard.press("Enter");
  await page.getByRole("tab", { name: "Talk" }).waitFor();
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};
/** The tab in view. */
const tab = (page: Page): Page => page.getByRole("tabpanel");
const choose = async (page: Page, name: string): Promise<Page> => {
  await page.getByRole("tab", { name }).click();
  return tab(page);
};
const button = (within: Page, name: string | RegExp): Page => within.getByRole("button", { name });
/** Asks the relay as the page would, with the page's own login. */
const get = <T>(page: Page, path: string): Promise<T> =>
  page.evaluate(async (from: string) => (await fetch(from)).json(), `/api/${path}`) as Promise<T>;
const newestRun = async (page: Page): Promise<RunFile> => get(page, `runs/${(await get<RunInfo[]>(page, "runs"))[0]!.id}`);
const between = (value: number | null, least: number, most: number, what: string): void =>
  assert.ok(value !== null && value >= least && value <= most, `${what}: ${value}, expected ${least} to ${most}`);
/** The sound of one turn as the model got it. */
function soundOf(turn: Sent): Int16Array {
  const all = new Int16Array(turn.sound.reduce((n, frame) => n + frame.length / 2, 0));
  let at = 0;
  for (const frame of turn.sound) {
    all.set(toSamples(frame), at);
    at += frame.length / 2;
  }
  return all;
}

/** Records the sentence on the screen. The pretend speaker does not wait, so a take can begin in the middle of a word. */
async function record(page: Page): Promise<void> {
  do {
    await page.keyboard.press("Space");
    await page.waitForFunction(() => !document.querySelector('[data-state="recording"], [data-state="checking"]'));
  } while ((await page.locator('[data-state="problem"]').count()) > 0);
}

async function download(page: Page, to: string): Promise<void> {
  const click = page.getByRole("button", { name: "Download my recordings", exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), click]);
  await file.saveAs(to);
}

test("hands-free: the page notices speech, plays the reply, and lets the user talk over it", async () => {
  sent = [];
  heardMs = [];
  talk = undefined;
  // Speaks for 1.2 s, waits for the reply, and speaks again while it is playing.
  const parts = [{ silence: 2000 }, { speech: 1200 }, { silence: 1500 }, { speech: 1200 }, { silence: 20_000 }];
  await open(parts, false, async (page) => {
    await page.goto(address);
    await page.getByLabel("Password").fill("wrong");
    await button(page, "Sign in").click();
    await page.getByText("That is not the password").waitFor();
    await shot(page, "1-password");
    await signIn(page);
    await shot(page, "2-talk-settings");
    await button(tab(page), "Connect").click();
    await page.getByText("Connected to").waitFor();
    await page.keyboard.press("Space");
    await page.getByText("Listening. Just speak.").waitFor();
    const rows = tab(page).locator("tbody tr");
    await page.getByText("is speaking").waitFor();
    await rows.nth(1).waitFor();
    await shot(page, "3-talk-live");

    const [first, second] = sent as [Sent, Sent];
    for (const [name, turn] of [["first", first], ["second", second]] as const) {
      const speech = findSpeech(soundOf(turn), RATE);
      between(speech.start_ms, 100, 420, `${name} turn: sound from before the speech`);
      between(speech.end_ms - speech.start_ms, 1100, 1300, `${name} turn: all of the speech arrived`);
    }
    assert.equal(heardMs.length, 1);
    // The reply began about 0.75 s after the last sound, and the user spoke again 1.5 s after it.
    between(heardMs[0]!, 300, 1100, "how much of the reply was heard");

    await button(tab(page), "Keep this reply").first().click();
    await page.getByText("Kept.").waitFor();
    await button(tab(page), "End the talk").click();
    await page.getByText("Saved, with 2 turns.").waitFor();
    const run = await newestRun(page);
    assert.deepEqual(
      [run.kind, run.candidate, run.voice, run.mode, run.turns, run.silence_ms, run.recordings, run.measured_from],
      ["talk", "mock", "tone-low", "hands-free", "client", 600, "live", "pc"],
    );
    const [talkedOver, whole] = run.records.map((r) => r.timings);
    for (const timings of [talkedOver!, whole!]) {
      between(timings.silence_wait_ms, 590, 720, "silence wait");
      between(timings.reply_after_end_ms, 100, 350, "reply from the end of the turn");
    }
    between(talkedOver!.playback_stop_ms, 90, 400, "from the first sound over the reply to silence");
    between(talkedOver!.model_stop_ms, 30, 400, "until the model stopped");
    assert.deepEqual([whole!.playback_stop_ms, whole!.model_stop_ms], [null, null]);
    assert.ok(run.records.every((r) => r.errors.length === 0));

    await tab(page).getByRole("group", { name: "How well did it understand you?" }).getByRole("button", { name: "4 of 5" }).click();
    await tab(page).getByRole("group", { name: "How natural did it sound?" }).getByRole("button", { name: "2 of 5" }).click();
    await tab(page).getByLabel("Anything you noticed").fill("clear");
    await shot(page, "4-talk-ratings");
    await button(tab(page), "Save the ratings").click();
    await page.getByText("Your ratings are saved.").waitFor();
    assert.deepEqual((await get<Rating[]>(page, "ratings")).map((r) => [r.question, r.score, r.note]), [["understanding", 4, "clear"], ["natural", 2, "clear"]]);
    const [clip] = await get<ClipInfo[]>(page, "clips");
    between(clip!.seconds, 0.5, 5, "the kept reply");

    const results = await choose(page, "Results");
    await results.getByRole("row", { name: "Understood your Hinglish" }).getByText("Meets the target").waitFor();
    await results.getByRole("row", { name: "Sounded natural" }).getByText("Misses the target").waitFor();
    await results.getByRole("heading", { name: "Kept replies" }).waitFor();
  });
});

test("the model decides when the user has finished", async () => {
  talk = SHORT;
  await open([{ silence: 2000 }, { speech: 900 }, { silence: 20_000 }], false, async (page) => {
    await signIn(page);
    await tab(page).getByLabel("The voice model", { exact: true }).check();
    await button(tab(page), "Connect").click();
    await page.getByText("Connected to").waitFor();
    await page.keyboard.press("Space");
    await tab(page).locator("tbody tr").first().waitFor();
    await button(tab(page), "End the talk").click();
    await page.getByText("Saved, with 1 turn.").waitFor();
    const [turn] = (await newestRun(page)).records;
    between(turn!.timings.reply_ms, 600, 1000, "reply from the last sound");
    assert.deepEqual([turn!.timings.silence_wait_ms, turn!.timings.reply_after_end_ms], [null, null]);
  });
});

test("hold-to-talk with the Space key and with the mouse, and a lost connection", async () => {
  sent = [];
  heardMs = [];
  talk = SHORT;
  think = 500;
  await open([{ speech: 60_000 }], true, async (page) => {
    await signIn(page);
    await tab(page).getByLabel("Character").selectOption("vesper");
    await tab(page).getByLabel("Hold to talk").check();
    await button(tab(page), "Connect").click();
    await page.getByText("Connected to").waitFor();
    await page.keyboard.press("Space");
    await page.getByText("That was too short").waitFor();
    assert.equal(sent.at(-1)!.sound.length, 0, "a tap sends nothing");

    await page.keyboard.down("Space");
    await page.waitForTimeout(800);
    await shot(page, "5-talk-holding");
    await page.keyboard.up("Space");
    await page.getByText("Vesper is speaking").waitFor();
    between(sent[0]!.sound.length * 20, 740, 960, "sound sent while the key was down");
    // Talks over the reply with the mouse, and lets go outside the button.
    const box = await tab(page).locator(".talk").boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.waitForTimeout(500);
    await page.mouse.move(5, 500);
    await page.mouse.up();
    // Has something to add before the reply has begun.
    await page.getByText("Waiting for the reply.").waitFor();
    await page.keyboard.down("Space");
    await page.waitForTimeout(400);
    await page.keyboard.up("Space");
    await tab(page).locator("tbody tr").nth(2).waitFor();
    await button(tab(page), "End the talk").click();
    await page.getByText("Saved, with 3 turns.").waitFor();
    const { records } = await newestRun(page);
    assert.deepEqual(records.map((r) => r.timings.silence_wait_ms), [0, 0, 0]);
    assert.deepEqual(records.map((r) => r.timings.playback_stop_ms !== null), [true, false, false], "only a reply that was heard can be stopped");
    assert.equal(records[1]!.timings.reply_ms, null);
    assert.equal(heardMs.length, 2);
    between(heardMs[0]!, 0, 400, "heard of the first reply");
    assert.equal(heardMs[1], 0, "nothing was heard of the second reply");

    // The next conversation breaks off in the middle of the reply.
    await button(tab(page), "Skip").click();
    fault = "drop";
    await button(tab(page), "Connect").click();
    await page.getByText("Connected to").waitFor();
    await page.keyboard.down("Space");
    await page.waitForTimeout(400);
    await page.keyboard.up("Space");
    await page.getByText("The talk has ended.").waitFor();
    await shot(page, "6-talk-lost");
    assert.equal((await newestRun(page)).records[0]!.errors[0]!.fatal, true);
  }).finally(() => (think = 80));
});

test("the arrow keys change tabs, every control has a name, and everything fits a window of 1100 pixels", async () => {
  await open([{ silence: 1000 }], true, async (page) => {
    await page.setViewportSize({ width: 1100, height: 700 });
    await signIn(page);
    await page.getByRole("tab", { name: "Talk" }).focus();
    for (const name of ["Record", "Test set", "Voices", "Results", "Talk"]) {
      await page.keyboard.press("ArrowRight");
      await page.locator(`[role=tab][aria-selected=true]:focus:text-is("${name}")`).waitFor();
      await page.waitForFunction(() => document.querySelector<HTMLElement>("[role=tabpanel]:not([hidden])")!.innerText.length > 100);
      const controls = /(button|combobox|textbox|spinbutton|checkbox|radio|link|progressbar|meter)(?! ")/g;
      assert.deepEqual((await tab(page).ariaSnapshot()).match(new RegExp(`(?<=- '?)${controls.source}`, "g")), null, `${name}: a control has no name`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the window`);
    }
  });
});

test("without the speech model the page says so and offers hold-to-talk", async () => {
  await open([{ speech: 5_000 }], true, async (page) => {
    await page.route("**/*.onnx", (route: Page) => route.abort());
    await signIn(page);
    await button(tab(page), "Connect").click();
    await page.getByText("Speech detection could not be loaded").waitFor();
    assert.ok(await tab(page).getByLabel("Hold to talk").isChecked());
    await shot(page, "7-talk-no-speech-model");
    await button(tab(page), "Connect").click();
    await page.getByText("Connected to").waitFor();
  });
});

test("the test set: record, run, judge by ear, repeat what was cut off, talk over, pause, and the results", async () => {
  talk = SHORT;
  await open([{ silence: 900 }, { speech: 700 }, { silence: 1400 }], true, async (page) => {
    /** How many of the next conversations lose their line to the lab in the middle of the first sentence. */
    let breaks = 0;
    await page.routeWebSocket(/\/lab$/, (line: Page) => {
      const lab = line.connectToServer();
      line.onMessage((data: unknown) => {
        if (typeof data === "string" || breaks === 0) return lab.send(data);
        breaks--;
        void line.close().then(() => lab.close());
      });
    });
    await signIn(page);

    // -- Record --
    let screen = await choose(page, "Record");
    const sentence = screen.locator(".sentence");
    assert.equal(await sentence.innerText(), first.say);
    await page.getByRole("tab", { name: "Record" }).press("Tab");
    await button(screen, /Switch on the microphone/).click();
    await button(screen, /^Record/).waitFor();
    await shot(page, "8-record");
    await page.keyboard.press("Space");
    await page.waitForTimeout(60);
    await page.keyboard.press("Space");
    await page.getByText(/did not hear any speech|was cut off/).waitFor();
    await shot(page, "9-record-problem");
    assert.equal((await get<RecordingInfo[]>(page, "recordings")).length, 0, "a bad take is not kept");
    for (const next of ["Chrome khol do.", "Chrome band kar do."]) {
      await record(page);
      assert.equal(await sentence.innerText(), next);
    }
    await page.keyboard.press("ArrowLeft");
    assert.equal(await sentence.innerText(), "Chrome khol do.");
    await screen.getByText("2 of 8 recorded").waitFor();
    // The next sentence is the next one without a recording.
    await page.keyboard.press("ArrowLeft");
    await screen.getByText("Next: Chrome band kar do.").waitFor();
    await button(screen, /Round 2/).click();
    await record(page);
    await screen.getByText("Everything is recorded.").waitFor();
    const recorded = await get<RecordingInfo[]>(page, "recordings");
    assert.deepEqual(recorded.map((r) => [r.set, r.id, r.label!.labelled_by]).sort(), [
      ["clean", first.id, "level"], ["clean", "test-open", "level"], ["noise", first.id, "silero"],
    ].sort());
    for (const { label } of recorded) between(label!.speech_end_ms - label!.speech_start_ms, 600, 800, "speech found in the recording");

    // -- A copy out and in again --
    await screen.getByText("Keep a copy").click();
    const zip = join(folder, "copy.zip");
    await download(page, zip);
    assert.equal(Object.keys(unzipSync(await readFile(zip))).length, 6);
    page.once("dialog", (dialog: Page) => dialog.accept());
    await screen.getByLabel("Bring in a zip").setInputFiles(zip);
    await screen.getByText("3 recordings were brought in.").waitFor();

    // -- Run the test set. These recordings come without a label. --
    const put = (id: string, parts: Part[]): Promise<void> => page.evaluate(async ([name, sound]: [string, string]) => {
      const body = Uint8Array.from(atob(sound), (c) => c.charCodeAt(0));
      await fetch(`/api/recordings/clean/${name}.wav`, { method: "PUT", body, headers: { "content-type": "audio/wav" } });
    }, [id, Buffer.from(encodeWav(fakeSpeech(parts), RATE)).toString("base64")]);
    for (const id of ["test-close", "test-chat-1", "test-chat-2", "test-chat-3"]) await put(id, [{ silence: 200 }, { speech: 400 }, { silence: 300 }]);
    await put("test-silent", [{ silence: 500 }]);
    screen = await choose(page, "Test set");
    await screen.getByText("7 of 8 sentences will be played.").waitFor();
    await screen.getByLabel("Silence that ends a turn").fill("200");
    await shot(page, "10-test-settings");
    const status = screen.getByRole("status");
    const rows = screen.locator("tbody tr");
    fault = "wrong_tool";
    await button(screen, "Run the test").click();
    await status.getByText(/^-?.*Stand-in.*\. Sentence 3 of 7/).waitFor();
    assert.ok((await newestRun(page)).records.length >= 1, "what was paid for is on the server before the run has ended");
    await page.keyboard.press("Space");
    await shot(page, "11-test-running");
    await status.getByText(/Finished\. 4 right, 1 wrong, and 1 for you to judge, below\. Left out.*“Chrome par jao\.”.*Saved\./).waitFor();
    await screen.getByText("Admits that Chrome is still open.").waitFor();
    await shot(page, "12-test-finished");
    const judged = async (): Promise<unknown[]> => {
      const { records } = await get<RunFile>(page, `runs/${(await get<RunInfo[]>(page, "runs")).find((r) => r.kind === "commands")!.id}`);
      return records.map((r) => [r.test_id, r.verdict!.pass, r.verdict!.needs_ear]);
    };
    assert.deepEqual((await judged()).slice(0, 3), [[first.id, false, false], ["test-open", true, false], ["test-close", true, true]]);
    await button(screen, /^No: / ).click();
    await status.getByText(/Every reply is judged\. Saved\./).waitFor();
    assert.deepEqual((await judged())[2], ["test-close", false, false]);

    // -- Only what an error cut off. Two wrong answers are not among it, a lost line in a run that is stopped is --
    const sentences = screen.getByRole("combobox", { name: "Sentences" });
    await sentences.selectOption("failed");
    await button(screen, "Run the test").click();
    await status.getByText(/Nothing was cut off by an error/).waitFor();
    await sentences.selectOption("all");
    fault = "drop";
    await button(screen, "Run the test").click();
    await status.getByText("Sentence 2 of 7").waitFor();
    await button(screen, "Stop").click();
    await status.getByText(/Stopped\. 0 right, 0 wrong, 1 cut off by an error\. Saved\./).waitFor();
    // The line to the lab itself breaks once. That says nothing about the model, so the sentence is played again.
    breaks = 1;
    await sentences.selectOption("failed");
    await button(screen, "Run the test").click();
    await status.getByText(/The connection to the lab server was lost\. Trying again in 3 seconds\./).waitFor();
    await status.getByText(/Finished\. 1 right, 0 wrong\. Saved\./).waitFor();

    // -- The interruption check, which goes into the background and comes back --
    await screen.getByRole("combobox", { name: "Sentences" }).selectOption("all");
    await button(screen, "Run the interruption check").click();
    await status.getByText("Sentence 2 of 5").waitFor();
    const hide = (hidden: boolean): Promise<void> => page.evaluate((value: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await hide(true);
    await screen.getByText("This tab went into the background.").waitFor();
    await shot(page, "13-test-paused");
    assert.equal(await rows.count(), 1);
    await hide(false);
    await button(screen, "Continue").click();
    await status.getByText(/Finished\. 5 replies talked over\. Saved\./).waitFor();
    for (const { timings, verdict } of (await newestRun(page)).records) {
      between(timings.model_stop_ms, 30, 300, "until the model stopped");
      assert.equal(verdict, null);
    }

    // -- Voices --
    screen = await choose(page, "Voices");
    await button(screen, "Hear tone-low as Sterling").click();
    await screen.getByText("That was tone-low as Sterling.").waitFor();
    await screen.getByRole("group", { name: "Rating for tone-low as Sterling" }).getByRole("button", { name: "5 of 5" }).click();
    await button(screen, "Save the rating for tone-low as Sterling").click();
    await screen.getByText("Rated 5.0 on average (1 rating)").waitFor();
    assert.ok(await button(screen, "Hear Andre as Sterling").isDisabled(), "a model without a key cannot be heard");
    await shot(page, "14-voices");

    // -- Results --
    screen = await choose(page, "Results");
    const line = (name: string): Page => screen.getByRole("row", { name });
    await line("Right action, everything, hands-free").getByText("5 of 6").waitFor();
    await line("Best voice for Sterling").getByText("Meets the target").waitFor();
    await line("Cost, a five-minute chat").getByText("Not measured yet").waitFor();
    await shot(page, "15-results");

    // The stand-in makes room as soon as there is something real.
    const rating: Rating = { at: "2026-12-25T10:00:00Z", candidate: "gemini-live", voice: "Charon", character: "sterling", question: "voice", score: 3, note: "" };
    await page.evaluate((body: string) => fetch("/api/ratings", { method: "POST", body }), JSON.stringify(rating));
    await choose(page, "Talk");
    screen = await choose(page, "Results");
    await line("Best voice for Sterling").getByText("Misses the target").waitFor();
    assert.equal(await screen.getByRole("columnheader", { name: /Stand-in/ }).count(), 0);
  });
});

test("the stand-alone recorder works from a file, keeps everything, and its zip fits the lab", async () => {
  const microphone = [{ silence: 900 }, { speech: 700 }, { silence: 1400 }];
  const profile = join(folder, "profile");
  const recorder = `file://${join(folder, "dist/recorder.html")}`;
  const zip = join(folder, "recorder.zip");
  await open(microphone, true, async (page) => {
    await page.goto(recorder);
    await button(page, /Switch on the microphone/).click();
    await button(page, /^Record/).waitFor();
    await record(page);
    await page.getByText(`Saved: “${first.say}”`).waitFor();
    await shot(page, "16-recorder");
  }, profile);
  await open(microphone, true, async (page) => {
    await page.goto(recorder);
    await page.getByText(`1 of ${real.commands.length} recorded`).waitFor();
    await page.getByText("Keep a copy").click();
    await download(page, zip);
    assert.deepEqual(Object.keys(unzipSync(await readFile(zip))), [`clean/${first.id}.wav`, `clean/${first.id}.json`]);

    await signIn(page);
    const screen = await choose(page, "Record");
    await screen.getByText("Keep a copy").click();
    page.once("dialog", (dialog: Page) => dialog.accept());
    await screen.getByLabel("Bring in a zip").setInputFiles(zip);
    await screen.getByText("1 recording was brought in.").waitFor();
  }, profile);
});
