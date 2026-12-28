/**
 * Holds conversations with the installed app on a real Windows. The test speaks into its microphone and hears its loudspeaker,
 * through the sound lines of sound/install.ps1, which has to run first. Measures what the specification sets limits for (8.8).
 *
 *   node test/on-windows/talk.ts path/to/setup.exe folder/for/pictures
 *
 * The voice models are played by a stand-in that says how long somebody has spoken, and then tells a story.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ALT, APP, asUser, BACKSPACE, bar, closeMain, control, CTRL, DATA, env, ESCAPE, finish, hands, HERE, letGo, M, mainWindow, measures, openMain, orb, page, picture, pictures, POWERSHELL, say, setup, SHIFT, signIn, start, startServer, step, stop, TALK, theAppIsNeeded, until } from "./pc.ts";
import { LOUDSPEAKER, MICROPHONE, Room, SPARE } from "./sound/room.ts";

const EMAIL = "asha@example.com";
const WORDS = "C:\\beckon-test\\words";
mkdirSync(WORDS, { recursive: true });

/** Lets a voice of Windows say something, so that no recording of a person is needed. */
const words = (name: string, text: string, voice: "Zira" | "David", rate = 48_000): string => {
  const file = join(WORDS, `${name}.wav`);
  const { status } = spawnSync("powershell", [...POWERSHELL, join(HERE, "sound/voice.ps1"), text, file, `Microsoft ${voice} Desktop`, String(rate)], { stdio: "inherit", env });
  assert.equal(status, 0, `the words "${name}" could be spoken`);
  return file;
};
const QUESTION = words("question", "What is the tallest mountain in India?", "Zira");
const FOLLOW_UP = words("follow-up", "And how long does it take to climb it?", "Zira");
const STOP = words("stop", "Wait, please make it shorter.", "Zira");
// In one breath, so that no pause of the assistant looks like a stop.
const STORY = words("story", "Once upon a time there was a dragon who lived on a hill above a small village and who loved nothing more than a cup of hot tea with milk and ginger while the sun went down behind the mountains and the children of the village came up the path to hear his stories about the sea", "David", 24_000);
/** How long it takes, in ms. */
const STORY_MS = (readFileSync(STORY).length - 44) / 48;

/** It has to be there before the app listens. */
const room = new Room();
const tap = (): Promise<unknown> => hands("press", { keys: TALK, hold: 40 });
const quickBar = () => page("quick-bar");
/** What the orb in the bar shows. */
const mode = async (): Promise<string | null> => (await quickBar()).locator("canvas.orb").getAttribute("aria-label");
const shows = (wanted: string, seconds = 10): Promise<unknown> => until(`the bar to show "${wanted}"`, async () => (await mode()) === wanted, seconds);
/** The conversation has ended by itself, and the bar is gone. */
const quiet = (seconds = 25): Promise<unknown> => until("the end of the conversation", async () => !(await bar()), seconds);
const caption = async (): Promise<string> => (await quickBar()).locator(".caption").innerText({ timeout: 1_000 }).catch(() => "");
const asked = async (): Promise<{ how: string; ms: number }[]> => ((await control("/voice")) as { asked: { how: string; ms: number }[] }).asked;
const cancelled = async (): Promise<number> => ((await control("/voice")) as { cancelled: unknown[] }).cancelled.length;
const median = (values: number[]): number => Math.round([...values].sort((a, b) => a - b)[values.length >> 1]!);
/** Asks something, and returns when the last word was over and when the first sound of the answer came. */
const ask = async (file = QUESTION): Promise<{ from: number; to: number; first: number }> => {
  const { from_ms, to_ms } = await room.say(file);
  const first = await room.sound_after(to_ms + 50, 6_000);
  assert.ok(first, "an answer is heard");
  return { from: from_ms, to: to_ms, first };
};

