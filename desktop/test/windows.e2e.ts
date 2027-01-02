// The windows in a real browser, with a made-up program behind them. Needs Playwright with Chromium:
//   node --test test/windows.e2e.ts
// With PICTURES=folder it also saves a picture of every step.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Fact, Reminder, Routine } from "../../shared/generated/typescript/protocol.ts";
import type { AppEvent, AppState } from "../src/bridge.ts";

/** Playwright is installed on the machine and not a package of this project, so its types are not known here. */
type Page = any;
type Browser = any;
const { chromium } = createRequire(import.meta.url)("playwright") as Page;
const DIST = join(import.meta.dirname, "../dist");
const PICTURES = process.env["PICTURES"];
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
/** The same rules as in the app (src-tauri/tauri.conf.json). */
const RULES = Object.entries((JSON.parse(readFileSync(join(import.meta.dirname, "../src-tauri/tauri.conf.json"), "utf8")) as { app: { security: { csp: Record<string, string> } } }).app.security.csp).map(([name, value]) => `${name} ${value}`).join("; ");

let server: Server;
let browser: Browser;
let address: string;
before(async () => {
  if (PICTURES) mkdirSync(PICTURES, { recursive: true });
  server = createServer((request, response) => {
    const path = join(DIST, new URL(request.url!, "http://x").pathname);
    try {
      const file = readFileSync(path);
      response.setHeader("content-type", TYPES[extname(path)] ?? "application/octet-stream");
      response.setHeader("content-security-policy", RULES);
      response.end(file);
    } catch { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
after(async () => { await browser.close(); server.close(); });

interface Fake {
  page: Page;
  /** All commands so far, with what was given to them. */
  calls: { command: string; given: Record<string, unknown> }[];
  /** Says what a command returns from now on. An Error is a refusal with its text. */
  answers(command: string, answer: unknown): void;
  tell(event: AppEvent): Promise<void>;
  /** What the browser complained about. */
  complaints: string[];
}

const keys = (...keys: string[]) => ({ keys, problem: null });
const QUIET: AppState["talking"] = { mode: "idle", muted: false, live: false, microphone: false, hears: "", says: "" };
const STATE: AppState = {
  account: null, online: true, can_talk: true, talking: QUIET, shortcuts: { talk: keys("Alt", "Shift", "Space"), mute: keys("Ctrl", "Alt", "Shift", "M"), stop: keys("Ctrl", "Alt", "Shift", "Backspace") },
  preferences: {
    character: "sterling", address: "sir", name: "Asha", humour: "light", reply_length: "normal", hindi_script: "roman", greeting: "spoken", greeting_weather: true, greeting_news: false, greeting_pc: true, city: "",
    follow_up: true, sounds: true, approval_sounds: true, volume: 80, microphone: null, speaker: null, email: "program", glass: true, orb: "always", follow_mouse: true, captions: true, reduce_motion: false,
    nudges: true, nudges_a_day: 3, quiet_hours: true, quiet_from: "22:00", quiet_to: "08:00", quiet_mode: false, game: "automatic", start_with_windows: false,
  },
  rules: { always: [], usual: (["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos"] as const).map((name) => ({ which: name.toLowerCase() as "desktop", name, on: true })), added: [] },
  page: "talk", group: "assistant", set_up: true, looking: false, found: [], sources: [], suggestions: [],
  plan: { id: "trial", name: "Trial", ends_at: new Date(Date.now() + 4.5 * 86_400_000).toISOString(), limits: { voice_minutes_a_day: 10, typed_messages_a_day: 100, live_answers_a_day: 10, complex_tasks_a_day: 1, hard_tasks_a_month: 0 } },
  minutes: { left: 9, of: 10 }, glass: true, calm: false, game: false, covered: false, locked: false, graphics: true, signed_out: null, nudge: null, outcome: null, hint: null, hints_off: 0, trouble: null, sample: null, tries_microphone: false, card: null, task: null,
  version: "Beckon 0.5.0, protocol 1, specification 1.1",
};
const signedIn: AppState = { ...STATE, account: { email: "asha@example.com", character: "sterling" } };
/** One group of the settings. */
const settings = (group: AppState["group"], more: Partial<AppState> = {}): AppState => ({ ...signedIn, page: "settings", group, ...more });
/** What the lists of the user hold if a test does not say anything else. */
const NOTHING = { sound_devices: { microphones: [], speakers: [] }, reminders: { coming: [], past: [] }, memories: [], routines: [], reports: [], phrases: [], meters: { battery: null, memory: null, disk: null }, activity: { items: [], more: false, old: false } };

const open = async (name: string, state: AppState, size: { width: number; height: number }, answers: Record<string, unknown> = {}, options: { reducedMotion?: "reduce"; forcedColors?: "active"; colorScheme?: "light"; hasTouch?: true } = {}): Promise<Fake> => {
  answers = { ...NOTHING, ...answers };
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: PICTURES ? 2 : 1, ...options });
  const page = await context.newPage();
  const complaints: string[] = [];
  const calls: Fake["calls"] = [];
  page.on("console", (message: Page) => { if (message.type() === "error" || message.type() === "warning") complaints.push(message.text()); });
  page.on("pageerror", (error: unknown) => complaints.push(String(error)));
  await page.exposeFunction("fakeCommand", async (command: string, given: Record<string, unknown>) => {
    calls.push({ command, given });
    let answer = answers[command];
    if (typeof answer === "function") answer = await (answer as (given: Record<string, unknown>) => unknown)(given);
    return answer instanceof Error ? { refused: answer.message } : { value: answer ?? null };
  });
  await page.addInitScript((first: AppState) => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const w = window as unknown as Record<string, unknown>;
    let channel: number | undefined;
    let index = 0;
    const tell = (message: unknown): void => { callbacks.get(channel!)?.({ message, index: index++ }); };
    w["tell"] = tell;
    w["__TAURI_INTERNALS__"] = {
      transformCallback(callback: (value: unknown) => void) { const id = callbacks.size + 1; callbacks.set(id, callback); return id; },
      async invoke(command: string, given: Record<string, unknown> = {}) {
        if (command === "watch") { channel = (given["channel"] as { id: number }).id; tell({ kind: "state", state: first }); w["listens"] = true; }
        const { refused, value } = (await (w["fakeCommand"] as (c: string, g: unknown) => Promise<{ refused?: string; value: unknown }>)(command, JSON.parse(JSON.stringify(given))));
        if (refused !== undefined) throw refused;
        return value;
      },
    };
  }, state);
  await page.goto(`${address}/${name}.html`);
  await page.waitForFunction(() => (window as unknown as { listens?: true }).listens);
  // The desktop behind the glass.
  await page.addStyleTag({ url: `${address}/none.css` }).catch(() => undefined);
  complaints.length = 0;
  return { page, calls, complaints, answers: (command, answer) => { answers[command] = answer; }, tell: (event) => page.evaluate((e: AppEvent) => (window as unknown as { tell(e: unknown): void }).tell(e), event) };
};

/** The main window over the desktop of the design, with the glass that Windows draws, so that one can lay it beside the pictures of the design. */
const onTheDesktop = async ({ page }: Fake): Promise<Buffer> => {
  const window = (await page.screenshot({ omitBackground: true })) as Buffer;
  const { width, height } = page.viewportSize();
  const around = width <= 1120 && height <= 720 ? { width: 1440, height: 900, left: (1440 - width) / 2, top: height === 720 ? 62 : 120 } : { width, height, left: 0, top: 0 };
  const desk = await page.context().newPage();
  await desk.setViewportSize({ width: around.width, height: around.height });
  const image = (data: Buffer): string => `data:image/png;base64,${data.toString("base64")}`;
  await desk.setContent(`<style>body { margin: 0; background: url(${image(readFileSync(join(import.meta.dirname, "../../docs/design/screens/Desktop.png")))}) 0 0 / cover; }
    div { position: absolute; left: ${around.left}px; top: ${around.top}px; width: ${width}px; height: ${height}px; border-radius: 8px; overflow: hidden; backdrop-filter: blur(44px) saturate(1.3); } img { display: block; width: 100%; }</style><div><img src="${image(window)}"></div>`);
  await desk.waitForFunction(() => document.images[0]!.complete);
  const all = (await desk.screenshot()) as Buffer;
  await desk.close();
  return all;
};
const picture = async (fake: Fake, name: string): Promise<void> => {
  if (!PICTURES) return;
  const { page } = fake;
  await page.waitForTimeout(350);
  if (await page.locator(".window").count()) { writeFileSync(join(PICTURES, `${name}.png`), await onTheDesktop(fake)); return; }
  // A colourful desktop behind the small windows, because their glass lets a little of it through.
  await page.evaluate(() => { document.documentElement.style.background = "linear-gradient(120deg, #234a9a, #0f172a 40%, #7c3f1d 75%, #f97316)"; });
  await page.screenshot({ path: join(PICTURES, `${name}.png`) });
  await page.evaluate(() => { document.documentElement.style.background = ""; });
};

/** Waits until everything has come to its place. What goes round and round does not count. */
const settled = ({ page }: Fake): Promise<void> => page.waitForFunction(() => document.getAnimations().every((one) => one.playState === "finished" || one.effect!.getComputedTiming().iterations! > 1));
const MAIN = { width: 1120, height: 720 };
/** The small windows are larger than what they show, by this much on each side (`place::EDGE` and `place::SOFT`). */
const [EDGE, SOFT] = [16, 8];
const BAR = { width: 760 + 2 * EDGE, height: 300 + 2 * EDGE };
const commands = (fake: Fake): string[] => fake.calls.map((call) => call.command).filter((command) => command !== "watch");
/** What the page tells the program takes a moment to come here, longer on a busy machine. */
const soon = async (look: () => void | Promise<void>, until = 3_000): Promise<void> => {
  for (let waited = 0; ; waited += 10) {
    try { return await look(); } catch (error) { if (waited >= until) throw error; }
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
};
const called = (fake: Fake, command: string): Promise<void> => soon(() => assert.ok(commands(fake).includes(command), `${command} is missing: ${commands(fake).join(", ")}`));
const lastCalled = (fake: Fake, command: string): Promise<void> => soon(() => assert.equal(commands(fake).at(-1), command));
const given = (fake: Fake, command: string): Record<string, unknown>[] => fake.calls.filter((call) => call.command === command).map((call) => call.given);
/** Whether one sees all of it, without scrolling. */
const inSight = (locator: Page): Promise<boolean> => locator.evaluate((element: Element) => {
  const { top, bottom } = element.getBoundingClientRect();
  for (let around = element.parentElement; around; around = around.parentElement) {
    const box = around.getBoundingClientRect();
    if (getComputedStyle(around).overflowY !== "visible" && (top < box.top - 1 || bottom > box.bottom + 1)) return false;
  }
  return true;
});
/** What is too small for a finger (15.4): from the middle of each of these, how far a click still reaches it. */
const tooSmall = (locator: Page): Promise<string[]> => locator.evaluateAll((all: HTMLElement[]) => all.flatMap((element) => {
  element.scrollIntoView({ block: "center" });
  const { left, top, width, height } = element.getBoundingClientRect();
  const [x, y] = [left + width / 2, top + height / 2];
  const far = (dx: number, dy: number): number => { let steps = 0; while (steps < 22 && element.contains(document.elementFromPoint(x + dx * steps, y + dy * steps))) steps += 1; return steps; };
  const [wide, high] = [far(-1, 0) + far(1, 0), far(0, -1) + far(0, 1)];
  return wide < 44 || high < 44 ? [`${element.getAttribute("aria-label") ?? element.textContent}: ${wide} x ${high}`] : [];
}));

describe("the windows", { concurrency: 5 }, () => {

test("signing in with Google: the browser opens, and going back works", async () => {
  let finish: (value: unknown) => void = () => undefined;
  const fake = await open("main", STATE, MAIN, { sign_in_ways: { google: true, email: true }, sign_in_with_google: () => new Promise((resolve) => { finish = resolve; }) });
  const { page } = fake;
  await page.getByRole("heading", { name: "Welcome to Beckon" }).waitFor();
  await page.getByText("you confirm that you are 18 or older").waitFor();
  await picture(fake, "1-sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await page.getByRole("heading", { name: "Go on in your browser" }).waitFor();
  await picture(fake, "2-browser");
  await page.getByRole("button", { name: "Open the page again" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  finish(new Error("Signing in was cancelled."));
  await page.getByRole("heading", { name: "Welcome to Beckon" }).waitFor();
  await page.getByRole("alert").getByText("Signing in was cancelled.").waitFor();
  assert.deepEqual(commands(fake), ["sign_in_ways", "sign_in_with_google", "reopen_browser", "cancel_sign_in"]);
  assert.deepEqual(fake.complaints, []);
});

test("signing in with a code, with a wrong one first, and then moving Beckon to this PC", async () => {
  const fake = await open("main", STATE, MAIN, { sign_in_ways: { google: true, email: true }, send_code: 60, sign_in_with_code: new Error("This is not the right code. Check the email and try again.") });
  const { page } = fake;
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByLabel("Email address").fill("asha@example.com");
  await picture(fake, "3-address");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Type the code" }).waitFor();
  await page.getByText(/ask for a new code in \d+ seconds/).waitFor();
  const code = page.getByLabel("Code with six digits");
  assert.ok(await code.evaluate((element: Element) => element === document.activeElement), "one can type at once");
  await code.pressSequentially("12a 3456 7");
  assert.equal(await code.inputValue(), "123456", "only the six digits stay");
  for (const pasted of [" 123456", "123 456", "123-456\n", "Your code to sign in is 123456"]) {
    await code.fill("");
    await code.evaluate((element: HTMLInputElement, text: string) => { element.focus(); document.execCommand("insertText", false, text); }, pasted);
    assert.equal(await code.inputValue(), "123456", pasted);
  }
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("not the right code").waitFor();
  await picture(fake, "4-code");

  fake.answers("sign_in_with_code", { step: "device_taken", other_device: "OFFICE-PC", moves_left: 3 });
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Move Beckon to this PC?" }).waitFor();
  await page.getByText("in use on OFFICE-PC").waitFor();
  await page.getByText("You can still do this 3 times in the next 30 days.").waitFor();
  await picture(fake, "5-move");
  fake.answers("move_here", { step: "done" });
  await page.getByRole("button", { name: "Move it to this PC" }).click();
  await fake.tell({ kind: "state", state: { ...signedIn, set_up: false } });
  await page.getByRole("heading", { name: "Who would you like to work with?" }).waitFor();
  assert.deepEqual(commands(fake), ["sign_in_ways", "send_code", "sign_in_with_code", "sign_in_with_code", "move_here"]);
  assert.deepEqual(fake.calls.find((call) => call.command === "sign_in_with_code")!.given, { code: "123456" });
  assert.deepEqual(fake.complaints, []);
});

test("without the server, the first page says so and can try again", async () => {
  const fake = await open("main", STATE, MAIN, { sign_in_ways: new Error("Beckon can't reach its server. Check your internet connection and try again.") });
  await fake.page.getByRole("alert").getByText("can't reach its server").waitFor();
  await picture(fake, "7-no-server");
  fake.answers("sign_in_ways", { google: false, email: true });
  await fake.page.getByRole("button", { name: "Try again" }).click();
  await fake.page.getByRole("button", { name: "Continue with email" }).waitFor();
  assert.equal(await fake.page.getByRole("button", { name: "Continue with Google" }).count(), 0, "only what the server offers");
});

test("the recorder shows the keys, warns about a conflict, and saves", async () => {
  const fake = await open("main", settings("shortcuts"), MAIN, {
    check_shortcut: (given: Record<string, unknown>) => {
      const { code } = given["pressed"] as { code: string };
      if (code === "KeyM") return { saved: "ctrl+alt+KeyM", keys: ["Ctrl", "Alt", "M"], verdict: { kind: "careful", text: "Word also uses this shortcut. It would then always go to Beckon." } };
      if (code === "F12") return { saved: "ctrl+F12", keys: ["Ctrl", "F12"], verdict: { kind: "refused", text: "Windows needs this shortcut itself. Choose another one." } };
      return { saved: null, keys: ["Ctrl"], verdict: { kind: "good" } };
    },
    save_shortcut: new Error("Another app already uses this shortcut. Choose another one."),
  });
  const { page } = fake;
  await page.getByRole("heading", { name: "Shortcuts" }).waitFor();
  await picture(fake, "8-shortcuts");
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  const save = page.getByRole("button", { name: "Use this shortcut" });
  await page.keyboard.down("Control");
  await page.locator("kbd", { hasText: "Ctrl" }).waitFor();
  assert.ok(await save.isDisabled(), "Ctrl alone is no shortcut");
  await page.keyboard.press("F12");
  await page.getByText("Windows needs this shortcut itself").waitFor();
  assert.ok(await save.isDisabled());
  await page.keyboard.down("Alt");
  await page.keyboard.press("m");
  await page.getByText("Word also uses this shortcut").waitFor();
  assert.ok(await save.evaluate((element: Element) => element.getBoundingClientRect().bottom <= innerHeight), "the recorder can be seen without scrolling");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  await picture(fake, "9-recorder");
  const sleeps = (): unknown[] => fake.calls.filter((call) => call.command === "record_shortcut").map((call) => call.given["on"]);
  await soon(() => assert.deepEqual(sleeps(), [true], "the present shortcut sleeps while a new one is recorded"));
  await save.click();
  await page.getByText("Another app already uses this shortcut").waitFor();
  await soon(() => assert.equal(sleeps().at(-1), false, "and it works again as soon as one is somewhere else"));
  await page.getByRole("textbox", { name: "Press the new shortcut" }).focus();
  await soon(() => assert.equal(sleeps().at(-1), true));
  fake.answers("save_shortcut", null);
  await save.click();
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).waitFor();
  await soon(() => assert.equal(sleeps().at(-1), false));
  assert.deepEqual(fake.calls.find((call) => call.command === "save_shortcut")!.given, { name: "talk", saved: "ctrl+alt+KeyM" });
  assert.deepEqual(fake.complaints, []);
});

test("the recorder notices a shortcut that another app has, although Windows hides the key", async () => {
  const fake = await open("main", settings("shortcuts"), MAIN, {
    check_shortcut: (given: Record<string, unknown>) => {
      const { code } = given["pressed"] as { code: string };
      if (code === "Pause") return { saved: null, keys: ["Ctrl", "Alt"], verdict: { kind: "refused", text: "This key can't be used. Choose another one." } };
      return code === "Space" ? { saved: "ctrl+alt+Space", keys: ["Ctrl", "Alt", "Space"], verdict: { kind: "refused", text: "Ctrl + Alt + Space is used by another app. Choose a different shortcut." } }
        : { saved: null, keys: ["Ctrl", "Alt"], verdict: { kind: "good" } };
    },
  });
  const { page } = fake;
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await page.keyboard.down("Control");
  await page.keyboard.down("Alt");
  // The other app gets the press, and only the release comes here.
  await page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", ctrlKey: true, altKey: true, bubbles: true })));
  await page.getByText("Ctrl + Alt + Space is used by another app").waitFor();
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  await page.getByText("Ctrl + Alt + Space is used by another app").waitFor();
  assert.ok(await page.getByRole("button", { name: "Use this shortcut" }).isDisabled());

  await page.keyboard.down("Control");
  await page.keyboard.press("Pause");
  await page.getByText("This key can't be used").waitFor();
  await page.keyboard.up("Control");
});

test("the recorder says when it does not hear", async () => {
  const fake = await open("main", settings("shortcuts"), MAIN);
  const { page } = fake;
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await page.getByText("Press the new shortcut", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Shortcuts" }).click();
  await page.getByText("Click here, then press the new shortcut").click();
  await page.getByText("Press the new shortcut", { exact: true }).waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("Escape leaves the recorder, and a problem with the shortcut is shown", async () => {
  const broken = { ...STATE.shortcuts, talk: { keys: ["Alt", "Shift", "Space"], problem: "Alt + Shift + Space is used by another app. Choose a different shortcut." } };
  const fake = await open("main", settings("shortcuts", { online: false, shortcuts: broken }), MAIN);
  const { page } = fake;
  await page.getByText("Alt + Shift + Space is used by another app").waitFor();
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).waitFor();
  // A shortcut that does not work is not named on the page Talk either.
  await fake.tell({ kind: "state", state: { ...signedIn, shortcuts: broken } });
  await page.getByText("Click the orb, or type.").waitFor();
  await fake.tell({ kind: "state", state: settings("general") });
  await page.getByText("asha@example.com").waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Close to tray" }).click();
  await lastCalled(fake, "close_main");
  assert.deepEqual(commands(fake).slice(-2), ["sign_out", "close_main"]);
});

test("the quick bar: one types, sees the answer, and the bar goes away by itself", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page, calls } = fake;
  const input = page.getByRole("textbox", { name: "Ask Sterling" });
  await input.waitFor();
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(30);
  assert.ok(await input.evaluate((element: Element) => element === document.activeElement));
  const heights = () => calls.filter((call) => call.command === "size_quick_bar").map((call) => call.given["height"]);
  await soon(() => assert.equal(heights().at(-1), 76 + 2 * EDGE));
  await picture(fake, "10-quick-bar");
  await input.fill("Open Chrome");
  await page.keyboard.press("Enter");
  await page.getByRole("img", { name: "Working" }).waitFor();
  assert.equal(await input.inputValue(), "");
  await fake.tell({ kind: "answer", text: "Your message has reached the server. I can't answer yet: that comes with the next version." });
  await page.getByRole("status").getByText("can't answer yet").waitFor();
  await soon(() => assert.ok((heights().at(-1) as number) > 140));
  await picture(fake, "11-answer");
  assert.deepEqual(calls.find((call) => call.command === "ask")!.given, { text: "Open Chrome" });
  await fake.tell({ kind: "answer", text: "word ".repeat(400) });
  await soon(() => assert.equal(heights().at(-1), 76 + 12 + 220 + 2 * EDGE, "a long answer scrolls"));

  // It stays while the mouse is on it, and goes six seconds after it has been read.
  await fake.tell({ kind: "answer", text: "Done." });
  await page.mouse.move(300, 125);
  await page.mouse.move(300, 130);
  await page.waitForTimeout(7_100);
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await page.mouse.move(300, 320);
  await page.waitForTimeout(7_100);
  await called(fake, "close_quick_bar");
  assert.deepEqual(fake.complaints, []);
});

test("the quick bar: Escape closes it, a problem is shown, and opening it again starts afresh", async () => {
  const fake = await open("quick-bar", { ...signedIn, account: { email: "a@example.com", character: "vesper" } }, BAR, { ask: new Error("I'm offline. I'll be back when the connection returns.") });
  const { page } = fake;
  const input = page.getByRole("textbox", { name: "Ask Vesper" });
  const shown = async (): Promise<boolean> => (await page.locator("main").evaluate((element: Element) => getComputedStyle(element).opacity)) === "1";
  await input.waitFor();
  assert.equal(await shown(), false, "nothing can be seen before the bar opens");
  await fake.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await shown(), true);
  await input.fill("Hello");
  await page.keyboard.press("Enter");
  await page.getByText("I'm offline.").waitFor();
  assert.equal(await input.inputValue(), "Hello", "what could not be sent is still there");
  await picture(fake, "12-vesper-offline");

  // A click elsewhere closes the bar. What was typed is still there when it opens again, and what was shown is not.
  await input.fill("half a sentence");
  let last: boolean | undefined;
  fake.answers("hide_quick_bar", async () => { last = await shown(); });
  await fake.tell({ kind: "closed" });
  await page.locator(".quick.folds").waitFor();
  await lastCalled(fake, "hide_quick_bar"); // The window goes
  await soon(() => assert.equal(last, false, "its last picture is an empty one"));
  await fake.tell({ kind: "answer", text: "Too late." });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await shown(), true);
  assert.equal(await input.inputValue(), "half a sentence");
  assert.equal(await page.getByRole("status").count(), 0);
  await page.keyboard.type("Another one");
  assert.equal(await input.inputValue(), "Another one", "typing replaces what was there");

  // The first letters can come before the page hears that the bar is open.
  await fake.tell({ kind: "closed" });
  await page.keyboard.type("op");
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.keyboard.type("en it");
  assert.equal(await input.inputValue(), "open it");

  // The same after it has folded into its orb. What was typed then is not added to what stood there.
  await fake.tell({ kind: "closed" });
  await page.locator(".quick.away").waitFor();
  await page.keyboard.type("no");
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.keyboard.type("w");
  assert.equal(await input.inputValue(), "now");

  // Whoever opens it while it still folds does not see the last answer again.
  await fake.tell({ kind: "answer", text: "An old answer." });
  await page.getByText("An old answer.").waitFor();
  await fake.tell({ kind: "closed" });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await page.getByText("An old answer.").count(), 0);
  await page.waitForTimeout(400);
  assert.equal(await shown(), true, "and it stays open");

  // Escape throws it away. The bar can say its new size right after it.
  fake.calls.length = 0;
  await page.keyboard.press("Escape");
  await called(fake, "close_quick_bar");
  await fake.tell({ kind: "closed" });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await input.inputValue(), "");
});

test("the quick bar: a letter that arrives just after the bar has closed does not stand before the next words", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const input = fake.page.getByRole("textbox");
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell({ kind: "closed" });
  // Another program has taken the keyboard in the middle of a word.
  await input.evaluate((element: HTMLInputElement) => { element.focus(); document.execCommand("insertText", false, "g"); });
  await fake.page.waitForTimeout(1_000);
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.page.keyboard.type("go");
  assert.equal(await input.inputValue(), "go");
  await input.press("End");
  await fake.page.keyboard.type(" on");
  assert.equal(await input.inputValue(), "go on", "while the bar is open, nothing is marked");
});

test("the quick bar: when the connection breaks, nobody waits for ever", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.page.getByRole("textbox").fill("Hello");
  await fake.page.keyboard.press("Enter");
  await fake.page.getByRole("img", { name: "Working" }).waitFor();
  await fake.tell({ kind: "state", state: { ...signedIn, online: false } });
  await fake.page.getByText("I'm offline.").waitFor();
  await fake.page.getByRole("img", { name: "Ready" }).waitFor();
  assert.equal(await fake.page.getByRole("textbox").inputValue(), "Hello");
  // The message had arrived after all, and the answer comes with the next connection.
  await fake.tell({ kind: "answer", text: "Done." });
  await fake.page.getByRole("status").getByText("Done.").waitFor();
  assert.equal(await fake.page.getByRole("textbox").inputValue(), "");
});

test("the quick bar: keys count wherever one has clicked, and a very early question is answered too", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  const input = page.getByRole("textbox");
  // A page that was not ready when the bar opened hears of it as soon as it listens.
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await input.fill("Hello");
  await page.keyboard.press("Enter");
  assert.equal(await input.getAttribute("placeholder"), "Working", "the state in words");
  await fake.tell({ kind: "answer", text: "An answer to read." });
  await page.getByText("An answer to read.").click();
  await page.keyboard.type("More");
  assert.equal(await input.inputValue(), "More");
  for (const place of [page.getByText("Esc to close"), page.getByRole("img", { name: "Ready" })]) {
    await place.click();
    fake.calls.length = 0;
    await page.keyboard.press("Escape");
    await called(fake, "close_quick_bar");
  }
  assert.equal(await input.inputValue(), "");
});

const talking = (more: Partial<AppState["talking"]>): AppEvent => ({ kind: "state", state: { ...signedIn, talking: { ...QUIET, live: true, ...more } } });

test("the quick bar listens: the words of the user stand in it, and the reply under it, as long as it is spoken and a little longer", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page, calls } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell(talking({ mode: "listening" }));
  await page.getByRole("img", { name: "Listening" }).waitFor();
  await fake.tell({ kind: "level", level: 0.7 });
  await picture(fake, "20-listening");
  const input = page.getByRole("textbox", { name: "Ask Sterling" });
  assert.equal(await input.getAttribute("placeholder"), "Ask Sterling, or type", "one can still type");
  await fake.tell(talking({ mode: "working", hears: "What is wrong on my screen?" }));
  await page.getByText("What is wrong on my screen?").waitFor();
  assert.equal(await input.getAttribute("placeholder"), "");
  await fake.tell(talking({ mode: "speaking", hears: "What is wrong on my screen?", says: "Line 14 in your editor is missing a closing bracket, sir." }));
  await page.locator(".answer").getByText("Line 14 in your editor").waitFor();
  await page.getByRole("img", { name: "Speaking" }).waitFor();
  await picture(fake, "21-speaking");
  // Long words show their end, because that is what was just said.
  const long = `${"word ".repeat(60)}and the end`;
  await fake.tell(talking({ mode: "listening", hears: long }));
  // While the bar opens, the words still slide to their place.
  await settled(fake);
  const [box, end] = [await page.locator(".caption").boundingBox(), await page.locator(".caption span").boundingBox()];
  assert.ok(Math.abs(box.x + box.width - end.x - end.width) < 2 && end.x < box.x, "the end is in sight");

  // Six seconds after the last word the answer fades. The bar stays while the microphone is open, and goes with it.
  await page.clock.install();
  await fake.tell(talking({ mode: "speaking", says: "Done, sir." }));
  await page.clock.runFor(20_000);
  assert.equal(await page.getByText("Done, sir.").count(), 1, "nothing fades while it is spoken");
  await fake.tell(talking({ mode: "listening", says: "Done, sir." }));
  await page.clock.runFor(5_900);
  assert.equal(await page.getByText("Done, sir.").count(), 1);
  await page.clock.runFor(500);
  assert.equal(await page.getByText("Done, sir.").count(), 0);
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await fake.tell(talking({ mode: "idle", live: false, says: "Done, sir." }));
  await page.clock.runFor(50);
  assert.deepEqual(calls.filter((call) => call.command === "close_quick_bar").map((call) => call.given), [{ byEscape: false }]);
  assert.deepEqual(fake.complaints, []);
});

test("the quick bar: nobody has said anything, so it stays open for typing, and typing closes the microphone", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await page.clock.install();
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell(talking({ mode: "listening" }));
  await fake.tell({ kind: "state", state: signedIn });
  await page.clock.runFor(60_000);
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await fake.tell(talking({ mode: "listening", hears: "half a sent" }));
  await page.keyboard.type("Hello");
  await called(fake, "typing");
  assert.equal(commands(fake).filter((command) => command === "typing").length, 1, "said once");
  assert.equal(await page.locator(".caption").count(), 0, "what is typed counts now");
  assert.equal(await page.getByRole("textbox").inputValue(), "Hello");
  // Escape silences the assistant too.
  await page.keyboard.press("Escape");
  await soon(() => assert.deepEqual(fake.calls.at(-1), { command: "close_quick_bar", given: { byEscape: true } }));
});

test("the quick bar: the microphone can be switched off, and everybody can see it", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  const button = page.getByRole("button", { name: "Mute microphone" });
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  assert.deepEqual((({ width, height }) => [width, height].map(Math.round))(await button.boundingBox()), [48, 48]);
  await button.click();
  await lastCalled(fake, "mute");
  assert.ok(await page.getByRole("textbox").evaluate((element: Element) => element === document.activeElement), "one can go on typing");
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, muted: true } } });
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await page.getByRole("img", { name: "Microphone muted" }).waitFor();
  await picture(fake, "22-muted");
  // Without a voice there is nothing to mute.
  await fake.tell({ kind: "state", state: { ...signedIn, can_talk: false } });
  assert.equal(await button.count(), 0);
});

test("the quick bar: what the user should know stands under it, with a button that helps", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell({ kind: "answer", text: "I can't hear you. Windows does not let me use the microphone.", help: "privacy" });
  await picture(fake, "23-help");
  await page.getByRole("button", { name: "Open Windows settings" }).click();
  await soon(() => assert.deepEqual(fake.calls.at(-1), { command: "help", given: { what: "privacy" } }));
  // It goes when a conversation begins, and stands beside the reply when it comes in the middle of one.
  await fake.tell(talking({ mode: "listening" }));
  await page.getByText("I can't hear you").waitFor({ state: "detached" });
  await fake.tell(talking({ mode: "speaking", says: "It is four." }));
  await fake.tell({ kind: "answer", text: "Backup voice in use. Replies may be a little slower." });
  await page.getByText("It is four.").waitFor();
  await page.getByText("Backup voice in use.").waitFor();
  await picture(fake, "24-aside");
});

test("the quick bar: a microphone that fails at once says so, and the message stays", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  // All of it can come before the page is drawn once.
  await fake.page.evaluate(([live, over]: unknown[]) => {
    const { tell } = window as unknown as { tell(event: unknown): void };
    for (const event of [{ kind: "opened", longest_answer: 220 }, live, { kind: "answer", text: "I can't hear you. This PC has no microphone, or it is not connected.", help: "microphone" }, over]) tell(event);
  }, [talking({ mode: "idle" }), { kind: "state", state: signedIn }]);
  await fake.page.waitForTimeout(100);
  await fake.page.getByText("I can't hear you.").waitFor();
  await fake.page.getByRole("button", { name: "Choose a microphone" }).waitFor();
});

test("the quick bar: a remark fades, and the user can still type. With an answer the bar goes too", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await page.clock.install();
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell({ kind: "answer", text: "Your microphone is muted." });
  await page.clock.runFor(1_000);
  assert.equal(await page.getByText("Your microphone is muted.").count(), 1);
  await page.clock.runFor(60_000);
  assert.equal(await page.getByText("Your microphone is muted.").count(), 0);
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await page.getByRole("textbox").fill("Hello");
  await page.keyboard.press("Enter");
  await fake.tell({ kind: "answer", text: "Good evening." });
  await page.clock.runFor(8_000);
  await called(fake, "close_quick_bar");
});

test("the quick bar: whoever talks gives up what was typed before, and whoever types over it closes the microphone", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  const input = page.getByRole("textbox");
  const leaveSomething = async (): Promise<void> => {
    await fake.tell({ kind: "opened", longest_answer: 220 });
    await input.fill("half a sentence");
    await fake.tell({ kind: "closed" });
    await fake.tell({ kind: "opened", longest_answer: 220 });
    await fake.tell(talking({ mode: "listening" }));
  };
  await leaveSomething();
  assert.equal(await input.inputValue(), "half a sentence");
  await page.keyboard.type("x");
  await called(fake, "typing");
  assert.equal(await input.inputValue(), "x");
  // What comes late for something that was said does not take away what is being typed.
  await fake.tell(talking({ mode: "working", hears: "What is the time" }));
  assert.equal(await input.inputValue(), "x");
  await input.fill("");
  await fake.tell({ kind: "state", state: signedIn });

  await leaveSomething();
  await page.clock.install();
  await fake.tell(talking({ mode: "listening", hears: "What is the time" }));
  await page.locator(".caption").getByText("What is the time").waitFor();
  assert.equal(await input.inputValue(), "");
  await fake.tell(talking({ mode: "speaking", hears: "What is the time", says: "It is four, sir." }));
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, says: "It is four, sir." } } });
  await page.clock.runFor(7_000);
  await called(fake, "close_quick_bar");
});

