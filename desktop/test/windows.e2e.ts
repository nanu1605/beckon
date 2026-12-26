// The windows in a real browser, with a made-up program behind them. Needs Playwright with Chromium:
//   node --test test/windows.e2e.ts
// With PICTURES=folder it also saves a picture of every step.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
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

const STATE: AppState = { account: null, online: true, talk: { keys: ["Alt", "Shift", "Space"], problem: null }, glass: true, signed_out: null, nudge: null, version: "Beckon 0.1.0, protocol 1, specification 1.1" };
const signedIn: AppState = { ...STATE, account: { email: "asha@example.com", character: "sterling" } };

const open = async (name: string, state: AppState, size: { width: number; height: number }, answers: Record<string, unknown> = {}, options: { reducedMotion?: "reduce"; forcedColors?: "active"; colorScheme?: "light" } = {}): Promise<Fake> => {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, ...options });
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

const picture = async ({ page }: Fake, name: string): Promise<void> => {
  if (!PICTURES) return;
  await page.waitForTimeout(350);
  // A colourful desktop behind the window, because the glass lets it through.
  await page.evaluate(() => { document.documentElement.style.background = "linear-gradient(120deg, #234a9a, #0f172a 40%, #7c3f1d 75%, #f97316)"; });
  await page.screenshot({ path: join(PICTURES, `${name}.png`) });
  await page.evaluate(() => { document.documentElement.style.background = ""; });
};

const MAIN = { width: 1120, height: 720 };
const commands = (fake: Fake): string[] => fake.calls.map((call) => call.command).filter((command) => command !== "watch");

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
  await fake.tell({ kind: "state", state: signedIn });
  await page.getByRole("heading", { name: "How do you want to call Sterling?" }).waitFor();
  await picture(fake, "6-first-time");
  await page.getByRole("button", { name: "Done" }).click();
  assert.deepEqual(commands(fake), ["sign_in_ways", "send_code", "sign_in_with_code", "sign_in_with_code", "move_here", "close_main"]);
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
  const fake = await open("main", signedIn, MAIN, {
    check_shortcut: (given: Record<string, unknown>) => {
      const { code } = given["pressed"] as { code: string };
      if (code === "KeyM") return { saved: "ctrl+alt+KeyM", keys: ["Ctrl", "Alt", "M"], verdict: { kind: "careful", text: "Word also uses this shortcut. It would then always go to Beckon." } };
      if (code === "F12") return { saved: "ctrl+F12", keys: ["Ctrl", "F12"], verdict: { kind: "refused", text: "Windows needs this shortcut itself. Choose another one." } };
      return { saved: null, keys: ["Ctrl"], verdict: { kind: "good" } };
    },
    save_talk_shortcut: new Error("Another app already uses this shortcut. Choose another one."),
  });
  const { page } = fake;
  await page.getByRole("heading", { name: "Beckon is ready" }).waitFor();
  await page.getByText("asha@example.com").waitFor();
  await picture(fake, "8-home");
  await page.getByRole("button", { name: "Change" }).click();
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
  assert.ok(await page.locator(".page").evaluate((element: Element) => element.scrollHeight <= element.clientHeight), "everything fits without scrolling");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  await picture(fake, "9-recorder");
  const sleeps = (): unknown[] => fake.calls.filter((call) => call.command === "record_shortcut").map((call) => call.given["on"]);
  assert.deepEqual(sleeps(), [true], "the present shortcut sleeps while a new one is recorded");
  await save.click();
  await page.getByText("Another app already uses this shortcut").waitFor();
  assert.equal(sleeps().at(-1), false, "and it works again as soon as one is somewhere else");
  await page.getByRole("textbox", { name: "Press the new shortcut" }).focus();
  assert.equal(sleeps().at(-1), true);
  fake.answers("save_talk_shortcut", null);
  await save.click();
  await page.getByRole("button", { name: "Change" }).waitFor();
  assert.equal(sleeps().at(-1), false);
  assert.deepEqual(fake.calls.find((call) => call.command === "save_talk_shortcut")!.given, { saved: "ctrl+alt+KeyM" });
  assert.deepEqual(fake.complaints, []);
});