await step("the app is installed and signed in, and greets nobody who has just signed in", async () => {
  theAppIsNeeded(true);
  copyFileSync(setup, "C:\\Users\\Public\\setup.exe");
  assert.equal(asUser("C:\\Users\\Public\\setup.exe", "/S"), 0);
  assert.ok(existsSync(APP));
  await startServer({ WITH_VOICE: "yes", REPLY_SOUND: STORY });
  await start();
  const window = await until("the main window", mainWindow, 40);
  await (await page("main")).getByRole("heading", { name: "Welcome to Beckon" }).waitFor({ timeout: 20_000 });
  await hands("click", { x: window.left + 300, y: window.top + 24, times: 1 });
  await signIn(EMAIL);
  const main = await page("main");
  await main.getByRole("heading", { name: "How do you want to call Sterling?" }).waitFor({ timeout: 15_000 });
  await main.getByRole("button", { name: "Done" }).click();
  await until("the orb", orb);
  say(`        ${(await room.devices()).filter((device) => device.standard).map(({ does, name }) => `${does}: ${name}`).join(", ")}`);
});

await step("the next start greets, and does not listen", async () => {
  await stop();
  const began = Date.now();
  await start();
  await until("the orb", orb, 60);
  const first = await room.sound_after(began, 20_000);
  const waits = /greeting\.waits (.+)/.exec(readFileSync(`${DATA}\\beckon.log`, "utf8"))?.[1];
  if (waits) say(`        Windows does not want to be disturbed (${waits.trim()}), so the orb only pulses`);
  assert.equal(first === null, waits !== undefined, "the greeting is heard, unless Windows does not want to be disturbed");
  await sleep(2_000);
  assert.equal(await bar(), undefined, "it opens no bar");
  assert.ok(!readFileSync(`${DATA}\\beckon.log`, "utf8").includes("microphone.open"), "the microphone stays closed");
  if (first) measures["start_to_greeting_ms"] = Math.round(first - began);
  await picture("greeting");
  await until("the main window", mainWindow, 5).then(closeMain).catch(() => undefined);
});

await step("a tap on the shortcut listens, and the answer comes in time", async () => {
  const [opened, waited]: [number[], number[]] = [[], []];
  for (let i = 0; i < 4; i += 1) {
    const pressed = Date.now();
    await tap();
    const chime = await room.sound_after(pressed, 5_000);
    assert.ok(chime, "a short sound says that it listens");
    opened.push(chime - pressed);
    await shows("Listening");
    if (i === 0) await picture("listening");
    await sleep(300);
    const { from, to, first } = await ask();
    waited.push(first - to);
    await shows("Speaking");
    if (i === 0) await picture("speaking");
    // The stand-in says how much sound it got: the words, what came shortly before them, and the pause after them.
    const heard = Number(/I spoke for (\d+) ms/.exec(await caption())?.[1] ?? (await asked()).at(-1)!.ms);
    assert.ok(heard > to - from + 600 && heard < to - from + 1_300, `${heard} ms of sound for ${Math.round(to - from)} ms of words`);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await quiet(5);
    await sleep(700);
  }
  measures["shortcut_to_listening_ms"] = opened.map(Math.round);
  measures["last_word_to_first_sound_ms"] = waited.map(Math.round);
  // 600 ms of these are the pause that ends a sentence.
  assert.ok(median(waited) < 1_000, `${median(waited)} ms`);
});

await step("after the answer it goes on listening, without the shortcut, and then the conversation ends by itself", async () => {
  await tap();
  await shows("Listening");
  await sleep(300);
  const { first } = await ask();
  const end = await room.silence_after(first, 1_000, 40_000);
  assert.ok(end, "the answer comes to an end");
  const length = end - first;
  assert.ok(Math.abs(length - STORY_MS) < 1_500, `the whole answer was heard: ${Math.round(length)} ms of about ${Math.round(STORY_MS)}`);
  await shows("Listening");
  await sleep(1_000);
  const before = (await asked()).length;
  await ask(FOLLOW_UP);
  assert.equal((await asked()).length, before + 1);
  await room.silence_after(Date.now(), 1_000, 40_000);
  const from = Date.now();
  await quiet();
  measures["listens_after_an_answer_s"] = +((Date.now() - from) / 1000).toFixed(1);
});