test("the quick bar: whoever types something and then speaks does not wait for the typed answer any more", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page, calls } = fake;
  const input = page.getByRole("textbox", { name: "Ask Sterling" });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await input.fill("How old is Sterling?");
  await page.keyboard.press("Enter");
  await page.getByRole("img", { name: "Working" }).waitFor();
  const talks = (more: Partial<AppState["talking"]>): Promise<void> => fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, live: true, microphone: true, mode: "listening", ...more } } });
  await talks({});
  await page.getByRole("img", { name: "Listening" }).waitFor();
  await talks({ mode: "working", hears: "What time is it?" });
  await page.getByText("What time is it?").waitFor();
  await talks({ mode: "speaking", hears: "What time is it?", says: "It is four." });
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, says: "It is four." } } });
  await page.getByText("It is four.").waitFor();
  await input.fill("Are you there?");
  await page.keyboard.press("Enter");
  await soon(() => assert.equal(calls.filter((call) => call.command === "ask").length, 2));
  assert.deepEqual(fake.complaints, []);
});

test("the quick bar: a key of the shortcut that is still held types nothing", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  const input = page.getByRole("textbox", { name: "Ask Sterling" });
  await input.waitFor();
  /** Windows repeats a key that is held, and says so. */
  const repeat = async (key: string, code: string): Promise<void> => {
    const client = await page.context().newCDPSession(page);
    await client.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, ...(key.length === 1 ? { text: key } : {}), autoRepeat: true });
  };
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await repeat(" ", "Space");
  await repeat("j", "KeyJ");
  assert.equal(await input.inputValue(), "");
  assert.ok(!commands(fake).includes("typing"));
  // Whoever really holds a key in the field gets what they want.
  await page.keyboard.down("a");
  await repeat("a", "KeyA");
  await page.keyboard.up("a");
  assert.equal(await input.inputValue(), "aa");
  // Escape has closed the bar a moment ago, and its release went to another window. The browser takes the next one for a repeated key.
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await repeat("Escape", "Escape");
  await called(fake, "close_quick_bar");
});

test("the quick bar: a mouse that nobody touches does not hold it open, and a reply that nobody can hear stays longer", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await page.getByRole("textbox", { name: "Ask Sterling" }).waitFor();
  await page.mouse.move(300, 110);
  await fake.tell({ kind: "opened", longest_answer: 220 });
  const says = "word ".repeat(30).trim(); // nine seconds to read
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, live: true, mode: "working", says } } });
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, says } } });
  await page.waitForTimeout(8_000);
  assert.ok(await page.getByText("word word").isVisible());
  await page.waitForTimeout(8_000);
  await called(fake, "close_quick_bar");
});

test("the quick bar: where nothing may move, a word says what the assistant does", async () => {
  const fake = await open("quick-bar", signedIn, BAR, {}, { reducedMotion: "reduce" });
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.getByText("Esc to close").waitFor();
  for (const [mode, word] of [["listening", "Listening"], ["working", "Working"], ["speaking", "Speaking"]] as const) {
    await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, live: true, mode } } });
    await page.locator(".bar .does").getByText(word).waitFor();
    assert.equal(await page.getByText("Esc to close").isVisible(), false);
  }
});

test("the quick bar: its buttons can be pressed with the space bar", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.tell({ kind: "answer", text: "I can't hear you. Windows does not let me use the microphone.", help: "privacy" });
  for (const [name, command] of [["Mute microphone", "mute"], ["Open Windows settings", "help"]] as const) {
    await page.keyboard.press("Tab");
    assert.ok(await page.getByRole("button", { name }).evaluate((element: Element) => element === document.activeElement), name);
    await page.keyboard.press("Space");
    await lastCalled(fake, command);
  }
  await page.keyboard.type("a");
  assert.equal(await page.getByRole("textbox").inputValue(), "a", "a letter still goes into the field");
});

test("the floating orb shows what the assistant does, also in words", async () => {
  const fake = await open("orb", signedIn, { width: 92, height: 92 });
  const { page } = fake;
  for (const [mode, name] of [["listening", "Beckon is listening"], ["working", "Beckon is working"], ["speaking", "Beckon is speaking"]] as const) {
    await fake.tell(talking({ mode }));
    await fake.tell({ kind: "level", level: 0.6 });
    await page.getByRole("button", { name }).waitFor();
    await picture(fake, `25-orb-${mode}`);
  }
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, muted: true } } });
  await page.getByRole("button", { name: "Beckon, microphone muted" }).waitFor();
  await picture(fake, "25-orb-muted");
});

test("the settings: each one is sent by itself, and what is not there now is still shown", async () => {
  const mine = { ...STATE.preferences, microphone: { id: "gone", name: "Old headset" } };
  const fake = await open("main", settings("voice", { preferences: mine }), MAIN, {
    sound_devices: { microphones: [{ id: "mic-1", name: "Headset (USB Audio)" }], speakers: [{ id: "speaker-1", name: "Speakers (Realtek)" }] },
  });
  const { page } = fake;
  const changes = (): unknown[] => given(fake, "set_preference").map((one) => one["change"]);
  const group = (name: AppState["group"]): Promise<void> => fake.tell({ kind: "state", state: settings(name, { preferences: mine }) });
  await page.getByRole("combobox", { name: "Microphone" }).getByRole("option", { name: "Headset (USB Audio)" }).waitFor({ state: "attached" });
  assert.equal(await page.getByRole("combobox", { name: "Microphone" }).evaluate((element: HTMLSelectElement) => element.selectedOptions[0]!.text), "Old headset, not connected");
  await picture(fake, "26-settings-voice");
  await page.getByRole("combobox", { name: "Microphone" }).selectOption("");
  await page.getByRole("combobox", { name: "Speaker" }).selectOption("speaker-1");
  await page.getByRole("switch", { name: "Keep listening after a reply" }).click();
  await page.getByRole("switch", { name: "Sounds" }).click();
  // The number follows at once, and only the last one is sent.
  const volume = page.getByRole("slider", { name: "My volume" });
  await volume.evaluate((slider: HTMLInputElement) => { for (const value of ["40", "60"]) { slider.value = value; slider.dispatchEvent(new Event("input", { bubbles: true })); } });
  await page.getByText("60%").waitFor();
  await volume.evaluate((slider: HTMLInputElement) => { slider.value = "75"; slider.dispatchEvent(new Event("input", { bubbles: true })); slider.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.getByRole("switch", { name: "Mute microphone" }).click();
  await called(fake, "mute");
  await group("assistant");
  await page.getByText("Vesper", { exact: true }).click();
  await page.getByLabel("How to address me").selectOption({ label: "My first name, Asha" });
  await page.getByLabel("Humour").selectOption("playful");
  await page.getByLabel("How much I say").selectOption("short");
  await page.getByLabel("Hindi in writing").selectOption("devanagari");
  await group("greeting");
  await page.getByRole("combobox", { name: "Greeting" }).selectOption("Text only");
  await page.getByRole("switch", { name: "Weather" }).click();
  await page.getByRole("switch", { name: "One headline from the news" }).click();
  await page.getByRole("switch", { name: "How the PC is doing" }).click();
  await group("appearance");
  await page.getByRole("switch", { name: "Glass" }).click();
  await page.getByLabel("Floating orb").selectOption("active");
  await page.getByRole("switch", { name: "The large orb follows the mouse" }).click();
  await page.getByRole("switch", { name: "Live captions" }).click();
  await page.getByRole("switch", { name: "Reduce motion" }).click();
  await group("nudges");
  await page.getByRole("switch", { name: "Nudges" }).click();
  await page.getByLabel("At most").selectOption("1");
  await page.getByLabel("Quiet from").fill("21:30");
  await page.getByLabel("Quiet until").fill("07:00");
  await page.getByLabel("Quiet until").fill("");
  await page.keyboard.press("Tab");
  await page.getByRole("switch", { name: "Quiet hours" }).click();
  await page.getByRole("switch", { name: "Quiet mode" }).click();
  await group("game");
  await page.getByText("Off", { exact: true }).click();
  await group("permissions");
  await page.getByRole("switch", { name: "Sound when I need your approval" }).click();
  await group("email");
  await page.getByRole("combobox", { name: "Write emails in" }).selectOption("gmail");
  await group("general");
  await page.getByRole("switch", { name: "Start with Windows" }).click();
  await soon(() => assert.deepEqual(changes(), [
    { microphone: null }, { speaker: { id: "speaker-1", name: "Speakers (Realtek)" } }, { follow_up: false }, { sounds: false }, { volume: 75 }, { character: "vesper" }, { address: "Asha" }, { humour: "playful" },
    { reply_length: "short" }, { hindi_script: "devanagari" }, { greeting: "text" }, { greeting_weather: false }, { greeting_news: true }, { greeting_pc: false }, { glass: false }, { orb: "active" }, { follow_mouse: false },
    { captions: false }, { reduce_motion: true }, { nudges: false }, { nudges_a_day: 1 }, { quiet_from: "21:30" }, { quiet_to: "07:00" }, { quiet_hours: false }, { quiet_mode: true }, { game: "off" }, { approval_sounds: false },
    { email: "gmail" }, { start_with_windows: true },
  ]));
  fake.answers("set_preference", new Error("I'm offline. I'll be back when the connection returns."));
  await group("greeting");
  await page.getByRole("combobox", { name: "Greeting" }).selectOption("Off");
  await page.getByRole("alert").getByText("I'm offline.").waitFor();
  await picture(fake, "26-settings-failed");
  assert.deepEqual(fake.complaints, []);
});

test("the main window sees a headset that is plugged in while it is open, and a microphone that is switched off", async () => {
  const devices = { microphones: [] as { id: string; name: string }[], speakers: [] };
  const fake = await open("main", settings("voice"), MAIN, { sound_devices: () => devices });
  const { page } = fake;
  const choices = (): Promise<string[]> => page.getByRole("combobox", { name: "Microphone" }).locator("option").allTextContents();
  await page.getByRole("combobox", { name: "Microphone" }).waitFor();
  assert.deepEqual(await choices(), ["As in Windows"]);
  devices.microphones.push({ id: "usb", name: "Headset" });
  await page.evaluate(() => { dispatchEvent(new Event("focus")); });
  await page.getByRole("combobox", { name: "Microphone" }).locator("option", { hasText: "Headset" }).waitFor({ state: "attached" });
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, muted: true } } });
  await page.getByRole("img", { name: "Microphone muted" }).waitFor();
  await page.getByText("Your microphone is off.").waitFor();
  await page.getByRole("button", { name: "Switch the microphone on" }).click();
  await lastCalled(fake, "mute");
  // The ring of the focus is not cut off.
  await fake.tell({ kind: "state", state: settings("assistant") });
  await page.getByRole("radio", { name: "Sterling" }).focus();
  await page.keyboard.press("ArrowRight");
  const ring = await page.getByRole("radiogroup").evaluate((element: Element) => getComputedStyle(element).outlineStyle);
  assert.equal(ring, "solid");
});

test("the floating orb shows once that it is there, in place of a greeting that would disturb", async () => {
  const fake = await open("orb", signedIn, { width: 76, height: 76 });
  const { page } = fake;
  const orb = page.getByRole("button", { name: "Beckon" });
  await orb.waitFor();
  const moves = (): Promise<number> => orb.evaluate((element: Element) => element.getAnimations().length);
  assert.equal(await moves(), 0);
  await fake.tell({ kind: "pulse" });
  await page.waitForTimeout(50);
  assert.equal(await moves(), 1);
  await page.waitForTimeout(1_600);
  assert.equal(await moves(), 0);
});

test("the bubble beside the orb says how large it is, and a click opens the main window", async () => {
  const fake = await open("nudge", { ...signedIn, nudge: "Ctrl + Alt + Space is used by another app. Choose a different shortcut." }, { width: 92, height: 92 });
  const { page, calls } = fake;
  await page.getByText("is used by another app").waitFor();
  await page.waitForTimeout(300);
  const { width, height } = calls.find((call) => call.command === "size_nudge")!.given as { width: number; height: number };
  assert.ok(width > 400 && width <= 560 + 2 * SOFT && height === 42 + 2 * SOFT, `${width} x ${height}, in one line`);
  await page.setViewportSize({ width, height });
  await picture(fake, "15-nudge");
  await page.getByRole("button").click();
  await lastCalled(fake, "open_main");
  assert.deepEqual(fake.complaints, []);
});

test("who was signed out elsewhere learns why", async () => {
  const fake = await open("main", { ...STATE, glass: false, signed_out: "You were signed out on this PC. Beckon may be in use on another one now." }, MAIN, { sign_in_ways: { google: true, email: true } });
  await fake.page.getByRole("alert").getByText("Beckon may be in use on another one now").waitFor();
  await picture(fake, "16-signed-out");
  assert.equal(await fake.page.locator(".window").evaluate((element: Element) => getComputedStyle(element).backgroundColor), "rgb(12, 31, 26)", "solid where Windows shows no glass");
  await fake.page.getByRole("button", { name: "Maximise" }).click();
  await lastCalled(fake, "maximise_main");
});


test("the settings of the assistant: whoever is quicker than the server loses nothing", async () => {
  let state = { ...signedIn, preferences: { ...STATE.preferences, microphone: { id: "old", name: "Microphone (USB Audio)" } } };
  const fake: Fake = await open("main", { ...state, page: "settings", group: "voice" }, MAIN, {
    sound_devices: { microphones: [{ id: "new", name: "Microphone (2- USB Audio)" }], speakers: [] },
    set_preference: async ({ change }: Record<string, unknown>) => {
      await new Promise((resolve) => { setTimeout(resolve, 120); });
      state = { ...state, preferences: { ...state.preferences, ...(change as object) } };
      await fake.tell({ kind: "state", state });
      return null;
    },
  });
  const { page } = fake;
  const microphone = page.getByRole("combobox", { name: "Microphone" });
  await microphone.getByRole("option", { name: "2- USB Audio" }).waitFor({ state: "attached" });
  assert.equal(await microphone.evaluate((element: HTMLSelectElement) => element.selectedOptions[0]!.text), "Microphone (2- USB Audio)", "in another socket, it is still the same one");
  state = { ...state, page: "settings", group: "assistant" };
  await fake.tell({ kind: "state", state });
  // Two steps down with the arrow keys, and at once something else.
  const how = page.getByLabel("How to address me");
  await how.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const humour = page.getByLabel("Humour");
  await humour.selectOption("playful");
  assert.deepEqual([await how.inputValue(), await humour.inputValue()], ["boss", "playful"]);
  await soon(() => assert.deepEqual([state.preferences.address, state.preferences.humour], ["boss", "playful"]));
  assert.deepEqual(fake.calls.filter((call) => call.command === "set_preference").map((call) => call.given["change"]), [{ address: "ma'am" }, { address: "boss" }, { humour: "playful" }]);
  await page.waitForTimeout(100);
  assert.deepEqual([await how.inputValue(), await humour.inputValue()], ["boss", "playful"]);
  assert.equal(await page.getByRole("alert").count(), 0);
});

test("what is being typed or chosen stays, whatever else changes in the app", async () => {
  const fake = await open("main", settings("greeting"), MAIN);
  const { page } = fake;
  let left = 9;
  let group: AppState["group"] = "greeting";
  const something = (): Promise<void> => fake.tell({ kind: "state", state: settings(group, { minutes: { left: (left -= 1), of: 10 }, nudge: "Good morning, sir." }) });
  const city = page.getByRole("textbox", { name: "My city, for the weather" });
  await city.click();
  await page.keyboard.type("Benga");
  await something();
  assert.equal(await city.inputValue(), "Benga");
  // Somebody looks something up in another window. The field keeps its place in this one.
  await city.evaluate((field: Element) => field.dispatchEvent(new FocusEvent("blur")));
  await something();
  await page.keyboard.type("luru");
  await page.keyboard.press("Enter");
  await soon(() => assert.deepEqual(given(fake, "set_preference"), [{ change: { city: "Bengaluru" } }]));
  // Whoever takes back what they have typed sees again what counts.
  await fake.tell({ kind: "state", state: settings("greeting", { preferences: { ...STATE.preferences, city: "Bengaluru" } }) });
  await city.fill("Pune");
  await city.fill("Bengaluru");
  await page.keyboard.press("Tab");
  await something();
  assert.equal(await city.inputValue(), "");

  // A list of choices that is open stays open, and keeps the choice that somebody is at.
  const greeting = page.getByRole("combobox", { name: "Greeting" });
  await greeting.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("ArrowDown");
  await something();
  assert.ok(await greeting.evaluate((list: Element) => list.matches(":open")));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await soon(() => assert.deepEqual(given(fake, "set_preference").at(-1), { change: { greeting: "off" } }));
  // Nor does somebody lose the shortcut that they are about to press.
  group = "shortcuts";
  await something();
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await something();
  assert.ok(await page.getByRole("textbox", { name: "Press the new shortcut" }).evaluate((box: Element) => box === document.activeElement));
  assert.deepEqual(fake.complaints, []);

  // Signing in, and the bar in which somebody types the same words once more.
  const first = await open("main", STATE, MAIN, { sign_in_ways: { google: true, email: true } });
  await first.page.getByRole("button", { name: "Continue with email" }).click();
  await first.page.keyboard.type("asha@exam");
  await first.tell({ kind: "state", state: { ...STATE, online: false } });
  assert.equal(await first.page.getByLabel("Email address").inputValue(), "asha@exam");
  const bar = await open("quick-bar", signedIn, BAR);
  await bar.tell({ kind: "opened", longest_answer: 220 });
  await bar.page.keyboard.type("next");
  await bar.page.keyboard.press("Enter");
  await bar.page.keyboard.type("next");
  await bar.tell({ kind: "answer", text: "This is the next one, sir." });
  await bar.page.getByText("This is the next one").waitFor();
  assert.equal(await bar.page.getByRole("textbox").inputValue(), "next");
});

test("the floating orb: click, double click and dragging", async () => {
  const fake = await open("orb", signedIn, { width: 92, height: 92 });
  const { page } = fake;
  const orb = page.getByRole("button", { name: "Beckon" });
  await orb.waitFor();
  assert.deepEqual(await page.locator("canvas").boundingBox(), { x: 17, y: 17, width: 58, height: 58 }, "58 px in the middle of the circle of 76 px");
  await picture(fake, "13-orb");
  await orb.click();
  await page.waitForTimeout(450);
  await orb.dblclick();
  await page.waitForTimeout(50);
  await page.mouse.move(46, 46);
  await page.mouse.down();
  await page.mouse.move(60, 60);
  await page.mouse.up();
  await page.waitForTimeout(50);
  await lastCalled(fake, "drop_orb");
  assert.deepEqual(commands(fake), ["open_quick_bar", "open_quick_bar", "open_main", "drag_orb", "drop_orb"]);

  // Near the edge the first small move already leaves the orb. It follows all the same, and only while the button is down.
  fake.calls.length = 0;
  await page.mouse.move(10, 46);
  await page.mouse.down();
  await page.mouse.move(6, 46);
  await page.mouse.move(2, 46);
  await page.mouse.up();
  await page.mouse.move(40, 40);
  await page.mouse.move(60, 60);
  await lastCalled(fake, "drop_orb");
  assert.deepEqual(commands(fake), ["drag_orb", "drop_orb"]);
  await fake.tell({ kind: "state", state: { ...signedIn, online: false } });
  await page.getByRole("button", { name: "Beckon is offline" }).waitFor();
  await picture(fake, "14-orb-offline");
  assert.deepEqual(fake.complaints, []);
});

test("the title bar is one that Windows knows, except for its buttons", async () => {
  const fake = await open("main", signedIn, MAIN);
  const { page } = fake;
  await page.getByText("Trial, 5 days left").waitFor();
  const region = (selector: string) => page.locator(selector).evaluate((element: Element) => getComputedStyle(element).getPropertyValue("app-region") || getComputedStyle(element).getPropertyValue("-webkit-app-region"));
  assert.deepEqual([await region(".titlebar"), await region(".titlebar div")], ["drag", "no-drag"]);
  for (const [name, command] of [["Minimise", "minimise_main"], ["Maximise", "maximise_main"], ["Close to tray", "close_main"]]) {
    await page.getByRole("button", { name }).click();
    await lastCalled(fake, command!);
  }
});

test("with high contrast, the logo and the lines can be seen", async () => {
  const fake = await open("main", settings("assistant"), MAIN, {}, { forcedColors: "active", colorScheme: "light" });
  const { page } = fake;
  await page.getByRole("heading", { name: "Assistant" }).waitFor();
  const style = (selector: string, name: string) => page.locator(selector).first().evaluate((element: Element, property: string) => getComputedStyle(element).getPropertyValue(property), name);
  assert.equal(await style(".window", "background-color"), "rgb(12, 31, 26)");
  assert.deepEqual([await style("h1", "color"), await style(".choose", "border-top-color")], ["rgb(244, 241, 232)", "rgb(244, 241, 232)"]);
  await picture(fake, "17-high-contrast");
});

test("the orb does not jump when an answer comes quickly", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  await page.getByRole("textbox").waitFor();
  // How high the middle bar of the orb is in each picture.
  await page.evaluate(() => {
    const heights: [at: number, height: number][] = [];
    (window as unknown as { heights: typeof heights }).heights = heights;
    const context = document.querySelector<HTMLCanvasElement>(".orb")!.getContext("2d")!;
    const round = context.roundRect.bind(context);
    let count = 0;
    context.roundRect = ((x: number, y: number, width: number, height: number, radii: number) => { if (count % 3 === 1) heights.push([performance.now(), height]); count += 1; round(x, y, width, height, radii); }) as typeof context.roundRect;
  });
  await page.getByRole("textbox").fill("Hello");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(80);
  await fake.tell({ kind: "answer", text: "Done." });
  await page.waitForTimeout(500);
  // A busy machine draws only a few in this time.
  await page.waitForFunction(() => (window as unknown as { heights: unknown[] }).heights.length > 10);
  const heights = await page.evaluate(() => (window as unknown as { heights: [number, number][] }).heights) as [number, number][];
  // On a busy machine some pictures are left out, and the next one is further away. That is no jump.
  const steps = heights.slice(1).map(([at, height], i) => Math.abs(height - heights[i]![1]) / Math.max(1, (at - heights[i]![0]) / 17));
  assert.ok(heights.length > 10 && Math.max(...steps) < 25, `${heights.length} pictures, and the largest step is ${Math.max(...steps).toFixed(1)} of ${Math.max(...heights.map(([, height]) => height)).toFixed(0)}`);
});

test("the orb draws little at rest, and nothing while its window is hidden", async () => {
  const fake = await open("orb", signedIn, { width: 92, height: 92 });
  const { page } = fake;
  await page.getByRole("img", { name: "Ready" }).waitFor();
  const drawn = () => page.evaluate(() => new Promise<number>((resolve) => {
    const context = document.querySelector("canvas")!.getContext("2d")!;
    const clear = context.clearRect.bind(context);
    let count = 0;
    context.clearRect = (...area) => { count += 1; clear(...area); };
    setTimeout(() => { context.clearRect = clear; resolve(count); }, 1_000);
  }));
  // Being asked for a picture and not drawing one costs power too.
  await page.evaluate(() => {
    const request = requestAnimationFrame.bind(window);
    (window as unknown as { asked: number }).asked = 0;
    window.requestAnimationFrame = (work) => { (window as unknown as { asked: number }).asked += 1; return request(work); };
  });
  const atRest = await drawn();
  const asked = await page.evaluate(() => (window as unknown as { asked: number }).asked) as number;
  assert.ok(atRest >= 3 && atRest <= 5 && asked <= 6, `${atRest} pictures a second, and asked ${asked} times`);
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await drawn(), 0);
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  assert.ok((await drawn()) >= 3);
});

test("under reduced motion the orb stands still, and yet shows at once what happens", async () => {
  const fake = await open("quick-bar", signedIn, BAR, {}, { reducedMotion: "reduce" });
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(400);
  const look = () => page.evaluate(() => document.querySelector<HTMLCanvasElement>(".orb")!.toDataURL()) as Promise<string>;
  const before = await look();
  await page.waitForTimeout(1_200);
  assert.equal(await look(), before);
  await page.getByRole("textbox").fill("Hello");
  await page.keyboard.press("Enter");
  // A busy machine shows its next picture a little later.
  for (let waited = 0; (await look()) === before; waited += 1) { assert.ok(waited < 60, "it is working"); await page.waitForTimeout(50); }
});

/** How much of the window's own edge is covered, from 0 to 255. Windows cuts there, along whole pixels. */
const atTheEdge = async ({ page }: Fake): Promise<number> => {
  const picture = (await page.screenshot({ omitBackground: true })) as Buffer;
  return page.evaluate(async (data: string) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type: "image/png" }));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { width, height } = image;
    return Math.max(...[[0, 0, width, 1], [0, height - 1, width, 1], [0, 0, 1, height], [width - 1, 0, 1, height]].flatMap(([x, y, w, h]) => [...context.getImageData(x!, y!, w!, h!).data].filter((_, i) => i % 4 === 3)));
  }, picture.toString("base64"));
};

test("what the small windows show ends before Windows cuts it off, so that no edge has steps", async () => {
  const bar = await open("quick-bar", signedIn, { width: BAR.width, height: 76 + 2 * EDGE });
  await bar.tell({ kind: "opened", longest_answer: 220 });
  const card = await open("card", { ...signedIn, card: QUESTION }, { width: CARD.width, height: 407 });
  const nudge = await open("nudge", { ...signedIn, nudge: "Reminder at 4:00 PM: call the bank" }, { width: 92, height: 92 });
  const chip = await open("chip", { ...signedIn, looking: true }, { width: 92, height: 92 });
  for (const [fake, command] of [[nudge, "size_nudge"], [chip, "size_chip"]] as const) {
    await called(fake, command);
    await fake.page.setViewportSize(given(fake, command).at(-1));
  }
  await bar.page.waitForTimeout(700);
  const task = await openCard(QUESTION, { high: 2_000 }, { task: taskAt(4, "needs_approval") });
  await task.page.waitForTimeout(700);
  for (const [name, fake] of Object.entries({ bar, card, nudge, chip, task })) assert.ok(await atTheEdge(fake) <= 12, `${name}: ${await atTheEdge(fake)}`);
  // Also when the light is at its brightest.
  await card.page.getByRole("button", { name: "Hold to allow once" }).focus();
  await card.page.keyboard.down("Enter");
  await card.page.getByRole("button", { name: "Let go to allow once" }).waitFor();
  assert.ok(await atTheEdge(card) <= 12, `the card that is held: ${await atTheEdge(card)}`);
});

test("the light around the bar follows the sound, draws less without a graphics card, and nothing once the bar is closed", async () => {
  // This is what the program says on every PC until the main window gets real glass (`win::GLASS`).
  const fake = await open("quick-bar", { ...signedIn, glass: false }, BAR);
  const { page } = fake;
  await page.evaluate(() => {
    const context = document.querySelector<HTMLCanvasElement>(".light")!.getContext("2d")!;
    const clear = context.clearRect.bind(context);
    const w = window as unknown as { drawn: number };
    w.drawn = 0;
    context.clearRect = (...area) => { w.drawn += 1; clear(...area); };
  });
  const drawn = async (): Promise<number> => {
    await page.evaluate(() => { (window as unknown as { drawn: number }).drawn = 0; });
    await page.waitForTimeout(1_000);
    return page.evaluate(() => (window as unknown as { drawn: number }).drawn);
  };
  /** How much light there is on the whole edge. */
  const light = (): Promise<number> => page.evaluate(() => { const { width, height } = document.querySelector<HTMLCanvasElement>(".light")!; return document.querySelector<HTMLCanvasElement>(".light")!.getContext("2d")!.getImageData(0, 0, width, height).data.reduce((all, one, i) => all + (i % 4 === 3 ? one : 0), 0); });
  assert.equal(await drawn(), 0, "the bar has never been open");
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(1_300);
  // A busy machine shows fewer pictures, and the light can't have more of them than the screen.
  const shown = page.evaluate(() => new Promise<number>((resolve) => { let many = 0; const next = (): void => { many += 1; requestAnimationFrame(next); }; requestAnimationFrame(next); setTimeout(() => resolve(many), 1_000); }));
  const [atRest, ofTheScreen] = [await drawn(), await shown];
  assert.ok(atRest >= ofTheScreen * 0.8, `with every picture of the screen, also at rest and without real glass: ${atRest} of ${ofTheScreen} a second`);
  await fake.tell({ kind: "state", state: { ...signedIn, graphics: false } });
  const withoutACard = await drawn();
  assert.ok(withoutACard >= 5 && withoutACard <= 34, `half as often where no graphics card draws: ${withoutACard}`);
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, mode: "listening", live: true, microphone: true } } });
  await page.waitForTimeout(900);
  // The light wanders. How much there is of it in all can be the same at several moments, and where it is can't.
  const [moments, pictures]: [number[], Set<string>] = [[], new Set()];
  for (let i = 0; i < 6; i += 1) {
    moments.push(await light());
    pictures.add(await page.evaluate(() => document.querySelector<HTMLCanvasElement>(".light")!.toDataURL()));
    await page.waitForTimeout(110);
  }
  const silent = Math.max(...moments);
  assert.ok(pictures.size >= 3, `while nobody speaks yet, it does not stand still: ${pictures.size} pictures at 6 moments`);
  await fake.tell({ kind: "level", level: 0.9 });
  await page.waitForTimeout(900);
  assert.ok(await light() > silent * 1.5, `${await light()} with a voice, and ${silent} without one`);
  await fake.tell({ kind: "closed" });
  await page.locator(".quick.away").waitFor();
  await page.waitForTimeout(100);
  assert.equal(await drawn(), 0);
  assert.equal(await light(), 0, "the next time, it begins from nothing");
  assert.deepEqual(fake.complaints.filter((text) => !text.includes("willReadFrequently")), []);
});

/** What the browser says of an animation that changes nothing on the screen (kCompositorPropertyAnimationsHaveNoEffect). */
const UNSEEN = 1 << 17;
/** Every animation that begins while `work` runs, and why the graphics card can't do it alone, if it can't. */
const animated = async ({ page }: Fake, work: () => Promise<void>): Promise<{ name: string; slow: string | undefined }[]> => {
  // The browser writes down one thing at a time, and for all of its pages. So the tests take turns, and each of them looks only at its own page.
  const before = turn;
  let done: () => void = () => undefined;
  turn = new Promise((resolve) => { done = resolve; });
  await before;
  try { return await traced(page, work); } finally { done(); }
};
let turn: Promise<void> = Promise.resolve();
const traced = async (page: Page, work: () => Promise<void>): Promise<{ name: string; slow: string | undefined }[]> => {
  const session = await page.context().newCDPSession(page);
  interface Traced { name: string; ph: string; ts: number; pid: number; id2?: { local?: string }; args?: { data?: { name?: string; displayName?: string; compositeFailed?: number; unsupportedProperties?: string[] } } }
  const all: Traced[] = [];
  session.on("Tracing.dataCollected", ({ value }: { value: Traced[] }) => all.push(...value));
  await session.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "blink.animations", "blink.user_timing"] } });
  await page.evaluate(() => { performance.mark("the page that is meant"); });
  await work();
  const over = new Promise((resolve) => { session.once("Tracing.tracingComplete", resolve); });
  await session.send("Tracing.end");
  await over;
  const mine = all.find(({ name }) => name === "the page that is meant")!.pid;
  // The browser uses the number of one that is over again.
  const [animations, now] = [[] as { name: string; slow: string | undefined }[], new Map<string, { name: string; slow: string | undefined }>()];
  for (const { ph, id2, args } of all.filter(({ name, pid }) => name === "Animation" && pid === mine).sort((a, b) => a.ts - b.ts)) {
    const [id, data] = [id2?.local ?? "", args?.data];
    if (ph === "b") animations.push(now.set(id, { name: data?.displayName ?? "", slow: undefined }).get(id)!);
    // One that had begun before is not among them, and neither is one that nobody saw because its page had gone at once.
    else if (data?.compositeFailed && !(data.compositeFailed & UNSEEN) && now.has(id)) now.get(id)!.slow = `${data.compositeFailed} ${data.unsupportedProperties?.join(" ") ?? ""}`;
  }
  return animations;
};

test("the bar, its answer and the card come and go without any work for the page, so that it is smooth on every screen", async () => {
  const bar = await open("quick-bar", signedIn, BAR);
  const card = await open("card", signedIn, CARD);
  const came = await animated(bar, async () => {
    await bar.tell({ kind: "opened", longest_answer: 220 });
    await bar.page.waitForTimeout(500);
    await bar.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, mode: "speaking", live: true, microphone: true, says: "Yes." } } });
    await bar.page.waitForTimeout(500);
  });
  for (const name of ["comes-out", "stays-there", "shines-ahead", "appears", "drops", "shines"]) assert.ok(came.some((one) => one.name === name), `${name} is missing: ${came.map((one) => one.name).join(", ")}`);
  const went = await animated(bar, async () => { await bar.tell({ kind: "closed" }); await bar.page.locator(".quick.away").waitFor(); });
  for (const name of ["goes-back", "stays-here", "goes-out"]) assert.ok(went.some((one) => one.name === name), `${name} is missing: ${went.map((one) => one.name).join(", ")}`);
  const asked = await animated(card, async () => { await card.tell({ kind: "state", state: { ...signedIn, card: QUESTION } }); await card.page.getByRole("button", { name: "Hold to allow once" }).waitFor(); await card.page.waitForTimeout(500); });
  assert.ok(asked.some((one) => one.name === "grow"), asked.map((one) => one.name).join(", "));
  // A colour or a shadow may change a little later, and so may a small tick that is drawn. Nobody sees that.
  const small = ["color", "background-color", "border-color", "box-shadow", "drawn"];
  assert.deepEqual([...came, ...went, ...asked].filter(({ name, slow }) => slow && !small.includes(name)), []);
});

test("while the bar opens, its end moves, and what stands in it does not", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const at = (ms: number) => fake.page.evaluate((time: number) => {
    for (const one of document.getAnimations()) { one.pause(); one.currentTime = time; }
    const box = (selector: string): { left: number; right: number } => { const { left, right } = document.querySelector(selector)!.getBoundingClientRect(); return { left: Math.round(left), right: Math.round(right) }; };
    // What cuts the glass lies one pixel further out than its edge.
    const cut = box(".glass > .slides");
    return { glass: { left: cut.left + 1, right: cut.right - 1 }, field: box("input"), light: box(".tip"), pane: box(".pane"), scrolled: [".glass", ".glass > .slides"].map((one) => document.querySelector(one)!.scrollLeft) };
  }, ms);
  /** How much light there is in so many columns of the light at the end, from its left and from its right. */
  const light = (): Promise<[number, number]> => fake.page.evaluate(() => {
    const tip = document.querySelector<HTMLCanvasElement>(".tip")!;
    const sum = (from: number, wide: number): number => tip.getContext("2d")!.getImageData(from, 0, wide, tip.height).data.reduce((all, one, i) => all + (i % 4 === 3 ? one : 0), 0);
    return [sum(0, 20), sum(tip.width - 60, 60)];
  });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  const [begins, half, open_] = [await at(0), await at(200), await at(10_000)];
  assert.deepEqual(begins.pane, open_.pane);
  assert.deepEqual(half.pane, open_.pane);
  assert.equal(half.field.right - open_.field.right, half.field.left - open_.field.left);
  assert.equal(begins.glass.right, EDGE + 76, "only its orb can be seen");
  assert.ok(half.glass.right > EDGE + 600 && half.glass.right < open_.glass.right, `${half.glass.right}`);
  assert.equal(open_.glass.right, EDGE + 760);
  for (const moment of [begins, half, open_]) assert.equal(moment.light.right - moment.glass.right, EDGE, "the light is at its end");
  assert.deepEqual(open_.scrolled, [0, 0], "the field has the keyboard, and nothing was scrolled for that");
  const [nothing, bright] = await light();
  assert.ok(bright > 50_000 && nothing < bright / 100, `it shines at the end, ${bright}, and not before it, ${nothing}`);
  // Its window has another size until it opens for the first time, and the page can hear of that later than of the opening.
  const first = await open("quick-bar", signedIn, { width: 92, height: 92 });
  await first.tell({ kind: "opened", longest_answer: 220 });
  await first.page.setViewportSize(BAR);
  const whole = (): Promise<number> => first.page.evaluate(() => { const tip = document.querySelector<HTMLCanvasElement>(".tip")!; return tip.getContext("2d")!.getImageData(0, 0, tip.width, tip.height).data.reduce((all, one, i) => all + (i % 4 === 3 ? one : 0), 0); });
  const usual = await fake.page.evaluate(() => { const tip = document.querySelector<HTMLCanvasElement>(".tip")!; return tip.getContext("2d")!.getImageData(0, 0, tip.width, tip.height).data.reduce((all, one, i) => all + (i % 4 === 3 ? one : 0), 0); });
  let now = 0;
  for (let i = 0; i < 100 && now !== usual; i += 1) { now = await whole(); await first.page.waitForTimeout(10); }
  assert.equal(now, usual);
  // With high contrast, there is no light at all.
  const plain = await open("quick-bar", signedIn, BAR, {}, { forcedColors: "active" });
  await plain.tell({ kind: "opened", longest_answer: 220 });
  assert.ok(await plain.page.evaluate(() => [".tip", ".light"].every((one) => { const canvas = document.querySelector<HTMLCanvasElement>(one)!; return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.every((part) => part === 0); })));
});