test("the recorder notices a shortcut that another app has, although Windows hides the key", async () => {
  const fake = await open("main", signedIn, MAIN, {
    check_shortcut: (given: Record<string, unknown>) => {
      const { code } = given["pressed"] as { code: string };
      if (code === "Pause") return { saved: null, keys: ["Ctrl", "Alt"], verdict: { kind: "refused", text: "This key can't be used. Choose another one." } };
      return code === "Space" ? { saved: "ctrl+alt+Space", keys: ["Ctrl", "Alt", "Space"], verdict: { kind: "refused", text: "Ctrl + Alt + Space is used by another app. Choose a different shortcut." } }
        : { saved: null, keys: ["Ctrl", "Alt"], verdict: { kind: "good" } };
    },
  });
  const { page } = fake;
  await page.getByRole("button", { name: "Change" }).click();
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
  const fake = await open("main", signedIn, MAIN);
  const { page } = fake;
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByText("Press the new shortcut", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Beckon is ready" }).click();
  await page.getByText("Click here, then press the new shortcut").click();
  await page.getByText("Press the new shortcut", { exact: true }).waitFor();
  assert.deepEqual(fake.complaints, []);
});

test("Escape leaves the recorder, and a problem with the shortcut is shown", async () => {
  const fake = await open("main", { ...signedIn, online: false, talk: { keys: ["Alt", "Shift", "Space"], problem: "Alt + Shift + Space is used by another app. Choose a different shortcut." } }, MAIN);
  const { page } = fake;
  await page.getByRole("heading", { name: "Beckon is offline" }).waitFor();
  await page.getByText("I'm offline.").waitFor();
  await page.getByText("Alt + Shift + Space is used by another app").waitFor();
  await page.getByRole("button", { name: "Change" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Change" }).waitFor();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Close to tray" }).click();
  assert.deepEqual(commands(fake).slice(-2), ["sign_out", "close_main"]);
});

test("the quick bar: one types, sees the answer, and the bar goes away by itself", async () => {
  const fake = await open("quick-bar", signedIn, { width: 760, height: 300 });
  const { page, calls } = fake;
  const input = page.getByRole("textbox", { name: "Ask Sterling" });
  await input.waitFor();
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(30);
  assert.ok(await input.evaluate((element: Element) => element === document.activeElement));
  const heights = () => calls.filter((call) => call.command === "size_quick_bar").map((call) => call.given["height"]);
  assert.deepEqual(heights().at(-1), 76);
  await picture(fake, "10-quick-bar");
  await input.fill("Open Chrome");
  await page.keyboard.press("Enter");
  await page.getByRole("img", { name: "Working" }).waitFor();
  assert.equal(await input.inputValue(), "");
  await fake.tell({ kind: "answer", text: "Your message has reached the server. I can't answer yet: that comes with the next version." });
  await page.getByRole("status").getByText("can't answer yet").waitFor();
  assert.ok((heights().at(-1) as number) > 140);
  await picture(fake, "11-answer");
  assert.deepEqual(calls.find((call) => call.command === "ask")!.given, { text: "Open Chrome" });
  await fake.tell({ kind: "answer", text: "word ".repeat(400) });
  assert.equal(heights().at(-1), 76 + 12 + 220, "a long answer scrolls");

  // It stays while the mouse is on it, and goes six seconds after it has been read.
  await fake.tell({ kind: "answer", text: "Done." });
  await page.mouse.move(300, 110);
  await page.waitForTimeout(7_100);
  assert.ok(!commands(fake).includes("close_quick_bar"));
  await page.mouse.move(300, 290);
  await page.waitForTimeout(7_100);
  assert.ok(commands(fake).includes("close_quick_bar"));
  assert.deepEqual(fake.complaints, []);
});

test("the quick bar: Escape closes it, a problem is shown, and opening it again starts afresh", async () => {
  const fake = await open("quick-bar", { ...signedIn, account: { email: "a@example.com", character: "vesper" } }, { width: 760, height: 300 }, { ask: new Error("I'm offline. I'll be back when the connection returns.") });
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
  await fake.tell({ kind: "closed" });
  assert.equal(await shown(), false, "the last picture of the window is an empty one");
  await page.waitForFunction(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); }));
  assert.equal(commands(fake).at(-1), "hide_quick_bar", "and then the window goes");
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

  // Escape throws it away. The bar can say its new size right after it.
  fake.calls.length = 0;
  await page.keyboard.press("Escape");
  assert.ok(commands(fake).includes("close_quick_bar"));
  await fake.tell({ kind: "closed" });
  await fake.tell({ kind: "opened", longest_answer: 220 });
  assert.equal(await input.inputValue(), "");
});

test("the quick bar: when the connection breaks, nobody waits for ever", async () => {
  const fake = await open("quick-bar", signedIn, { width: 760, height: 300 });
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
  const fake = await open("quick-bar", signedIn, { width: 760, height: 300 });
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
    assert.ok(commands(fake).includes("close_quick_bar"));
  }
  assert.equal(await input.inputValue(), "");
});

test("the bubble beside the orb says how large it is, and a click opens the main window", async () => {
  const fake = await open("nudge", { ...signedIn, nudge: "Ctrl + Alt + Space is used by another app. Choose a different shortcut." }, { width: 92, height: 92 });
  const { page, calls } = fake;
  await page.getByText("is used by another app").waitFor();
  await page.waitForTimeout(300);
  const { width, height } = calls.find((call) => call.command === "size_nudge")!.given as { width: number; height: number };
  assert.ok(width > 400 && width <= 560 && height === 42, `${width} x ${height}, in one line`);
  await page.setViewportSize({ width, height });
  await picture(fake, "15-nudge");
  await page.getByRole("button").click();
  assert.equal(commands(fake).at(-1), "open_main");
  assert.deepEqual(fake.complaints, []);
});