await step("the assistant does not hear itself in a room with an echo", async () => {
  await room.sounds_like({ echo_db: -6, delay_ms: 120, tail_ms: 200, noise_db: -60 });
  const stops = await cancelled();
  const lengths: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    await tap();
    await shows("Listening");
    await sleep(300);
    const { first } = await ask();
    const { first_ms, last_ms } = await room.heard(first, (await room.silence_after(first, 1_000, 40_000))! + 200, join(pictures, `echo-${i + 1}.wav`));
    lengths.push(last_ms! - first_ms!);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await quiet(5);
    await sleep(700);
  }
  measures["answer_with_echo_ms"] = lengths.map(Math.round);
  measures["answer_should_take_ms"] = Math.round(STORY_MS);
  assert.equal(await cancelled(), stops, "it was never interrupted");
});

await step("whoever talks over the assistant silences it", async () => {
  const [took, inQuiet]: [number[], number[]] = [[], []];
  for (const echo of [true, true, true, false, false, false]) {
    await room.sounds_like(echo ? { echo_db: -6, delay_ms: 120, tail_ms: 200, noise_db: -60 } : {});
    await tap();
    await shows("Listening");
    await sleep(300);
    const { first } = await ask();
    await sleep(3_500);
    const stops = await cancelled();
    const { from_ms } = await room.say(STOP);
    const silent = await room.silence_after(from_ms, 300, 4_000);
    assert.ok(silent, "it falls silent");
    (echo ? took : inQuiet).push(silent - from_ms);
    await until("the server to hear of it", async () => (await cancelled()) > stops, 5);
    if (took.length === 1 && echo) await picture("interrupted");
    say(`        ${echo ? "with" : "without"} echo: silent ${Math.round(silent - from_ms)} ms after the first sound of the voice, ${Math.round(silent - first)} ms after the answer began`);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await quiet(5);
    await sleep(700);
  }
  measures["voice_to_silence_with_echo_ms"] = took.map(Math.round);
  measures["voice_to_silence_ms"] = inQuiet.map(Math.round);
  assert.ok(median(inQuiet) < 400 && median(took) < 700, "it stops before the user has said two words");
});

/** Another program plays the story again and again, as a film in the background would. */
const film = (): ChildProcess => spawn("powershell", ["-NoProfile", "-Command", `$film = [System.Media.SoundPlayer]::new('${STORY}'); $film.PlayLooping(); Start-Sleep 60`], { stdio: "ignore", env });

await step("a film in the background asks nothing, and the user is heard over it", async () => {
  for (const [where, acoustics] of [["loudspeaker", { echo_db: -12, delay_ms: 120, tail_ms: 200, noise_db: -60 }], ["headset", {}]] as const) {
    // A new start, so that the app knows nothing about the room.
    await stop();
    await room.sounds_like(acoustics);
    const began = Date.now();
    await start();
    await until("the orb", orb, 60);
    const greeting = await room.sound_after(began, 15_000);
    if (greeting) await room.silence_after(greeting, 1_500, 30_000);
    await until("the main window", mainWindow, 3).then(closeMain).catch(() => undefined);
    const plays = film();
    try {
      assert.ok(await room.sound_after(Date.now(), 15_000), "the film is on");
      await sleep(1_000);
      const before = (await asked()).length;
      await tap();
      await shows("Listening");
      // With a loudspeaker, nobody speaks at first. With a headset, the user does not wait.
      await sleep(where === "loudspeaker" ? 4_500 : 300);
      assert.equal((await asked()).length, before, `${where}: the film has asked nothing`);
      const { from_ms, to_ms } = await room.say(QUESTION);
      await until("the question", async () => (await asked()).length > before, 10);
      const [words, heard] = [Math.round(to_ms - from_ms), (await asked()).at(-1)!.ms];
      say(`        ${where}: ${heard} ms of sound for ${words} ms of words`);
      assert.ok(heard > words && heard < words + 2_500, `${where}: ${heard} ms of sound for ${words} ms of words`);
    } finally { plays.kill(); }
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await quiet(5);
    await sleep(700);
  }
});