test("an answer of one line can't be scrolled, and is no stop for the Tab key", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  await fake.tell({ kind: "opened", longest_answer: 220 });
  for (const text of ["Yes.", "One line, and then another one.\n".repeat(3)]) {
    await fake.tell({ kind: "answer", text });
    const [all, seen] = await fake.page.locator(".answer").evaluate((element: Element) => [element.scrollHeight, element.clientHeight]);
    assert.equal(all, seen, text);
  }
});

test("a light that sleeps wakes up when the bar opens again while it still folds", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  const { page } = fake;
  const moves = (): Promise<boolean> => page.evaluate(async () => {
    const light = document.querySelector<HTMLCanvasElement>(".light")!;
    const before = light.toDataURL();
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    return light.toDataURL() !== before;
  });
  // The clock of the page runs ahead, so that nobody has to wait for 20 seconds.
  await page.evaluate(() => { const draw = requestAnimationFrame.bind(window); let ahead = 0; (window as unknown as { skip(ms: number): void }).skip = (ms) => { ahead += ms; }; window.requestAnimationFrame = (work) => draw((at) => work(at + ahead)); const time = performance.now.bind(performance); performance.now = () => time() + ahead; });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(500);
  assert.equal(await moves(), true);
  await page.evaluate(() => (window as unknown as { skip(ms: number): void }).skip(25_000));
  await page.waitForTimeout(300);
  assert.equal(await moves(), false, "after 20 seconds, it sleeps");
  await fake.tell({ kind: "closed" });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(500);
  assert.equal(await moves(), true);
});

test("a click on the light beside the bar closes the bar, like one elsewhere", async () => {
  const fake = await open("quick-bar", signedIn, BAR);
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await fake.page.waitForTimeout(500);
  await fake.page.mouse.click(400, 50);
  await fake.page.mouse.click(30, 54);
  assert.ok(!commands(fake).includes("close_quick_bar"), "a click on the bar itself does not");
  await fake.page.mouse.click(400, 6);
  await called(fake, "close_quick_bar");
});

test("where nothing may move, the bar and the card stand still, and there is no light", async () => {
  const bar = await open("quick-bar", signedIn, BAR, {}, { reducedMotion: "reduce" });
  await bar.tell({ kind: "opened", longest_answer: 220 });
  await bar.tell({ kind: "state", state: { ...signedIn, talking: { ...QUIET, mode: "listening", live: true, microphone: true, says: "Yes." } } });
  const card = await open("card", { ...signedIn, card: QUESTION }, CARD, {}, { reducedMotion: "reduce" });
  for (const { page } of [bar, card]) {
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => document.getAnimations().map((one) => (one as CSSAnimation).animationName ?? "a transition")), []);
    assert.ok(await page.evaluate(() => { const light = document.querySelector<HTMLCanvasElement>(".light")!; return light.getContext("2d")!.getImageData(0, 0, light.width, light.height).data.every((one) => one === 0); }));
  }
});

test("everything can be reached with the keyboard, and every control has a name", async () => {
  const fake = await open("main", STATE, MAIN, { sign_in_ways: { google: true, email: true } });
  const { page } = fake;
  await page.getByRole("button", { name: "Continue with email" }).waitFor();
  const names: (string | null)[] = [];
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Tab");
    names.push(await page.evaluate(() => document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent));
  }
  assert.deepEqual(names, ["Minimise", "Maximise", "Close to tray", "Continue with Google", "Continue with email"]);
  assert.ok(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle !== "none"), "one sees where one is");
});

const GROUPS = ["assistant", "voice", "shortcuts", "greeting", "appearance", "nudges", "game", "permissions", "folders", "email", "plan", "privacy", "general"] as const;
const HINT: NonNullable<AppState["hint"]> = { id: 7, text: "Your C: drive is 91% full. Shall I take a look?", button: "Yes, take a look", warns: true, may_end: true };
const CARD = { width: 400 + 2 * EDGE, height: 460 + 2 * EDGE };

/** By the clock of the user, like "2027-01-02T16:00". */
const clockAt = (at: Date): string => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const later = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);
const reminder = (id: string, text: string, at: Date, more: Partial<Reminder> = {}): Reminder => ({ id, kind: "reminder", text, due_at: at.toISOString(), when: clockAt(at), state: "waiting", ...more });
const FACTS: Fact[] = ["My car is due for service in March.", "You like your coffee without sugar.", "“Hisaab” is the app Tally."].map((text, i) => ({ id: `f${i}`, text, created_at: later(-i * 3 * 1_440).toISOString() }));
const WORK: Routine = {
  id: "r1", name: "Start my work day", phrases: ["Let's work"], schedule: "weekdays 09:00", next_run: later(1_440).toISOString(),
  steps: [{ action: "app.open", parameters: { name: "Outlook" } }, { action: "create.note", parameters: { title: "Diary", text: "Begun." } }, { action: "system.volume", parameters: { level: 30 } }],
};
const NIGHT: Routine = { id: "r2", name: "Good night", phrases: [], steps: [{ action: "system.media", parameters: { command: "pause" } }, { action: "system.sleep", parameters: {} }] };
/** Something in every list. */
const LISTS = {
  reminders: { coming: [reminder("t1", "", later(50), { kind: "timer", seconds: 3_600 }), reminder("m1", "Call the bank", later(1_440)), reminder("m2", "Water the plants", later(3 * 1_440), { repeat: "weekly" })], past: [reminder("p1", "Dentist", later(-2 * 1_440), { state: "done" })] },
  memories: FACTS, routines: [NIGHT, WORK], phrases: ["What is on my screen?", "Play some lo-fi on YouTube", "Research the best laptops under 80,000 rupees and write a report"],
  reports: [{ reference: "d1", name: "Best laptops under 80,000 rupees.docx", folder: "Documents\\Reports", at: later(-60).toISOString(), bytes: 48_000 }],
  meters: { battery: { percent: 82, charging: false }, memory: 61, disk: { name: "C:", percent: 91 } },
  activity: { items: [{ activity_id: 1, at: later(-5).toISOString(), source: "voice", action: "files.move_rename", summary: "Moved it.", code: "done", undo_id: "u", can_undo: true }], more: true, old: true },
};
const QUESTION: AppState["card"] = {
  kind: "question", id: "q1", text: "Move 6 files from Downloads into Documents\\Invoices?", details: Array.from({ length: 6 }, (_, i) => `Invoice 04${12 + i}.pdf`),
  always: "Moving and renaming files", note: null, dangerous: false,
};
test("the card says its whole height at once, although its window is still small and it is still growing", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, { width: 92, height: 92 });
  await called(fake, "size_card");
  await fake.page.waitForTimeout(400);
  const height = await fake.page.evaluate(() => document.querySelector<HTMLElement>(".small-card")!.offsetHeight + 2) + 2 * EDGE; // and the line around it, and the room for the light
  assert.deepEqual([...new Set(given(fake, "size_card").map((one) => one["height"]))], [height]);
  await fake.page.setViewportSize({ width: CARD.width, height });
  const box = (await fake.page.getByRole("button", { name: "Open in app" }).boundingBox())!;
  assert.ok(box.y >= 0 && box.x >= 0 && box.x + box.width <= CARD.width, JSON.stringify(box));
});

const answers = (fake: Fake): unknown[] => fake.calls.filter((call) => call.command === "answer_question").map((call) => call.given);

test("an approval needs a button that is held, and a short press does nothing", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  await page.getByRole("alertdialog", { name: "This needs your approval" }).waitFor();
  await page.getByText("Move 6 files from Downloads into Documents\\Invoices?").waitFor();
  await page.getByText("Always allow covers: moving and renaming files. You can change this in the settings.").waitFor();
  await called(fake, "size_card");
  await picture(fake, "30-approval");
  await page.getByText("Show all 6").click();
  await page.getByText("Invoice 0417.pdf").waitFor();
  await picture(fake, "31-approval-all");
  await soon(() => assert.ok(new Set(fake.calls.filter((call) => call.command === "size_card").map((call) => call.given["height"])).size > 1, "the window grows with it"));

  const once = page.getByRole("button", { name: "Hold to allow once" });
  await once.click();
  await page.getByText("Hold it a little longer").waitFor();
  assert.deepEqual(answers(fake), [], "a click is not enough");
  await once.or(page.getByRole("button", { name: "Hold it a little longer" })).hover();
  await page.mouse.down();
  await page.waitForTimeout(300);
  assert.deepEqual(answers(fake), [], "not yet");
  await picture(fake, "32-approval-held");
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(answers(fake).length, 1, "letting go afterwards is no second answer");
  assert.deepEqual(fake.complaints, []);
});

test("the keyboard can hold a button too, and Cancel and Esc need no holding", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  const always = page.getByRole("button", { name: "Always allow" });
  await always.focus();
  await page.keyboard.down("Space");
  await page.waitForTimeout(300);
  await page.keyboard.up("Space");
  await page.getByText("Hold it a little longer").waitFor();
  assert.deepEqual(answers(fake), []);
  // With the answer, the window goes. A key that is still down would type into the one below.
  await page.keyboard.down("Enter");
  await page.getByRole("button", { name: "Let go to always allow" }).waitFor();
  await picture(fake, "36-let-go");
  await page.keyboard.down("Enter"); // Windows repeats it
  assert.deepEqual(answers(fake), []);
  await page.keyboard.up("Enter");
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "always" }]));
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Escape");
  await soon(() => assert.deepEqual(answers(fake).slice(1), [{ id: "q1", answer: "cancel" }, { id: "q1", answer: "cancel" }]));
  await page.getByRole("button", { name: "Open in app" }).click();
  // On a busy machine, the card says its height only after that.
  await called(fake, "open_main");
  assert.deepEqual(fake.complaints, []);
});

test("the card shows that it was allowed, and whoever presses Escape or Cancel in this moment is quicker", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  const once = page.getByRole("button", { name: "Hold to allow once" });
  const allowed = page.getByRole("button", { name: "Allowed" });
  await settled(fake);
  const asks = (id: string): Promise<void> => fake.tell({ kind: "state", state: { ...signedIn, card: { ...QUESTION, id } } });
  for (const [id, way] of [["q1", "Escape"], ["q2", "Cancel"]] as const) {
    await asks(id);
    await settled(fake);
    // In the very moment in which the button says so. From here, that would take too long on a busy machine.
    await page.evaluate((by: string) => {
      const watcher = new MutationObserver(() => {
        if (!document.querySelector(".hold.done")) return;
        watcher.disconnect();
        if (by === "Escape") dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        else [...document.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click();
      });
      watcher.observe(document.body, { subtree: true, attributes: true });
    }, way);
    await once.hover();
    await page.mouse.down();
    await soon(() => assert.ok(answers(fake).length > 0), 8_000);
    await page.mouse.up();
    await page.waitForTimeout(1_200);
    assert.deepEqual(answers(fake), [{ id, answer: "cancel" }], way);
    fake.calls.length = 0;
  }
  await asks("q3");
  await settled(fake);
  await once.hover();
  await page.mouse.down();
  await allowed.waitFor();
  await soon(() => assert.deepEqual(answers(fake).at(-1), { id: "q3", answer: "once" }));
  await page.mouse.up();
  assert.deepEqual(fake.complaints, []);
});

test("while the PC is busy with something else, the card says that it was allowed, asks nobody twice, and can still be cancelled", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  const once = page.getByRole("button", { name: "Hold to allow once" });
  const begins = page.getByText("Allowed. It begins as soon as the PC has finished something else.");
  await settled(fake);
  await once.hover();
  await page.mouse.down();
  await begins.waitFor();
  await page.mouse.up();
  await page.locator(".lit:not(.goes)").waitFor();
  assert.equal(await once.count(), 0);
  assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]);
  await settled(fake);
  await picture(fake, "38-allowed-but-busy");
  // A countdown takes its place for a moment, and the question does not begin from nothing after that.
  const shows = (card: AppState["card"]): Promise<void> => fake.tell({ kind: "state", state: { ...signedIn, card } });
  await shows({ kind: "countdown", id: "c1", text: "The PC goes to sleep", seconds: 5 });
  await page.getByRole("timer").waitFor();
  await shows(QUESTION);
  await begins.waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByText("Cancelled. It will not be done.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Cancel" }).count(), 0);
  await soon(() => assert.deepEqual(answers(fake).slice(1), [{ id: "q1", answer: "cancel" }]));
  // The next question is a new one.
  await shows({ ...QUESTION, id: "q2" } as AppState["card"]);
  await once.waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("a yes that the button has confirmed is not lost, whatever takes its place in the next moment", async () => {
  /** Does something in the very moment in which the button says "Allowed". */
  const atThatMoment = async ({ page }: Fake, what: "note" | "close" | "Escape"): Promise<void> => {
    await page.evaluate((does: string) => {
      const watcher = new MutationObserver(() => {
        if (!document.querySelector(".hold.done")) return;
        watcher.disconnect();
        if (does === "note") (window as unknown as { now: boolean }).now = true;
        else if (does === "close") document.querySelector<HTMLElement>('[aria-label="Close to tray"]')!.click();
        else dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      });
      watcher.observe(document.body, { subtree: true, attributes: true });
    }, what);
    await page.getByRole("button", { name: "Hold to allow once" }).hover();
    await page.mouse.down();
  };
  // A countdown takes the place of the question.
  const card = await open("card", { ...signedIn, card: QUESTION }, CARD);
  await settled(card);
  await atThatMoment(card, "note");
  await card.page.waitForFunction(() => (window as unknown as { now?: boolean }).now);
  await card.tell({ kind: "state", state: { ...signedIn, card: { kind: "countdown", id: "c1", text: "The PC goes to sleep", seconds: 5 } } });
  await soon(() => assert.deepEqual(answers(card), [{ id: "q1", answer: "once" }]));
  // The main window is closed.
  const main = await open("main", { ...signedIn, card: QUESTION }, MAIN);
  await settled(main);
  await atThatMoment(main, "close");
  await called(main, "close_main");
  const order = commands(main).filter((command) => ["answer_question", "close_main"].includes(command));
  assert.deepEqual([order, answers(main)], [["answer_question", "close_main"], [{ id: "q1", answer: "once" }]]);
  // Escape stops it in the main window as well, but only then. Nobody cancels a question there by leaving something else.
  const again = await open("main", { ...signedIn, card: QUESTION }, MAIN);
  await settled(again);
  await again.page.keyboard.press("Escape");
  await atThatMoment(again, "Escape");
  await soon(() => assert.equal(answers(again).length, 1), 8_000);
  await again.page.waitForTimeout(600);
  assert.deepEqual(answers(again), [{ id: "q1", answer: "cancel" }]);
});

test("a button that is held at its outermost edge stays held, although it gives way a little", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  await settled(fake);
  const box = await page.getByRole("button", { name: "Hold to allow once" }).boundingBox();
  await page.mouse.move(box.x + 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
});

test("whoever leaves the button before the key is up has allowed nothing", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  // The focus goes elsewhere, another window comes to the front, or somebody thinks better of it.
  for (const leave of [() => page.keyboard.press("Tab"), () => page.evaluate(() => document.activeElement!.dispatchEvent(new FocusEvent("blur"))), () => page.keyboard.press("Escape")]) {
    await page.getByRole("button", { name: "Hold to allow once" }).focus();
    await page.keyboard.down("Enter");
    await page.getByRole("button", { name: "Let go to allow once" }).waitFor();
    await leave();
    await page.getByRole("button", { name: "Hold to allow once" }).waitFor();
    await page.keyboard.up("Enter");
  }
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "cancel" }], "only Esc has said something"));
});

test("whoever slides off the button has stopped it, with the mouse and with a finger", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD, {}, { hasTouch: true });
  const { page } = fake;
  await settled(fake);
  const middle = async (name: string): Promise<[number, number]> => { const box = await page.getByRole("button", { name }).boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  for (const [name, x, y] of [["Hold to allow once", 200, 40], ["Always allow", -60, 200]] as const) {
    await page.mouse.move(...await middle(name));
    await page.mouse.down();
    await page.locator(".holding").waitFor();
    await page.mouse.move(x, y);
    assert.equal(await page.locator(".holding").count(), 0);
    await page.waitForTimeout(900);
    await page.mouse.up();
  }
  const client = await page.context().newCDPSession(page);
  const touch = (type: string, ...points: [number, number][]): Promise<void> => client.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
  await touch("touchStart", await middle("Hold to allow once"));
  await page.locator(".holding").waitFor();
  await touch("touchMove", [200, 40]);
  await page.waitForTimeout(900);
  await touch("touchEnd");
  assert.deepEqual(answers(fake), []);
  // A finger that stays holds it as the mouse does. Windows would open a menu after half a second.
  await touch("touchStart", await middle("Hold to allow once"));
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  await touch("touchEnd");
});

test("on a PC that is stuck, the mouse that has left the button in time has stopped it all the same", async () => {
  for (const goes of ["leaves", "is let go"]) {
    const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
    const { page } = fake;
    await settled(fake);
    const box = await page.getByRole("button", { name: "Hold to allow once" }).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.locator(".holding").waitFor();
    // From now on, the page does nothing for more than a second, and the mouse moves meanwhile.
    void page.evaluate(() => { setTimeout(() => { const end = performance.now() + 1_300; while (performance.now() < end); }); });
    await page.waitForTimeout(150);
    if (goes === "leaves") void page.mouse.move(200, 40);
    else void page.mouse.up();
    await page.waitForTimeout(2_200);
    assert.deepEqual(answers(fake), [], goes);
    await page.mouse.up();
    // And whoever holds it long enough is heard, also if the page learns of it late.
    if (goes === "leaves") continue;
    await page.mouse.down();
    await page.locator(".holding").waitFor();
    void page.evaluate(() => { setTimeout(() => { const end = performance.now() + 1_300; while (performance.now() < end); }); });
    await page.waitForTimeout(1_000);
    void page.mouse.up();
    await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  }
});

test("where nothing may move, two presses take the place of holding", async () => {
  const fake = await open("card", { ...signedIn, card: { ...QUESTION, id: "q2" } }, CARD, {}, { reducedMotion: "reduce" });
  const { page } = fake;
  const again = page.getByRole("button", { name: "Press again to allow once" });
  await page.getByRole("button", { name: "Press to always allow" }).waitFor();
  await page.getByRole("button", { name: "Press to allow once" }).focus();
  // One long press is one press, although Windows repeats the key.
  await page.keyboard.down("Enter");
  await page.waitForTimeout(550);
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await again.waitFor();
  assert.deepEqual(answers(fake), [], "one press only asks");
  await picture(fake, "33-approval-calm");
  await page.waitForTimeout(550);
  await page.keyboard.press("Enter");
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q2", answer: "once" }]));
  // Nor is a double click more than one press.
  await fake.tell({ kind: "state", state: { ...signedIn, card: { ...QUESTION, id: "q3" } } });
  await page.getByRole("button", { name: "Press to always allow" }).click({ clickCount: 3, delay: 200 });
  await page.getByRole("button", { name: "Press again to always allow" }).waitFor();
  assert.equal(answers(fake).length, 1);
  await page.waitForTimeout(550);
  await page.getByRole("button", { name: "Press again to always allow" }).click();
  await soon(() => assert.deepEqual(answers(fake).slice(1), [{ id: "q3", answer: "always" }]));
});

test("a screen reader presses twice, because it can't hold a button", async () => {
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  const { page } = fake;
  await page.getByRole("button", { name: "Hold to allow once" }).evaluate((button: HTMLElement) => button.click());
  await page.waitForTimeout(550);
  assert.deepEqual(answers(fake), []);
  await page.getByRole("button", { name: "Press again to allow once" }).evaluate((button: HTMLElement) => button.click());
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
});

/** As high as the page wants, but never higher than there is room: so the program makes the window of the card (`place::card`). */
/** The card in a window that follows it, as far as there is room. */
const openCard = async (card: AppState["card"], room: { high: number }, more: Partial<AppState> = {}): Promise<Fake> => {
  const fake = await open("card", { ...signedIn, card, ...more }, { width: 92, height: 92 });
  const follow = ({ height }: Record<string, unknown>): Promise<void> => fake.page.setViewportSize({ width: CARD.width, height: Math.min(height as number, Math.floor(room.high)) });
  fake.answers("size_card", follow);
  await called(fake, "size_card");
  await follow(given(fake, "size_card").at(-1)!);
  return fake;
};

test("however little room there is, the card begins with its question, and everything on it can be reached", async () => {
  const room = { high: 2_000 };
  const fake = await openCard(QUESTION, room);
  const { page } = fake;
  const frame = page.locator(".frame");
  // Whether a scroll bar can be seen in any picture, although there is room for everything.
  await page.evaluate(() => {
    const w = window as unknown as { flashes: number };
    w.flashes = 0;
    const look = (): void => { const box = document.querySelector(".frame")!; if (getComputedStyle(box).overflowY !== "hidden" && box.scrollHeight > box.clientHeight) w.flashes += 1; requestAnimationFrame(look); };
    look();
  });
  await page.getByText("Show all 6").click();
  await soon(() => assert.equal(given(fake, "size_card").length, 2));
  await page.waitForTimeout(250);
  assert.deepEqual([await frame.evaluate((box: Element) => box.scrollHeight - box.clientHeight), await page.evaluate(() => (window as unknown as { flashes: number }).flashes)], [0, 0]);

  // 1920 x 1080 and 1366 x 768 at several scales, in points of the page, with a taskbar of 48: the orb at home, and in the middle of the right edge.
  const screens = [1080, 1080 / 1.25, 1080 / 1.5, 1080 / 2, 768, 768 / 1.25];
  const first = async (): Promise<boolean> => await inSight(page.getByRole("heading")) && await inSight(page.locator(".asks"));
  const asks = (id: string): Promise<void> => fake.tell({ kind: "state", state: { ...signedIn, card: { ...QUESTION, id } } });
  for (const high of screens.flatMap((height) => [height - 164, height / 2 - 54]).map((height) => height + 2 * EDGE)) {
    room.high = high;
    await asks(`at-${high}`);
    await soon(() => assert.equal(page.viewportSize().height, Math.min(407, Math.floor(high))));
    assert.ok(await first(), `the question at ${high}`);
    // Not with the mouse: on a busy machine, the browser of the test scrolls to what it can't reach at once, and the card did not do that.
    await page.getByText("Show all 6").evaluate((summary: HTMLElement) => summary.click());
    await soon(() => assert.equal(page.viewportSize().height, Math.min(533, Math.floor(high))));
    assert.ok(await first(), `the question with its list at ${high}`);
    if (high < 533) await page.locator(".frame.cut").waitFor();
    await page.mouse.move(200, 60);
    await page.mouse.wheel(0, 2_000);
    await page.waitForFunction(() => { const box = document.querySelector(".frame")!; return box.scrollTop + box.clientHeight >= box.scrollHeight - 1; });
    for (const last of [page.getByRole("button", { name: "Cancel" }), page.getByText("Always allow covers")]) assert.ok(await inSight(last), `the end at ${high}`);
  }
  await picture(fake, "37-too-little-room");
  // The one before was scrolled down to its end. The next one begins at its beginning all the same.
  await asks("next");
  assert.ok(await first());
  assert.deepEqual(fake.complaints, []);
});

test("what the question shortens stands in full below it, also if it is a single thing", async () => {
  const name = "Agreement for the flat in Koregaon Park, 2025, Asha Patel and Rahul Sharma.pdf";
  const file = { ...QUESTION, id: "one", text: "Move Agreement for the flat in Koregaon Park,…nd Rahul Sharma.pdf from Downloads into Documents?", details: [`${name} → Documents`] };
  const fake = await open("card", { ...signedIn, card: file }, { ...CARD, height: 930 });
  const { page } = fake;
  await page.getByText("Show all of it").click();
  assert.ok(await page.getByText(name).isVisible());
  // A long text comes in pieces, and is one text here. It keeps its lines.
  const letter = `Dear Sir,\n${"please pay ".repeat(26)}5010 0234 5678 90 by Friday.\nWith kind regards,\nAsha Patel, Accounts of the house`;
  assert.ok(letter.slice(0, 300).endsWith("5010"), "the number is torn in two");
  await fake.tell({ kind: "state", state: { ...signedIn, card: { ...file, id: "text", text: `Type this into the window in front? ${letter.slice(0, 160)}…${letter.slice(-40)}`, details: [letter.slice(0, 300), letter.slice(300)] } } });
  await page.getByText("Show all of it").click();
  assert.equal(await page.locator(".all").innerText(), letter);
  assert.match(await page.locator(".asks").innerText(), /Dear Sir,\nplease/);
  await picture(fake, "38-all-of-it");
  // Where nothing was left out, there is nothing to open.
  await fake.tell({ kind: "state", state: { ...signedIn, card: { ...file, id: "short", text: "Move a.pdf from Downloads into Documents?", details: ["a.pdf → Documents"] } } });
  await page.getByText("Move a.pdf").waitFor();
  assert.equal(await page.locator("summary").count(), 0);
});

test("a program can only be allowed once, and the card says why it asks", async () => {
  const note = "Text from outside was read in this conversation, so this is asked every time.";
  const fake = await open("card", { ...signedIn, card: { ...QUESTION, id: "q3", text: "Open the program setup-printer.exe from Downloads?", details: [], always: null, note, dangerous: true } }, CARD);
  const { page } = fake;
  await page.getByRole("alertdialog", { name: "This runs a program" }).waitFor();
  await page.getByText(note).waitFor();
  assert.equal(await page.getByRole("button", { name: "Always allow" }).count(), 0);
  await picture(fake, "34-approval-program");
  // The next question begins anew, also in the middle of holding the button.
  await page.getByRole("button", { name: "Hold to allow once" }).hover();
  await page.mouse.down();
  await page.waitForTimeout(300);
  await fake.tell({ kind: "state", state: { ...signedIn, card: { ...QUESTION, id: "q4" } } });
  await page.getByText("Move 6 files").waitFor();
  await page.waitForTimeout(900);
  await page.mouse.up();
  assert.deepEqual(answers(fake), [], "whoever holds the button for one question does not answer the next one");
});

test("what was done stands in the page Activity, and what can be undone has a button", async () => {
  const at = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const line = (activity_id: number, summary: string, rest: object = {}) => ({ activity_id, at: at(0), source: "voice", action: "app.open", summary, code: "done", undo_id: null, can_undo: false, ...rest });
  const first = [
    line(9, "Moved 2 files to Documents\\Invoices.", { undo_id: "u_1_x", can_undo: true }), line(8, "There is no app called Photoshop.", { code: "not_found", source: "typed" }),
    line(7, "Opened Google Chrome.", { at: at(24) }), line(6, "The volume is now 30 percent.", { at: at(24 * 12), source: "routine" }),
  ];
  const fake = await open("main", { ...signedIn, page: "activity" }, MAIN, {
    activity: ({ before }: { before?: number }) => (before ? { items: [line(5, "Locked the PC.", { at: at(24 * 13) })], more: false, old: false } : { items: first, more: true, old: false }),
    undo: "Both files are back where they were.",
  });
  const { page } = fake;
  const list = page.getByRole("region", { name: "Activity" });
  await list.getByText("Moved 2 files").waitFor();
  assert.deepEqual(await list.getByRole("heading").allTextContents().then((all: string[]) => all.slice(0, 2)), ["Today", "Yesterday"]);
  assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Activity");
  assert.equal(await list.getByRole("button", { name: /^Undo/ }).count(), 1);
  assert.match(await list.getByRole("listitem").nth(1).textContent(), /Typed, not done/);
  await picture(fake, "20-activity");

  // Something is done while one looks.
  await fake.tell({ kind: "activity", line: line(10, "Opened Notepad.", { source: "app" }) as never });
  await list.getByRole("listitem").nth(0).getByText("Opened Notepad.").waitFor();
  // The same line once more: the PC could say only later how it has ended. It stays one line, in its place.
  await fake.tell({ kind: "activity", line: line(10, "Opened Notepad after all.") as never });
  await list.getByRole("listitem").nth(0).getByText("Opened Notepad after all.").waitFor();
  await list.getByRole("button", { name: "Show older ones" }).click();
  await list.getByText("Locked the PC.").waitFor();
  assert.equal(await list.getByRole("listitem").count(), 6);

  first[0]!.can_undo = false;
  await list.getByRole("button", { name: /^Undo/ }).click();
  await list.getByText("Both files are back where they were.").waitFor();
  await soon(() => assert.deepEqual(fake.calls.filter(({ command }) => command === "undo").map(({ given }) => given), [{ id: "u_1_x" }]));
  await page.waitForFunction(() => !document.querySelector("[aria-label^='Undo']"));
  await page.getByRole("button", { name: "Settings" }).click();
  await soon(() => assert.deepEqual(fake.calls.at(-1), { command: "go_to", given: { page: "settings" } }));
  assert.deepEqual(fake.complaints, []);
});

const line = (activity_id: number, summary: string, rest: object = {}) => ({ activity_id, at: new Date(Date.now() - (100 - activity_id) * 60_000).toISOString(), source: "voice", action: "app.open", summary, code: "done", undo_id: null, can_undo: false, ...rest });

test("Activity says 'not done' only where nothing was done", async () => {
  const items = [
    line(9, "3 of 5 are in the Recycle Bin. a4.txt is open in Excel.", { code: "failed", undo_id: "u_1_x", can_undo: true }), line(8, "1 of 2 is in the Recycle Bin. b.txt is not there any more.", { code: "not_found", undo_id: "u_2_x" }),
    line(7, "The PC has not answered in time, so it is not known whether it was done.", { code: "timeout" }), line(6, "The PC has lost its connection.", { code: "offline" }),
    line(5, "Typed the first 120 letters, then you stopped it.", { code: "cancelled" }), line(4, "2 of 3 files are back where they were.", { code: "failed", action: "undo_last", source: "app" }),
    line(3, "You have not allowed this, so nothing was done.", { code: "denied" }), line(2, "Windows wants administrator rights.", { code: "needs_admin", source: "typed" }), line(1, "Opened Notepad."),
  ];
  const { page } = await open("main", { ...signedIn, page: "activity" }, MAIN, { activity: { items, more: false, old: false } });
  await page.getByText("Opened Notepad.").waitFor();
  assert.deepEqual(await page.locator(".activity li .aside").allTextContents(), [
    "By voice, only in part", "By voice, only in part", "By voice", "By voice", "By voice", "In the app", "By voice, not done", "Typed, not done", "By voice",
  ]);
});