test("who was signed out elsewhere learns why", async () => {
  const fake = await open("main", { ...STATE, glass: false, signed_out: "You were signed out on this PC. Beckon may be in use on another one now." }, MAIN, { sign_in_ways: { google: true, email: true } });
  await fake.page.getByRole("alert").getByText("Beckon may be in use on another one now").waitFor();
  await picture(fake, "16-signed-out");
  assert.equal(await fake.page.locator(".window").evaluate((element: Element) => getComputedStyle(element).backgroundColor), "rgb(12, 31, 26)", "solid where Windows shows no glass");
  await fake.page.getByRole("button", { name: "Maximise" }).click();
  assert.equal(commands(fake).at(-1), "maximise_main");
});

test("in a small window, everything can still be reached", async () => {
  const fake = await open("main", signedIn, { width: 960, height: 460 });
  const { page } = fake;
  await page.getByRole("button", { name: "Change" }).click();
  await page.keyboard.press("Tab");
  const orb = page.getByRole("img", { name: "Ready" });
  await orb.scrollIntoViewIfNeeded();
  assert.ok((await orb.boundingBox()).y >= 48, "the top is not cut off");
  await page.getByText("specification 1.1").scrollIntoViewIfNeeded();
  assert.ok((await page.getByText("specification 1.1").boundingBox()).y < 440);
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
  assert.deepEqual(commands(fake), ["drag_orb", "drop_orb"]);
  await fake.tell({ kind: "state", state: { ...signedIn, online: false } });
  await page.getByRole("button", { name: "Beckon is offline" }).waitFor();
  await picture(fake, "14-orb-offline");
  assert.deepEqual(fake.complaints, []);
});

test("the title bar is one that Windows knows, except for its buttons", async () => {
  const fake = await open("main", signedIn, MAIN);
  const { page } = fake;
  await page.getByRole("heading", { name: "Beckon is ready" }).waitFor();
  const region = (selector: string) => page.locator(selector).evaluate((element: Element) => getComputedStyle(element).getPropertyValue("app-region") || getComputedStyle(element).getPropertyValue("-webkit-app-region"));
  assert.deepEqual([await region(".titlebar"), await region(".titlebar div")], ["drag", "no-drag"]);
  for (const [name, command] of [["Minimise", "minimise_main"], ["Maximise", "maximise_main"], ["Close to tray", "close_main"]]) {
    await page.getByRole("button", { name }).click();
    assert.equal(commands(fake).at(-1), command);
  }
});

test("with high contrast, the logo and the lines can be seen", async () => {
  const fake = await open("main", signedIn, MAIN, {}, { forcedColors: "active", colorScheme: "light" });
  const { page } = fake;
  await page.getByRole("heading", { name: "Beckon is ready" }).waitFor();
  const style = (selector: string, name: string) => page.locator(selector).first().evaluate((element: Element, property: string) => getComputedStyle(element).getPropertyValue(property), name);
  assert.equal(await style(".window", "background-color"), "rgb(12, 31, 26)");
  assert.deepEqual([await style("h1", "color"), await style(".button", "border-top-color")], ["rgb(244, 241, 232)", "rgb(244, 241, 232)"]);
  await picture(fake, "17-high-contrast");
});

test("the orb does not jump when an answer comes quickly", async () => {
  const fake = await open("quick-bar", signedIn, { width: 760, height: 300 });
  const { page } = fake;
  await page.getByRole("textbox").waitFor();
  // How high the middle bar of the orb is in each picture.
  await page.evaluate(() => {
    const heights: number[] = [];
    (window as unknown as { heights: number[] }).heights = heights;
    const context = document.querySelector("canvas")!.getContext("2d")!;
    const round = context.roundRect.bind(context);
    let count = 0;
    context.roundRect = ((x: number, y: number, width: number, height: number, radii: number) => { if (count % 3 === 1) heights.push(height); count += 1; round(x, y, width, height, radii); }) as typeof context.roundRect;
  });
  await page.getByRole("textbox").fill("Hello");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(80);
  await fake.tell({ kind: "answer", text: "Done." });
  await page.waitForTimeout(500);
  const heights = await page.evaluate(() => (window as unknown as { heights: number[] }).heights) as number[];
  const steps = heights.slice(1).map((height, i) => Math.abs(height - heights[i]!));
  assert.ok(heights.length > 15 && Math.max(...steps) < 25, `the largest step is ${Math.max(...steps).toFixed(1)} of ${Math.max(...heights).toFixed(0)}`);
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
  const fake = await open("quick-bar", signedIn, { width: 760, height: 300 }, {}, { reducedMotion: "reduce" });
  const { page } = fake;
  await fake.tell({ kind: "opened", longest_answer: 220 });
  await page.waitForTimeout(400);
  const look = () => page.evaluate(() => document.querySelector("canvas")!.toDataURL()) as Promise<string>;
  const before = await look();
  await page.waitForTimeout(1_200);
  assert.equal(await look(), before);
  await page.getByRole("textbox").fill("Hello");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  assert.notEqual(await look(), before, "it is working");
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

});