await step("with the key held, it listens exactly as long", async () => {
  await room.sounds_like({});
  const before = (await asked()).length;
  const holding = hands("press", { keys: TALK, hold: 4_000 }).then(() => Date.now());
  await sleep(900);
  const { from_ms, to_ms } = await room.say(QUESTION);
  await picture("held").catch(() => undefined);
  const released = await holding;
  const first = await room.sound_after(released - 50, 5_000);
  assert.ok(first, "an answer is heard");
  measures["key_released_to_first_sound_ms"] = Math.round(first - released);
  const all = await asked();
  assert.equal(all.length, before + 1);
  assert.ok(all.at(-1)!.ms > to_ms - from_ms && all.at(-1)!.ms <= 4_300, `${all.at(-1)!.ms} ms of sound`);
  await hands("press", { keys: [CTRL, ALT, SHIFT, BACKSPACE], hold: 40 });
  await quiet(5);
});

await step("the shortcut for silence stops everything", async () => {
  await tap();
  await shows("Listening");
  await sleep(300);
  await ask();
  await sleep(2_000);
  const pressed = Date.now();
  await hands("press", { keys: [CTRL, ALT, SHIFT, BACKSPACE], hold: 40 });
  const silent = await room.silence_after(pressed, 300, 4_000);
  assert.ok(silent && silent - pressed < 300, `silent after ${Math.round(silent! - pressed)} ms`);
  measures["stop_everything_ms"] = Math.round(silent - pressed);
  await quiet(3);
});

await step("the shortcut for the microphone switches it off and on, and everybody can see it", async () => {
  const MUTE = [CTRL, ALT, SHIFT, M];
  await hands("press", { keys: MUTE, hold: 40 });
  await sleep(500);
  await picture("muted");
  const before = (await asked()).length;
  await tap();
  await (await quickBar()).getByText("Your microphone is muted.").waitFor({ timeout: 5_000 });
  await room.say(QUESTION);
  await sleep(1_500);
  assert.equal((await asked()).length, before, "nothing was heard");
  await picture("muted-bar");
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await quiet(5);
  await hands("press", { keys: MUTE, hold: 40 });
  await sleep(500);
  await tap();
  await shows("Listening");
  await sleep(300);
  await ask();
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await quiet(5);
});

await step("another loudspeaker in the middle of an answer goes on with it", async () => {
  await tap();
  await shows("Listening");
  await sleep(300);
  const { first } = await ask();
  await sleep(3_000);
  await room.make_standard("plays", SPARE);
  const gone = await room.silence_after(Date.now() - 200, 500, 5_000);
  assert.ok(gone, "the first loudspeaker falls silent");
  await sleep(2_000);
  await room.make_standard("plays", LOUDSPEAKER);
  const back = await room.sound_after(Date.now(), 5_000);
  assert.ok(back, "and goes on when it is the standard one again");
  const end = await room.silence_after(back, 1_000, 40_000);
  measures["answer_over_two_loudspeakers_ms"] = Math.round(end! - first);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await quiet(5);
});

await step("another microphone while it listens is used at once", async () => {
  await room.make_standard("records", SPARE);
  await sleep(500);
  await tap();
  await until("the bar", bar, 5);
  await sleep(1_500);
  await room.make_standard("records", MICROPHONE);
  await shows("Listening");
  await sleep(1_000);
  await ask();
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await quiet(5);
});