test("Activity looks again when the connection is back, and says beside the button why older ones do not come", async () => {
  const fake = await open("main", { ...signedIn, online: false, page: "activity" }, MAIN, { activity: { items: [line(3, "Opened Notepad.")], more: false, old: true } });
  const { page } = fake;
  const shown = (): Promise<string[]> => page.locator(".activity li p:first-child").allTextContents();
  await page.getByText("this is what was here the last time").waitFor();
  // While the list is on its way, something more is done.
  let finish: (page: unknown) => void = () => undefined;
  fake.answers("activity", () => new Promise((resolve) => { finish = resolve; }));
  await fake.tell({ kind: "state", state: { ...signedIn, page: "activity" } });
  await soon(() => assert.equal(given(fake, "activity").length, 2));
  await fake.tell({ kind: "activity", line: line(60, "The volume is now 30 percent.") as never });
  await page.getByText("The volume is now 30 percent.").waitFor();
  const newest = { items: Array.from({ length: 50 }, (_, i) => line(59 - i, `Opened Excel ${59 - i}.`)), more: true, old: false };
  finish(newest);
  await page.getByText("this is what was here the last time").waitFor({ state: "detached" });
  assert.deepEqual([(await shown()).length, ...(await shown()).slice(0, 2)], [51, "The volume is now 30 percent.", "Opened Excel 59."]);

  // Older ones, once without a connection.
  fake.answers("activity", ({ before }: { before?: number }) => (before ? new Error("I'm offline. I'll be back when the connection returns.") : newest));
  const older = page.getByRole("button", { name: "Show older ones" });
  await older.click();
  await page.getByRole("alert").getByText("I'm offline.").waitFor();
  assert.ok(await inSight(page.getByRole("alert")) && await inSight(older), "the message stands where somebody has just pressed");
  await picture(fake, "39-no-older-ones");
  const last = line(9, "Moved a.pdf to Desktop.", { undo_id: "u_1_x", can_undo: true });
  fake.answers("activity", ({ before }: { before?: number }) => (before ? { items: [last], more: false, old: false } : newest));
  await older.click();
  await page.getByRole("button", { name: "Undo: Moved a.pdf" }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  // The connection breaks for a moment. Whoever is reading far down keeps their place, and what was undone meanwhile has no button.
  last.can_undo = false;
  await fake.tell({ kind: "state", state: { ...signedIn, online: false, page: "activity" } });
  await fake.tell({ kind: "state", state: { ...signedIn, page: "activity" } });
  await page.getByRole("button", { name: "Undo: Moved a.pdf" }).waitFor({ state: "detached" });
  assert.deepEqual([(await shown()).length, (await shown()).at(-1)], [52, "Moved a.pdf to Desktop."]);
  assert.deepEqual(fake.complaints, []);

  // The request from before fails only when the connection is long back.
  const slow = await open("main", { ...signedIn, online: false, page: "activity" }, MAIN, { activity: () => new Promise((resolve) => { finish = resolve; }) });
  await called(slow, "activity");
  slow.answers("activity", newest);
  await slow.tell({ kind: "state", state: { ...signedIn, page: "activity" } });
  await slow.page.getByText("Opened Excel 59.").waitFor();
  finish({ items: [line(3, "Opened Notepad.")], more: false, old: true });
  await slow.page.waitForTimeout(50);
  assert.deepEqual([await slow.page.getByText("Opened Excel 59.").count(), await slow.page.getByText("this is what was here the last time").count()], [1, 0]);
});

test("Undo goes away beside everything that is undone, also far down, and also by voice", async () => {
  const [near, far, farther] = [line(90, "Moved a.pdf to Desktop.", { undo_id: "u_3_x", can_undo: true }), line(40, "Moved b.pdf to Desktop.", { undo_id: "u_2_x", can_undo: true }), line(30, "Moved c.pdf to Desktop.", { undo_id: "u_1_x", can_undo: true })];
  const all = [near, ...Array.from({ length: 49 }, (_, i) => line(89 - i, "Opened Notepad.")), far, farther];
  const fake = await open("main", { ...signedIn, page: "activity" }, MAIN, {
    // Fifty lines at a time, as the server does.
    activity: ({ before = 1_000 }: { before?: number }) => { const left = all.filter(({ activity_id }) => activity_id < before); return { items: left.slice(0, 50), more: left.length > 50, old: false }; },
    undo: () => { far.can_undo = false; return "b.pdf is back in Downloads."; },
  });
  const { page } = fake;
  const buttons = (): Promise<string[]> => page.getByRole("button", { name: /^Undo: / }).evaluateAll((every: Element[]) => every.map((one) => one.getAttribute("aria-label")!.slice(12, 17)));
  await page.getByRole("button", { name: "Show older ones" }).click();
  await page.getByText("Moved c.pdf").waitFor();
  assert.deepEqual(await buttons(), ["a.pdf", "b.pdf", "c.pdf"]);
  await page.getByRole("button", { name: "Undo: Moved b.pdf" }).click();
  await page.getByText("b.pdf is back in Downloads.").waitFor();
  await page.getByRole("button", { name: "Undo: Moved b.pdf" }).waitFor({ state: "detached" });
  assert.deepEqual(await buttons(), ["a.pdf", "c.pdf"]);
  // "Undo that", and later "undo that" once more.
  for (const [id, one, rest] of [[91, near, ["c.pdf"]], [92, farther, []]] as const) {
    one.can_undo = false;
    await fake.tell({ kind: "activity", line: line(id, "It is back in Downloads.", { action: "undo_last" }) as never });
    await page.waitForFunction((count: number) => document.querySelectorAll("[aria-label^='Undo: ']").length === count, rest.length);
    assert.deepEqual(await buttons(), rest);
  }
  assert.deepEqual(fake.complaints, []);
});

test("without a connection, Activity shows what was there, and says when there is nothing or a problem", async () => {
  const old = await open("main", { ...signedIn, online: false, page: "activity" }, MAIN, { activity: { items: [], more: false, old: true } });
  await old.page.getByText("this is what was here the last time").waitFor();
  await old.page.getByText("Nothing yet.").waitFor();
  const broken = await open("main", { ...signedIn, page: "activity" }, MAIN, { activity: new Error("The server doesn't answer.") });
  await broken.page.getByRole("alert").getByText("The server doesn't answer.").waitFor();
  broken.answers("activity", { items: [], more: false, old: false });
  await broken.page.getByRole("button", { name: "Try again" }).click();
  await broken.page.getByText("Nothing yet.").waitFor();
});

test("the folders and what is always allowed: everything can be changed and taken back", async () => {
  const usual = signedIn.rules.usual.map((one) => (one.which === "music" ? { ...one, on: false } : one));
  const rules: AppState["rules"] = { always: [{ kind: "move", covers: "Moving and renaming files" }], usual, added: ["D:\\Work\\Invoices and everything else that has to do with them"] };
  const fake = await open("main", settings("folders", { rules }), MAIN, { add_folder: new Error("The Windows folder can't be allowed.") });
  const { page } = fake;
  await page.getByRole("switch", { name: "Music" }).waitFor();
  assert.deepEqual([await page.getByRole("switch", { name: "Music" }).isChecked(), await page.getByRole("switch", { name: "Desktop" }).isChecked()], [false, true]);
  await picture(fake, "21-folders");
  await page.getByRole("switch", { name: "Pictures" }).click();
  await lastCalled(fake, "switch_folder");
  assert.deepEqual(fake.calls.at(-1)!.given, { which: "pictures", on: false });
  await page.getByRole("button", { name: /^Remove D:/ }).click();
  await lastCalled(fake, "remove_folder");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("alert").getByText("can't be allowed").waitFor();
  await fake.tell({ kind: "state", state: settings("permissions", { rules }) });
  await picture(fake, "21-permissions");
  await page.getByRole("switch", { name: "Moving and renaming files" }).click();
  await lastCalled(fake, "ask_again");
  assert.deepEqual(fake.calls.at(-1)!.given, { kind: "move" });
  await fake.tell({ kind: "state", state: settings("permissions") });
  await page.getByText("Nothing. I ask before I move, delete or shut down.").waitFor();

  await fake.tell({ kind: "state", state: settings("greeting") });
  const city = page.getByRole("textbox", { name: "My city, for the weather" });
  await city.fill("  Pune ");
  await city.press("Enter");
  await soon(() => assert.deepEqual(fake.calls.at(-1), { command: "set_preference", given: { change: { city: "Pune" } } }));
  assert.deepEqual(fake.complaints, []);
});

test("an approval stands in the main window too, whichever page is open", async () => {
  const card = { kind: "question" as const, id: "q-1", text: "Move 2 files from Downloads into Documents\\Invoices?", details: ["a", "b"], always: "Moving and renaming files", note: null, dangerous: false } satisfies AppState["card"];
  for (const page of ["talk", "activity", "memory", "routines", "reminders", "research", "settings"] as const) {
    const fake = await open("main", { ...signedIn, page, card }, MAIN, { activity: { items: [], more: false, old: false } });
    await fake.page.getByRole("alertdialog", { name: "This needs your approval" }).waitFor();
    await picture(fake, `22-approval-${page}`);
    assert.ok(await inSight(fake.page.getByRole("button", { name: "Hold to allow once" })));
    await fake.page.getByRole("button", { name: "Cancel" }).click();
    await soon(() => assert.deepEqual(given(fake, "answer_question"), [{ id: "q-1", answer: "cancel" }]));
    await fake.tell({ kind: "state", state: { ...signedIn, page } });
    await fake.page.getByRole("alertdialog").waitFor({ state: "detached" });
  }
});

test("in a low main window, a question with a long list keeps its buttons", async () => {
  // So large is the window on 1920 x 1080 at 200 %.
  for (const [at, x] of [["settings", 480], ["talk", 760]] as const) {
    const fake = await open("main", { ...signedIn, page: at, card: { ...QUESTION, details: Array.from({ length: 200 }, (_, i) => `Photo ${i}.jpg`) } as AppState["card"] }, { width: 960, height: 492 });
    const { page } = fake;
    await page.getByText("Show all 200").click();
    assert.ok(await inSight(page.locator(".asks")));
    await page.mouse.move(x, 140);
    await page.mouse.wheel(0, 2_000);
    await page.waitForFunction(() => { const box = document.querySelector(".beside-it")!; return box.scrollTop + box.clientHeight >= box.scrollHeight - 1; });
    for (const last of [page.getByRole("button", { name: "Cancel" }), page.getByText("Always allow covers")]) assert.ok(await inSight(last));
    await picture(fake, `41-low-window-${at}`);
  }
});

test("the quick bar shows what was found and where an answer comes from, and a click opens it", async () => {
  const fake = await open("quick-bar", signedIn, { ...BAR, height: 512 });
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 380 });
  const found = [{ reference: "f_1", name: "Invoice 0412.pdf", folder: "Downloads", is_folder: false }, { reference: "f_2", name: "Invoices", folder: "Documents", is_folder: true }];
  const talking = { ...QUIET, mode: "speaking", live: true, microphone: true, says: "I found one PDF and a folder, sir." } as const;
  await fake.tell({ kind: "state", state: { ...signedIn, talking, found } });
  await page.getByRole("button", { name: /Invoice 0412/ }).click();
  await soon(() => assert.deepEqual(fake.calls.filter(({ command }) => command === "open_found").map(({ given }) => given), [{ reference: "f_1" }]));
  await picture(fake, "23-found");
  const sources = [{ title: "Petrol price today", url: "https://www.example.com/petrol/pune" }, { title: "Rates", url: "https://rates.example.org/" }];
  await fake.tell({ kind: "state", state: { ...signedIn, talking: { ...talking, says: "Petrol is at 104 rupees in Pune, says example.com." }, sources } });
  assert.deepEqual(await page.getByRole("list", { name: "Sources" }).getByRole("button").allTextContents(), ["example.com", "rates.example.org"]);
  await picture(fake, "24-sources");
  await page.getByRole("button", { name: "example.com", exact: true }).click();
  await soon(() => assert.deepEqual(fake.calls.filter(({ command }) => command === "open_source").map(({ given }) => given), [{ address: "https://www.example.com/petrol/pune" }]));
  assert.deepEqual(fake.complaints, []);
});

test("the quick bar: whoever goes through the found files with the keyboard has all the time they need", async () => {
  const fake = await open("quick-bar", signedIn, { ...BAR, height: 512 });
  const { page } = fake;
  const files = (word: string) => [0, 1].map((i) => ({ reference: `${word}_${i}`, name: `${word} ${i}.pdf`, folder: "Downloads", is_folder: false }));
  const finds = (word: string): Promise<void> => fake.tell({ kind: "state", state: { ...signedIn, found: files(word), talking: { ...QUIET, says: `Two of ${word}, sir.` } } });
  const isOn = (name: string): Promise<boolean> => page.getByRole("button", { name }).evaluate((element: Element) => element === document.activeElement);
  const list = page.getByRole("list", { name: "Found" });
  await page.clock.install();
  await fake.tell({ kind: "opened", longest_answer: 380 });
  await finds("Invoice");
  await page.keyboard.press("Tab"); // the microphone
  await page.keyboard.press("Tab");
  await page.clock.runFor(60_000);
  assert.ok(await isOn("Invoice 0"));
  // The mouse only passes by.
  await page.mouse.move(300, 200);
  await page.mouse.move(310, 210);
  await page.mouse.move(310, 470);
  await page.clock.runFor(60_000);
  assert.ok(await isOn("Invoice 0") && !commands(fake).includes("close_quick_bar"));
  // Back in the field, the usual time begins.
  await page.getByRole("textbox").focus();
  await page.clock.runFor(5_900);
  assert.equal(await list.count(), 1);
  await page.clock.runFor(500);
  assert.equal(await list.count(), 0);
  await called(fake, "close_quick_bar");

  // What had the focus can go away with its list, or with the bar. And a click with the mouse holds nothing: it can be far away by now.
  const again = async (): Promise<void> => { await fake.tell({ kind: "closed" }); await fake.tell({ kind: "opened", longest_answer: 380 }); await finds("Bill"); };
  for (const leave of [() => finds("Letter"), again, () => page.getByRole("button", { name: "Bill 1" }).click().then(() => page.mouse.move(310, 470))]) {
    await again();
    await page.getByRole("button", { name: "Bill 0" }).focus();
    await page.clock.runFor(10_000);
    assert.equal(await list.count(), 1);
    await leave();
    await page.clock.runFor(10_000);
    assert.equal(await list.count(), 0);
  }
});

test("the quick bar: a long name is cut in the middle, and everybody learns whether it is a file or a folder", async () => {
  const fake = await open("quick-bar", signedIn, { ...BAR, height: 512 });
  const { page } = fake;
  const long = "Agreement for the flat in Koregaon Park between Asha Patel and Rahul Sharma, signed 20";
  const found = [`${long}25.pdf`, `${long}26.docx`].map((name, i) => ({ reference: `f_${i}`, name, folder: "Documents\\Family\\Flat\\Agreements and receipts of the last years\\Old", is_folder: false }));
  await fake.tell({ kind: "opened", longest_answer: 380 });
  await fake.tell({ kind: "state", state: { ...signedIn, found: [...found, { reference: "f_2", name: "Flat", folder: "Desktop", is_folder: true }] } });
  await page.getByRole("button", { name: "Folder Flat" }).waitFor();
  for (const [i, end] of ["signed 2025.pdf", "signed 2026.docx"].entries()) {
    const button = page.getByRole("button", { name: `File ${found[i]!.name}`, exact: true });
    assert.equal(await button.getAttribute("title"), found[i]!.name);
    const [first, last] = [button.locator(".middle").first().locator("span").first(), button.locator(".middle").first().locator("span").last()];
    assert.ok(await first.evaluate((part: Element) => part.scrollWidth > part.clientWidth), "there is not enough room for all of it");
    assert.ok((await last.textContent()).endsWith(end));
    const [box, small] = [await last.boundingBox(), await button.locator("small").boundingBox()];
    assert.ok(await last.evaluate((part: Element) => part.scrollWidth <= part.clientWidth) && box.x + box.width <= small.x, "its end is there");
  }
  assert.equal(await page.getByRole("button", { name: "Folder Flat" }).getAttribute("aria-description"), "Desktop");
  await picture(fake, "40-long-names");
});

test("what one can click on is large enough for a finger", async () => {
  const card = await open("card", { ...signedIn, card: QUESTION }, CARD);
  await settled(card);
  assert.deepEqual(await tooSmall(card.page.locator("button, summary")), []);
  const bar = await open("quick-bar", signedIn, { ...BAR, height: 512 });
  await bar.tell({ kind: "opened", longest_answer: 380 });
  const sources = Array.from({ length: 9 }, (_, i) => ({ title: "A page", url: `https://page-${i}.example.com/` }));
  await bar.tell({ kind: "state", state: { ...signedIn, sources, found: [{ reference: "f", name: "a.pdf", folder: "Downloads", is_folder: false }] } });
  await bar.page.locator(".answer .found").waitFor();
  await settled(bar);
  assert.deepEqual(await tooSmall(bar.page.locator(".answer button")), []);
  const rules = { always: [{ kind: "move" as const, covers: "Moving and renaming files" }], usual: signedIn.rules.usual, added: ["D:\\Work"] };
  const main = await open("main", { ...signedIn, rules, card: QUESTION, hints_off: 2 }, MAIN, LISTS);
  await main.page.getByRole("alertdialog").waitFor();
  /** Beside a switch, its words can be clicked as well. */
  const all = "button, summary, select, .field, .writes input, [type=range], label:has([type=checkbox], [type=radio])";
  assert.deepEqual(await tooSmall(main.page.locator(all)), []);
  await main.tell({ kind: "state", state: { ...signedIn, hint: HINT, suggestions: [{ label: "Yes", say: "Yes" }], sources } });
  await main.page.getByText("Not now").waitFor();
  await settled(main);
  assert.deepEqual(await tooSmall(main.page.locator(all)), [], "talk");
  for (const page of ["activity", "memory", "routines", "reminders", "research"] as const) {
    await main.tell({ kind: "state", state: { ...signedIn, page } });
    await main.page.locator(".rows, .activity ul").first().waitFor();
    await settled(main);
    assert.deepEqual(await tooSmall(main.page.locator(all)), [], page);
  }
  for (const group of GROUPS) {
    await main.tell({ kind: "state", state: settings(group, { rules, hints_off: 2 }) });
    await main.page.locator(`.group-of .card`).waitFor();
    await settled(main);
    assert.deepEqual(await tooSmall(main.page.locator(all)), [], group);
  }
});

test("while the assistant looks at the screen, a chip says so, with the name of the character", async () => {
  const fake = await open("chip", { ...signedIn, account: { ...signedIn.account!, character: "vesper" }, looking: true }, { width: 400, height: 76 });
  await fake.page.getByRole("status").getByText("Vesper is looking at your screen").waitFor();
  await called(fake, "size_chip");
  const { width, height } = fake.calls.find(({ command }) => command === "size_chip")!.given as { width: number; height: number };
  assert.ok(width > 220 && width < 336 && height === 40 + 2 * SOFT, `${width} x ${height}`);
  await picture(fake, "25-chip");
  await fake.tell({ kind: "state", state: signedIn });
  await fake.page.getByRole("status").waitFor({ state: "detached" });
});

const LABELS = [["Finding this month's invoices", "Found 6 invoices in Downloads"], ["Reading the totals", "Read the totals"], ["Building the Excel sheet", "Built the Excel sheet"], ["Moving the invoices into one folder", "Moved 6 invoices"], ["Drafting the email", "Drafted the email"]] as const;
type Task = NonNullable<AppState["task"]>;
/** A task of five steps, as the program shows it. */
const taskAt = (current: number, state: Task["state"] = "running", more: Partial<Task> = {}): Task => ({
  id: "t-1", title: "December invoices", current, state, text: null, created: [], can_undo: false, closed: false,
  steps: LABELS.map(([now, past], i) => ({ number: i + 1, label: i + 1 < current || state === "done" ? past : now, state: i + 1 < current || state === "done" ? "done" : i + 1 === current ? (state === "needs_approval" ? state : "running") : "waiting" })), ...more,
});
const MADE: Task["created"] = [{ ref: "f_7", name: "December invoices.xlsx", is_folder: false }, { ref: "f_8", name: "Invoices", is_folder: true }];
const DONE = taskAt(5, "done", { text: "Done. 6 invoices filed, sheet saved.", created: MADE, can_undo: true });
const withTask = (task: Task | null, more: Partial<AppState> = {}): AppEvent => ({ kind: "state", state: { ...signedIn, task, ...more } });
const anywhere = { high: 2_000 };
/** The buttons of a task take nothing for half a second after something has changed around them, because a second click may still be on its way. */
const buttonsListen = async ({ page, calls }: Fake): Promise<void> => {
  // On a busy machine, the window of the card follows late, and then the half second begins anew.
  for (let seen = -1; seen !== calls.length;) {
    seen = calls.length;
    // So long nothing has changed its size, and the page has been drawn since.
    await page.evaluate(() => new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const begin = (): void => { clearTimeout(timer); timer = setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => { if (performance.now() - last < 600) return; removeEventListener("resize", again); resolve(); })), 600); };
      let last = performance.now();
      const again = (): void => { last = performance.now(); begin(); };
      addEventListener("resize", again);
      begin();
    }));
  }
};
const names = (page: Page): Promise<string[]> => page.getByRole("button").evaluateAll((all: Element[]) => all.map((one) => one.getAttribute("aria-label") ?? one.textContent));
const focused = ({ page }: Fake): Promise<string> => page.evaluate(() => (document.activeElement === document.body ? "nothing" : (document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent)!));

test("the card of a task shows its step and how far it is, and Pause, Carry on and Stop reach the program", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(3) });
  const { page } = fake;
  await page.getByRole("heading", { name: "December invoices" }).waitFor();
  await page.getByRole("status").getByText("Building the Excel sheet").waitFor();
  await page.getByText("Step 3 of 5").waitFor();
  const bar = page.getByRole("progressbar");
  assert.deepEqual([await bar.getAttribute("aria-valuenow"), await bar.getAttribute("aria-valuemax"), await bar.getAttribute("aria-valuetext")], ["3", "5", "Step 3 of 5"]);
  /** How much of the bar has its colour. */
  const filled = (): Promise<number> => page.evaluate(() => { const [track, fill] = [".track", ".fill"].map((one) => document.querySelector(one)!.getBoundingClientRect()); return (fill!.right - track!.left) / track!.width; });
  assert.ok(Math.abs(await filled() - 0.6) < 0.01);
  await settled(fake);
  await picture(fake, "50-task");

  // It moves softly to the next step, and is full only at the end.
  await fake.tell(withTask(taskAt(5)));
  await page.getByText("Step 5 of 5").waitFor();
  assert.ok(await filled() < 0.85);
  await settled(fake);
  assert.ok(Math.abs(await filled() - 0.9) < 0.01);

  await page.getByRole("button", { name: "Pause" }).click();
  await soon(() => assert.deepEqual(given(fake, "control_task"), [{ id: "t-1", command: "pause" }]));
  assert.ok(await page.getByRole("button", { name: "Pausing" }).isDisabled(), "a step that is being done comes to its end first");
  assert.ok(await page.getByRole("button", { name: "Stop" }).isEnabled());
  // How far a long step is.
  await fake.tell(withTask(taskAt(5, "running", { text: "Reading pages, 3 of 5 so far" })));
  await fake.page.getByText("Reading pages, 3 of 5 so far").waitFor();
  await fake.tell(withTask(taskAt(5, "paused", { text: "Paused, because the PC was offline." })));
  await page.getByText("Paused at step 5 of 5").waitFor();
  await page.getByText("because the PC was offline").waitFor();
  await picture(fake, "51-task-paused");
  await buttonsListen(fake);
  await page.getByRole("button", { name: "Carry on" }).click();
  await fake.tell(withTask(taskAt(5)));
  await buttonsListen(fake);
  await page.getByRole("button", { name: "Stop" }).click();
  await soon(() => assert.deepEqual(given(fake, "control_task").map(({ command }) => command), ["pause", "resume", "stop"]));
  assert.ok(await page.getByRole("button", { name: "Stopping" }).isDisabled() && await page.getByRole("button", { name: "Pause" }).isDisabled());
  await page.getByRole("button", { name: "Open in app" }).click();
  await called(fake, "open_main");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.deepEqual([answers(fake), given(fake, "control_task").length], [[], 3], "Escape stops no task");
  assert.deepEqual(fake.complaints, []);
});

test("before there is a plan, the card says so, and a very long title keeps its place", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(1, "running", { steps: [], current: 0, title: "Compare the three rental agreements for the flat in Koregaon Park and write a summary of them" }) });
  await fake.page.getByText("Making a plan").waitFor();
  assert.equal(await fake.page.getByText(/^Step/).count(), 0);
  await settled(fake);
  const title = (await fake.page.getByRole("heading").boundingBox())!;
  const link = (await fake.page.getByRole("button", { name: "Open in app" }).boundingBox())!;
  assert.ok(title.height <= 56 && title.x + title.width <= link.x && link.x + link.width <= CARD.width - EDGE);
});

test("what needs an approval stands below the task on the same card, and only the question goes with the yes", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(4, "needs_approval") });
  const { page } = fake;
  const small = given(fake, "size_card").at(-1)!["height"] as number;
  const box = page.locator(".lit");
  await box.evaluate((element: HTMLElement) => { element.dataset["first"] = "yes"; });
  await fake.tell(withTask(taskAt(4, "needs_approval"), { card: QUESTION }));
  await page.getByRole("alertdialog", { name: "This needs your approval" }).waitFor();
  await soon(() => assert.ok((given(fake, "size_card").at(-1)!["height"] as number) > small + 200, "the window grows"));
  await settled(fake);
  await picture(fake, "52-task-approval");
  assert.equal(await box.getAttribute("data-first"), "yes", "it is still the same card");
  const [task, question] = [(await page.locator(".task").boundingBox())!, (await page.getByRole("alertdialog").boundingBox())!];
  assert.ok(task.y + task.height < question.y);
  await page.getByRole("button", { name: "Pause" }).waitFor();

  const once = (await page.getByRole("button", { name: "Hold to allow once" }).boundingBox())!;
  await page.mouse.move(once.x + 150, once.y + 20);
  await page.mouse.down();
  await page.getByRole("button", { name: "Allowed" }).waitFor();
  await page.mouse.up();
  assert.ok(!(await box.getAttribute("class"))!.includes("goes") && (await page.locator(".below").getAttribute("class"))!.includes("goes"));
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  await fake.tell(withTask(taskAt(4)));
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  await soon(() => assert.equal(given(fake, "size_card").at(-1)!["height"], small));
  assert.equal(await box.getAttribute("data-first"), "yes");

  // Escape is a no to the question, and nothing to the task.
  await fake.tell(withTask(taskAt(4), { card: { ...QUESTION, id: "q2" } as AppState["card"] }));
  await page.getByRole("alertdialog").waitFor();
  // Nobody reads it faster than the page is ready for the key.
  await settled(fake);
  await page.keyboard.press("Escape");
  await soon(() => assert.deepEqual(answers(fake).at(-1), { id: "q2", answer: "cancel" }));
  assert.deepEqual(given(fake, "control_task"), []);
  assert.deepEqual(fake.complaints, []);
});

test("a task that begins while a question is open takes nothing away from who holds its button", async () => {
  const fake = await openCard(QUESTION, anywhere);
  const { page } = fake;
  const once = page.getByRole("button", { name: "Hold to allow once" });
  await once.focus();
  await page.keyboard.down("Enter");
  await page.waitForTimeout(300);
  await fake.tell(withTask(taskAt(1), { card: QUESTION }));
  await page.getByRole("button", { name: "Let go to allow once" }).waitFor();
  assert.equal(await page.locator(".task").count(), 0, "nothing moves meanwhile");
  await page.keyboard.up("Enter");
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  await page.getByText("Step 1 of 5").waitFor();
});

test("with too little room, a card with a task and a question begins with the question, and everything can be reached", async () => {
  // 1366 x 768 at 125 %, with a taskbar of 48.
  const fake = await openCard(QUESTION, { high: 768 / 1.25 - 164 + 2 * EDGE }, { task: taskAt(4, "needs_approval") });
  const { page } = fake;
  await page.locator(".frame.cut").waitFor();
  await page.waitForFunction(() => document.querySelector(".frame")!.scrollTop > 0);
  for (const one of [page.getByRole("heading", { name: "This needs your approval" }), page.locator(".asks"), page.getByRole("button", { name: "Hold to allow once" }), page.getByRole("button", { name: "Cancel" })]) assert.ok(await inSight(one));
  await picture(fake, "53-task-too-little-room");
  await page.mouse.move(200, 60);
  await page.mouse.wheel(0, -2_000);
  await page.waitForFunction(() => document.querySelector(".frame")!.scrollTop === 0);
  assert.ok(await inSight(page.getByRole("button", { name: "Stop" })));
});

test("a task that asks something shows the question, and the user's own shortcut to answer it", async () => {
  const waits = taskAt(3, "waiting_for_answer", { text: "Two of them are from November. Shall I put them into the sheet too?" });
  const fake = await openCard(null, anywhere, { task: waits, shortcuts: { ...STATE.shortcuts, talk: keys("Ctrl", "F9") } });
  const { page } = fake;
  await page.getByText("Shall I put them into the sheet too?").waitFor();
  await settled(fake);
  await picture(fake, "54-task-asks");
  assert.equal(await page.locator(".how").textContent(), "Press Ctrl+F9 and say it.");
  assert.deepEqual(await names(page), ["Open in app", "Close the card", "Stop"]);
  await fake.tell(withTask(waits, { can_talk: false }));
  await page.getByText("and type it").waitFor();
});

test("when a task is done, the card says what came of it, opens what was made, and can undo it", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(5) });
  const { page } = fake;
  await fake.tell(withTask(DONE));
  await page.getByRole("status").getByText("Done. 6 invoices filed, sheet saved.").waitFor();
  await settled(fake);
  await picture(fake, "55-task-done");
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuetext"), "Done");
  assert.deepEqual(await names(page), ["Open in app", "Close the card", "Open December invoices.xlsx", "Show the folder", "Undo"]);
  // As long as the mouse is on it, it stays. The program has to know.
  await page.mouse.move(200, 60);
  await soon(() => assert.deepEqual(given(fake, "keep_task"), [{ on: true }]));
  await buttonsListen(fake);
  await page.getByRole("button", { name: "Open December invoices.xlsx" }).click();
  await page.getByRole("button", { name: "Show the folder" }).click();
  await soon(() => assert.deepEqual(given(fake, "open_found"), [{ reference: "f_7" }, { reference: "f_8" }]));
  await page.getByRole("button", { name: "Undo" }).click();
  await soon(() => assert.deepEqual(given(fake, "undo_task"), [{ id: "t-1" }]));
  assert.ok(await page.getByRole("button", { name: "Undo" }).isDisabled(), "once is enough");
  await page.locator(".frame").dispatchEvent("pointerleave");
  await soon(() => assert.deepEqual(given(fake, "keep_task").map(({ on }) => on), [true, false]));
  // Whoever goes through its buttons with the keyboard has the same time.
  await page.keyboard.press("Shift+Tab");
  await soon(() => assert.deepEqual(given(fake, "keep_task").map(({ on }) => on), [true, false, true]));
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await soon(() => assert.deepEqual(given(fake, "keep_task").map(({ on }) => on), [true, false, true, false]));
  // It goes back into the orb, and nothing of it is left in the window.
  await fake.tell(withTask(null));
  await page.locator(".lit.leaves").waitFor({ state: "attached" });
  assert.ok(await page.getByText("6 invoices filed").count() === 1, "until then, it is the same card");
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".lit")!).opacity === "0");
  assert.equal(await atTheEdge(fake), 0);
  // The next task begins on a card of its own.
  await fake.tell(withTask(taskAt(1, "running", { id: "t-2" })));
  await page.locator(".lit:not(.leaves)").getByText("Step 1 of 5").waitFor();
  assert.deepEqual(fake.complaints.filter((text) => !text.includes("willReadFrequently")), []);
});

test("a task that was stopped or did not work says why, and without a connection the card waits for it", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(3, "failed", { text: "I could not write the sheet, because it is open in Excel." }) });
  const { page } = fake;
  await page.getByRole("status").getByText("it is open in Excel").waitFor();
  assert.deepEqual(await names(page), ["Open in app", "Close the card"]);
  await picture(fake, "56-task-failed");
  await fake.tell(withTask(taskAt(3, "stopped", { can_undo: true })));
  await page.getByRole("status").getByText("Stopped.").waitFor();
  // Undo happens on this PC, and needs nobody else.
  await fake.tell(withTask(taskAt(3, "stopped", { can_undo: true }), { online: false }));
  assert.ok(await page.getByRole("button", { name: "Undo" }).isEnabled());
  for (const [state, buttons] of [["running", ["Pause", "Stop"]], ["paused", ["Carry on", "Stop"]], ["waiting_for_answer", ["Stop"]]] as const) {
    await fake.tell(withTask(taskAt(3, state, { text: "Why" }), { online: false }));
    await page.getByRole("status").or(page.locator(".how")).getByText(state === "running" ? "Waiting for the connection." : "No connection.").waitFor();
    for (const name of buttons) assert.ok(await page.getByRole("button", { name }).isDisabled(), `${state}: ${name}`);
    assert.equal(await page.locator(".works").count(), 0, "no light flows");
  }
  await picture(fake, "57-task-offline");
  await fake.tell(withTask(taskAt(3)));
  assert.ok(await page.getByRole("button", { name: "Pause" }).isEnabled());
});

test("whoever has closed the card of a task still sees a question, and nothing else", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(3) });
  const { page } = fake;
  const closed = taskAt(3, "running", { closed: true });
  await fake.tell(withTask(closed));
  await page.locator(".lit.leaves").waitFor({ state: "attached" });
  await fake.tell(withTask(closed, { card: QUESTION }));
  await page.getByRole("alertdialog").waitFor();
  assert.equal(await page.locator(".task").count(), 0);
  await fake.tell(withTask(closed));
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal(await page.locator(".lit").count(), 0);
});

test("where nothing may move, the card of a task stands still, and with high contrast it is solid", async () => {
  const fake = await openCard(QUESTION, anywhere, { task: taskAt(4, "needs_approval") });
  const calm = await open("card", { ...signedIn, task: taskAt(3) }, { width: CARD.width, height: 240 }, {}, { reducedMotion: "reduce" });
  const main = await open("main", { ...signedIn, task: taskAt(3) }, MAIN, {}, { reducedMotion: "reduce" });
  for (const one of [calm, main]) {
    for (const task of [taskAt(3), taskAt(4), DONE]) {
      await one.tell(withTask(task));
      await one.page.waitForTimeout(60);
      assert.deepEqual(await one.page.evaluate(() => document.getAnimations().map((one) => (one as CSSAnimation).animationName ?? "a transition")), [], task.state);
    }
    assert.ok(await one.page.evaluate(() => { const light = document.querySelector<HTMLCanvasElement>(".light")!; return light.getContext("2d")!.getImageData(0, 0, light.width, light.height).data.every((one) => one === 0); }));
  }
  await calm.tell(withTask(null));
  await calm.page.waitForFunction(() => getComputedStyle(document.querySelector(".lit")!).opacity === "0");
  await fake.page.close();
  const solid = await open("card", { ...signedIn, task: taskAt(3) }, { width: CARD.width, height: 240 }, {}, { forcedColors: "active", colorScheme: "light" });
  const style = (selector: string, name: string) => solid.page.locator(selector).first().evaluate((element: Element, property: string) => getComputedStyle(element).getPropertyValue(property), name);
  assert.deepEqual([await style(".frame", "background-color"), await style(".frame", "background-image"), await style(".fill", "background-color"), await style(".count", "color")], ["rgb(12, 31, 26)", "none", "rgb(47, 224, 160)", "rgb(244, 241, 232)"]);
  await picture(solid, "58-task-high-contrast");
});

test("a task can take ten minutes: what goes on moving is moved by the graphics card alone, and nothing of it while the task waits", async () => {
  const small = await openCard(null, anywhere, { task: taskAt(3) });
  const main = await open("main", { ...signedIn, task: taskAt(3) }, MAIN);
  const endless = ({ page }: Fake): Promise<string[]> => page.evaluate(() => document.getAnimations().filter((one) => one.effect!.getComputedTiming().iterations === Infinity).flatMap((one) => (one.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame).filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key)))));
  for (const fake of [small, main]) {
    await settled(fake);
    const moved = await endless(fake);
    assert.ok(moved.length > 0 && moved.every((name) => name === "transform" || name === "opacity"), moved.join(", "));
    for (const state of ["paused", "needs_approval", "waiting_for_answer", "done"] as const) {
      await fake.tell(withTask(taskAt(3, state)));
      await fake.page.getByRole("button", { name: state === "paused" ? "Carry on" : state === "needs_approval" ? "Pause" : "Stop" }).or(fake.page.getByText("Done.")).first().waitFor();
      assert.deepEqual(await endless(fake), [], state);
    }
    await fake.tell(withTask(taskAt(3), { online: false }));
    await fake.page.locator(".why").getByText("Waiting for the connection").waitFor();
    assert.deepEqual(await endless(fake), []);
  }
});

test("the main window shows all steps of a task, what was said, and below them what waits for the user", async () => {
  const steps: Task["steps"] = [{ number: 1, label: "Found 6 invoices", state: "done" }, { number: 2, label: "Renaming them", state: "skipped" }, { number: 3, label: "Reading the totals", state: "failed" }, { number: 4, label: "Building the Excel sheet", state: "running" }, { number: 5, label: "Drafting the email", state: "waiting" }];
  const task = taskAt(4, "running", { steps });
  const fake = await open("main", { ...signedIn, task, talking: { ...QUIET, hears: "Make a sheet of this month's invoices.", says: "Certainly, sir." } }, MAIN);
  const { page } = fake;
  await page.getByRole("heading", { name: "Working on it" }).waitFor();
  await page.getByText("Step 4 of 5. Say “Cancel the task” to end it.").waitFor();
  await page.getByText("You said: Make a sheet of this month's invoices.").waitFor();
  await page.getByText("Certainly, sir.").waitFor();
  assert.deepEqual(await page.locator(".steps li").allTextContents(), ["Done: Found 6 invoices", "Left out: Renaming them", "Did not work: Reading the totals", "Now: Building the Excel sheet", "Later: Drafting the email"]);
  assert.equal(await page.locator("[aria-current=step]").textContent(), "Now: Building the Excel sheet");
  assert.equal(await page.locator(".talk .orb").getAttribute("aria-label"), "Working");
  await settled(fake);
  await picture(fake, "60-main-task");
  await buttonsListen(fake);
  await page.getByRole("button", { name: "Pause" }).click();
  await soon(() => assert.deepEqual(given(fake, "control_task"), [{ id: "t-1", command: "pause" }]));
  for (const [change, headline, line] of [
    [{ task: taskAt(4, "paused") }, "Paused", "Step 4 of 5. Say “Carry on with the task” when you are ready."],
    [{ task: taskAt(4, "waiting_for_answer", { text: "Which year?" }) }, "I need an answer", "Step 4 of 5. Say “Cancel the task” to end it."],
    [{ task: taskAt(4), can_talk: false }, "Working on it", "Step 4 of 5. Type “Cancel the task” to end it."],
    [{ task: taskAt(4), online: false }, "I'm offline", "Step 4 of 5. Waiting for the connection."],
    [{ task: taskAt(1, "running", { steps: [], current: 0 }) }, "Working on it", "Say “Cancel the task” to end it."],
    [{ task: taskAt(4, "stopped") }, "Stopped", "December invoices"],
    [{ task: taskAt(4, "failed") }, "That did not work", "December invoices"],
  ] as [Partial<AppState>, string, string][]) {
    await fake.tell({ kind: "state", state: { ...signedIn, ...change } });
    await page.getByRole("heading", { name: headline, exact: true }).waitFor();
    assert.equal(await page.locator(".lead").first().innerText(), line);
  }

  // What waits for the user stands below the steps, and can be seen as a whole.
  await fake.tell(withTask(taskAt(4, "needs_approval"), { card: QUESTION }));
  await page.getByRole("alertdialog", { name: "This needs your approval" }).waitFor();
  await settled(fake);
  await picture(fake, "61-main-task-approval");
  for (const one of [page.locator(".asks"), page.getByRole("button", { name: "Hold to allow once" }), page.getByRole("button", { name: "Cancel" })]) assert.ok(await inSight(one));
  await page.getByRole("button", { name: "Cancel" }).click();
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "cancel" }]));

  await fake.tell(withTask(DONE));
  await page.getByRole("heading", { name: "Done", exact: true }).waitFor();
  await picture(fake, "62-main-task-done");
  await buttonsListen(fake);
  await page.getByRole("button", { name: "Open December invoices.xlsx" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await called(fake, "undo_task");
  assert.deepEqual(given(fake, "open_found"), [{ reference: "f_7" }]);
  await soon(() => assert.deepEqual(given(fake, "keep_task").at(-1), { on: true }));
  // What goes from under the mouse says so, or the next one would stay for ever.
  await fake.tell(withTask(null));
  await page.getByRole("heading", { name: /^Good (morning|afternoon|evening), sir\.$/ }).waitFor();
  await soon(() => assert.deepEqual(given(fake, "keep_task").at(-1), { on: false }));
  assert.deepEqual(fake.complaints, []);
});

test("on the other page a task is small, and a low window keeps the buttons of a question in sight", async () => {
  const fake = await open("main", { ...signedIn, page: "activity", task: taskAt(4, "needs_approval"), card: QUESTION }, MAIN, { activity: { items: [], more: false, old: false } });
  const { page } = fake;
  await page.getByText("Step 4 of 5").waitFor();
  const [question, task] = [(await page.getByRole("alertdialog").boundingBox())!, (await page.locator(".task").boundingBox())!];
  assert.ok(question.y + question.height < task.y && await page.locator(".steps").count() === 0);
  await picture(fake, "63-activity-task");
  const low = await open("main", { ...signedIn, task: taskAt(4, "needs_approval"), card: QUESTION }, { width: 960, height: 492 });
  await low.page.getByRole("alertdialog").waitFor();
  for (const one of [low.page.locator(".asks"), low.page.getByRole("button", { name: "Hold to allow once" }), low.page.getByRole("button", { name: "Cancel" })]) assert.ok(await inSight(one));
  await picture(low, "64-low-task");
  // Who has just signed in goes through the first run before anything else.
  const first = await open("main", STATE, MAIN, { sign_in_ways: { google: true, email: true } });
  await first.page.getByRole("heading", { name: "Welcome to Beckon" }).waitFor();
  await first.tell(withTask(taskAt(3, "paused"), { set_up: false, card: QUESTION }));
  await first.page.getByRole("heading", { name: "Who would you like to work with?" }).waitFor();
  assert.equal(await first.page.locator(".task, .approval").count(), 0);
});

test("the bubble of a task has buttons for what was made and for Undo, and its words still open the main window", async () => {
  const outcome = { id: "t-1", text: DONE.text!, open: MADE[0]!, can_undo: true };
  const fake = await open("nudge", { ...signedIn, nudge: outcome.text, outcome }, { width: 92, height: 92 });
  const { page } = fake;
  await called(fake, "size_nudge");
  const { width, height } = given(fake, "size_nudge").at(-1) as { width: number; height: number };
  assert.ok(width > 300 && width < 460 && height === 46 + 2 * SOFT, `${width} x ${height}, in one line`);
  await page.setViewportSize({ width, height });
  await picture(fake, "65-bubble-task");
  assert.deepEqual(await tooSmall(page.getByRole("button")), []);
  await page.getByRole("button", { name: "Open December invoices.xlsx" }).click();
  await soon(() => assert.deepEqual(given(fake, "open_found"), [{ reference: "f_7" }]));
  await page.getByRole("button", { name: "Undo" }).click();
  await soon(() => assert.deepEqual(given(fake, "undo_task"), [{ id: "t-1" }]));
  assert.ok(await page.getByRole("button", { name: "Undo" }).isDisabled());
  await page.getByText("6 invoices filed").click();
  await called(fake, "open_main");
  const sizes = (): { width: number; height: number }[] => given(fake, "size_nudge") as { width: number; height: number }[];
  // What has come of it has no buttons, and another size.
  await fake.tell({ kind: "state", state: { ...signedIn, nudge: "Both changes are undone." } });
  await page.getByText("Both changes are undone.").waitFor();
  assert.equal(await page.getByRole("button").count(), 1);
  await soon(() => assert.ok(sizes().at(-1)!.width < width));
  // A move has come to its end after the stop, so there is something to undo now, and the bubble needs more room.
  const late = { ...outcome, id: "t-9", text: "Stopped.", open: null, can_undo: false };
  await fake.tell({ kind: "state", state: { ...signedIn, nudge: late.text, outcome: late } });
  await soon(() => assert.ok(sizes().at(-1)!.width < 120));
  const small = sizes().at(-1)!.width;
  await fake.tell({ kind: "state", state: { ...signedIn, nudge: late.text, outcome: { ...late, can_undo: true } } });
  await page.getByRole("button", { name: "Undo" }).waitFor();
  await soon(() => assert.ok(sizes().at(-1)!.width > small + 40));
  // However long it is, it ends somewhere.
  await fake.tell({ kind: "state", state: { ...signedIn, nudge: "A long report. ".repeat(60), outcome: { ...outcome, id: "t-2" } } });
  await soon(() => { const last = sizes().at(-1)!; assert.ok(last.width <= 620 && last.height <= 130 && last.height > 90, JSON.stringify(last)); });
  assert.deepEqual(fake.complaints, []);
});

test("the orb works as long as a task does, unless somebody talks, and draws less for it", async () => {
  const fake = await open("orb", { ...signedIn, task: taskAt(3) }, { width: 92, height: 92 });
  const { page } = fake;
  const works = page.getByRole("button", { name: "Beckon is working" });
  await works.waitFor();
  const border = (): Promise<string> => page.locator(".floating").evaluate((element: Element) => getComputedStyle(element).borderTopColor);
  const atWork = await border();
  await picture(fake, "66-orb-task");
  await page.evaluate(() => {
    const context = document.querySelector("canvas")!.getContext("2d")!;
    const clear = context.clearRect.bind(context);
    const w = window as unknown as { drawn: number };
    w.drawn = 0;
    context.clearRect = (...area) => { w.drawn += 1; clear(...area); };
  });
  const drawn = async (): Promise<number> => { await page.evaluate(() => { (window as unknown as { drawn: number }).drawn = 0; }); await page.waitForTimeout(1_000); return page.evaluate(() => (window as unknown as { drawn: number }).drawn); };
  // While it still changes, it draws every picture, and a busy machine draws fewer for a moment.
  let beside = await drawn();
  for (let more = 0; more < 4 && (beside < 6 || beside > 24); more += 1) beside = await drawn();
  assert.ok(beside >= 6 && beside <= 24, `${beside} pictures a second`);
  for (const mode of ["listening", "speaking"] as const) {
    await fake.tell(withTask(taskAt(3), { talking: { ...QUIET, mode, live: true } }));
    await page.getByRole("button", { name: `Beckon is ${mode}` }).waitFor();
    assert.equal(await border(), atWork, "its border still tells of the task");
  }
  // The microphone is open and nobody says anything: that is no work.
  await fake.tell(withTask(taskAt(3), { talking: { ...QUIET, live: true, microphone: true } }));
  await page.getByRole("button", { name: "Beckon", exact: true }).waitFor();
  await fake.tell(withTask(taskAt(3, "needs_approval")));
  await works.waitFor();
  for (const [task, online] of [[taskAt(3, "paused"), true], [DONE, true], [taskAt(3), false], [null, true]] as const) {
    await fake.tell(withTask(task, { online }));
    await works.waitFor({ state: "detached" });
    assert.notEqual(await border(), atWork);
  }
  await fake.tell(withTask(taskAt(3, "waiting_for_answer")));
  await page.waitForFunction((color: string) => getComputedStyle(document.querySelector(".floating")!).borderTopColor === color, atWork);
  assert.equal(await works.count(), 0, "it waits for the user, and does not work");
});

test("what one can click on in a task is large enough for a finger", async () => {
  for (const task of [taskAt(3), taskAt(3, "paused"), DONE]) {
    const card = await openCard(null, anywhere, { task });
    await settled(card);
    assert.deepEqual(await tooSmall(card.page.locator("button")), [], task.state);
    const main = await open("main", { ...signedIn, task }, MAIN);
    await main.page.locator(".steps").waitFor();
    assert.deepEqual(await tooSmall(main.page.locator(".stage button")), [], task.state);
  }
});

test("whoever clicks twice on Cancel stops no task, which lies under the mouse when the question has gone", async () => {
  const fake = await openCard(QUESTION, anywhere, { task: taskAt(4, "needs_approval") });
  const { page } = fake;
  await settled(fake);
  const middle = async (name: string): Promise<[number, number]> => { const box = (await page.getByRole("button", { name }).boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2]; };
  const controls = (): unknown[] => given(fake, "control_task").map(({ command }) => command);
  // The program takes the question away at once. What the second click hits then is somewhere else on the card.
  const [cancel, stop, pause] = [await middle("Cancel"), await middle("Stop"), await middle("Pause")];
  await page.mouse.click(...cancel);
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "cancel" }]));
  await fake.tell(withTask(taskAt(4)));
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  await page.mouse.click(...stop);
  await page.mouse.click(...pause);
  await page.getByRole("button", { name: "Stop" }).focus();
  await page.keyboard.press("Enter");
  // And the second of two clicks never counts, however slow it is.
  await buttonsListen(fake);
  await page.mouse.move(...stop);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(100);
  assert.deepEqual(controls(), []);
  await page.mouse.click(...stop);
  await soon(() => assert.deepEqual(controls(), ["stop"]));

  // The same when the buttons become others: whoever wants to stop it has not asked to undo it.
  await fake.tell(withTask({ ...DONE, created: [] }));
  await page.getByRole("button", { name: "Undo" }).waitFor();
  await page.mouse.click(...await middle("Undo"));
  await page.waitForTimeout(100);
  assert.deepEqual(given(fake, "undo_task"), []);
  await buttonsListen(fake);
  await page.mouse.click(...await middle("Undo"));
  await called(fake, "undo_task");

  // And when the card has moved with its window, or its words have moved the buttons.
  await fake.tell(withTask(taskAt(1, "running", { id: "t-2" })));
  await buttonsListen(fake);
  // A click that comes later than half a second counts, and on a busy machine this one can be as late as that.
  let late = 0;
  const atOnce = async (change: () => Promise<unknown>): Promise<void> => {
    const from = performance.now();
    await change();
    await page.mouse.click(...await middle("Stop"));
    if (performance.now() - from > 450) late += 1;
  };
  await atOnce(async () => {
    await fake.tell(withTask(taskAt(1, "running", { id: "t-2", text: "Reading pages, 3 of 5 so far" })));
    await page.getByText("3 of 5 so far").waitFor();
  });
  await buttonsListen(fake);
  await atOnce(async () => {
    // A busy machine tells the page a little later than the test that its window has another size.
    await page.evaluate(() => { addEventListener("resize", () => { (window as unknown as { resized: boolean }).resized = true; }, { once: true }); });
    await page.setViewportSize({ width: CARD.width, height: 300 });
    await page.waitForFunction(() => (window as unknown as { resized?: boolean }).resized);
  });
  await page.waitForTimeout(100);
  assert.ok(controls().length <= 1 + late, `${controls().length} times stopped, and ${late} clicks were late`);
});

test("the card of a task can be closed with its button and with Escape, but not while it asks something", async () => {
  for (const task of [taskAt(3), taskAt(3, "paused"), taskAt(3, "waiting_for_answer", { text: "Which year?" }), DONE]) {
    const fake = await openCard(null, anywhere, { task });
    const { page } = fake;
    await settled(fake);
    const close = page.getByRole("button", { name: "Close the card" });
    assert.deepEqual(await tooSmall(close), []);
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.ok(await close.evaluate((element: Element) => element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none"), "one sees where one is");
    const [link, sign] = [(await page.getByRole("button", { name: "Open in app" }).boundingBox())!, (await close.boundingBox())!];
    assert.ok(sign.width >= 24 && sign.height >= 24 && link.x + link.width <= sign.x && sign.x + sign.width <= CARD.width - EDGE);
    await close.click();
    await soon(() => assert.equal(given(fake, "close_task").length, 1));
    await page.keyboard.press("Escape");
    await soon(() => assert.equal(given(fake, "close_task").length, 2));
    assert.deepEqual(given(fake, "control_task"), [], "the task goes on");

    // Escape is a no to the question, and only to it.
    await fake.tell(withTask(task, { card: QUESTION }));
    await page.getByRole("alertdialog").waitFor();
    assert.equal(await close.count(), 0, "a question has to be answered");
    await settled(fake);
    await page.keyboard.down("Escape");
    await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "cancel" }]));
    await fake.tell(withTask(task));
    await page.getByRole("alertdialog").waitFor({ state: "detached" });
    // The key is still down, and Windows repeats it.
    await page.keyboard.down("Escape");
    await page.waitForTimeout(100);
    assert.equal(given(fake, "close_task").length, 2);
    await page.context().close();
  }
  const main = await open("main", { ...signedIn, task: taskAt(3, "paused") }, MAIN);
  await main.page.locator(".steps").waitFor();
  assert.equal(await main.page.getByRole("button", { name: "Close the card" }).count(), 0);
});

test("whoever clicks on the card with the mouse gets the keyboard back in their own window, and whoever uses it with the keyboard stays", async () => {
  const fake = await openCard(null, anywhere, { task: taskAt(3) });
  const pause = fake.page.getByRole("button", { name: "Pause" });
  // In the first moment after a change, no press counts.
  const canPress = async (): Promise<void> => { await settled(fake); await fake.page.waitForTimeout(700); };
  await canPress();
  await pause.focus();
  await fake.page.keyboard.press("Enter");
  await called(fake, "control_task");
  await fake.page.waitForTimeout(100);
  assert.deepEqual(given(fake, "leave_card"), []);
  await fake.tell(withTask(taskAt(3, "paused")));
  await fake.page.getByRole("button", { name: "Carry on" }).waitFor();
  await canPress();
  await fake.page.getByRole("button", { name: "Carry on" }).click();
  await soon(() => assert.equal(given(fake, "leave_card").length, 1));
  // With a question, too, as soon as it is answered.
  await fake.tell(withTask(taskAt(3, "needs_approval"), { card: QUESTION }));
  await canPress();
  await fake.page.getByText("This needs your approval").click();
  await fake.page.getByRole("button", { name: "Cancel" }).click();
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "cancel" }]));
  await fake.page.waitForTimeout(100);
  assert.equal(given(fake, "leave_card").length, 1, "as long as something is asked, Escape and Alt + F4 belong to the card");
  await fake.tell(withTask(taskAt(3)));
  await soon(() => assert.equal(given(fake, "leave_card").length, 2));
});

test("without a connection, nobody hears that a task goes on by itself", async () => {
  const states = [
    [taskAt(3), "Waiting for the connection.", ["I'm offline", "Step 3 of 5. Waiting for the connection."]],
    [taskAt(3, "paused", { text: "You have paused it." }), "You have paused it. No connection.", ["Paused", "Step 3 of 5. No connection."]],
    [taskAt(3, "waiting_for_answer", { text: "Which year?" }), "Which year?No connection.", ["I need an answer", "Step 3 of 5. No connection."]],
  ] as const;
  const card = await openCard(null, anywhere, { task: taskAt(3) });
  const main = await open("main", { ...signedIn, task: taskAt(3) }, MAIN);
  for (const [task, words, [headline, line]] of states) {
    for (const fake of [card, main]) {
      await fake.tell(withTask(task, { online: false }));
      await fake.page.getByText(/connection\.$/).first().waitFor();
      assert.equal(await fake.page.locator(".why, .asked").textContent(), words);
      assert.equal(await fake.page.getByText("by itself").count(), 0);
    }
    assert.deepEqual([await main.page.locator("h1").textContent(), await main.page.locator(".lead").first().textContent()], [headline, line]);
  }
});

test("in the main window, a button that is held stays held when a task comes or goes, with the mouse and with the keyboard", async () => {
  for (const [before, after] of [[null, taskAt(1)], [taskAt(3), null], [taskAt(3), { ...DONE, id: "t-1" }]] as const) {
    for (const by of ["mouse", "keyboard"] as const) {
      const fake = await open("main", { ...signedIn, card: QUESTION, task: before }, MAIN);
      const { page } = fake;
      const once = page.getByRole("button", { name: "Hold to allow once" });
      await once.waitFor();
      await settled(fake);
      const box = (await once.boundingBox())!;
      if (by === "mouse") {
        await page.mouse.move(box.x + 100, box.y + 20);
        await page.mouse.down();
      } else {
        await once.focus();
        await page.keyboard.down("Enter");
      }
      await page.waitForTimeout(200);
      await fake.tell(withTask(after, { card: QUESTION }));
      if (by === "mouse") await page.getByRole("button", { name: "Allowed" }).waitFor();
      else {
        await page.getByRole("button", { name: "Let go to allow once" }).waitFor();
        await page.keyboard.up("Enter");
      }
      const what = `${before?.state} to ${after?.state}, ${by}`;
      await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }], what));
      if (by === "mouse") await page.mouse.up();
      // Then everything comes to its place.
      await fake.tell(withTask(after));
      await page.getByRole("heading", { level: 1, name: after === null ? /^Good / : after.state === "done" ? /^Done$/ : /^Working on it$/ }).waitFor();
      await page.context().close();
    }
  }
  // Nobody holds it, and the keyboard is on it: it stays there, and so does what was opened.
  const fake = await open("main", { ...signedIn, card: QUESTION }, MAIN);
  await fake.page.getByText("Show all 6").click();
  await fake.page.getByRole("button", { name: "Hold to allow once" }).focus();
  for (const task of [taskAt(1), null, taskAt(2)]) {
    await fake.tell(withTask(task, { card: QUESTION }));
    await fake.page.getByRole("heading", { level: 1, name: task ? "Working on it" : /^Good / }).waitFor();
    assert.equal(await focused(fake), "Hold to allow once");
    assert.ok(await fake.page.getByText("Invoice 0417.pdf").isVisible());
  }
});

test("in the main window, a question stays the same one when another page opens", async () => {
  const fake = await open("main", { ...signedIn, card: QUESTION }, MAIN, LISTS);
  const { page } = fake;
  await page.getByText("Show all 6").click();
  await page.getByRole("button", { name: "Hold to allow once" }).focus();
  for (const at of ["memory", "talk", "settings", "activity", "talk"] as const) {
    await fake.tell({ kind: "state", state: { ...signedIn, page: at, card: QUESTION } });
    await page.locator(at === "talk" ? ".talk" : ".page").waitFor();
    assert.equal(await focused(fake), "Hold to allow once", at);
    assert.ok(await page.getByText("Invoice 0417.pdf").isVisible());
  }
  // While its button is held, the page does not change under it.
  await page.keyboard.down("Enter");
  await page.waitForTimeout(150);
  await fake.tell({ kind: "state", state: { ...signedIn, page: "memory", card: QUESTION } });
  await page.getByRole("button", { name: "Let go to allow once" }).waitFor();
  assert.equal(await page.locator(".talk").count(), 1);
  await page.keyboard.up("Enter");
  await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
  await page.locator(".page").waitFor();
});

test("on the small card, a task that comes or goes moves no button that is held", async () => {
  for (const [before, after] of [[null, taskAt(1)], [taskAt(3), null], [taskAt(5), DONE]] as const) {
    const fake = await openCard(QUESTION, anywhere, { task: before });
    const { page } = fake;
    const once = page.getByRole("button", { name: "Hold to allow once" });
    await settled(fake);
    const box = (await once.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 3);
    await page.mouse.down();
    await page.waitForTimeout(200);
    await fake.tell(withTask(after, { card: QUESTION }));
    await page.getByRole("button", { name: "Allowed" }).waitFor();
    await page.mouse.up();
    await soon(() => assert.deepEqual(answers(fake), [{ id: "q1", answer: "once" }]));
    await page.context().close();
  }
});

test("the keyboard stays on the buttons of a task, whatever becomes of them", async () => {
  const card = await openCard(null, anywhere, { task: taskAt(3) });
  const main = await open("main", { ...signedIn, task: taskAt(3) }, MAIN);
  for (const fake of [card, main]) {
    const { page } = fake;
    const press = async (name: string): Promise<void> => { await buttonsListen(fake); assert.equal(await focused(fake), name); await page.keyboard.press("Enter"); };
    const tells = async (task: Task, name: string): Promise<void> => { await fake.tell(withTask(task)); await page.getByRole("button", { name }).first().waitFor(); };
    await page.getByRole("button", { name: "Pause" }).focus();
    await press("Pause");
    await page.getByRole("button", { name: "Pausing" }).waitFor();
    await press("Pausing");
    await tells(taskAt(3, "paused"), "Carry on");
    await press("Carry on");
    await page.getByRole("button", { name: "Carrying on" }).waitFor();
    await tells(taskAt(3), "Pause");
    // It asks something, and there is nothing to pause.
    assert.equal(await focused(fake), "Pause");
    await tells(taskAt(3, "waiting_for_answer"), "Stop");
    await press("Stop");
    await page.getByRole("button", { name: "Stopping" }).waitFor();
    await press("Stopping");
    await soon(() => assert.deepEqual(given(fake, "control_task").map(({ command }) => command), ["pause", "resume", "stop"], "a second press asks for nothing more"));
    await tells(taskAt(3, "stopped", { created: MADE, can_undo: true }), "Undo");
    assert.equal(await focused(fake), "Open December invoices.xlsx");

    // Nobody who was somewhere else is taken there.
    await tells(taskAt(3, "running", { id: "t-2" }), "Pause");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await tells(taskAt(3, "done", { id: "t-2", created: MADE }), "Show the folder");
    assert.equal(await focused(fake), "nothing");
  }
});

test("a step that is done once more, and steps that were left out or did not work, are shown as they are", async () => {
  const card = await openCard(null, anywhere, { task: taskAt(4) });
  const main = await open("main", { ...signedIn, task: taskAt(4) }, MAIN);
  // The third step begins anew. Its label is that of a step that runs.
  const again = taskAt(3);
  const ended = taskAt(5, "done", { text: "The totals are in the sheet, and nothing was moved.", steps: DONE.steps.map((step, i) => ({ ...step, label: i === 3 ? "Moving the invoices into one folder" : i === 4 ? "Drafting the email" : step.label, state: i === 3 ? "skipped" : i === 4 ? "failed" : "done" })) });
  for (const fake of [card, main]) await fake.tell(withTask(again));
  await card.page.getByText("Step 3 of 5").waitFor();
  await card.page.getByRole("status").getByText("Building the Excel sheet").waitFor();
  await main.page.getByText("Now: Building the Excel sheet").waitFor();
  assert.deepEqual(await main.page.locator(".steps li").evaluateAll((all: Element[]) => all.map((one) => one.className)), ["is-done", "is-done", "is-running", "is-waiting", "is-waiting"]);
  assert.equal(await main.page.locator(".spins").count(), 1);
  await settled(card);
  assert.equal(await card.page.getByRole("progressbar").getAttribute("aria-valuenow"), "3");
  for (const fake of [card, main]) { await fake.tell(withTask(ended)); await fake.page.getByText("nothing was moved").waitFor(); await settled(fake); }
  assert.deepEqual(await main.page.locator(".steps li").allTextContents(), ["Done: Found 6 invoices in Downloads", "Done: Read the totals", "Done: Built the Excel sheet", "Left out: Moving the invoices into one folder", "Did not work: Drafting the email"]);
  await picture(card, "70-task-ended-in-part");
  await picture(main, "71-main-task-ended-in-part");
});

test("why a task has paused can take two sentences, and everything still has its place", async () => {
  const text = "It has reached the limit of work for one task. Going on counts as another task of today.";
  // With plenty of room, and on 1366 x 768 at 125 % and at 200 %.
  for (const high of [2_000, 768 / 1.25 - 164 + 2 * EDGE, 768 / 2 - 164 + 2 * EDGE]) {
    const fake = await openCard(null, { high }, { task: taskAt(12, "paused", { text, title: "Compare the three rental agreements for the flat in Koregaon Park", steps: Array.from({ length: 20 }, (_, i) => ({ number: i + 1, label: "Reading the second agreement, which has 48 pages, and noting what differs", state: i < 11 ? "done" : i === 11 ? "running" : "waiting" })) }) });
    const { page } = fake;
    await settled(fake);
    await page.getByText("Paused at step 12 of 20").waitFor();
    const [words, buttons, frame] = [(await page.locator(".why").boundingBox())!, (await page.locator(".controls").boundingBox())!, (await page.locator(".frame").boundingBox())!];
    assert.ok(words.y + words.height <= buttons.y && words.x >= frame.x + 20 && words.x + words.width <= frame.x + frame.width - 20, JSON.stringify([words, buttons, frame]));
    assert.ok(words.height <= 64, "at most three lines");
    await page.getByRole("button", { name: "Stop" }).scrollIntoViewIfNeeded();
    assert.ok(await inSight(page.getByRole("button", { name: "Carry on" })));
    await picture(fake, `72-task-limit-${Math.round(high)}`);
    await page.context().close();
  }
});

// -- The main window ------------------------------------------------------------------------------------

const at = (page: AppState["page"], more: Partial<AppState> = {}): AppState => ({ ...signedIn, page, ...more });
const shows = (fake: Fake, state: AppState): Promise<void> => fake.tell({ kind: "state", state });
const OFFLINE = "I'm offline. I'll be back when the connection returns.";

test("the page Talk says what goes on, and its hint names the real shortcut and no wake word", async () => {
  const fake = await open("main", at("talk", { hint: HINT }), MAIN, LISTS);
  const { page } = fake;
  const line = page.locator(".headline .lead");
  await page.getByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening), sir\.$/ }).waitFor();
  assert.equal(await line.textContent(), "Press Alt + Shift + Space, or click the orb.");
  await picture(fake, "80-talk");
  for (const [change, title, says] of [
    [{ preferences: { ...STATE.preferences, address: "" } }, /^Good \w+\.$/, "Press Alt + Shift + Space, or click the orb."],
    [{ talking: { ...QUIET, mode: "listening", live: true, microphone: true } }, "Listening", "Say what you need. Esc ends it."],
    [{ talking: { ...QUIET, mode: "working", live: true } }, "Working on it", "One moment."],
    [{ talking: { ...QUIET, mode: "speaking", live: true, microphone: true } }, "Sterling is speaking", "Speak at any time to interrupt."],
    [{ talking: { ...QUIET, mode: "speaking", live: true } }, "Sterling is speaking", "Press Esc to stop."],
    [{ online: false }, "I'm offline", "I'll be back when the connection returns."],
    [{ can_talk: false }, /^Good/, "The voice is not set up on this server yet. You can type."],
    [{ shortcuts: { ...STATE.shortcuts, talk: keys("Ctrl", "F9") } }, /^Good/, "Press Ctrl + F9, or click the orb."],
  ] as [Partial<AppState>, string | RegExp, string][]) {
    await shows(fake, at("talk", change));
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
    assert.equal(await line.textContent(), says);
  }
  await shows(fake, at("talk", { can_talk: false }));
  assert.equal(await page.locator(".composer .mic").count(), 0, "without a voice there is nothing to open");
  assert.equal(await page.getByText("Hey").count(), 0);
  assert.deepEqual(fake.complaints, []);
});

test("Talk: what is typed is sent and answered there, and what could not be sent comes back", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  const field = page.getByRole("textbox", { name: "Message" });
  await field.waitFor();
  // One can type without a click, and no letter gets lost.
  await page.keyboard.type("Find the invoices");
  assert.equal(await field.inputValue(), "Find the invoices");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Working on it" }).waitFor();
  await page.getByText("You wrote: Find the invoices").waitFor();
  await soon(() => assert.deepEqual(given(fake, "ask"), [{ text: "Find the invoices" }]));
  // Whoever goes on typing meanwhile keeps that, and Enter does not send it into the middle of the first answer.
  await page.keyboard.type("and then");
  await page.keyboard.press("Enter");
  assert.equal(await field.inputValue(), "and then");
  const found = [{ reference: "f_1", name: "Invoice 0412.pdf", folder: "Downloads", is_folder: false }];
  const sources = [{ title: "Rates", url: "https://www.example.com/rates" }];
  await shows(fake, at("talk", { found, sources, suggestions: [{ label: "Show my reminders", say: "Open my reminders" }] }));
  await fake.tell({ kind: "answer", text: `I found one PDF, sir. ${"It is the newest of them. ".repeat(4)}` });
  await page.getByText("I found one PDF, sir.").waitFor();
  await page.getByRole("heading", { name: /^Good / }).waitFor();
  await picture(fake, "81-answer");
  await page.getByRole("button", { name: "File Invoice 0412.pdf" }).click();
  await page.getByRole("button", { name: "example.com" }).click();
  await soon(() => assert.deepEqual([given(fake, "open_found"), given(fake, "open_source")], [[{ reference: "f_1" }], [{ address: "https://www.example.com/rates" }]]));
  await page.getByRole("button", { name: "Copy the answer" }).click();
  await page.getByText("Copied").waitFor();
  assert.match(String(given(fake, "copy_text")[0]!["text"]), /^I found one PDF, sir\. It is/);
  await page.getByRole("button", { name: "Show my reminders" }).dblclick();
  await soon(() => assert.deepEqual(given(fake, "ask").slice(1), [{ text: "Open my reminders" }]));
  assert.equal(await field.inputValue(), "and then", "a click on a suggestion leaves the field alone");

  // It fails, and nothing else stands in the field.
  await fake.tell({ kind: "answer", text: "Done." });
  fake.answers("ask", new Error("You have used up your messages of today."));
  await field.fill("One more");
  await page.keyboard.press("Enter");
  await page.getByText("You have used up your messages of today.").waitFor();
  assert.equal(await field.inputValue(), "One more");
  // The connection breaks while somebody waits. The answer comes all the same, later.
  fake.answers("ask", null);
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Working on it" }).waitFor();
  await shows(fake, at("talk", { online: false }));
  await page.getByText(OFFLINE).waitFor();
  assert.equal(await field.inputValue(), "One more");
  await shows(fake, at("talk"));
  await fake.tell({ kind: "answer", text: "Here it is." });
  await page.getByText("Here it is.").waitFor();
  await page.getByText("You wrote: One more").waitFor();
  assert.equal(await field.inputValue(), "", "nobody has to send it again");
  // A message that nobody has asked for does not stand under the last question.
  await fake.tell({ kind: "answer", text: "Your microphone is muted." });
  await page.getByText("Your microphone is muted.").waitFor();
  assert.equal(await page.getByText("You wrote:").count(), 0);
  assert.deepEqual(fake.complaints, []);
});

test("what was begun stays, whichever page one looks at meanwhile, and belongs to one user", async () => {
  const fake = await open("main", at("talk"), MAIN, { ...LISTS, sign_in_ways: { google: true, email: true } });
  const { page } = fake;
  const begun = [
    ["talk", page.getByRole("textbox", { name: "Message" }), "half a sentence", undefined], ["memory", page.getByRole("textbox", { name: "Something that I should remember" }), "I like tea", undefined],
    ["reminders", page.getByLabel("What shall I remind you of?"), "The tea", "Reminder"], ["routines", page.getByRole("textbox", { name: "Name" }), "Tea time", "New routine"],
  ] as const;
  for (const [name, field, text, button] of begun) {
    await shows(fake, at(name));
    if (button) await page.locator(".top").getByRole("button", { name: button, exact: true }).click();
    await field.fill(text);
  }
  for (const [name, field, text] of begun) {
    await shows(fake, at(name));
    assert.equal(await field.inputValue(), text, name);
  }
  // Somebody else signs in.
  await shows(fake, { ...STATE });
  await page.getByRole("heading", { name: "Welcome to Beckon" }).waitFor();
  fake.answers("memories", () => new Promise(() => undefined));
  const other = { account: { email: "ravi@example.com", character: "sterling" as const } };
  await shows(fake, at("memory", other));
  assert.equal(await begun[1][1].inputValue(), "");
  assert.equal(await page.getByText("coffee").count(), 0, "nor does anybody see what another user has in a list");
  await shows(fake, at("talk", other));
  assert.equal(await begun[0][1].inputValue(), "");
});

test("Talk: the orb and the button open the microphone, a second click or Escape ends it, and a double click is one click", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  const talks = (): number => given(fake, "talk_here").length;
  await page.getByRole("button", { name: "Talk to Sterling" }).dblclick();
  await soon(() => assert.equal(talks(), 1));
  await page.locator(".composer .mic").dblclick();
  await page.waitForTimeout(100);
  assert.equal(talks(), 2);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.equal(talks(), 2, "nothing goes on, so there is nothing to end");
  await shows(fake, at("talk", { talking: { ...QUIET, mode: "listening", live: true, microphone: true, hears: "What is the" } }));
  await page.locator(".composer .mic.open").waitFor();
  await page.getByRole("button", { name: "End the conversation" }).click();
  await soon(() => assert.equal(talks(), 3));
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await soon(() => assert.equal(talks(), 4));
  await page.keyboard.press("Escape");
  await soon(() => assert.equal(talks(), 5));
  assert.deepEqual(given(fake, "talk_here").map((one) => (one as { on?: boolean }).on), [true, true, false, false, false], "what has just ended by itself does not begin again");
  // Whoever begins to type closes the microphone, and that is said once.
  await page.getByRole("textbox", { name: "Message" }).focus();
  await page.keyboard.type("Hello");
  await soon(() => assert.equal(given(fake, "typing").length, 1));
  assert.equal(await page.getByRole("textbox", { name: "Message" }).inputValue(), "Hello");
});