await step("nobody is greeted while something fills a screen, also behind the app's own window", async () => {
  await stop();
  const times = (): number => readFileSync(`${DATA}\\beckon.log`, "utf8").split("greeting.waits").length;
  const before = times();
  const black = "Add-Type -AssemblyName System.Windows.Forms; $f = [System.Windows.Forms.Form]::new(); $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.BackColor = 'Black'; $f.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; [void]$f.ShowDialog()";
  const fills = spawn("powershell", ["-NoProfile", "-Command", black], { stdio: "ignore", env });
  try {
    await sleep(5_000);
    const began = Date.now();
    await start();
    await until("the orb", orb, 60);
    assert.equal(await room.sound_after(began, 6_000), null, "it says nothing");
    assert.equal(times(), before + 1, "and the log says why");
    await picture("something-fills-the-screen");
  } finally { fills.kill(); }
});

await step("if Windows does not allow the microphone, the app says so and helps", async () => {
  // Windows asks only when a program that has never had the microphone opens it. So it is a new start.
  await stop();
  assert.equal(asUser("cmd.exe", "/c C:\\Users\\Public\\microphone.cmd Deny"), 0);
  const began = Date.now();
  await start();
  await until("the orb", orb, 60);
  const greeting = await room.sound_after(began, 6_000);
  if (greeting) await room.silence_after(greeting, 1_500, 30_000);
  await until("the main window", mainWindow, 3).then(closeMain).catch(() => undefined);
  await tap();
  const answer = (await quickBar()).getByRole("status");
  const said = await until("the reason", async () => (await answer.innerText({ timeout: 500 }).catch(() => "")) || undefined, 12);
  say(`        ${said.replaceAll("\n", " / ")}`);
  await picture("not-allowed");
  assert.match(said, /I can't hear you/);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  // As soon as it is allowed, the app starts again by itself, without its window.
  await quiet(5);
  const before = readFileSync(`${DATA}\\beckon.log`, "utf8").split("app.started").length;
  assert.equal(asUser("cmd.exe", "/c C:\\Users\\Public\\microphone.cmd Allow"), 0);
  const allowed = Date.now();
  await until("the new start", async () => readFileSync(`${DATA}\\beckon.log`, "utf8").split("app.started").length > before, 20);
  await letGo();
  await until("the orb", orb, 60);
  measures["allowed_to_orb_ms"] = Date.now() - allowed;
  assert.equal(await room.sound_after(allowed, 6_000), null, "it does not greet once more");
  assert.equal(await mainWindow(), undefined, "nobody has asked for the main window");
  await tap();
  await shows("Listening");
  await sleep(300);
  await ask();
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await quiet(5);
});

await step("a song in the browser stops, goes on and gets quieter when the user says so", async () => {
  // It says in the title of its window whether it plays, and tells Windows its name, as YouTube does.
  writeFileSync(join(WORDS, "player.html"), `<!doctype html><meta charset="utf-8"><title>The song loads</title><audio id="song" src="story.wav" loop></audio><script>
    const song = document.getElementById("song");
    for (const event of ["play", "playing", "pause"]) song.addEventListener(event, () => { document.title = song.paused ? "The song is silent" : "The song plays"; });
    navigator.mediaSession.metadata = new MediaMetadata({ title: "Dragon song", artist: "Somebody" });
    song.play().catch((error) => { document.title = "The song fails: " + error.name; });
  </script>`);
  interface Result { ok: boolean; code: string; summary: string; data: Record<string, unknown> }
  /** Says something for which the played model calls this, and returns what it is told. */
  const wish = async (call: string, args: object): Promise<Result> => {
    const before = ((await control("/results")) as Result[]).length;
    await control("/next", { steps: [{ call, args }, { say: "Very well." }] });
    await tap();
    await shows("Listening");
    await sleep(300);
    const { to_ms } = await room.say(QUESTION);
    const result = await until(`the result of ${call}`, async () => ((await control("/results")) as Result[])[before], 20);
    say(`        ${call} ${JSON.stringify(args)}: ${Math.round(Date.now() - to_ms)} ms after the last word, ${JSON.stringify(result)}`);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await quiet(5);
    return result;
  };
  const titles = async (): Promise<string[]> => ((await hands<{ title: string }[]>("all_windows")) ?? []).map(({ title }) => title);
  const song = (state: string): Promise<unknown> => until(`"The song ${state}"`, async () => (await titles()).some((title) => title.includes(`The song ${state}`)), 20);
  asUser(String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, String.raw`--user-data-dir=C:\Users\Public\edge-trial --no-first-run --autoplay-policy=no-user-gesture-required --app=file:///C:/beckon-test/words/player.html`, false);
  try {
    await song("plays");
    assert.ok(await room.sound_after(Date.now(), 10_000), "the song is heard");
    await sleep(1_500);
    const paused = await wish("system_media", { command: "pause" });
    await song("is silent");
    assert.equal(paused.ok, true, paused.summary);
    const on = await wish("system_media", { command: "play" });
    await song("plays");
    assert.equal(on.ok, true, on.summary);
    const softer = await wish("system_volume", { level: 30 });
    assert.deepEqual([softer.ok, softer.data["level"]], [true, 30], softer.summary);
    const louder = await wish("system_volume", { change: 10 });
    assert.deepEqual([louder.ok, louder.data["level"]], [true, 40], louder.summary);
    assert.equal((await wish("system_volume", { level: 100 })).ok, true);
  } catch (error) {
    say(`        windows: ${(await titles()).join(" | ")}`);
    await picture("song");
    throw error;
  } finally { spawnSync("taskkill", ["/F", "/T", "/IM", "msedge.exe"], { stdio: "ignore" }); }
});

await step("what the app needs while it listens and speaks", async () => {
  await letGo();
  interface Use { processes: number; private_mb: number; cpu_seconds: number; cores: number }
  await tap();
  await sleep(1_500);
  await room.say(QUESTION);
  const first = await hands<Use>("measure", { process: "beckon" });
  await sleep(10_000);
  const second = await hands<Use>("measure", { process: "beckon" });
  measures["talking_private_mb"] = second.private_mb;
  measures["talking_cpu_percent_of_a_core"] = +((second.cpu_seconds - first.cpu_seconds) / 10 * 100).toFixed(1);
  await hands("press", { keys: [CTRL, ALT, SHIFT, BACKSPACE], hold: 40 });
});

await step("the main window shows the devices and what is left of the day", async () => {
  await sleep(1_000);
  const main = await openMain();
  await main.getByText(/voice minutes left today/).waitFor({ timeout: 10_000 });
  // It was opened with a double click on the orb, and the first of the two clicks has begun to listen. That must not go on.
  await until("the orb to rest", async () => (await (await page("orb")).getByRole("button").getAttribute("aria-label")) === "Beckon", 3);
  const choices: string[] = await main.getByRole("combobox", { name: "Microphone" }).locator("option").allTextContents();
  say(`        microphones: ${choices.join(", ")}`);
  assert.ok(choices.some((name) => name.includes(MICROPHONE)), "the microphone can be picked by its name");
  await picture("settings");
  await closeMain();
});

await step("the log says what the devices did, and nothing about the user", async () => {
  const log = readFileSync(`${DATA}\\beckon.log`, "utf8");
  writeFileSync(join(pictures, "beckon.log"), log);
  assert.ok(log.includes("microphone.open") && log.includes("speaker.open"));
  assert.ok(!/asha|example\.com|mountain|dragon|spoke for|line A/i.test(log), "no words, no address and no name of a device");
  assert.ok(!/speaker\.(alone|open \w+ alone)/.test(log), "Windows always tells what other programs play");
  say(log.split("\n").filter((line) => /microphone|speaker/.test(line)).slice(-30).map((line) => `        ${line}`).join("\n"));
  const { problems } = (await control("/voice")) as { problems: string[] };
  assert.deepEqual(problems, [], "the voice was asked for everything in the right way");
});

await room.close();
finish();