test("Talk: what is said stands there while captions are on, and without them only what was typed is answered in writing", async () => {
  const talks = { ...QUIET, mode: "speaking" as const, live: true, microphone: true, hears: "What is the time?", says: "It is four, sir." };
  const fake = await open("main", at("talk", { talking: talks }), MAIN, LISTS);
  const { page } = fake;
  await page.getByText("You said: What is the time?").waitFor();
  await page.getByText("It is four, sir.").waitFor();
  const silent = { preferences: { ...STATE.preferences, captions: false } };
  await shows(fake, at("talk", { talking: talks, ...silent }));
  await page.getByText("You said:").waitFor({ state: "detached" });
  assert.equal(await page.getByText("It is four, sir.").count(), 0);
  await shows(fake, at("talk", silent));
  await page.getByRole("textbox", { name: "Message" }).fill("And the day?");
  await page.keyboard.press("Enter");
  await fake.tell({ kind: "answer", text: "It is Saturday." });
  await page.getByText("It is Saturday.").waitFor();

  // A long reply scrolls in its place, and its end stays in sight while it is spoken. The field does not move.
  await shows(fake, at("talk"));
  const before = (await page.locator(".composer").boundingBox())!;
  await shows(fake, at("talk", { talking: { ...talks, says: `${"A long sentence follows the next one. ".repeat(40)}And this is the end.` } }));
  await page.getByText("And this is the end.").waitFor();
  await settled(fake);
  assert.deepEqual(await page.locator(".composer").boundingBox(), before);
  assert.ok(await page.locator(".said-here").evaluate((box: Element) => { const [end, words] = [box.getBoundingClientRect().bottom, box.querySelector(".spoken")!.getBoundingClientRect()]; return words.height > box.clientHeight && Math.abs(words.bottom - end) <= 1; }));
});

test("Talk: what is wrong has a button that helps, and what is offered has its answers", async () => {
  const fake = await open("main", at("talk", { trouble: { kind: "microphone", text: "I can't hear you. Check the microphone.", help: "microphone" }, hint: HINT }), MAIN, LISTS);
  const { page } = fake;
  await page.getByText("I can't hear you.").waitFor();
  assert.equal(await page.getByText("Shall I take a look?").count(), 0, "one thing at a time");
  await page.getByRole("button", { name: "Choose a microphone" }).click();
  await soon(() => assert.deepEqual(given(fake, "help"), [{ what: "microphone" }]));
  for (const [help, name] of [["folders", "Choose the folders"], ["shortcuts", "Change the shortcut"], ["privacy", "Open Windows settings"]] as const) {
    await shows(fake, at("talk", { trouble: { kind: "microphone", text: "Something is wrong.", help } }));
    await page.getByRole("button", { name }).waitFor();
  }
  await shows(fake, at("talk", { trouble: { kind: "plan_ended", text: "Your plan has ended. Choose a plan to carry on.", help: null } }));
  await page.getByText("Your plan has ended.").waitFor();
  assert.equal(await page.locator(".offers button").count(), 0);

  for (const [id, name, answer] of [[1, "Yes, take a look", "yes"], [2, "Not now", "later"], [3, "Don't show this again", "never"]] as const) {
    await shows(fake, at("talk", { hint: { ...HINT, id } }));
    await page.getByRole("button", { name }).dblclick();
    await soon(() => assert.deepEqual(given(fake, "answer_hint").at(-1), { id, answer }));
    await page.waitForTimeout(50);
    assert.equal(given(fake, "answer_hint").length, id, "one answer is enough");
  }
  await shows(fake, at("talk", { hint: { ...HINT, id: 4, button: null, may_end: false } }));
  await page.getByRole("button", { name: "OK" }).waitFor();
  assert.equal(await page.locator(".offers button").count(), 1);
  // It waits while somebody talks, and as long as a new answer is read.
  await shows(fake, at("talk", { hint: HINT, talking: { ...QUIET, mode: "listening", live: true, microphone: true } }));
  await page.getByText("Shall I take a look?").waitFor({ state: "detached" });
  await shows(fake, at("talk", { hint: HINT, talking: { ...QUIET, says: "Done, sir." } }));
  await page.getByText("Done, sir.").waitFor();
  assert.equal(await page.getByText("Shall I take a look?").count(), 0);
});

test("Talk: a remark, or an answer that comes late, hides nothing of what is said after it", async () => {
  const talks = { ...QUIET, mode: "listening" as const, live: true, microphone: true };
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  const said = page.locator(".said-here");
  await shows(fake, at("talk", { talking: talks }));
  await fake.tell({ kind: "answer", text: "Backup voice in use. Replies may be a little slower." });
  await said.locator(".spoken").getByText("Backup voice in use.").waitFor();
  await shows(fake, at("talk", { talking: { ...talks, mode: "speaking", hears: "Will it rain?", says: "Yes, sir." } }));
  assert.deepEqual(await said.locator("p").allTextContents(), ["You said: Will it rain?", "Yes, sir.", "Backup voice in use. Replies may be a little slower."]);
  await shows(fake, at("talk", { talking: { ...talks, mode: "speaking", hears: "And tomorrow?", says: "No, sir." } }));
  assert.deepEqual(await said.locator("p").allTextContents(), ["You said: And tomorrow?", "No, sir.", "Backup voice in use. Replies may be a little slower."]);
  // It was announced when it came, and what is spoken is heard anyway.
  assert.deepEqual(await said.getByRole("status").allTextContents(), ["Backup voice in use. Replies may be a little slower."]);
  // Without captions, nothing else stands here.
  await shows(fake, at("talk", { preferences: { ...STATE.preferences, captions: false }, talking: { ...talks, hears: "And on Monday?", says: "Yes, sir." } }));
  assert.deepEqual(await said.locator("p").allTextContents(), ["Backup voice in use. Replies may be a little slower."]);

  // Somebody types, and then talks before the answer is there.
  await shows(fake, at("talk"));
  await page.getByRole("textbox", { name: "Message" }).fill("How warm is it?");
  await page.keyboard.press("Enter");
  await shows(fake, at("talk", { talking: talks }));
  await fake.tell({ kind: "answer", text: "It is 24 degrees." });
  await said.locator(".spoken").getByText("It is 24 degrees.").waitFor();
  await shows(fake, at("talk", { talking: { ...talks, hears: "What is the time?" } }));
  assert.deepEqual(await said.locator("p").allTextContents(), ["You said: What is the time?", "It is 24 degrees."]);
  await shows(fake, at("talk"));
  await shows(fake, at("talk", { talking: talks }));
  assert.equal(await said.locator("p").count(), 0, "a new conversation begins with nothing");
  assert.deepEqual(fake.complaints, []);
});

test("Talk: the words that are spoken stay in sight, also above files and pages, in every window", async () => {
  const sentences = ["I have found five invoices from December, sir.", "The largest one is from Meera, over forty thousand rupees.", "Shall I put them into one folder?"];
  const found = Array.from({ length: 5 }, (_, i) => ({ reference: `f${i}`, name: `Invoice 04${12 + i}.pdf`, folder: "Documents\\Invoices", is_folder: false }));
  const talks = { ...QUIET, mode: "speaking" as const, live: true, microphone: true, hears: "Find the invoices of December" };
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  /** How many lines of the reply one sees, and how many there are. */
  const lines = (): Promise<[number, number]> => page.evaluate(() => {
    const box = document.querySelector(".said-here")!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".said-here .spoken span")!);
    const all = [...range.getClientRects()];
    return [all.filter(({ top, bottom }) => top >= box.top - 1 && bottom <= box.bottom + 1).length, all.length] as [number, number];
  });
  for (const [width, height] of [[1120, 720], [1120, 640], [960, 600], [960, 492]] as const) {
    await page.setViewportSize({ width, height });
    await shows(fake, at("talk", { talking: { ...talks, mode: "working" }, found }));
    for (let many = 1; many <= sentences.length; many += 1) {
      await shows(fake, at("talk", { talking: { ...talks, says: sentences.slice(0, many).join(" ") }, found }));
      await settled(fake);
      const shown = (await lines());
      // In a low window there may be no room for all of it. Then it is the end that one sees.
      assert.ok(shown[0] === shown[1] || (shown[0] >= 1 && await page.evaluate(() => { const [box, words] = [document.querySelector(".said-here")!.getBoundingClientRect(), document.querySelector(".said-here .spoken")!.getBoundingClientRect()]; return words.bottom <= box.bottom + 1; })), `${width} x ${height}, ${many}: ${shown.join(" of ")}`);
    }
    // Afterwards it stays so.
    await shows(fake, at("talk", { talking: { ...QUIET, hears: talks.hears, says: sentences.join(" ") }, found }));
    await settled(fake);
    assert.ok((await lines())[0] >= 1, `${width} x ${height}, at the end`);
  }
  // Whoever reads the list of files is not taken away from it, and the next question is in sight again.
  const box = page.locator(".said-here");
  await shows(fake, at("talk", { talking: { ...talks, says: sentences[0]! }, found }));
  await settled(fake);
  await box.hover();
  await page.mouse.wheel(0, 1_000);
  let place = -1;
  await soon(async () => { const now = await box.evaluate((element: Element) => element.scrollTop); const rests = now === place; place = now; assert.ok(now > 24 && rests); });
  await shows(fake, at("talk", { talking: { ...talks, says: sentences.slice(0, 2).join(" ") }, found }));
  await settled(fake);
  assert.ok(await box.evaluate((element: Element) => element.scrollTop) >= place - 1);
  await shows(fake, at("talk", { talking: { ...talks, mode: "working", hears: "And from January?" }, found }));
  await shows(fake, at("talk", { talking: { ...talks, hears: "And from January?", says: "There are none yet." }, found }));
  await settled(fake);
  assert.deepEqual(await lines(), [1, 1]);
  assert.deepEqual(fake.complaints, []);
});

test("Talk: after a long text that was typed or pasted, its answer is in sight", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  for (const [width, height, letters] of [[1120, 720, 1_200], [1120, 720, 3_900], [960, 600, 600]] as const) {
    await page.setViewportSize({ width, height });
    await page.getByRole("textbox", { name: "Message" }).fill("Make this shorter: ".padEnd(letters, "a long sentence about the weather, "));
    await page.keyboard.press("Enter");
    await fake.tell({ kind: "answer", text: `The weather is fine, in ${letters} letters.` });
    const answer = page.getByText(`in ${letters} letters.`);
    await answer.waitFor();
    await settled(fake);
    assert.ok(await inSight(answer), `${letters} letters at ${width} x ${height}`);
  }
  assert.deepEqual(fake.complaints, []);
});

test("Talk: until the server has said what it can do, it only says that it connects", async () => {
  const fake = await open("main", at("talk", { can_talk: false, plan: null }), MAIN, LISTS);
  const { page } = fake;
  const line = page.locator(".headline .lead");
  assert.equal(await line.textContent(), "Connecting.");
  const microphone = page.locator(".composer .mic");
  const [field, place] = [await page.locator(".writes").boundingBox(), await microphone.boundingBox()];
  assert.ok(await microphone.isDisabled());
  await shows(fake, at("talk"));
  await page.getByText("or click the orb.").waitFor();
  assert.ok(await microphone.isEnabled());
  assert.deepEqual([await page.locator(".writes").boundingBox(), await microphone.boundingBox()], [field, place], "nothing jumps");
  await shows(fake, at("talk", { can_talk: false }));
  assert.equal(await line.textContent(), "The voice is not set up on this server yet. You can type.");
  assert.equal(await microphone.count(), 0);
});

test("Talk: if no answer comes, one can type again after a minute, but not while something waits for the user", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  await page.clock.install();
  const field = page.getByRole("textbox", { name: "Message" });
  await field.fill("What is the time?");
  await page.keyboard.press("Enter");
  await shows(fake, at("talk", { card: QUESTION }));
  await page.clock.fastForward(61_000);
  await shows(fake, at("talk"));
  await page.clock.fastForward(30_000);
  await page.getByRole("heading", { name: "Working on it" }).waitFor();
  await page.clock.fastForward(31_000);
  await page.getByText("That took too long. Send it again.").waitFor();
  assert.equal(await field.inputValue(), "What is the time?", "nobody has to write it once more");
  await page.keyboard.press("Enter");
  await soon(() => assert.equal(given(fake, "ask").length, 2));
  await page.clock.fastForward(61_000);
  await page.getByText("That took too long.").waitFor();
  // It comes after all.
  await fake.tell({ kind: "answer", text: "It is four, sir." });
  await page.getByText("You wrote: What is the time?").waitFor();
  await page.getByText("It is four, sir.").waitFor();
  assert.deepEqual([await field.inputValue(), await page.getByText("That took too long.").count()], ["", 0]);
  assert.deepEqual(fake.complaints, []);
});

test("Talk: what is wrong stands there once, and a shortcut that another app has is one of these things", async () => {
  const text = "I can't hear you. This PC has no microphone, or it is not connected.";
  const trouble: AppState["trouble"] = { kind: "microphone", text, help: "microphone" };
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  await page.getByRole("textbox", { name: "Message" }).fill("Who wrote Hamlet?");
  await page.keyboard.press("Enter");
  await fake.tell({ kind: "answer", text: "Shakespeare, sir." });
  await page.getByText("Shakespeare, sir.").waitFor();
  // The program sends both, because the bar and the bubble need the words.
  await shows(fake, at("talk", { trouble }));
  await fake.tell({ kind: "answer", text, help: "microphone" });
  await page.getByRole("alert").getByText(text).waitFor();
  await page.waitForTimeout(50);
  assert.deepEqual([await page.getByText(text).count(), await page.getByRole("button", { name: "Choose a microphone" }).count()], [1, 1]);
  assert.equal(await page.getByText("Shakespeare, sir.").count(), 1, "and what one was reading stays");
  // It can also be what has become of something typed.
  const ended = "Your plan has ended. Choose a plan to carry on.";
  await page.getByRole("textbox", { name: "Message" }).fill("And Faust?");
  await page.keyboard.press("Enter");
  await shows(fake, at("talk", { trouble: { kind: "plan_ended", text: ended, help: null } }));
  await fake.tell({ kind: "answer", text: ended });
  await page.getByRole("heading", { level: 1, name: /^Good / }).waitFor();
  assert.deepEqual([await page.getByText(ended).count(), await page.getByText("You wrote: And Faust?").count()], [1, 1]);

  const taken = "Ctrl + Alt + Shift + M is used by another app. Choose a different shortcut.";
  await shows(fake, at("talk", { hint: HINT, shortcuts: { ...STATE.shortcuts, mute: { ...STATE.shortcuts.mute, problem: taken } } }));
  await page.getByRole("alert").getByText(taken).waitFor();
  await page.getByRole("button", { name: "Change the shortcut" }).click();
  await soon(() => assert.deepEqual(given(fake, "help"), [{ what: "shortcuts" }]));
  assert.deepEqual(fake.complaints, []);
});

test("a screen reader hears what goes on and what was typed or remarked, and not again what is spoken", async () => {
  const talks = { ...QUIET, mode: "speaking" as const, live: true, microphone: true, hears: "Tell me about Pune", says: "Pune lies in Maharashtra." };
  const [main, bar] = await Promise.all([open("main", at("talk"), MAIN, LISTS), open("quick-bar", signedIn, BAR)]);
  const announced = ({ page }: Fake, within = "body"): Promise<string[]> => page.locator(`${within} :is([role=status], [role=alert], [aria-live])`).allTextContents();
  await shows(main, at("talk", { talking: talks }));
  await main.page.locator(".said-here").getByText("Pune lies in Maharashtra.").waitFor();
  assert.deepEqual(await announced(main, ".said-here"), [""]);
  await shows(main, at("talk"));
  await main.page.getByRole("textbox", { name: "Message" }).fill("And Nashik?");
  await main.page.keyboard.press("Enter");
  await main.tell({ kind: "answer", text: "So does Nashik." });
  await soon(async () => assert.deepEqual(await announced(main, ".said-here"), ["So does Nashik."]));

  // The bar says what the orb shows, and the place for it is there before.
  const state = bar.page.locator(".bar > [aria-live]");
  assert.equal(await state.textContent(), "");
  await bar.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await state.textContent(), "");
  for (const [mode, word] of [["listening", "Listening"], ["working", "Working"], ["speaking", "Speaking"]] as const) {
    await bar.tell({ kind: "state", state: { ...signedIn, talking: { ...talks, mode, hears: "", says: mode === "speaking" ? talks.says : "" } } });
    assert.equal(await state.textContent(), word);
  }
  await bar.page.locator(".answer").getByText("Pune lies in Maharashtra.").waitFor();
  assert.deepEqual(await announced(bar), ["Speaking"]);
  await bar.tell({ kind: "answer", text: "Backup voice in use." });
  await bar.page.getByRole("status").getByText("Backup voice in use.").waitFor();
  await bar.tell({ kind: "closed" });
  await soon(async () => assert.deepEqual(await announced(bar), [""]));
  assert.deepEqual([...main.complaints, ...bar.complaints], []);
});

test("without a connection, the large orb is dim like the small one", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const dim = (): Promise<string> => fake.page.locator(".large-orb .orb").evaluate((orb: Element) => getComputedStyle(orb).opacity);
  assert.equal(await dim(), "1");
  for (const task of [null, taskAt(2)]) {
    await shows(fake, at("talk", { online: false, task }));
    assert.equal(await dim(), "0.45");
  }
});

test("beside the orb: the next reminders of today, how the PC is doing, and what to say", async () => {
  // Late in the evening, there is no later time today.
  const today = (minutes: number): Date => new Date(Math.min(later(minutes).getTime(), new Date().setHours(23, 59, 59, 0)));
  const coming = [reminder("a", "Call the bank", today(1)), ...[2, 3, 4, 5].map((i) => reminder(`b${i}`, `Number ${i}`, today(i))), reminder("t", "Tomorrow", later(1_441))];
  const lists = { ...LISTS, reminders: { coming: [reminder("o", "Has just come", later(-1)), ...coming], past: [] } };
  const fake = await open("main", at("talk"), MAIN, lists);
  const { page } = fake;
  const now = page.getByRole("region", { name: "Today" });
  await now.getByText("Call the bank").waitFor();
  assert.deepEqual(await now.getByRole("listitem").locator("span").allTextContents(), ["Call the bank", "Number 2", "Number 3", "Number 4"]);
  await now.getByRole("button", { name: "1 more today" }).click();
  await soon(() => assert.deepEqual(given(fake, "go_to"), [{ page: "reminders" }]));
  // Somebody has changed the list by voice.
  fake.answers("reminders", { coming: [], past: [] });
  await fake.tell({ kind: "personal", what: "reminders" });
  await now.getByText("Nothing planned. Say “remind me…”").waitFor();
  const pc = page.getByRole("region", { name: "Your PC" });
  await pc.getByText("91%, nearly full").waitFor();
  assert.deepEqual(await pc.getByRole("meter").evaluateAll((all: Element[]) => all.map((one) => `${one.getAttribute("aria-label")} ${one.getAttribute("aria-valuetext")}`)), ["Battery 82%", "Memory 61%", "C: drive 91%, nearly full"]);
  assert.equal(await pc.locator(".warns").count(), 1);
  await page.getByText("9 of 10 voice minutes left today").waitFor();
  // A long phrase takes the lines that it needs.
  assert.ok((await page.getByRole("button", { name: /Research the best laptops/ }).boundingBox())!.height > 50);
  await page.getByRole("button", { name: "“What is on my screen?”" }).click();
  await soon(() => assert.deepEqual(given(fake, "ask"), [{ text: "What is on my screen?" }]));
  assert.deepEqual(fake.complaints, []);

  // It looks every five seconds, and not while nobody sees it.
  const other = await open("main", at("memory"), MAIN, { ...lists, meters: { battery: null, memory: 40, disk: { name: "C:", percent: 50 } } });
  const hide = (hidden: boolean): Promise<void> => other.page.evaluate((is: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => is }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
  await other.page.clock.install();
  await shows(other, at("talk"));
  await other.page.getByRole("meter", { name: "Memory" }).waitFor();
  assert.equal(await other.page.getByRole("meter", { name: "Battery" }).count(), 0);
  const looks = async (ms: number): Promise<number> => { const many = given(other, "meters").length; await other.page.clock.runFor(ms); await other.page.waitForTimeout(50); return given(other, "meters").length - many; };
  assert.equal(await looks(20_000), 4);
  await hide(true);
  assert.equal(await looks(20_000), 0);
  await shows(other, at("memory"));
  await hide(false);
  assert.equal(await looks(20_000), 0, "on another page nobody sees it either");
});

test("the rail opens every page, each of them has one heading of the first rank, and the light behind it glides", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  const rail = page.getByRole("navigation", { name: "Pages" });
  assert.deepEqual(await rail.getByRole("button").allTextContents(), ["Talk", "Activity", "Memory", "Routines", "Reminders", "Research", "Settings"]);
  const place = (selector: string): Promise<number[]> => page.locator(selector).evaluate((one: Element) => { const box = one.getBoundingClientRect(); return [box.x, box.y, box.width, box.height].map(Math.round); });
  for (const [name, title] of [["activity", "Activity"], ["memory", "Memory"], ["routines", "Routines"], ["reminders", "Reminders"], ["research", "Research"], ["settings", "Settings"]] as const) {
    await rail.getByRole("button", { name: title }).click();
    await soon(() => assert.deepEqual(given(fake, "go_to").at(-1), { page: name }));
    await shows(fake, at(name));
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
    assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
    await settled(fake);
    assert.deepEqual(await place(".rail > .glider"), await place(".rail [aria-current=page]"), title);
    // Nothing touches what stands above it.
    if (name !== "settings") {
      const boxes = await page.locator(".page > :not(.unseen)").evaluateAll((all: Element[]) => all.map((one) => { const { top, bottom } = one.getBoundingClientRect(); return [top, bottom] as const; })) as [number, number][];
      for (const [i, [top]] of boxes.entries()) if (i > 0) assert.ok(top - boxes[i - 1]![1] >= 17, `${title}: ${JSON.stringify(boxes)}`);
    }
    await picture(fake, `82-page-${name}`);
  }
  assert.deepEqual(fake.complaints, []);
});

test("every empty page says what it is for, and its example can be tried with a click", async () => {
  const fake = await open("main", at("memory"), MAIN);
  const { page } = fake;
  for (const [name, phrase] of [
    ["memory", "Remember that my car is due for service in March"], ["routines", "Create a routine called Start my work day"], ["reminders", "Remind me in 20 minutes to stretch"],
    ["research", "Research the best laptops under 80,000 rupees and write a report"], ["activity", "Open the calculator"],
  ] as const) {
    await shows(fake, at(name));
    fake.calls.length = 0;
    await picture(fake, `83-empty-${name}`);
    await page.getByRole("button", { name: `“${phrase}”` }).click();
    await soon(() => assert.deepEqual([given(fake, "go_to"), given(fake, "ask")], [[{ page: "talk" }], [{ text: phrase }]]));
    await fake.tell({ kind: "answer", text: "Done." });
  }
  assert.deepEqual(fake.complaints, []);
});

test("without a connection, every list shows what was there and can't be changed, and it asks again when the connection is back", async () => {
  const fake = await open("main", at("memory"), MAIN, LISTS);
  const { page } = fake;
  for (const [name, command, text, buttons] of [
    ["memory", "memories", "You like your coffee without sugar.", /^(Change|Forget)/], ["routines", "routines", "Good night", /^(Change|Delete|New routine)/], ["reminders", "reminders", "Call the bank", /^(Change|Delete|Remind me later|Reminder$|Timer$)/],
  ] as const) {
    await shows(fake, at(name));
    const old = page.locator(".page").getByText(text).first();
    await old.waitFor();
    fake.answers(command, new Error(OFFLINE));
    await shows(fake, at(name, { online: false }));
    await page.getByText("so this is what was here the last time").waitFor();
    assert.ok(await old.isVisible());
    const all = page.locator(".page").getByRole("button", { name: buttons });
    assert.ok(await all.count() > 2 && (await all.evaluateAll((every: HTMLButtonElement[]) => every.every((one) => one.disabled))), name);
    await picture(fake, `84-offline-${name}`);
    // The server does not answer yet. That is said above the list, with a button, and the list stays.
    await shows(fake, at(name));
    await page.getByRole("alert").getByText(OFFLINE).waitFor();
    assert.ok(await old.isVisible());
    fake.answers(command, (LISTS as Record<string, unknown>)[command]);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("alert").waitFor({ state: "detached" });
    assert.equal(await page.getByText("the last time").count(), 0);
  }
  // Whoever has never seen the list hears that as well.
  const first = await open("main", at("memory", { online: false }), MAIN, { memories: new Error(OFFLINE) });
  await first.page.getByText("What I remember will be here when the connection returns.").waitFor();
  assert.deepEqual(given(first, "memories"), [], "and nobody asks for it in vain");
  // What lies on this PC needs no connection.
  const reports = await open("main", at("research", { online: false }), MAIN, LISTS);
  await reports.page.getByRole("button", { name: /^Open Best laptops/ }).click();
  await soon(() => assert.deepEqual(given(reports, "open_found"), [{ reference: "d1" }]));
  await reports.page.getByRole("button", { name: /^Show in folder: Best/ }).click();
  await soon(() => assert.deepEqual(given(reports, "show_in_folder"), [{ reference: "d1" }]));
  reports.answers("show_in_folder", new Error("This file is not there any more."));
  await reports.page.waitForTimeout(600);
  await reports.page.getByRole("button", { name: /^Show in folder: Best/ }).click();
  await reports.page.getByRole("listitem").getByText("not there any more").waitFor();
});

test("Memory: a fact is added, changed where it stands and forgotten, and what did not work stays", async () => {
  const facts = [...FACTS];
  const now = new Date().toISOString();
  const adds = (id: string) => ({ text }: { text: string }): Fact => { const fact = { id, text, created_at: now }; facts.unshift(fact); return fact; };
  const where = (id: string): number => facts.findIndex((one) => one.id === id);
  const fake = await open("main", at("memory"), MAIN, {
    memories: () => facts, add_memory: adds("n1"),
    change_memory: ({ id, text }: { id: string; text: string }) => { const fact = { ...facts[where(id)]!, text }; facts.splice(where(id), 1, fact); return fact; },
    delete_memory: ({ id }: { id: string }) => { facts.splice(where(id), 1); return null; },
  });
  const { page } = fake;
  const list = page.getByRole("list", { name: "What I remember" });
  await list.getByText("without sugar").waitFor();
  const field = page.getByRole("textbox", { name: "Something that I should remember" });
  await field.fill("  My shoes have size 42. ");
  await page.keyboard.press("Enter");
  await list.getByText("My shoes have size 42.").waitFor();
  assert.deepEqual([await field.inputValue(), (await list.locator(".what > p:first-child").allTextContents())[0]], ["", "My shoes have size 42."]);
  fake.answers("add_memory", new Error("I never keep passwords. Nothing was saved."));
  await field.fill("My password is 1234");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("I never keep passwords.").waitFor();
  assert.equal(await field.inputValue(), "My password is 1234");

  // While one changes a fact, the list becomes another one. What is typed stays, and so does the keyboard.
  await list.getByRole("button", { name: /^Change: You like your coffee/ }).click();
  const change = page.getByRole("textbox", { name: "Change what I remember" });
  await change.press("End");
  await page.keyboard.type(" And black");
  facts.unshift({ id: "v1", text: "Said by voice.", created_at: now });
  await fake.tell({ kind: "personal", what: "memories" });
  await list.getByText("Said by voice.").waitFor();
  await page.keyboard.type(".");
  assert.equal(await change.inputValue(), "You like your coffee without sugar. And black.");
  await picture(fake, "85-memory-changes");
  await page.keyboard.press("Enter");
  await list.getByText("without sugar. And black.").waitFor();
  assert.deepEqual(given(fake, "change_memory"), [{ id: "f1", text: "You like your coffee without sugar. And black." }]);
  assert.equal(await focused(fake), "Change: You like your coffee without sugar. And black.", "the keyboard goes back to where it was");
  // Escape leaves everything as it was, and so does saving the same text.
  await page.keyboard.press("Enter");
  await change.fill("Nonsense");
  await page.keyboard.press("Escape");
  await list.getByRole("button", { name: /^Change: My car/ }).click();
  await page.keyboard.press("Enter");
  await change.waitFor({ state: "detached" });
  assert.equal(given(fake, "change_memory").length, 1);

  // It is deleted by voice while somebody still writes. Nothing is lost, and saving remembers it anew.
  await list.getByRole("button", { name: /^Change: “Hisaab”/ }).click();
  await change.fill("Hisaab is Tally Prime.");
  facts.splice(where("f2"), 1);
  await fake.tell({ kind: "personal", what: "memories" });
  await page.getByText("This was deleted meanwhile.").waitFor();
  assert.ok(await change.evaluate((element: Element) => element === document.activeElement));
  fake.answers("add_memory", adds("again"));
  await page.keyboard.press("Enter");
  await list.getByText("Hisaab is Tally Prime.").waitFor();

  // A double click forgets one thing, and not the next one as well.
  const before = facts.length;
  const first = (await list.getByRole("button", { name: /^Forget/ }).first().boundingBox())!;
  await page.mouse.dblclick(first.x + 20, first.y + 20);
  await page.waitForTimeout(400);
  assert.equal(facts.length, before - 1);
  fake.answers("delete_memory", new Error("The server doesn't answer."));
  await list.getByRole("button", { name: /^Forget/ }).first().click();
  await list.getByRole("listitem").first().getByText("The server doesn't answer.").waitFor();

  // All of it only after a second question.
  const all = page.getByRole("button", { name: "Forget everything" }).first();
  await all.click();
  const dialog = page.getByRole("dialog", { name: "Forget everything?" });
  await dialog.waitFor();
  assert.equal(await focused(fake), "Cancel");
  await picture(fake, "86-sure");
  for (let i = 0; i < 4; i += 1) { await page.keyboard.press("Tab"); assert.ok(await page.evaluate(() => document.activeElement === document.body || document.querySelector("dialog")!.contains(document.activeElement)), "the keyboard stays in the dialog"); }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await focused(fake), "Forget everything", "and goes back to where it came from");
  fake.answers("forget_everything", new Error("The server doesn't answer."));
  await all.click();
  await dialog.getByRole("button", { name: "Forget everything" }).click();
  await dialog.getByRole("alert").getByText("The server doesn't answer.").waitFor();
  fake.answers("forget_everything", () => { facts.length = 0; return null; });
  await page.waitForTimeout(600);
  await dialog.getByRole("button", { name: "Forget everything" }).click();
  await page.getByRole("heading", { name: "Nothing yet" }).waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("Reminders: added, changed, put off and deleted, and a time that has passed is refused", async () => {
  const known = [LISTS.reminders.coming[0]!, LISTS.reminders.coming[1]!, LISTS.reminders.coming[2]!, LISTS.reminders.past[0]!];
  let number = 0;
  const fake = await open("main", at("reminders"), MAIN, {
    ...LISTS,
    add_reminder: ({ reminder: one }: { reminder: { text?: string; when?: string; seconds?: number; repeat?: Reminder["repeat"] } }) => reminder(`n${(number += 1)}`, one.text ?? "", one.when ? new Date(one.when) : later(one.seconds! / 60), { ...(one.seconds ? { kind: "timer", seconds: one.seconds } : {}), ...(one.repeat ? { repeat: one.repeat } : {}) }),
    change_reminder: ({ id, change }: { id: string; change: { text?: string; snooze_minutes?: number } }) => { const old = known.find((one) => one.id === id)!; return { ...old, ...(change.text ? { text: change.text } : {}), state: "waiting", due_at: change.snooze_minutes ? later(change.snooze_minutes).toISOString() : old.due_at }; },
  });
  const { page } = fake;
  await page.getByText("Call the bank").waitFor();
  await page.getByRole("heading", { level: 2, name: "Tomorrow" }).waitFor();
  const left = (): Promise<string> => page.locator("time").first().textContent();
  const now = await left();
  assert.match(now, /^\d\d:\d\d$/);
  await page.waitForTimeout(1_200);
  assert.notEqual(await left(), now, "a timer counts down");
  await page.getByRole("button", { name: "Reminder", exact: true }).click();
  const text = page.getByLabel("What shall I remind you of?");
  assert.ok(await text.evaluate((element: Element) => element === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Write what it is about.").waitFor();
  // The older ones stand under a name that says so.
  await page.getByRole("heading", { level: 2, name: "Past", exact: true }).waitFor();
  await text.fill("Buy milk");
  const [day, time] = clockAt(later(-60)).split("T") as [string, string];
  await page.getByLabel("Day", { exact: true }).fill(day);
  await page.getByLabel("Time", { exact: true }).fill(time);
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("alert").getByText("That time has already passed.").waitFor();
  assert.deepEqual(given(fake, "add_reminder"), []);
  await picture(fake, "87-reminder-new");
  const other = clockAt(later(2 * 1_440)).slice(0, 10);
  await page.getByLabel("Day", { exact: true }).fill(other);
  await page.getByRole("combobox", { name: "How often" }).selectOption("weekdays");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByText("Buy milk").waitFor();
  assert.deepEqual(given(fake, "add_reminder"), [{ reminder: { text: "Buy milk", when: `${other}T${time}`, repeat: "weekdays" } }]);

  // Only what was changed is sent, and a list that comes meanwhile takes nothing away.
  await page.getByRole("button", { name: "Change: Call the bank" }).click();
  await text.fill("Call the bank about the card");
  await fake.tell({ kind: "personal", what: "reminders" });
  await page.waitForTimeout(50);
  assert.equal(await text.inputValue(), "Call the bank about the card");
  await page.keyboard.press("Enter");
  await text.waitFor({ state: "detached" });
  assert.deepEqual(given(fake, "change_reminder").at(-1), { id: "m1", change: { text: "Call the bank about the card" } });
  await page.getByRole("button", { name: "Change: Water the plants" }).click();
  await page.getByRole("combobox", { name: "How often" }).selectOption("never");
  await page.getByRole("button", { name: "Save" }).click();
  await soon(() => assert.deepEqual(given(fake, "change_reminder").at(-1), { id: "m2", change: { repeat: "never" } }));

  await page.getByRole("button", { name: "Remind me later: Dentist" }).click();
  await page.getByRole("button", { name: "1 hour", exact: true }).click();
  await soon(() => assert.deepEqual(given(fake, "change_reminder").at(-1), { id: "p1", change: { snooze_minutes: 60 } }));
  await page.getByRole("button", { name: "Change: Dentist" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Past", exact: true }).count(), 0, "it waits again");

  await page.getByRole("button", { name: "Timer", exact: true }).click();
  await page.getByLabel("Minutes", { exact: true }).fill("nine");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Write how many minutes.").waitFor();
  await page.getByLabel("Minutes", { exact: true }).fill("2.5");
  await page.getByLabel("What it is for").fill("Eggs");
  await page.keyboard.press("Enter");
  await page.getByText("Eggs").waitFor();
  assert.deepEqual(given(fake, "add_reminder").at(-1), { reminder: { seconds: 150, text: "Eggs" } });
  await page.getByRole("button", { name: "Delete: Eggs" }).dblclick();
  await page.getByText("Eggs").waitFor({ state: "detached" });
  assert.equal(given(fake, "delete_reminder").length, 1);
  assert.deepEqual(fake.complaints, []);
});

test("whoever turns to another reminder or fact finds what they had begun to write", async () => {
  const fake = await open("main", at("reminders"), MAIN, LISTS);
  const { page } = fake;
  const press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();
  const text = page.getByLabel("What shall I remind you of?");
  await press("Reminder");
  await text.fill("Ask Meera about the invoices");
  await press("Change: Call the bank");
  assert.equal(await text.inputValue(), "Call the bank");
  await text.fill("Call the bank at noon");
  await press("Change: Water the plants");
  assert.equal(await text.inputValue(), "Water the plants");
  await press("Cancel");
  await press("Change: Call the bank");
  assert.equal(await text.inputValue(), "Call the bank at noon");
  // Whoever cancels does not want it any more.
  await press("Cancel");
  await press("Change: Call the bank");
  assert.equal(await text.inputValue(), "Call the bank");
  await press("Reminder");
  assert.equal(await text.inputValue(), "Ask Meera about the invoices");
  // A timer is quickly set in between, and afterwards one goes on.
  await press("Timer");
  assert.equal(await text.count(), 0);
  await page.getByLabel("What it is for").fill("Eggs");
  await press("Reminder");
  await press("Timer");
  assert.equal(await page.getByLabel("What it is for").inputValue(), "Eggs");
  await press("Cancel");
  assert.equal(await text.inputValue(), "Ask Meera about the invoices");
  assert.ok(await text.evaluate((element: Element) => element === document.activeElement));
  // Another page does not change that.
  await press("Change: Water the plants");
  await shows(fake, at("activity"));
  await shows(fake, at("reminders"));
  await press("Reminder");
  assert.equal(await text.inputValue(), "Ask Meera about the invoices");

  await shows(fake, at("memory"));
  const change = page.getByRole("textbox", { name: "Change what I remember" });
  await press("Change: You like your coffee without sugar.");
  await change.fill("You like your coffee black.");
  await press("Change: My car is due for service in March.");
  assert.equal(await change.inputValue(), "My car is due for service in March.");
  await press("Change: You like your coffee without sugar.");
  assert.equal(await change.inputValue(), "You like your coffee black.");
  await press("Cancel");
  await press("Change: You like your coffee without sugar.");
  assert.equal(await change.inputValue(), "You like your coffee without sugar.");
  assert.deepEqual(given(fake, "change_memory"), []);
  assert.deepEqual(fake.complaints, []);
});

test("after something was deleted or put off, the keyboard goes on beside it, and a word says that it has worked", async () => {
  const fake = await open("main", at("memory"), MAIN, { ...LISTS, change_reminder: ({ id, change }: { id: string; change: { snooze_minutes: number } }) => ({ ...[...LISTS.reminders.coming, ...LISTS.reminders.past].find((one) => one.id === id)!, state: "waiting", due_at: later(change.snooze_minutes).toISOString() }) });
  const { page } = fake;
  const press = async (name: string | RegExp): Promise<void> => { await page.getByRole("button", { name, exact: true }).focus(); await page.keyboard.press("Enter"); };
  const now = (name: string): Promise<void> => soon(async () => assert.equal(await focused(fake), name));
  const says = (words: string | RegExp): Promise<void> => page.getByRole("status").getByText(words, { exact: true }).waitFor({ state: "attached" });
  const [car, coffee, hisaab] = FACTS.map(({ text }) => `Forget: ${text}`) as [string, string, string];
  await page.getByText("without sugar").waitFor();
  assert.ok(!(await page.getByRole("status").allTextContents()).includes("Forgotten"));
  await press(coffee);
  await now(hisaab);
  await says("Forgotten");
  await press(hisaab);
  await now(car);
  // Of a mistake, one goes nowhere.
  fake.answers("delete_memory", new Error("The server doesn't answer."));
  await press(car);
  await page.getByRole("alert").getByText("The server doesn't answer.").waitFor();
  fake.answers("delete_memory", null);
  await press(car);
  await now("Memory");
  // Whoever is somewhere else by then stays there.
  await shows(fake, at("activity"));
  await shows(fake, at("memory"));
  await page.getByText("without sugar").waitFor();
  let finish: (value: null) => void = () => undefined;
  fake.answers("delete_memory", () => new Promise((resolve) => { finish = resolve; }));
  await press(car);
  await page.getByRole("textbox", { name: "Something that I should remember" }).focus();
  await soon(() => assert.equal(given(fake, "delete_memory").length, 5));
  finish(null);
  await page.getByText("My car is due").waitFor({ state: "detached" });
  await now("Something that I should remember");
  await press("Forget everything");
  await page.getByRole("dialog").getByRole("button", { name: "Forget everything" }).press("Enter");
  await now("Memory");
  await says("Forgotten");

  await shows(fake, at("reminders"));
  await press("Remind me later: Water the plants");
  await press("1 day");
  await now("Remind me later: Water the plants");
  await says(/^Put off until tomorrow at /);
  await press("Remind me later: Dentist");
  await press("10 minutes");
  await now("Remind me later: Dentist");
  await says(/^Put off until (today|tomorrow) at /);
  await press("Delete: Call the bank");
  await now("Delete: Water the plants");
  await says("Deleted");

  await shows(fake, at("routines"));
  await press("Delete: Good night");
  await page.getByRole("dialog").getByRole("button", { name: "Delete it" }).press("Enter");
  await now("Delete: Start my work day");
  await says("Deleted");
  await press("Delete: Start my work day");
  await page.getByRole("dialog").getByRole("button", { name: "Delete it" }).press("Enter");
  await now("Routines");
  await shows(fake, at("activity"));
  await press("Clear activity");
  await page.getByRole("dialog").getByRole("button", { name: "Clear activity" }).press("Enter");
  await now("Activity");
  await says("Deleted");

  await shows(fake, settings("privacy"));
  await press("Delete now");
  await page.getByRole("dialog").getByRole("button", { name: "Delete them" }).press("Enter");
  await now("Privacy");
  // A rule goes when the program says so.
  const always = [{ kind: "move" as const, covers: "Moving and renaming files" }];
  await shows(fake, settings("permissions", { rules: { ...signedIn.rules, always } }));
  await page.getByRole("switch", { name: "Moving and renaming files" }).press("Space");
  await called(fake, "ask_again");
  await shows(fake, settings("permissions", { rules: { ...signedIn.rules, always: [] } }));
  await now("Permissions");
  assert.deepEqual(fake.complaints, []);
});

test("whoever clicks twice by habit still gets the question, and switches nothing that has moved under the mouse", async () => {
  const fake = await open("main", at("activity"), MAIN, LISTS);
  const { page } = fake;
  const twice = async (name: string): Promise<void> => {
    await settled(fake);
    const { x, y, width, height } = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    const [left, top] = [x + width / 2, y + height / 2];
    await page.mouse.click(left, top);
    await page.getByRole("dialog").waitFor();
    await page.mouse.move(left, top);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(50);
    assert.equal(await page.getByRole("dialog").count(), 1, name);
    // A single press beside it closes it as before.
    await page.mouse.click(left, top);
    await page.getByRole("dialog").waitFor({ state: "detached" });
  };
  await page.getByText("Moved it.").waitFor();
  await twice("Clear activity");
  await shows(fake, at("memory"));
  await twice("Forget everything");
  await shows(fake, at("routines"));
  await twice("Delete: Good night");

  const always = [{ kind: "move" as const, covers: "Moving and renaming files" }];
  fake.answers("ask_again", () => shows(fake, settings("permissions", { rules: { ...signedIn.rules, always: [] } })));
  await shows(fake, settings("permissions", { rules: { ...signedIn.rules, always } }));
  await settled(fake);
  const { x, y, width, height } = (await page.getByRole("switch", { name: "Moving and renaming files" }).boundingBox())!;
  const [left, top] = [x + width / 2, y + height / 2];
  await page.mouse.click(left, top);
  await page.getByRole("switch", { name: "Moving and renaming files" }).waitFor({ state: "detached" });
  const sound = page.getByRole("switch", { name: "Sound when I need your approval" });
  const under = (await sound.boundingBox())!;
  assert.ok(top >= under.y && top <= under.y + under.height, "the next one is under the mouse now");
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(50);
  assert.deepEqual([await sound.isChecked(), given(fake, "set_preference")], [true, []]);
  await page.mouse.click(left, top);
  await soon(() => assert.deepEqual(given(fake, "set_preference"), [{ change: { approval_sounds: false } }]));
  assert.deepEqual(fake.complaints, []);
});

test("the ring around what has the focus is whole, in the settings and under an answer", async () => {
  const fake = await open("main", settings("assistant"), MAIN, LISTS);
  const { page } = fake;
  /** How much of the ring the box around it cuts off, on each side. */
  const cut = (box: string): Promise<number> => page.evaluate((name: string) => {
    const [around, one] = [document.querySelector(name)!, document.activeElement!];
    const { left, top, right, bottom } = one.getBoundingClientRect();
    const [outer, { outlineWidth, outlineOffset, outlineStyle }] = [around.getBoundingClientRect(), getComputedStyle(one)];
    if (outlineStyle === "none" || !around.contains(one)) return Infinity;
    const out = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    const [inLeft, inTop] = [outer.left + around.clientLeft, outer.top + around.clientTop];
    return Math.max(inLeft - (left - out), inTop - (top - out), right + out - (inLeft + around.clientWidth), bottom + out - (inTop + around.clientHeight));
  }, box);
  for (const width of [1120, 760]) {
    await page.setViewportSize({ width, height: 720 });
    for (const group of GROUPS) {
      await shows(fake, settings(group));
      await page.locator(".groups [aria-current]").focus();
      await page.keyboard.press("Shift");
      assert.ok(await cut(".groups") <= 0, `${group} at ${width}: ${await cut(".groups")}`);
    }
  }
  await page.setViewportSize(MAIN);
  const found = [{ reference: "f1", name: "Invoice 0412.pdf", folder: "Downloads", is_folder: false }];
  await shows(fake, at("talk", { talking: { ...QUIET, says: "It is warm, sir." }, found, sources: [{ title: "Weather", url: "https://www.example.com/" }], suggestions: [{ label: "Search the web for more", say: "x" }] }));
  const buttons = page.locator(".said-here button");
  await buttons.nth(2).waitFor();
  for (let i = 0; i < await buttons.count(); i += 1) {
    await buttons.nth(i).focus();
    await page.keyboard.press("Shift");
    assert.ok(await cut(".said-here") <= 0, `${await focused(fake)}: ${await cut(".said-here")}`);
  }
  // On the filled button, the ring has another colour than the button.
  const main = page.locator(".said-here .button.main");
  await main.focus();
  assert.notEqual(...(await main.evaluate((button: Element) => { const { outlineColor, backgroundColor } = getComputedStyle(button); return [outlineColor, backgroundColor] as [string, string]; }) as [string, string]));
});

test("Routines: one is made step by step, and what can't run at a set time is refused", async () => {
  const fake = await open("main", at("routines"), MAIN, { ...LISTS, add_routine: ({ routine }: { routine: object }) => ({ id: "new", ...routine }) });
  const { page } = fake;
  const list = page.getByRole("list", { name: "Routines" });
  await list.getByText("Every weekday at 9:00 AM. The next time is tomorrow").waitFor();
  assert.deepEqual(await list.locator('[data-row="r1"] ol li').allTextContents(), ["Open Outlook", "Write the note “Diary”", "Volume at 30%"]);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByRole("heading", { level: 1, name: "New routine" }).waitFor();
  const save = page.getByRole("button", { name: "Save" });
  await save.click();
  await page.getByRole("alert").getByText("Give it a name.").waitFor();
  await page.getByRole("textbox", { name: "Name" }).fill("Film night");
  await page.getByLabel("What else you say to start it").fill("Time for a film");
  await page.keyboard.press("Enter");
  await page.getByText("“Time for a film”").waitFor();
  // One that stands in the field counts too, although nobody has pressed Add.
  await page.keyboard.type("Film time");
  await save.click();
  await page.getByRole("alert").getByText("Add at least one step.").waitFor();
  const add = page.getByRole("combobox", { name: "Add a step" });
  await add.selectOption("open_app");
  assert.equal(await focused(fake), "App", "one can type at once");
  await save.click();
  await page.getByRole("alert").getByText("Open an app: something is missing here.").waitFor();
  await page.getByRole("textbox", { name: "App" }).fill("VLC");
  await add.selectOption("volume");
  await page.getByRole("textbox", { name: "Percent" }).fill("60");
  await add.selectOption("screenshot");
  await add.selectOption("power");
  await page.getByRole("combobox", { name: "What", exact: true }).selectOption("restart");
  // The steps in another order, with the keyboard.
  await page.getByRole("button", { name: "Earlier: Volume at 60%" }).focus();
  await page.keyboard.press("Enter");
  assert.match(await focused(fake), /^(Later: Volume at 60%|Percent)$/, "the keyboard stays on the step that was moved");
  await page.getByRole("combobox", { name: "When" }).selectOption("days");
  await page.getByText("Thu", { exact: true }).click();
  await page.getByLabel("Time", { exact: true }).fill("20:15");
  await save.click();
  await page.getByRole("alert").getByText("At a set time, nobody may be at the PC.").waitFor();
  assert.equal(await page.getByText("it can't run at a set time").count(), 2);
  await picture(fake, "88-routine-refused");
  assert.deepEqual(given(fake, "add_routine"), []);
  for (const name of ["Take away: Take a screenshot", "Take away: Restart the PC"]) { await page.getByRole("button", { name }).click(); await page.waitForTimeout(600); }
  // The server can refuse it too. Everything that was typed stays.
  const saves = ({ routine }: { routine: object }): object => ({ id: "new", ...routine });
  fake.answers("add_routine", new Error("This routine is too long. Make two of it."));
  await save.click();
  await page.getByRole("alert").getByText("This routine is too long.").waitFor();
  assert.deepEqual([await page.getByRole("textbox", { name: "Name" }).inputValue(), await page.getByRole("textbox", { name: "App" }).inputValue(), await page.getByLabel("Time", { exact: true }).inputValue()], ["Film night", "VLC", "20:15"]);
  fake.calls.length = 0;
  fake.answers("add_routine", saves);
  await save.click();
  await page.getByRole("heading", { level: 1, name: "Routines" }).waitFor();
  assert.deepEqual(given(fake, "add_routine"), [{ routine: {
    name: "Film night", phrases: ["Time for a film", "Film time"], schedule: "mon,thu 20:15", steps: [{ action: "system.volume", parameters: { level: 60 } }, { action: "app.open", parameters: { name: "VLC" } }],
  } }]);
  assert.deepEqual(await list.getByRole("heading").allTextContents(), ["Film night", "Good night", "Start my work day"]);
  assert.deepEqual(fake.complaints, []);
});

test("Routines: a step made by voice stays as it is, a run says what came of it, and nobody loses what they have written", async () => {
  let finish: (value: unknown) => void = () => undefined;
  const fake = await open("main", at("routines"), MAIN, { ...LISTS, change_routine: ({ id, routine }: { id: string; routine: object }) => ({ id, ...routine }), run_routine: () => new Promise((resolve) => { finish = resolve; }) });
  const { page } = fake;
  const runs = page.getByRole("button", { name: "Run now: Good night" });
  await runs.dblclick();
  await soon(() => assert.deepEqual(given(fake, "run_routine"), [{ id: "r2" }]));
  await runs.getByText("Running").waitFor();
  await runs.evaluate((button: HTMLElement) => button.click());
  finish({ ok: false, summary: "Spotify is not open, so nothing was paused. The PC goes to sleep." });
  await page.getByRole("status").getByText("Spotify is not open").waitFor();
  assert.equal(given(fake, "run_routine").length, 1);
  await page.getByRole("button", { name: "Change: Start my work day" }).click();
  await page.getByText("You have set this up by voice.").waitFor();
  await page.getByRole("button", { name: "Later: Write the note “Diary”" }).click();
  // The list becomes another one while somebody writes.
  await fake.tell({ kind: "personal", what: "routines" });
  await page.getByRole("combobox", { name: "When" }).selectOption("never");
  await page.getByRole("button", { name: "Save" }).click();
  await soon(() => assert.deepEqual(given(fake, "change_routine"), [{ id: "r1", routine: { name: WORK.name, phrases: WORK.phrases, steps: [WORK.steps[0], WORK.steps[2], WORK.steps[1]] } }]));
  await page.getByRole("heading", { level: 1, name: "Routines" }).waitFor();
  assert.equal(await focused(fake), "Change: Start my work day");

  // Whoever has written something is asked before it is thrown away, and whoever has not simply goes back.
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Back to the list" }).click();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Half a routine");
  await page.getByRole("button", { name: "Cancel" }).click();
  const leave = page.getByRole("dialog", { name: "Leave it unsaved?" });
  await leave.getByRole("button", { name: "Cancel" }).click();
  await leave.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("textbox", { name: "Name" }).inputValue(), "Half a routine");
  await page.getByRole("button", { name: "Cancel" }).click();
  await leave.getByRole("button", { name: "Throw it away" }).click();
  // The next one is another one, and nobody is asked about it.
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByRole("heading", { level: 1, name: "New routine" }).waitFor();
  assert.deepEqual([await leave.count(), await page.getByRole("textbox", { name: "Name" }).inputValue()], [0, ""]);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Delete: Good night" }).click();
  await page.getByRole("dialog", { name: "Delete “Good night”?" }).getByRole("button", { name: "Delete it" }).click();
  await soon(() => assert.deepEqual(given(fake, "delete_routine"), [{ id: "r2" }]));
  await page.getByRole("heading", { name: "Good night" }).waitFor({ state: "detached" });
  assert.deepEqual(fake.complaints, []);
});

test("Activity can be seen day by day, and is cleared only after a second question", async () => {
  const items = [line(99, "Opened Notepad.", { at: later(0).toISOString() }), line(98, "Opened Excel.", { at: later(-1_440).toISOString() }), line(97, "Locked the PC.", { at: later(-5 * 1_440).toISOString() })];
  const fake = await open("main", at("activity"), MAIN, { activity: { items, more: true, old: false } });
  const { page } = fake;
  const list = page.getByRole("region", { name: "Activity" });
  const days = page.getByRole("radiogroup", { name: "Which day" });
  const shown = (): Promise<string[]> => list.locator("li p:first-child").allTextContents();
  await list.getByText("Opened Notepad.").waitFor();
  for (const [choose, lines] of [["Today", ["Opened Notepad."]], ["Yesterday", ["Opened Excel."]], ["All", ["Opened Notepad.", "Opened Excel.", "Locked the PC."]]] as const) {
    await days.getByText(choose).click();
    assert.deepEqual(await shown(), lines);
  }
  await page.getByRole("combobox", { name: "An earlier day" }).selectOption({ index: 1 });
  assert.deepEqual(await shown(), ["Locked the PC."]);
  await list.getByRole("button", { name: "Show older ones" }).waitFor();
  await picture(fake, "89-activity-day");
  // What comes now belongs to another day.
  await fake.tell({ kind: "activity", line: line(100, "Opened Word.") as never });
  assert.deepEqual(await shown(), ["Locked the PC."]);
  await days.getByText("Today").click();
  assert.deepEqual(await shown(), ["Opened Word.", "Opened Notepad."]);

  await page.getByRole("button", { name: "Clear activity" }).click();
  const dialog = page.getByRole("dialog", { name: "Clear the whole list?" });
  await dialog.getByText("the longer tasks that are over go with it").waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(given(fake, "clear_activity"), []);
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Clear activity" }).click();
  await dialog.getByRole("button", { name: "Clear activity" }).click();
  await page.getByText("Nothing yet.").waitFor();
  assert.equal(given(fake, "clear_activity").length, 1);
  assert.deepEqual(fake.complaints, []);
});

test("the settings open one group at a time, and the program decides which", async () => {
  const fake = await open("main", settings("plan"), MAIN);
  const { page } = fake;
  await page.locator(".group-of").getByText("Trial, 5 days left").waitFor();
  await page.getByText(/^Until \d+ \w+ \d{4}$/).waitFor();
  await page.getByText("9 of 10", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".limits dd").allTextContents(), ["10 minutes a day", "100 a day", "10 a day", "1 a day", "Not in this plan"]);
  const names = ["Assistant", "Voice and sound", "Shortcuts", "Greeting", "Appearance", "Nudges", "Game mode", "Permissions", "Folders", "Email", "Plan", "Privacy", "General"];
  const list = page.getByRole("navigation", { name: "Groups of settings" });
  assert.deepEqual(await list.getByRole("button").allTextContents(), names);
  for (const [i, group] of GROUPS.entries()) {
    await list.getByRole("button", { name: names[i]!, exact: true }).click();
    await soon(() => assert.deepEqual(given(fake, "go_to").at(-1), { page: "settings", group }));
    await shows(fake, settings(group, { hints_off: 2 }));
    await page.getByRole("heading", { level: 2, name: names[i]!, exact: true }).waitFor();
    assert.equal(await page.locator(".group-of").count(), 1);
    // What can't be there yet is not shown, because a switch that does nothing would be a lie.
    assert.doesNotMatch(await page.locator(".group-of").innerText(), /wake word|\bphone|crash|update|download my data|top-up/i, group);
    await picture(fake, `90-settings-${group}`);
  }
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await called(fake, "show_licences");
  await shows(fake, settings("nudges", { hints_off: 2 }));
  await page.getByRole("button", { name: "Show all kinds again" }).click();
  await called(fake, "all_hints");
  await shows(fake, settings("nudges"));
  assert.equal(await page.getByRole("button", { name: "Show all kinds again" }).count(), 0);
  await shows(fake, settings("plan", { plan: { ...STATE.plan!, id: "none", name: "None" }, minutes: null }));
  await page.getByText("Your plan has ended.").waitFor();
  await page.locator(".titlebar").getByText("No plan").waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("the settings: what one chooses or types begins at the same place on a whole page, whatever stands in the lists", async () => {
  const sound_devices = { microphones: [{ id: "a", name: "Microphone Array (Realtek(R) Audio)" }], speakers: [{ id: "b", name: "TV" }] };
  const fake = await open("main", settings("assistant"), MAIN, { ...LISTS, sound_devices });
  const { page } = fake;
  for (const width of [1120, 960]) {
    await page.setViewportSize({ width, height: 720 });
    for (const group of ["assistant", "voice", "greeting"] as const) {
      await shows(fake, settings(group));
      if (group === "voice") await page.getByRole("option", { name: "TV" }).waitFor({ state: "attached" });
      const places = await page.locator(".row > .choose, .row > .field.short").evaluateAll((all: Element[]) => all.map((one) => { const { left, right } = one.getBoundingClientRect(); return `${Math.round(left)} ${Math.round(right)} ${getComputedStyle(one).paddingLeft}`; })) as string[];
      assert.ok(places.length >= 2 && new Set(places).size === 1, `${group} at ${width}: ${places.join(", ")}`);
    }
  }
  // Every setting says what it really does.
  await shows(fake, settings("game", { preferences: { ...STATE.preferences, game: "off" } }));
  await page.getByText("While something fills the screen, I still say nothing by myself.").waitFor();
  await shows(fake, settings("plan"));
  await page.getByText("Harder tasks, with my strongest model").waitFor();
});

test("the settings: the name is a form of address too, and both change together", async () => {
  let state = settings("assistant", { preferences: { ...STATE.preferences, name: null } });
  const fake: Fake = await open("main", state, MAIN, {
    set_preference: async ({ change }: Record<string, unknown>) => { state = { ...state, preferences: { ...state.preferences, ...(change as object) } }; await shows(fake, state); return null; },
  });
  const { page } = fake;
  const changes = (): unknown[] => given(fake, "set_preference").map((one) => one["change"]);
  const how = page.getByLabel("How to address me");
  const name = page.getByLabel("My name");
  const chosen = (): Promise<string> => how.evaluate((list: HTMLSelectElement) => list.selectedOptions[0]!.text);
  // Nobody has said the name yet.
  await how.selectOption({ label: "My first name" });
  await page.getByText("Type your first name here").waitFor();
  assert.deepEqual(changes(), []);
  await name.fill("Asha");
  await page.keyboard.press("Enter");
  await soon(() => assert.deepEqual(changes(), [{ name: "Asha" }, { address: "Asha" }]));
  await page.waitForTimeout(100);
  assert.equal(await chosen(), "My first name, Asha");
  await name.fill("आशा");
  await page.keyboard.press("Tab");
  await soon(() => assert.deepEqual(changes().slice(2), [{ name: "आशा" }, { address: "आशा" }]));
  await how.selectOption("sir");
  await name.fill("Asha");
  await page.keyboard.press("Enter");
  await soon(() => assert.deepEqual(changes().slice(4), [{ address: "sir" }, { name: "Asha" }]));
  // A form of address that was said by voice stays in the list.
  await shows(fake, settings("assistant", { preferences: { ...STATE.preferences, address: "captain" } }));
  assert.equal(await chosen(), "captain");
});

test("Privacy: both lists are deleted only after a second question, and not without a connection", async () => {
  const fake = await open("main", settings("privacy", { online: false }), MAIN);
  const { page } = fake;
  const card = page.locator(".group-of .card");
  await page.getByText("are deleted after 30 days. The sound of your voice is never stored.").waitFor();
  assert.ok(await card.getByRole("button", { name: "Delete now" }).isDisabled());
  await shows(fake, settings("privacy"));
  for (const [button, title, yes, command] of [["Delete now", "Delete all conversations?", "Delete them", "delete_conversations"], ["Clear activity", "Clear the whole list?", "Clear activity", "clear_activity"]] as const) {
    const says = command === "clear_activity" ? "the longer tasks that are over go with it" : "one that is still open keeps what you have asked for until it is over";
    await card.getByRole("button", { name: button }).click();
    const dialog = page.getByRole("dialog", { name: title });
    await dialog.getByText(says).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await card.getByRole("button", { name: button }).click();
    // The second click of a double click is no answer to the question.
    await dialog.getByRole("button", { name: yes }).dispatchEvent("click", { detail: 2 });
    await page.waitForTimeout(50);
    assert.ok(!commands(fake).includes(command));
    await dialog.getByRole("button", { name: yes }).click();
    await called(fake, command);
    await dialog.waitFor({ state: "detached" });
  }
  assert.equal(await page.getByText("Deleted", { exact: true }).count(), 2);
});

const NEW: AppState = { ...signedIn, set_up: false, preferences: { ...STATE.preferences, address: "", name: null } };
test("the first run: who, how and by which shortcut, back and forward, and then it greets", async () => {
  let state = NEW;
  const fake: Fake = await open("main", state, MAIN, {
    set_preference: async ({ change }: Record<string, unknown>) => {
      const preferences = { ...state.preferences, ...(change as object) };
      state = { ...state, preferences, account: { ...state.account!, character: preferences.character } };
      await shows(fake, state);
      return null;
    },
  });
  const { page } = fake;
  const changes = (): unknown[] => given(fake, "set_preference").map((one) => one["change"]);
  await page.getByRole("heading", { level: 1, name: "Who would you like to work with?" }).waitFor();
  await page.getByText("Step 1 of 3. Next: how they should address you.").waitFor();
  assert.deepEqual([await page.getByRole("navigation").count(), await page.getByRole("button", { name: "Minimise" }).count(), await page.getByRole("button", { name: "Close to tray" }).count()], [0, 0, 1]);
  assert.equal(await page.locator(".who.chosen").getAttribute("aria-label"), "Sterling");
  const vesper = page.getByRole("region", { name: "Vesper" });
  await vesper.getByRole("button", { name: "Hear Vesper" }).dblclick();
  await soon(() => assert.deepEqual(given(fake, "hear_sample"), [{ who: "vesper" }]));
  await shows(fake, { ...state, sample: "vesper" });
  await fake.tell({ kind: "level", level: 0.8 });
  await vesper.getByRole("img", { name: "Speaking" }).waitFor();
  await page.getByRole("region", { name: "Sterling" }).getByRole("img", { name: "Ready" }).waitFor();
  await picture(fake, "91-first-run-who");
  await vesper.getByRole("button", { name: "Stop the sample" }).click();
  await soon(() => assert.deepEqual(given(fake, "hear_sample").at(-1), { who: null }));
  await vesper.getByRole("button", { name: "Choose Vesper" }).click();

  await page.getByRole("heading", { level: 1, name: "How should Vesper address you?" }).waitFor();
  assert.deepEqual(changes(), [{ character: "vesper" }]);
  assert.equal(await page.evaluate(() => document.documentElement.dataset["character"]), "vesper");
  await page.getByText(/^“Good \w+\.”$/).waitFor();
  await page.getByText("Ma'am", { exact: true }).click();
  await page.getByText(/^“Good \w+, ma'am\.”$/).waitFor();
  await page.getByText("My first name").click();
  const next = page.getByRole("button", { name: "Next" });
  assert.ok(await next.isDisabled(), "without a name, there is nothing to say");
  await page.keyboard.type("Priya");
  await page.getByText(/^“Good \w+, Priya\.”$/).waitFor();
  await picture(fake, "92-first-run-how");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("heading", { level: 1, name: "Who would you like to work with?" }).waitFor();
  assert.equal(await page.locator(".who.chosen").getAttribute("aria-label"), "Vesper");
  await vesper.getByRole("button", { name: "Choose Vesper" }).click();
  await page.getByText("My first name").click();
  await page.keyboard.type("Priya");
  await page.keyboard.press("Enter");

  await page.getByRole("heading", { level: 1, name: "How do you want to call Vesper?" }).waitFor();
  assert.deepEqual(changes().slice(2), [{ name: "Priya" }, { address: "Priya" }]);
  assert.equal(await page.getByText("Hey").count(), 0, "no wake word yet");
  const tries = page.getByRole("button", { name: "Try the microphone" });
  fake.answers("try_microphone", ({ on }: { on: boolean }) => (on ? new Error("Your microphone is muted. Switch it on first.") : null));
  await tries.click();
  await page.getByRole("alert").getByText("Your microphone is muted.").waitFor();
  fake.answers("try_microphone", null);
  fake.calls.length = 0;
  await page.waitForTimeout(600);
  await tries.click();
  await page.getByText("Your microphone is muted.").waitFor({ state: "detached" });
  await soon(() => assert.deepEqual(given(fake, "try_microphone"), [{ on: true }]));
  await shows(fake, { ...state, tries_microphone: true });
  await page.getByRole("img", { name: "Listening" }).waitFor();
  await page.getByText("The orb moves with your voice.").waitFor();
  await picture(fake, "93-first-run-call");
  // The noise of a room is nobody's voice. What was heard stays heard until the end.
  await fake.tell({ kind: "level", level: 0.1 });
  await page.waitForTimeout(250);
  assert.equal(await page.getByText("I can hear you.").count(), 0);
  await fake.tell({ kind: "level", level: 0.6 });
  await page.getByRole("status").getByText("I can hear you.").waitFor();
  await fake.tell({ kind: "level", level: 0 });
  await page.waitForTimeout(250);
  await page.getByText("I can hear you.").waitFor();
  // It ends by itself after a while, and can be tried again.
  await shows(fake, state);
  await tries.waitFor();
  await page.getByText("Nothing of it is sent.").waitFor();
  await shows(fake, { ...state, trouble: { kind: "microphone", text: "Windows does not let me use the microphone.", help: "privacy" } });
  await page.getByText("Windows does not let me use the microphone. Switch on “Let desktop apps access your microphone” there.").waitFor();
  // All of it has room in the smallest window too.
  await page.setViewportSize({ width: 960, height: 600 });
  await soon(async () => assert.equal(await page.locator(".setup").evaluate((box: Element) => box.scrollHeight - box.clientHeight), 0, "it scrolls by so much"));
  await page.setViewportSize(MAIN);
  await page.getByRole("button", { name: "Open Windows settings" }).click();
  await soon(() => assert.deepEqual(given(fake, "help"), [{ what: "privacy" }]));
  // Where nothing may move, no orb is promised.
  await shows(fake, { ...state, calm: true, tries_microphone: true });
  await page.getByText("Say something.", { exact: true }).waitFor();
  await shows(fake, state);
  const starts = page.getByRole("switch", { name: "Start Beckon when Windows starts" });
  assert.ok(await starts.isChecked());
  await starts.click();
  await page.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  assert.equal(await page.getByRole("button", { name: "Finish" }).count(), 0, "one thing at a time");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back" }).click();
  // What was chosen is still chosen.
  await page.getByText(/^“Good \w+, Priya\.”$/).waitFor();
  await soon(() => assert.deepEqual(given(fake, "try_microphone").at(-1), { on: false }, "nobody listens any more"));
  await next.click();
  assert.equal(await starts.isChecked(), false);
  await starts.click();

  // Windows does not let it start by itself. That keeps nobody here.
  fake.answers("set_preference", ({ change }: Record<string, unknown>) => ("start_with_windows" in (change as object) ? new Error("Windows does not allow that on this PC.") : null));
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("alert").getByText("Windows does not allow that").waitFor();
  assert.ok(!commands(fake).includes("finish_set_up"));
  fake.answers("set_preference", null);
  await page.getByRole("button", { name: "Finish" }).click();
  await called(fake, "finish_set_up");
  assert.deepEqual(changes().at(-1), { start_with_windows: false });
  await shows(fake, { ...state, set_up: true });
  await page.getByRole("navigation", { name: "Pages" }).waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("the first run: another microphone is chosen where it is tried, because the settings can't be opened yet", async () => {
  let state: AppState = { ...NEW, preferences: { ...NEW.preferences, address: "sir" } };
  const devices = { microphones: [{ id: "a", name: "Microphone Array (Realtek(R) Audio)" }, { id: "b", name: "Headset (USB Audio)" }], speakers: [] };
  const fake: Fake = await open("main", state, MAIN, {
    sound_devices: devices,
    set_preference: async ({ change }: Record<string, unknown>) => { state = { ...state, trouble: null, preferences: { ...state.preferences, ...(change as object) } }; await shows(fake, state); return null; },
  });
  const { page } = fake;
  await page.getByRole("button", { name: "Choose Sterling" }).click();
  await page.getByText("My first name").click();
  assert.equal(await page.getByRole("textbox", { name: "Your first name" }).inputValue(), "", "“sir” is no name");
  await page.getByText("Sir", { exact: true }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Try the microphone" }).waitFor();
  const list = page.getByRole("combobox", { name: "Which microphone" });
  assert.equal(await list.count(), 0, "nobody is asked without need");
  state = { ...state, trouble: { kind: "microphone", text: "I can't hear you. This PC has no microphone, or it is not connected.", help: "microphone" } };
  await shows(fake, state);
  await list.waitFor();
  assert.equal(await page.getByRole("button", { name: "Choose a microphone" }).count(), 0, "it would do nothing here");
  await picture(fake, "93-first-run-microphone");
  await list.selectOption("Headset (USB Audio)");
  await soon(() => assert.deepEqual(given(fake, "set_preference").at(-1), { change: { microphone: devices.microphones[1] } }));
  await page.getByText("Nothing of it is sent.").waitFor();
  assert.equal(await list.inputValue(), "b", "one can still choose another one");
  await page.getByRole("button", { name: "Try the microphone" }).click();
  await called(fake, "try_microphone");
  assert.deepEqual(given(fake, "help"), []);
  assert.deepEqual(fake.complaints, []);
});

test("the first run: whoever has a form of address already finds it chosen, and an error does not take the step", async () => {
  const fake = await open("main", { ...NEW, preferences: { ...STATE.preferences, character: "vesper", address: "Asha" } }, MAIN, { set_preference: new Error(OFFLINE) });
  const { page } = fake;
  assert.equal(await page.locator(".who.chosen").getAttribute("aria-label"), "Vesper");
  await page.getByRole("button", { name: "Choose Vesper" }).click();
  await page.getByRole("alert").getByText(OFFLINE).waitFor();
  fake.answers("set_preference", null);
  await page.getByRole("button", { name: "Choose Vesper" }).click();
  await page.getByText(/^“Good \w+, Asha\.”$/).waitFor();
  assert.ok(await page.getByRole("radio", { name: "My first name" }).isChecked());
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("heading", { name: "How do you want to call Vesper?" }).waitFor();
  assert.deepEqual(given(fake, "set_preference").slice(2), [{ change: { address: "Asha" } }], "the name was known");
});

test("the first run goes on where it was when the app starts itself anew, and begins at the beginning for the next one", async () => {
  const fake = await open("main", NEW, MAIN, { sign_in_ways: { google: true, email: true } });
  const { page } = fake;
  const title = (text: string): Promise<void> => page.getByRole("heading", { level: 1, name: text }).waitFor();
  const [who, how, call] = ["Who would you like to work with?", "How should Sterling address you?", "How do you want to call Sterling?"];
  const anew = async (): Promise<void> => { await page.reload(); await page.waitForFunction(() => (window as unknown as { listens?: true }).listens); };
  const goOn = async (): Promise<void> => { await page.getByRole("button", { name: "Choose Sterling" }).click(); await title(how); };
  await goOn();
  await anew();
  await title(how);
  await page.getByRole("button", { name: "Next" }).click();
  await title(call);
  const starts = page.getByRole("switch", { name: "Start Beckon when Windows starts" });
  await starts.click();
  // The user has allowed the microphone in Windows.
  await anew();
  await title(call);
  assert.equal(await starts.isChecked(), false, "what they have switched off stays off");
  // It did not work, so they are still here the next time as well.
  fake.answers("finish_set_up", new Error("Something went wrong. Try again."));
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("alert").getByText("Something went wrong.").waitFor();
  await anew();
  await title(call);
  fake.answers("finish_set_up", null);
  await page.getByRole("button", { name: "Finish" }).click();
  await page.waitForFunction(() => localStorage.length === 0);
  await anew();
  await title(who);
  // Somebody signs out in the middle of it, and somebody else signs in.
  await goOn();
  await page.getByRole("button", { name: "Next" }).click();
  assert.ok(await starts.isChecked());
  await starts.click();
  await shows(fake, STATE);
  await title("Welcome to Beckon");
  await shows(fake, { ...NEW, account: { email: "ravi@example.com", character: "sterling" } });
  await title(who);
  // Where the browser keeps nothing, it begins at the beginning.
  await goOn();
  await page.addInitScript(() => { Object.defineProperty(window, "localStorage", { get: () => { throw new Error("no"); } }); });
  await anew();
  await title(who);
  await goOn();
  assert.deepEqual(fake.complaints, []);
});

/** A clock of its own shows the page every picture, however busy the machine is. Before, the orb has to have been there once. */
const ownClock = async ({ page }: Fake): Promise<void> => {
  await page.waitForFunction(() => { const orb = document.querySelector<HTMLCanvasElement>(".orb")!; return orb.getContext("2d")!.getImageData(Math.round(orb.width / 2), Math.round(orb.height / 2), 1, 1).data[3]! > 0; });
  await page.clock.install();
  // What the page has asked for with the old clock still has to come, and only then it goes by the new one.
  const look = (): Promise<string> => page.evaluate(() => document.querySelector<HTMLCanvasElement>(".orb")!.toDataURL());
  for (let waited = 0, goes = false; !goes; waited += 1) {
    assert.ok(waited < 100, "the orb does not go by the clock");
    await page.waitForTimeout(100);
    const before = await look();
    await page.clock.runFor(400);
    goes = (await look()) !== before;
  }
  await page.clock.runFor(1_000);
};

test("whoever switches the character sees ticks become petals and jade become apricot, and nothing jumps", async () => {
  for (const name of ["main", "orb", "quick-bar"] as const) {
    const fake = await open(name, at("talk"), name === "main" ? MAIN : BAR, LISTS);
    const { page } = fake;
    if (name === "quick-bar") await fake.tell({ kind: "opened", longest_answer: 220 });
    await ownClock(fake);
    await page.clock.runFor(700);
    // The colour of the bars, and how many marks there are, in each picture.
    await page.evaluate(() => {
      const w = window as unknown as { seen: [at: number, colour: string, marks: number][] };
      w.seen = [];
      const context = document.querySelector<HTMLCanvasElement>(".orb")!.getContext("2d")!;
      const [clear, move, round] = [context.clearRect.bind(context), context.moveTo.bind(context), context.roundRect.bind(context)];
      let marks = 0;
      context.clearRect = (...area) => { marks = 0; clear(...area); };
      context.moveTo = (x, y) => { marks += 1; move(x, y); };
      context.roundRect = ((...box: [number, number, number, number, number]) => { w.seen.push([performance.now(), String(context.fillStyle), marks]); round(...box); }) as typeof context.roundRect;
    });
    const vesper = { account: { ...signedIn.account!, character: "vesper" as const } };
    await shows(fake, at("talk", vesper));
    await page.waitForTimeout(100);
    await page.clock.runFor(1_000);
    const seen = await page.evaluate(() => (window as unknown as { seen: unknown[] }).seen) as [number, string, number][];
    const red = (colour: string): number => parseInt(colour.slice(1, 3), 16);
    const between = seen.filter(([, colour]) => red(colour) > 0x2f && red(colour) < 0xff);
    assert.ok(between.length >= 3 * 30, `${name}: ${between.length / 3} pictures on the way`);
    const lasts = between.at(-1)![0] - between[0]![0];
    assert.ok(lasts > 450 && lasts < 650, `${name}: about 600 ms, and it was ${lasts.toFixed(0)}`);
    const steps = between.slice(1).map(([, colour], i) => red(colour) - red(between[i]![1]));
    assert.ok(Math.max(...steps) < 20, `no jump: ${Math.max(...steps)} of 208`);
    for (const [i, [, colour]] of between.slice(1).entries()) assert.ok(red(colour) >= red(between[i]![1]), "it goes one way");
    assert.equal(seen.at(-1)![1], "#ffb48a");
    if (name === "main") assert.equal(seen.at(-1)![2], 54, "as many petals as in the design");
    // The rest of the page goes the same way, by the style.
    for (let waited = 0, now = ""; now !== "rgb(255, 180, 138)"; waited += 1) {
      assert.ok(waited < 200, now);
      now = await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--accent)"; document.body.append(probe); const { color } = getComputedStyle(probe); probe.remove(); return color; }) as string;
      await page.waitForTimeout(20);
    }
    // Whoever opens the app with Vesper never sees the colour of Sterling.
    const other = await open(name, at("talk", vesper), MAIN, LISTS);
    assert.equal(await other.page.evaluate(() => document.documentElement.classList.contains("morphs")), false);
  }
});

test("the large orb leans towards the mouse, goes back, and stands still if the user wants that", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  await page.getByRole("button", { name: "Talk to Sterling" }).waitFor();
  await ownClock(fake);
  const moves = async (x: number, y: number): Promise<void> => { await page.mouse.move(x, y); await page.waitForTimeout(50); await page.clock.runFor(1_300); };
  /** Where the middle bar is, on a drawing of 440, and how far it moves from one picture to the next. */
  await page.evaluate(() => {
    const w = window as unknown as { bar: { x: number; y: number }; moves: number[] };
    [w.bar, w.moves] = [{ x: 0, y: 0 }, []];
    const context = document.querySelector<HTMLCanvasElement>(".orb")!.getContext("2d")!;
    const round = context.roundRect.bind(context);
    let count = 0;
    context.roundRect = ((x: number, y: number, width: number, height: number, radii: number) => {
      if (count % 3 === 1) { const now = { x: x + width / 2 - 220, y: y + height / 2 - 226 }; w.moves.push(Math.hypot(now.x - w.bar.x, now.y - w.bar.y)); w.bar = now; }
      count += 1;
      round(x, y, width, height, radii);
    }) as typeof context.roundRect;
  });
  const bar = (): Promise<{ x: number; y: number }> => page.evaluate(() => (window as unknown as { bar: { x: number; y: number } }).bar);
  const box = (await page.locator(".large-orb").boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await moves(x + 440, y);
  const right = await bar();
  assert.ok(right.x > 8 && right.x < 16 && Math.abs(right.y) < 1, `a few pixels: ${JSON.stringify(right)}`);
  await moves(x, y);
  assert.ok(Math.hypot((await bar()).x, (await bar()).y) < 1);
  const steps = await page.evaluate(() => (window as unknown as { moves: number[] }).moves) as number[];
  assert.ok(steps.length > 60 && Math.max(...steps) < 3, `it eases, in ${steps.length} pictures: ${Math.max(...steps)}`);
  for (const more of [{ preferences: { ...STATE.preferences, follow_mouse: false } }, { calm: true }]) {
    await shows(fake, at("talk", more));
    await moves(x + 400, y);
    assert.ok(Math.abs((await bar()).x) < 0.2, JSON.stringify(await bar()));
  }
});

test("the main window at rest: the orb draws few pictures, nothing else moves, and a hidden window draws nothing", async () => {
  const fake = await open("main", at("talk", { hint: HINT }), MAIN, LISTS);
  const { page } = fake;
  await page.getByText("Not now").waitFor();
  await settled(fake);
  await ownClock(fake);
  await page.evaluate(() => {
    const w = window as unknown as { drawn: number; asked: number };
    w.drawn = w.asked = 0;
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...area) { w.drawn += 1; clear.apply(this, area); };
    const request = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (work) => { w.asked += 1; return request(work); };
  });
  const hide = (hidden: boolean): Promise<void> => page.evaluate((is: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => is }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
  const second = async (): Promise<{ drawn: number; asked: number }> => {
    await page.evaluate(() => { const w = window as unknown as { drawn: number; asked: number }; w.drawn = w.asked = 0; });
    await page.clock.runFor(1_000);
    return page.evaluate(() => { const { drawn, asked } = window as unknown as { drawn: number; asked: number }; return { drawn, asked }; });
  };
  const rest = await second();
  assert.ok(rest.drawn >= 5 && rest.drawn <= 14 && rest.asked <= 15, JSON.stringify(rest));
  assert.deepEqual(await page.evaluate(() => document.getAnimations().map((one) => (one as CSSAnimation).animationName ?? "a transition")), []);
  await hide(true);
  await page.waitForTimeout(100);
  assert.deepEqual(await second(), { drawn: 0, asked: 0 });
  await hide(false);
  // The same while another window lies over it, and nobody asks how the PC is doing. Whoever comes back with the mouse wakes it at once.
  for (const away of [{ covered: true }, { locked: true }]) {
    await shows(fake, at("talk", { hint: HINT, ...away }));
    await page.waitForTimeout(100);
    const before = given(fake, "meters").length;
    assert.deepEqual(await second(), { drawn: 0, asked: 0 });
    await page.clock.runFor(11_000);
    assert.equal(given(fake, "meters").length, before, "nobody looks");
    await page.mouse.move(300 + before, 300);
    await page.waitForTimeout(100);
    assert.ok((await second()).drawn >= 5);
    await shows(fake, at("talk", { hint: HINT }));
    await page.waitForTimeout(100);
  }
  for (const name of ["activity", "memory", "routines", "reminders", "research", "settings"] as const) {
    await shows(fake, at(name));
    await page.waitForTimeout(100);
    await settled(fake);
    await page.clock.runFor(500);
    assert.deepEqual([await second(), await page.evaluate(() => document.getAnimations().length)], [{ drawn: 0, asked: 0 }, 0], name);
  }
});

test("the pages, the light of the rail, the orb that makes room and a dialog are moved by the graphics card alone", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS);
  const { page } = fake;
  const came = await animated(fake, async () => {
    for (const name of ["memory", "routines", "settings", "reminders", "activity", "talk"] as const) { await shows(fake, at(name)); await page.waitForTimeout(350); }
    await shows(fake, at("talk", { task: taskAt(3) }));
    await page.waitForTimeout(450);
    await shows(fake, settings("voice"));
    await shows(fake, settings("game"));
    await page.waitForTimeout(350);
    await shows(fake, at("memory"));
    await page.getByRole("button", { name: "Forget everything" }).click();
    await page.waitForTimeout(300);
  });
  for (const name of ["comes-in", "asks-again", "transform"]) assert.ok(came.some((one) => one.name === name), `${name} is missing: ${[...new Set(came.map((one) => one.name))].join(", ")}`);
  const small = ["color", "background-color", "border-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "box-shadow", "drawn"];
  assert.deepEqual(came.filter(({ name, slow }) => slow && !small.includes(name)), []);
});

test("where nothing may move, because Windows, the user or a game wants it, every page stands still", async () => {
  const still = ({ page }: Fake): Promise<string[]> => page.evaluate(() => document.getAnimations().map((one) => (one as CSSAnimation).animationName ?? (one as CSSTransition).transitionProperty ?? "a motion"));
  for (const [more, options] of [[{}, { reducedMotion: "reduce" }], [{ calm: true }, {}], [{ game: true }, {}]] as const) {
    const fake = await open("main", at("talk", more), MAIN, LISTS, options);
    assert.ok(await fake.page.evaluate(() => document.documentElement.classList.contains("calm")));
    for (const state of [at("memory", more), at("routines", more), at("talk", { ...more, hint: HINT }), at("talk", { ...more, task: taskAt(3) }), at("talk", { ...more, talking: { ...QUIET, mode: "listening", live: true, microphone: true } }), settings("voice", more), settings("game", more), at("activity", more)]) {
      await shows(fake, state);
      await fake.page.waitForTimeout(40);
      assert.deepEqual(await still(fake), [], `${state.page} ${state.group}`);
    }
    assert.equal(await fake.page.locator(".page").evaluate((one: Element) => getComputedStyle(one).opacity), "1");
  }
  // It can be switched while the window is open, and back. The button for an approval follows as well.
  const fake = await open("card", { ...signedIn, card: QUESTION }, CARD);
  await fake.page.getByRole("button", { name: "Hold to allow once" }).waitFor();
  await shows(fake, { ...signedIn, card: QUESTION, calm: true });
  await fake.page.getByRole("button", { name: "Press to allow once" }).waitFor();
  assert.deepEqual(await still(fake), []);
  assert.ok(await fake.page.evaluate(() => { const light = document.querySelector<HTMLCanvasElement>(".light")!; return light.getContext("2d")!.getImageData(0, 0, light.width, light.height).data.every((one) => one === 0); }));
  await shows(fake, { ...signedIn, card: QUESTION });
  await fake.page.getByRole("button", { name: "Hold to allow once" }).waitFor();
});

test("while a game is on, the bar has no glass, no light and no shadow, and still answers", async () => {
  const fake = await open("quick-bar", { ...signedIn, game: true, calm: true }, BAR);
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await shows(fake, { ...signedIn, game: true, calm: true, talking: { ...QUIET, mode: "speaking", live: true, microphone: true, says: "It is four." } });
  await page.getByText("It is four.").waitFor();
  await page.waitForTimeout(400);
  const style = (selector: string, name: string) => page.locator(selector).evaluate((element: Element, property: string) => getComputedStyle(element).getPropertyValue(property), name);
  assert.deepEqual([await style(".pane", "background-image"), await style(".pane", "background-color"), await style(".answer", "background-image"), await style(".bar > .shade", "box-shadow"), await style(".answer", "box-shadow")], ["none", "rgb(12, 31, 26)", "none", "none", "none"]);
  assert.ok(await page.evaluate(() => [".tip", ".light"].every((one) => { const canvas = document.querySelector<HTMLCanvasElement>(one)!; return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.every((part) => part === 0); })));
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await picture(fake, "94-bar-in-a-game");
  await shows(fake, signedIn);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".pane")!).backgroundImage !== "none");
});

test("the quick bar: what one may want next stands under the answer, and a long answer can be copied", async () => {
  const suggestions = [{ label: "Switch to the editor", say: "Switch to VS Code" }, { label: "Search the web for more", say: "Search the web for missing brackets" }];
  const says = "Line 14 in your editor is missing a closing bracket, sir. That is why the build fails.";
  const fake = await open("quick-bar", signedIn, { ...BAR, height: 512 });
  const { page } = fake;
  const buttons = (): Promise<string[]> => page.locator(".next button").allTextContents();
  await fake.tell({ kind: "opened", longest_answer: 380 });
  await shows(fake, { ...signedIn, suggestions: suggestions.slice(0, 1), talking: { ...QUIET, mode: "speaking", live: true, says } });
  await page.getByRole("button", { name: "Copy the answer" }).waitFor();
  assert.deepEqual(await buttons(), ["Switch to the editor", "Copy the answer"]);
  await settled(fake);
  await picture(fake, "95-bar-suggestions");
  const look = (name: string): Promise<[string, number]> => page.getByRole("button", { name }).evaluate((one: HTMLElement) => [getComputedStyle(one).backgroundColor, one.offsetHeight]);
  assert.deepEqual([await look("Switch to the editor"), (await look("Copy the answer"))[1]], [["rgb(47, 224, 160)", 44], 44]);
  await page.getByRole("button", { name: "Copy the answer" }).click();
  await page.getByText("Copied").waitFor();
  await soon(() => assert.deepEqual(given(fake, "copy_text"), [{ text: says }]));
  await shows(fake, { ...signedIn, suggestions, talking: { ...QUIET, says } });
  assert.deepEqual(await buttons(), suggestions.map(({ label }) => label), "there is room for two");
  await shows(fake, { ...signedIn, talking: { ...QUIET, says: "It is four." } });
  assert.deepEqual(await buttons(), [], "a short answer needs no button");
  await shows(fake, { ...signedIn, suggestions, talking: { ...QUIET, says: "Done." } });
  await page.getByRole("button", { name: "Search the web for more" }).dblclick();
  await soon(() => assert.deepEqual(given(fake, "ask"), [{ text: "Search the web for missing brackets" }]));
  await page.getByRole("img", { name: "Working" }).waitFor();
  assert.deepEqual(await buttons(), [], "those of the last answer are gone");
  await fake.tell({ kind: "answer", text: "Here you are." });
  await page.getByText("Here you are.").waitFor();
});

test("the quick bar without captions shows nothing of what is spoken, answers what was typed, and still closes by itself", async () => {
  const silent = { ...signedIn, preferences: { ...STATE.preferences, captions: false } };
  const fake = await open("quick-bar", silent, BAR);
  const { page } = fake;
  await page.clock.install();
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await shows(fake, { ...silent, talking: { ...QUIET, mode: "speaking", live: true, hears: "What is the time?", says: "It is four, sir." } });
  await page.getByRole("img", { name: "Speaking" }).waitFor();
  assert.deepEqual([await page.locator(".caption").count(), await page.locator(".answer").count()], [0, 0]);
  await shows(fake, silent);
  await page.getByRole("textbox").fill("And the day?");
  await page.keyboard.press("Enter");
  await fake.tell({ kind: "answer", text: "It is Saturday." });
  await page.getByText("It is Saturday.").waitFor();
  await shows(fake, { ...silent, talking: { ...QUIET, mode: "speaking", live: true, says: "It is four, sir." } });
  await shows(fake, { ...silent, talking: { ...QUIET, says: "It is four, sir." } });
  await page.clock.runFor(8_000);
  await called(fake, "close_quick_bar");
});

test("the bubble offers something: its words in one line, its answers below them, and one of them is enough", async () => {
  const fake = await open("nudge", { ...signedIn, nudge: HINT.text, hint: HINT }, { width: 92, height: 92 });
  const { page } = fake;
  await called(fake, "size_nudge");
  const { width, height } = given(fake, "size_nudge").at(-1) as { width: number; height: number };
  assert.ok(width > 340 && width < 520 && height < 116, `${width} x ${height}`);
  await page.setViewportSize({ width, height });
  assert.ok((await page.locator(".words > span").boundingBox())!.height <= 21, "one line");
  await picture(fake, "96-bubble-hint");
  assert.deepEqual(await tooSmall(page.getByRole("button")), []);
  assert.ok(await atTheEdge(fake) <= 12);
  for (const [id, name, answer] of [[1, "Yes, take a look", "yes"], [2, "Not now", "later"], [3, "Don't show this again", "never"]] as const) {
    await shows(fake, { ...signedIn, nudge: HINT.text, hint: { ...HINT, id } });
    await page.getByRole("button", { name }).click();
    await page.getByRole("button", { name }).evaluate((button: HTMLElement) => button.click());
    await soon(() => assert.deepEqual(given(fake, "answer_hint").at(-1), { id, answer }));
    await page.waitForTimeout(50);
    assert.equal(given(fake, "answer_hint").length, id);
  }
  // Nothing to do about it, and it can't be switched off.
  const tip = { ...HINT, id: 9, text: "Your free trial ends on Friday. Nothing is charged by itself.", button: null, warns: false, may_end: false };
  await shows(fake, { ...signedIn, nudge: tip.text, hint: tip });
  await page.getByRole("button", { name: "OK" }).waitFor();
  assert.equal(await page.getByRole("button").count(), 2);
  // However long it is, it ends somewhere.
  const long = { ...HINT, id: 10, text: "A very long hint about a folder. ".repeat(9) };
  await shows(fake, { ...signedIn, nudge: long.text, hint: long });
  await soon(() => { const last = given(fake, "size_nudge").at(-1) as { width: number; height: number }; assert.ok(last.width <= 620 && last.height > 120 && last.height <= 220, JSON.stringify(last)); });
  // A reminder comes while something is still offered on the page Talk.
  await shows(fake, { ...signedIn, nudge: "Reminder: call the bank", hint: tip });
  await page.getByText("Reminder: call the bank").waitFor();
  assert.equal(await page.getByRole("button").count(), 1);
  assert.deepEqual(fake.complaints.filter((text) => !text.includes("willReadFrequently")), []);
});

interface Text { text: string; colour: number[]; size: number; box: [x: number, y: number, width: number, height: number] }
/** Every text that one sees and that can't be read well, with its contrast to what really lies behind it: the page is painted once without its texts, over pure white (15.2). */
const faint = async ({ page }: Fake): Promise<string[]> => {
  const texts = await page.evaluate(() => {
    document.documentElement.style.background = "#fff";
    const all: Text[] = [];
    const painter = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
    const numbers = (colour: string): number[] => { painter.clearRect(0, 0, 1, 1); painter.fillStyle = colour; painter.fillRect(0, 0, 1, 1); return [...painter.getImageData(0, 0, 1, 1).data]; };
    const put = (element: Element, text: string, box: DOMRect, colour = getComputedStyle(element).color): void => {
      let seen = 1;
      for (let around: Element | null = element; around; around = around.parentElement) {
        // What can't be used at the moment is not meant by the rule.
        if (around.matches(":disabled, [aria-disabled=true], .unseen") || !around.checkVisibility()) return;
        seen *= Number(getComputedStyle(around).opacity);
      }
      if (getComputedStyle(element).visibility === "hidden" || box.width < 2 || box.height < 2 || box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) return;
      const [r = 0, g = 0, b = 0, a = 255] = numbers(colour);
      all.push({ text: text.trim().slice(0, 40), colour: [r, g, b, (a / 255) * seen], size: parseFloat(getComputedStyle(element).fontSize), box: [box.left, box.top, box.width, box.height] });
    };
    /** What has been scrolled out of its box is not seen. */
    const inSight = (element: Element, box: DOMRect): boolean => {
      const around = element.closest(".page, .group-of, .groups, .panel, .beside-it, .said-here, .rail, .welcome")?.getBoundingClientRect();
      return !around || (box.top >= around.top && box.bottom <= around.bottom);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement!;
      if (!node.textContent?.trim() || parent.closest("select")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) if (inSight(parent, box)) put(parent, node.textContent, box);
    }
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input:not([type=checkbox], [type=radio], [type=range]), select, textarea")) {
      const box = field.getBoundingClientRect();
      if (!inSight(field, box)) continue;
      const isEmpty = field instanceof HTMLInputElement && !field.value;
      put(field, isEmpty ? field.placeholder : field.value, new DOMRect(box.left + 12, box.top + 12, 60, 20), isEmpty ? getComputedStyle(field, "::placeholder").color : undefined);
    }
    // The page may have no style of its own in it (17.5), so this one goes in as a sheet.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*, *::before, *::after, ::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important; } .says { background: none !important; } .list-marker, summary::marker { color: transparent !important; }");
    document.adoptedStyleSheets = [sheet];
    return all;
  }) as Text[];
  const picture = (await page.screenshot()) as Buffer;
  const found = await page.evaluate(async ([data, every]: [string, Text[]]) => {
    document.adoptedStyleSheets = [];
    document.documentElement.style.background = "";
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], { type: "image/png" }));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const k = image.width / innerWidth;
    const light = (colour: number[]): number => { const [r, g, b] = colour.map((part) => { const c = part / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    return every.flatMap(({ text, colour: [r = 0, g = 0, b = 0, a = 1], size, box: [x, y, width, height] }) => {
      const { data: dots } = context.getImageData(Math.round(x * k), Math.round(y * k), Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)));
      let worst = Infinity;
      for (let i = 0; i < dots.length; i += 4 * 5) {
        const ground = [dots[i]!, dots[i + 1]!, dots[i + 2]!];
        const [front, back] = [light([r, g, b].map((part, n) => part * a + ground[n]! * (1 - a))), light(ground)];
        worst = Math.min(worst, (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05));
      }
      return worst < (size >= 24 ? 3 : 4.5) ? [`${text}: ${worst.toFixed(2)} at ${size} px`] : [];
    });
  }, [picture.toString("base64"), texts]) as string[];
  assert.ok(texts.length > 8, `${texts.length} texts`);
  return found;
};

test("over a white window, every text of every page can be read, for both characters", async () => {
  const rules = { always: [{ kind: "move" as const, covers: "Moving and renaming files" }], usual: signedIn.rules.usual, added: ["D:\\Work"] };
  const sources = [{ title: "A page", url: "https://www.example.com/" }];
  // A white page that is laid over white has to fail, or this test would say nothing.
  const proof = await open("main", at("memory"), MAIN, LISTS);
  await proof.page.evaluate(() => { document.querySelector<HTMLElement>(".window")!.style.background = "rgba(12, 31, 26, 0.5)"; });
  assert.ok((await faint(proof)).length > 3);
  await Promise.all((["sterling", "vesper"] as const).map(async (character) => {
    const mine = { account: { ...signedIn.account!, character }, preferences: { ...STATE.preferences, character } };
    const fake = await open("main", at("talk", mine), MAIN, LISTS);
    const { page } = fake;
    const states: [string, AppState][] = [
      ["a hint", at("talk", { ...mine, hint: HINT })], ["trouble", at("talk", { ...mine, trouble: { kind: "microphone", text: "I can't hear you.", help: "microphone" } })],
      ["what was said", at("talk", { ...mine, talking: { ...QUIET, hears: "What is the time?", says: "It is four, sir." }, sources, suggestions: [{ label: "Show my reminders", say: "x" }] })],
      ["a task", at("talk", { ...mine, task: taskAt(4, "needs_approval"), card: QUESTION })], ["a question", at("activity", { ...mine, task: taskAt(3, "paused"), card: QUESTION })],
      ...(["activity", "memory", "routines", "reminders", "research"] as const).flatMap((name): [string, AppState][] => [[name, at(name, mine)], [`${name}, offline`, at(name, { ...mine, online: false })]]),
      ...GROUPS.map((group): [string, AppState] => [group, settings(group, { ...mine, rules, hints_off: 1 })]), ["first run", { ...NEW, ...mine, set_up: false }],
    ];
    for (const [name, state] of states) {
      await shows(fake, state);
      await page.waitForTimeout(60);
      await settled(fake);
      assert.deepEqual(await faint(fake), [], `${character}, ${name}`);
      // The light under the mouse makes the ground brighter, just where somebody reads.
      const small = page.locator(".glows .aside").first();
      if (state.page === "talk" || state.page === "settings" || !state.set_up || !(await small.count())) continue;
      await small.hover({ position: { x: 20, y: 9 } });
      await page.waitForTimeout(300);
      assert.deepEqual(await faint(fake), [], `${character}, ${name}, with the mouse on a row`);
      await page.mouse.move(1, 1);
    }
    // What opens on a page.
    await shows(fake, at("routines", mine));
    await page.getByRole("button", { name: "Change: Start my work day" }).click();
    await page.getByRole("combobox", { name: "Add a step" }).selectOption("power");
    await settled(fake);
    assert.deepEqual(await faint(fake), [], "the editor");
    await shows(fake, at("reminders", mine));
    await page.getByRole("button", { name: "Reminder", exact: true }).click();
    await page.getByRole("button", { name: "Remind me later: Call the bank" }).click();
    await settled(fake);
    assert.deepEqual(await faint(fake), [], "a new reminder");
    await shows(fake, { ...NEW, ...mine, set_up: false });
    await page.getByRole("button", { name: character === "vesper" ? "Choose Vesper" : "Choose Sterling" }).click();
    await page.getByRole("button", { name: "Next" }).waitFor();
    await settled(fake);
    assert.deepEqual(await faint(fake), [], "the second step");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Finish" }).waitFor();
    await settled(fake);
    assert.deepEqual(await faint(fake), [], "the third step");
  }));
});

test("nothing leaves its place: in every window from a small to a very large one, with long names and with Hindi", async () => {
  const hindi = "अनिरुद्धप्रसादनारायणक्षत्रियविश्वनाथचतुर्वेदी";
  const word = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft"; // 81 letters
  const long = {
    ...LISTS, memories: [{ id: "x", text: `${word} ${hindi}`, created_at: FACTS[0]!.created_at }, ...FACTS], phrases: [`Remember ${word}`, hindi, "Open Gmail"],
    routines: [{ ...WORK, name: word, phrases: [hindi, word], steps: [...WORK.steps, { action: "web.open", parameters: { url: `https://example.com/${word}` } }] }],
    reminders: { coming: [reminder("l", `${word} ${hindi}`, later(30)), ...LISTS.reminders.coming], past: [] }, reports: [{ ...LISTS.reports[0]!, name: `${word} ${hindi}.docx`, folder: word }],
    activity: { items: [line(5, `Moved ${word}.pdf.`, { can_undo: true, undo_id: "u" })], more: false, old: false },
  };
  const mine = { preferences: { ...STATE.preferences, name: word.slice(0, 80), address: word.slice(0, 40), city: word }, rules: { always: [], usual: signedIn.rules.usual, added: [`D:\\${word}`] }, account: { email: `${word}@example.com`, character: "vesper" as const } };
  const states: [string, AppState][] = [
    ["talk", at("talk", { ...mine, hint: { ...HINT, text: `${word} is full.`, button: "Yes, take a very long look at it" } })],
    ["said", at("talk", { ...mine, talking: { ...QUIET, hears: `${word} ${hindi}`, says: `${hindi} ${word}` }, suggestions: [{ label: `Switch to ${word}`, say: "x" }] })],
    ["task", at("talk", { ...mine, task: taskAt(4, "needs_approval", { title: `${word} ${hindi}` }), card: { ...QUESTION, text: `Move ${word}.pdf?` } as AppState["card"] })],
    ...(["activity", "memory", "routines", "reminders", "research"] as const).map((one): [string, AppState] => [one, at(one, mine)]), ...GROUPS.map((group): [string, AppState] => [group, settings(group, { ...mine, hints_off: 1 })]),
    ["first run", { ...signedIn, ...mine, set_up: false }],
  ];
  /** What is wider than its place, or stands outside of the window. */
  const loose = (page: Page): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".window *")].flatMap((one) => {
    const style = getComputedStyle(one);
    if (one.closest("canvas, svg, .glider, .fill, .unseen, option") || style.display === "none") return [];
    const box = one.getBoundingClientRect();
    const says = `${one.tagName.toLowerCase()}.${one.className}: ${(one.textContent ?? "").slice(0, 30)}`;
    if (box.width > 1 && (box.right > innerWidth + 1 || box.left < -1)) return [`outside: ${says}`];
    return ["auto", "scroll"].includes(style.overflowX) && one.scrollWidth > one.clientWidth + 1 ? [`scrolls sideways: ${says}`] : [];
  }));
  await Promise.all([[[1120, 720], [640, 340]], [[960, 600], [960, 340]], [[1920, 1000], [2560, 1400]]].map(async (sizes) => {
    const fake = await open("main", at("talk", mine), MAIN, long);
    const { page } = fake;
    for (const [width = 0, height = 0] of sizes) {
      await page.setViewportSize({ width, height });
      for (const [what, state] of states) {
        await shows(fake, state);
        await page.waitForTimeout(60);
        assert.deepEqual(await loose(page), [], `${what} at ${width} x ${height}`);
        // And everything can be reached: the last thing on each page comes into sight, below the title bar.
        const last = page.locator(":is(.stage, .welcome) :is(button, select):visible").last();
        await last.scrollIntoViewIfNeeded();
        const box = (await last.boundingBox())!;
        assert.ok(box.y >= 49 && box.y + box.height <= height + 1, `${what} at ${width} x ${height}: ${JSON.stringify(box)}`);
        if (width === 640 && ["talk", "task", "routines", "voice"].includes(what)) await picture(fake, `98-small-${what}`);
      }
      // The first run is the last of them, and its other steps have to fit as well.
      await page.getByRole("button", { name: "Choose Vesper" }).click();
      for (const button of ["Next", "Finish"]) {
        const on = page.getByRole("button", { name: button });
        await on.scrollIntoViewIfNeeded();
        assert.deepEqual(await loose(page), [], `${button} at ${width} x ${height}`);
        if (button === "Next") await on.click();
      }
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: "Back" }).click();
      await shows(fake, at("settings", mine));
      await page.locator(".rail button").last().scrollIntoViewIfNeeded();
      assert.ok(await inSight(page.locator(".rail button").last()));
    }
    assert.deepEqual(fake.complaints, []);
  }));
});

test("with high contrast, the pages are solid and every box has a line", async () => {
  const fake = await open("main", at("talk"), MAIN, LISTS, { forcedColors: "active", colorScheme: "light" });
  const { page } = fake;
  const style = (selector: string, name: string) => page.locator(selector).first().evaluate((element: Element, property: string) => getComputedStyle(element).getPropertyValue(property), name);
  await page.locator(".today li").first().waitFor();
  await picture(fake, "97-high-contrast-talk");
  for (const selector of [".today li", ".phrase", ".writes input"]) assert.equal(await style(selector, "border-top-color"), "rgb(244, 241, 232)", selector);
  for (const name of ["memory", "routines", "reminders", "research"] as const) {
    await shows(fake, at(name));
    await page.locator(".rows > li").first().waitFor();
    assert.deepEqual([await style(".rows > li", "border-top-color"), await style(".rows > li", "background-color")], ["rgb(244, 241, 232)", "rgb(12, 31, 26)"], name);
  }
  await picture(fake, "97-high-contrast-research");
});

test("before the PC sleeps, there are a few seconds to stop it", async () => {
  const fake = await open("card", { ...signedIn, card: { kind: "countdown", id: "c1", text: "Sleeping", seconds: 5 } }, { width: 400 + 2 * EDGE, height: 90 + 2 * EDGE });
  const { page } = fake;
  await page.getByText("in 5 seconds").waitFor();
  await picture(fake, "35-countdown");
  await page.getByText("in 4 seconds").waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await soon(() => assert.deepEqual(answers(fake), [{ id: "c1", answer: "cancel" }]));
  await fake.tell({ kind: "state", state: signedIn });
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.deepEqual(fake.complaints, []);
});

});
