/**
 * Tries the installed app on a real Windows with real key presses, as a user without administrator rights. It takes a picture
 * of every step and measures what the specification sets limits for.
 *
 *   node test/on-windows/try.ts path/to/setup.exe folder/for/pictures
 *
 * prepare.ps1 has to run first. It is made for the machines of GitHub and changes the PC, so do not run it on your own.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer as createSecureServer } from "node:tls";

/** Playwright is installed on the machine and not a package of this project, so its types are not known here. */
type Page = any;
const { chromium } = createRequire(import.meta.url)("playwright-core") as Page;

const [setup, pictures] = [resolve(process.argv[2]!), resolve(process.argv[3]!)];
const HERE = import.meta.dirname;
const PROFILE = "C:\\Users\\asha";
const APP = `${PROFILE}\\AppData\\Local\\Beckon\\beckon.exe`;
const DATA = `${PROFILE}\\AppData\\Local\\in.jainavinfotech.beckon`;
const [ENTER, SHIFT, CTRL, ALT, SPACE, ESCAPE, J, F4] = [0x0d, 0x10, 0x11, 0x12, 0x20, 0x1b, 0x4a, 0x73];
const TALK = [ALT, SHIFT, SPACE];
mkdirSync(pictures, { recursive: true });

// Helpers.

interface Seen { handle: number; title: string; process: string; left: number; top: number; right: number; bottom: number; visible: boolean; style: number }

/** The job runs in PowerShell 7, whose modules the older one of Windows cannot load. Without this variable, it takes its own. */
const { PSModulePath: _, ...env } = process.env;
const POWERSHELL = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];

const helper = spawn("powershell", [...POWERSHELL, join(HERE, "hands.ps1")], { stdio: ["pipe", "pipe", "inherit"], env });
const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
/** What happens stands in the log of GitHub and beside the pictures. */
const say = (text: string): void => { console.log(text); appendFileSync(join(pictures, "trial.txt"), `${text}\n`); };

/** Asks the helper to do something. The questions run one after the other. */
let turn: Promise<unknown> = Promise.resolve();
const hands = <T = boolean>(what: string, more: Record<string, unknown> = {}): Promise<T> => {
  const mine = turn.then(async () => {
    helper.stdin.write(`${JSON.stringify({ do: what, ...more })}\n`);
    const { value } = await lines.next();
    const { answer, error } = JSON.parse(value as string) as { answer: T; error?: string };
    if (error) throw new Error(`hands: ${what}: ${error}`);
    return answer;
  });
  turn = mine.catch(() => undefined);
  return mine;
};

const until = async <T>(what: string, look: () => Promise<T | undefined | false>, seconds = 15): Promise<T> => {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (performance.now() > end) throw new Error(`waited ${seconds} s for: ${what}`);
    await sleep(50);
  }
};

const asUser = (program: string, given = "", wait = true): number | null =>
  spawnSync("powershell", [...POWERSHELL, join(HERE, "as-user.ps1"), "-Program", program, ...(given ? ["-Arguments", given] : []), ...(wait ? [] : ["-NoWait"])], { stdio: "inherit", env }).status;

const windows = async (): Promise<Seen[]> => (await hands<Seen[] | null>("windows", { process: "beckon" })) ?? [];
const windowNamed = async (title: string, visible = true): Promise<Seen | undefined> => (await windows()).find((window) => window.title === title && window.visible === visible);
/** The small windows and the main one have the same name for people. They differ in their size. */
const orb = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.right - w.left === 92 && w.bottom - w.top === 92 && w.left > -20_000);
const mainWindow = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.right - w.left >= 960);
const nudge = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.bottom - w.top < 80 && w.left > -20_000 && w.right - w.left > 100);
const bar = (visible = true): Promise<Seen | undefined> => windowNamed("Beckon quick bar", visible);
const middle = (window: Seen): { x: number; y: number } => ({ x: Math.round((window.left + window.right) / 2), y: Math.round((window.top + window.bottom) / 2) });

/** Around the circle of the orb, one sees only the desktop: no frame and no title bar of its window. */
const orbIsClean = async (): Promise<void> => {
  const window = (await orb())!;
  const { x, y } = middle(window);
  for (const [name, inside, beside] of [["above", [x, window.top + 2], [x, window.top - 3]], ["on the left", [window.left + 2, y], [window.left - 3, y]]] as const) {
    const [one, other] = [await hands<number[]>("pixel", { x: inside[0], y: inside[1] }), await hands<number[]>("pixel", { x: beside[0], y: beside[1] })];
    assert.ok(one.every((value, i) => Math.abs(value - other[i]!) < 40), `${name} of the orb: ${one} and beside it ${other}`);
  }
};

let number = 0;
const picture = async (name: string): Promise<void> => {
  await sleep(350);
  number += 1;
  await hands("picture", { file: join(pictures, `${String(number).padStart(2, "0")}-${name}.png`), left: 0, top: 0, width: 1920, height: 1080 });
};

let browser: Page;
/** As long as Playwright listens, the pages of hidden windows stay awake. So it goes before anything is measured. */
const letGo = async (): Promise<void> => {
  await browser?.close().catch(() => undefined);
  browser = undefined;
  await sleep(500);
};
/** The page in one of the windows, for reading and for clicking on what has a name. */
const page = (name: string): Promise<Page> => until(`the page ${name}`, async () => {
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP("http://127.0.0.1:9222").catch(() => undefined);
  return browser?.contexts().flatMap((context: Page) => context.pages()).find((p: Page) => p.url().endsWith(`/${name}.html`));
});

let server: { process: ChildProcess; url: string; control: string };
const control = async (path: string, body: unknown = {}): Promise<any> => (await fetch(server.control + path, { method: "POST", body: JSON.stringify(body) })).json();
const codeFor = async (email: string): Promise<string> => {
  const mails = (await control("/mails")) as { to: string; subject: string }[];
  return mails.findLast((mail) => mail.to === email && /^\d{6}/.test(mail.subject))!.subject.slice(0, 6);
};

const start = async (): Promise<void> => {
  assert.equal(asUser(APP, "", false), 0);
};
/** How long it took from the start of the app until now. */
const age = async (): Promise<number> => Date.now() - (await hands<number>("started", { process: "beckon" }));
const stop = async (): Promise<void> => {
  await letGo();
  spawnSync("taskkill", ["/F", "/T", "/IM", "beckon.exe"], { stdio: "ignore" });
  await until("the app to end", async () => (await windows()).length === 0);
  await sleep(1_000);
};

const measures: Record<string, unknown> = {};
let failed = 0;
let installing = false;
const step = async (name: string, work: () => Promise<void>): Promise<void> => {
  const began = performance.now();
  try {
    await work();
    say(`ok      ${name} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed += 1;
    await hands("press", { keys: [ESCAPE], hold: 30 }).catch(() => undefined); // so that an open menu does not spoil the next step
    say(`FAILED  ${name}: ${(error as Error).stack}`);
    await picture(`failed-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`).catch((e: unknown) => say(`        no picture: ${String(e)}`));
    // Without the app there is nothing to try.
    if (!existsSync(APP) && installing) process.exit(1);
  }
};

// The test.

const EMAIL = "asha@example.com";

await step("the user has no administrator rights", async () => {
  assert.notEqual(asUser("cmd.exe", "/c mkdir \"C:\\Program Files\\beckon-test\""), 0);
  assert.ok(!existsSync("C:\\Program Files\\beckon-test"));
});

await step("the installer needs no administrator", async () => {
  installing = true;
  const installer = readFileSync(setup);
  assert.ok(installer.includes('level="asInvoker"') && !installer.includes("requireAdministrator"));
  measures["installer_mb"] = +(statSync(setup).size / 1024 / 1024).toFixed(1);
  // Somewhere the user can read it.
  copyFileSync(setup, "C:\\Users\\Public\\setup.exe");
  const began = performance.now();
  assert.equal(asUser("C:\\Users\\Public\\setup.exe", "/S"), 0);
  measures["install_seconds"] = +((performance.now() - began) / 1000).toFixed(1);
  assert.ok(existsSync(APP), "installed for this user");
  assert.ok(!existsSync("C:\\Program Files\\Beckon") && !existsSync("C:\\Program Files (x86)\\Beckon"));
  const machineWide = spawnSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "/s", "/f", "Beckon", "/d"], { encoding: "utf8" });
  assert.ok(!/DisplayName\s+REG_SZ\s+Beckon/.test(machineWide.stdout));
});

await step("the test server starts", async () => {
  const process_ = spawn("node", [join(HERE, "../../core/tests/server.ts")], { stdio: ["pipe", "pipe", "inherit"] });
  const { value } = await createInterface({ input: process_.stdout! })[Symbol.asyncIterator]().next();
  server = { process: process_, ...(JSON.parse(value as string) as { url: string; control: string }) };
  // The app calls it by its real name, with the certificate from prepare.ps1. On the real server, Caddy stands in this place.
  const port = Number(new URL(server.url).port);
  const files = (name: string): Buffer => readFileSync(`C:\\beckon-test\\${name}.pem`);
  const front = createSecureServer({ cert: files("server"), key: files("server-key") }, (socket) => {
    const onward = connect(port, "127.0.0.1");
    socket.pipe(onward).pipe(socket);
    for (const [one, other] of [[socket, onward], [onward, socket]] as const) one.on("error", () => other.destroy()).on("close", () => other.destroy());
  });
  front.on("tlsClientError", (error) => say(`        ${String(error)}`));
  await new Promise<void>((resolve, reject) => { front.on("error", reject).listen(443, "127.0.0.1", resolve); });
});

await step("the first start shows where one signs in", async () => {
  assert.ok(await hands("animate"));
  await start();
  await until("the main window", mainWindow, 30);
  measures["very_first_start_to_window_ms"] = await age();
  const main = await page("main");
  await main.getByRole("heading", { name: "Welcome to Beckon" }).waitFor({ timeout: 15_000 });
  await main.getByText("18 or older").waitFor();
  assert.equal(await main.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), false, "the orb moves, as on most PCs");
  assert.equal(await orb(), undefined, "nobody is signed in, so there is no orb yet");
  const { left, bottom } = (await mainWindow())!;
  assert.deepEqual(await hands("pixel", { x: left + 40, y: bottom - 40 }), [12, 31, 26], "the window is solid, so its text can be read in front of everything");
  await picture("sign-in");
});

const signIn = async (main: Page): Promise<void> => {
  await main.getByRole("button", { name: "Continue with email" }).click();
  await main.getByLabel("Email address").waitFor();
  // Real keys, so that the test finds out whether the window has the focus.
  await hands("type", { text: EMAIL });
  await until("the address in the field", async () => (await main.getByLabel("Email address").inputValue()) === EMAIL, 5);
  await main.getByRole("button", { name: "Send the code" }).click();
  await main.getByLabel("Code with six digits").waitFor();
  await hands("type", { text: await codeFor(EMAIL) });
  await main.getByRole("button", { name: "Sign in" }).click();
};

await step("signing in with a code from the email", async () => {
  const main = await page("main");
  const { left, top } = (await mainWindow())!;
  await hands("click", { x: left + 300, y: top + 24, times: 1 });
  await signIn(main);
  await main.getByRole("heading", { name: "How do you want to call Sterling?" }).waitFor({ timeout: 15_000 });
  await main.locator("kbd", { hasText: "Shift" }).waitFor();
  await until("the orb", orb);
  await picture("signed-in");
});

await step("the orb stands where the design has it, and never in the list of Alt + Tab", async () => {
  const { left, top, right, bottom, style } = (await orb())!;
  assert.deepEqual([left + 8, top + 8, right - 8, bottom - 8], [1920 - 28 - 76, 1080 - 72 - 76, 1920 - 28, 1080 - 72]);
  assert.ok(style & 0x08000000, "it never takes the focus");
  assert.ok(style & 0x80 && !(style & 0x40000), "a tool window");
  await orbIsClean();
});

let notepad: Seen;
const inNotepad = async (): Promise<boolean> => (await hands<Seen>("foreground")).handle === notepad.handle;

await step("the main window closes, and the orb stays", async () => {
  await (await page("main")).getByRole("button", { name: "Done" }).click();
  await until("the main window to go", async () => !(await mainWindow()));
  assert.ok(await orb());
  // Another program of the same user. One of the administrator would not let itself be put aside so easily.
  asUser("notepad.exe", "", false);
  notepad = await until("Notepad", async () => ((await hands<Seen[] | null>("windows", { process: "notepad" })) ?? []).find((w) => w.visible && w.right - w.left > 200));
  await hands("front", { handle: notepad.handle });
  await hands("click", { ...middle(notepad), times: 1 });
  await until("Notepad in front", inNotepad);
});

await step("the shortcut opens the quick bar, and one can type at once", async () => {
  await hands("point", { x: 960, y: 700 });
  await letGo();
  let flickers = 0;
  const times: { seen: number; full: number }[] = [];
  for (let i = 0; i < 6; i += 1) {
    // Under this place there is the white Notepad. The bar fades in, so it only ever gets darker there.
    const looks = await hands<number[][]>("watch", { keys: TALK, x: 960, y: 310 });
    say(`        ${looks.map(([time, ...color]) => `${time} ms: ${color}`).join("   ")}`);
    const light = looks.map(([, red, green, blue]) => red! + green! + blue!);
    assert.ok(light.length > 1 && light.at(-1)! < 120, "the bar is there");
    times.push({ seen: looks[1]![0]!, full: looks.at(-1)![0]! });
    if (!light.every((now, n) => n === 0 || now < light[n - 1]! + 9)) flickers += 1;
    await sleep(300);
    if (i < 5) {
      await hands("press", { keys: [ESCAPE], hold: 30 });
      await until("the bar to go", async () => !(await bar()));
      await until("Notepad in front again", inNotepad);
      await sleep(300);
    }
  }
  measures["shortcut_to_first_sight_ms"] = times.map((time) => time.seen);
  measures["shortcut_to_full_ms"] = times.map((time) => time.full);
  assert.equal(flickers, 0, "it never shows an old picture first");
  const open = (await bar())!;
  assert.deepEqual([open.left, open.top, open.right, open.bottom], [580, 302, 1340, 378]);
  assert.equal((await hands<Seen>("foreground")).title, "Beckon quick bar");
  await hands("type", { text: "Chrome kholo" });
  const quickBar = await page("quick-bar");
  await until("the words in the bar", async () => (await quickBar.getByRole("textbox").inputValue()) === "Chrome kholo", 5);
  await picture("quick-bar");
});

await step("the answer of the server comes under the bar", async () => {
  await hands("press", { keys: [0x0d], hold: 30 });
  await (await page("quick-bar")).getByRole("status").getByText("can't answer yet").waitFor({ timeout: 10_000 });
  await until("the window to grow", async () => { const now = await bar(); return now && now.bottom - now.top > 140; });
  await picture("answer");
});

await step("Escape closes it and gives the focus back", async () => {
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
  await until("Notepad in front again", inNotepad);
});

await step("whoever types right after the shortcut loses no letter", async () => {
  for (let i = 0; i < 3; i += 1) {
    await hands("press", { keys: TALK, hold: 40 });
    await hands("type", { text: "open chrome" });
    await until("all letters", async () => (await (await page("quick-bar")).getByRole("textbox").inputValue()) === "open chrome", 3);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await until("the bar to go", async () => !(await bar()));
    await until("Notepad in front again", inNotepad);
  }
});

await step("Alt + F4 closes it too, and it opens again", async () => {
  for (let i = 0; i < 2; i += 1) {
    await hands("press", { keys: TALK, hold: 60 });
    await until("the bar", bar, 5);
    await until("the bar in front", async () => (await hands<Seen>("foreground")).title === "Beckon quick bar", 5);
    await hands("press", { keys: [ALT, F4], hold: 40 });
    await until("the bar to go", async () => !(await bar()), 5);
  }
});

await step("a click elsewhere closes the bar, and what was typed is kept", async () => {
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar);
  await sleep(300);
  await hands("type", { text: "half a sentence" });
  await hands("click", { ...middle(notepad), times: 1 });
  await until("the bar to go", async () => !(await bar()), 5);
  assert.ok(await inNotepad());
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar);
  await until("the words", async () => (await (await page("quick-bar")).getByRole("textbox").inputValue()) === "half a sentence", 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
});

await step("near the top of the screen, the bar gives way", async () => {
  await hands("point", { x: 960, y: 100 });
  await hands("press", { keys: TALK, hold: 60 });
  assert.equal((await until("the bar", bar)).top, 540);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
});

await step("the right Alt key of other keyboards opens it too", async () => {
  await hands("point", { x: 960, y: 700 });
  await hands("press", { keys: [CTRL, ALT, SHIFT, SPACE], hold: 60 });
  await until("the bar", bar, 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
});

await step("the shortcut does not switch the keyboard language, although Alt and Shift alone do", async () => {
  await until("Notepad in front", inNotepad);
  const [ENGLISH, HINDI] = [0x409, 0x439];
  assert.ok(await hands("add_language", { layout: "00000439" }));
  const language = () => hands<number>("language");
  const toggle = () => hands("press_and_release", { down: [ALT, SHIFT], up: [SHIFT, ALT], hold: 40 });
  assert.equal(await language(), ENGLISH);
  await toggle();
  const switches = await until("the other language", async () => (await language()) === HINDI, 3).catch(() => false);
  measures["alt_and_shift_alone_switch_the_language"] = switches;
  if (switches) { await toggle(); await until("English again", async () => (await language()) === ENGLISH, 3); }
  // Tapped and held, and let go in every order that fingers do it.
  for (const hold of [40, 700]) for (const up of [[SPACE, SHIFT, ALT], [SPACE, ALT, SHIFT], [ALT, SHIFT, SPACE], [ALT, SPACE, SHIFT], [SHIFT, ALT, SPACE], [SHIFT, SPACE, ALT]]) for (const down of [TALK, [SHIFT, ALT, SPACE]]) {
    await hands("press_and_release", { down, up, hold });
    await until("the bar", bar, 5);
    await sleep(200);
    assert.equal(await language(), ENGLISH, `in the bar, held for ${hold} ms`);
    assert.equal(await (await page("quick-bar")).getByRole("textbox").inputValue(), "", "no space was typed");
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await until("the bar to go", async () => !(await bar()));
    await until("Notepad in front again", inNotepad, 5);
    assert.equal(await language(), ENGLISH, `in Notepad, held for ${hold} ms`);
  }
});

await step("a click on the orb opens the bar", async () => {
  await until("Notepad in front", inNotepad);
  await hands("point", middle((await orb())!));
  await sleep(300);
  assert.ok(await inNotepad(), "pointing at the orb takes nothing away");
  await hands("click", { ...middle((await orb())!), times: 1 });
  await until("the bar", bar);
  await until("the bar in front", async () => (await hands<Seen>("foreground")).title === "Beckon quick bar", 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
  await until("Notepad in front again", inNotepad, 5);
});

await step("a double click on the orb opens the main window", async () => {
  await sleep(700); // or the click of the step before would count as the first one
  await hands("click", { ...middle((await orb())!), times: 2 });
  await until("the main window", mainWindow);
  await (await page("main")).getByRole("heading", { name: "Beckon is ready" }).waitFor({ timeout: 10_000 });
  await until("the bar to go", async () => !(await bar()));
  await picture("main-window");
  await orbIsClean();
  const { left, top } = (await mainWindow())!;
  assert.deepEqual(await hands<number[]>("pixel", { x: left + 40, y: top + 600 }), [12, 31, 26], "solid, because this PC has no graphics card and shows no glass");
});

const closeMain = async (): Promise<void> => {
  await (await page("main")).getByRole("button", { name: "Close to tray" }).click();
  await until("the main window to go", async () => !(await mainWindow()));
};
const openMain = async (): Promise<Page> => {
  await sleep(700);
  await hands("click", { ...middle((await orb())!), times: 2 });
  await until("the main window", mainWindow);
  const main = await page("main");
  await main.getByRole("heading", { name: "Beckon is ready" }).waitFor({ timeout: 10_000 });
  return main;
};

await step("the main window comes back as it was, again and again", async () => {
  const size = ({ left, top, right, bottom }: Seen): number[] => [left, top, right - left, bottom - top];
  const first = size((await mainWindow())!);
  for (let i = 0; i < 3; i += 1) {
    await closeMain();
    await openMain();
    assert.deepEqual(size((await mainWindow())!), first);
  }
});

await step("it can be moved by its title bar, also after a short tap on it", async () => {
  const { left, top } = (await mainWindow())!;
  await hands("click", { x: left + 300, y: top + 24, times: 1 });
  await sleep(700);
  await hands("drag", { x: left + 300, y: top + 24, to_x: left + 340, to_y: top + 64 });
  await sleep(300);
  const now = (await mainWindow())!;
  assert.ok(Math.abs(now.left - left - 40) < 12 && Math.abs(now.top - top - 40) < 12, `${left}, ${top} and then ${now.left}, ${now.top}`);
});

await step("while the recorder waits or its window is closed, the present shortcut works elsewhere", async () => {
  await (await page("main")).getByRole("button", { name: "Change" }).click();
  // As long as Playwright listens, a page believes that it always has the focus.
  await letGo();
  await hands("front", { handle: notepad.handle });
  await until("Notepad in front", inNotepad);
  await sleep(300);
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar, 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
  await closeMain();
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar, 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
  await openMain();
});

await step("the recorder warns of a shortcut that another app has", async () => {
  const main = await page("main");
  assert.ok(await hands("take", { modifiers: 3, key: J }));
  await main.getByRole("button", { name: "Change" }).click();
  await main.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await main.getByText("Ctrl + Alt + J is used by another app").waitFor({ timeout: 5_000 });
  await picture("recorder-taken");
  assert.ok(await hands("give_back"));
  await main.getByRole("button", { name: "Cancel" }).click();
});

await step("the recorder takes a new shortcut", async () => {
  const main = await page("main");
  await main.getByRole("button", { name: "Change" }).click();
  await main.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: TALK, hold: 60 });
  await main.locator(".recorder kbd", { hasText: "Space" }).waitFor({ timeout: 5_000 });
  assert.equal(await bar(), undefined, "the present shortcut sleeps meanwhile");
  await hands("press", { keys: [CTRL, ALT, SPACE], hold: 60 });
  await main.getByText("Claude").waitFor({ timeout: 5_000 });
  await picture("recorder-warning");
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await main.locator("kbd", { hasText: "J" }).waitFor({ timeout: 5_000 });
  await main.getByRole("button", { name: "Use this shortcut" }).click();
  await main.getByRole("button", { name: "Change" }).waitFor({ timeout: 5_000 });
  await closeMain();
  await hands("press", { keys: TALK, hold: 60 });
  await sleep(500);
  assert.equal(await bar(), undefined, "the old one is free again");
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await until("the bar", bar);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));

  // And back to the one that Beckon comes with, which Windows would like to keep for the menu of the window.
  const again = await openMain();
  await again.getByRole("button", { name: "Change" }).click();
  await again.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: TALK, hold: 60 });
  await again.locator(".recorder kbd", { hasText: "Space" }).waitFor({ timeout: 5_000 });
  await again.getByRole("button", { name: "Use this shortcut" }).click();
  await again.getByRole("button", { name: "Change" }).waitFor({ timeout: 5_000 });
  await closeMain();
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));

  // The other one once more, for the steps that follow.
  const last = await openMain();
  await last.getByRole("button", { name: "Change" }).click();
  await last.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await last.locator(".recorder kbd", { hasText: "J" }).waitFor({ timeout: 5_000 });
  await last.getByRole("button", { name: "Use this shortcut" }).click();
  await last.getByRole("button", { name: "Change" }).waitFor({ timeout: 5_000 });
  await closeMain();
});

await step("the orb can be dragged", async () => {
  const before = (await orb())!;
  // The taskbar of this machine belongs to an administrator. While it is in front, Windows does not say that the button is down.
  await hands("click", { x: 1200, y: 1060, times: 1 });
  await hands("drag", { ...middle(before), to_x: 700, to_y: 500 });
  await sleep(500);
  const half = middle((await orb())!);
  assert.ok(Math.abs(half.x - 700) < 12 && Math.abs(half.y - 500) < 12, `with an administrator's program in front: ${half.x}, ${half.y}`);
  await hands("front", { handle: notepad.handle });
  await hands("drag", { ...half, to_x: 400, to_y: 300 });
  await sleep(900);
  const { x, y } = middle((await orb())!);
  assert.ok(Math.abs(x - 400) < 12 && Math.abs(y - 300) < 12, `${x}, ${y}`);
  assert.equal(await bar(), undefined, "dragging is no click");
  await picture("orb-moved");
  await orbIsClean();
});

await step("while an administrator's program is in front, the orb and the shortcut open the bar for typing", async () => {
  const ways: [string, () => Promise<unknown>][] = [
    ["the orb", async () => hands("click", { ...middle((await orb())!), times: 1 })],
    ["the shortcut", () => hands("press", { keys: [CTRL, ALT, J], hold: 60 })],
  ];
  for (const [name, open] of ways) {
    await sleep(700);
    await hands("click", { x: 1200, y: 1060, times: 1 }); // the taskbar
    await sleep(200);
    await open();
    await until(`the bar, by ${name}`, bar, 5);
    await until(`the bar in front, by ${name}`, async () => (await hands<Seen>("foreground")).title === "Beckon quick bar", 3);
    await hands("type", { text: "hello" });
    await until(`the words, by ${name}`, async () => (await (await page("quick-bar")).getByRole("textbox").inputValue()) === "hello", 3);
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await until("the bar to go", async () => !(await bar()));
  }
  await hands("front", { handle: notepad.handle });
});

await step("what the app needs while it does nothing", async () => {
  await letGo();
  await sleep(6_000);
  interface Use { processes: number; private_mb: number; cpu_seconds: number; cores: number }
  const first = await hands<Use>("measure", { process: "beckon" });
  await sleep(20_000);
  const second = await hands<Use>("measure", { process: "beckon" });
  measures["idle_private_mb"] = second.private_mb;
  measures["idle_processes"] = second.processes;
  measures["idle_cpu_percent_of_pc"] = +((second.cpu_seconds - first.cpu_seconds) / 20 / second.cores * 100).toFixed(2);
});

await step("the icon beside the clock opens the main window, and ends the app", async () => {
  await stop();
  // The taskbar of this machine belongs to the administrator and takes icons from nobody else. So the app runs as this one here.
  spawn(APP, { detached: true, stdio: "ignore" }).unref();
  await until("the main window", mainWindow, 30);
  await closeMain();
  type Spot = { x: number; y: number };
  const find = async (name: string): Promise<Spot | undefined> => (await hands<Spot | null>("find", { name })) ?? undefined;
  // Windows hides new icons behind a little arrow, and a user can take them out.
  say(`        icons of the app: ${(await hands<string[]>("show_icon", { program: "beckon.exe" })).join(", ")}`);
  const icon = await until("the icon", () => find("Beckon"), 8).catch(async (error: unknown) => { say(`        in the taskbar: ${(await hands<string[]>("taskbar")).join(" | ")}`); throw error; });
  await picture("tray");
  await hands("click", { ...icon, times: 1 });
  await until("the main window", mainWindow, 5);
  await closeMain();
  await hands("right_click", icon);
  const quit = await until("the menu", () => find("Quit Beckon"), 5);
  await picture("tray-menu");
  await hands("click", { ...quit, times: 1 });
  await until("the app to end", async () => !spawnSync("tasklist", ["/FI", "IMAGENAME eq beckon.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout.includes("beckon.exe"), 5);
});

await step("after a restart the user is still signed in, and the orb is where it was", async () => {
  await stop();
  // Somebody else has the shortcut now.
  assert.ok(await hands("take", { modifiers: 3, key: J }));
  // Once as after the PC was switched on, when everything has to come from the disk, and once more as usual. The icon beside the
  // clock is there from the moment that the app writes down its start.
  for (const kind of ["cold", "warm"]) {
    if (kind === "cold") assert.ok(await hands("forget_files"));
    else await stop();
    await start();
    await until("the orb", orb, 60);
    measures[`${kind}_start_to_orb_ms`] = await age();
    const written = readFileSync(`${DATA}\\beckon.log`, "utf8").split("\n").findLast((line) => line.includes("app.started"))!;
    measures[`${kind}_start_to_icon_ms`] = Date.parse(written.split(" ")[0]!) - (await hands<number>("started", { process: "beckon" }));
  }
  const { x, y } = middle((await orb())!);
  assert.ok(Math.abs(x - 400) < 12 && Math.abs(y - 300) < 12, `${x}, ${y}`);
  await (await page("main")).getByRole("heading", { name: "Beckon is ready" }).waitFor({ timeout: 15_000 });
});

await step("a bubble says that another app has the shortcut", async () => {
  const bubble = await until("the bubble", nudge);
  const beside = (await orb())!;
  assert.equal(bubble.left, beside.right + 4, "on the right, because there is no room on the left");
  await (await page("main")).getByText("Ctrl + Alt + J is used by another app").waitFor();
  await picture("shortcut-taken");
  assert.ok(await hands("give_back"));
});

await step("a second start only brings the first one to the front", async () => {
  await closeMain();
  const count = (await hands<{ processes: number }>("measure", { process: "beckon" })).processes;
  await start();
  await until("the main window", mainWindow);
  await sleep(1_500);
  const { stdout } = spawnSync("tasklist", ["/FI", "IMAGENAME eq beckon.exe", "/FO", "CSV", "/NH"], { encoding: "utf8" });
  assert.equal(stdout.trim().split("\n").length, 1, stdout);
  assert.ok(count > 0);
});

const elsewhere = async (path: string, body: unknown): Promise<any> => {
  const response = await fetch(server.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.ok(response.ok, `${path}: ${response.status}`);
  return response.json();
};

await step("when Beckon moves to another PC, this one says so", async () => {
  await control("/sql", { text: "UPDATE email_codes SET created_at = created_at - interval '2 hours'" });
  const { code_id } = await elsewhere("/v1/auth/email/start", { email: EMAIL });
  const device = { installation: "another-installation-1", kind: "pc", platform: "windows", name: "HOME-PC", app_version: "0.1.0" };
  const { ticket, other_device } = await elsewhere("/v1/auth/email/verify", { code_id, code: await codeFor(EMAIL), device, adult_confirmed: true });
  measures["computer_name_reached_the_server"] = other_device.length > 0;
  await elsewhere("/v1/devices", { ticket });
  const main = await page("main");
  await main.getByRole("alert").getByText("You were signed out on this PC").waitFor({ timeout: 15_000 });
  await until("the orb to go", async () => !(await orb()));
  await picture("signed-out");
});

await step("signing in with Google goes through the browser, and moving back asks first", async () => {
  const main = await page("main");
  await main.getByRole("button", { name: "Continue with Google" }).click();
  // The browser gets the address of Google's page. That page cannot be reached from here (prepare.ps1), and the test does what
  // it would do: it sends the browser back to the app with a code.
  const address = await until("the browser", async () => (await hands<string | null>("opened", { start: "https://accounts.google.com/" })) ?? undefined, 30);
  await picture("browser");
  const asked = new URL(address).searchParams;
  const { code } = await control("/google", { sub: "asha-at-google", email: EMAIL, hd: "example.com", given_name: "Asha", nonce: asked.get("nonce") });
  const back = await fetch(`${asked.get("redirect_uri")}?${new URLSearchParams({ state: asked.get("state")!, iss: "https://accounts.google.com", code })}`);
  assert.ok(back.ok, `the app answers the browser: ${back.status}`);
  await main.getByRole("heading", { name: "Move Beckon to this PC?" }).waitFor({ timeout: 15_000 });
  measures["after_google_the_app_is_in_front"] = (await hands<Seen>("foreground")).process === "beckon";
  spawnSync("taskkill", ["/F", "/T", "/IM", "msedge.exe"], { stdio: "ignore" });
  await main.getByText("in use on HOME-PC").waitFor();
  await picture("move");
  await main.getByRole("button", { name: "Move it to this PC" }).click();
  await until("the orb", orb);
});

await step("a newer installer goes over the running app, and the user is still signed in", async () => {
  await letGo();
  const installer = async (): Promise<Seen | undefined> => ((await hands<Seen[] | null>("windows", { process: "setup" })) ?? []).find((w) => w.visible && w.right - w.left > 200);
  assert.equal(asUser("C:\\Users\\Public\\setup.exe", "", false), 0);
  const { left, right, top } = await until("the installer", installer, 30);
  await hands("click", { x: Math.round((left + right) / 2), y: top + 12, times: 1 });
  // As somebody does who changes nothing: Enter on every page, and also when it asks whether it may end the app.
  for (let page = 1; await installer(); page += 1) {
    assert.ok(page < 15, "the installer comes to an end");
    await picture(`installer-page-${page}`);
    if (await installer()) await hands("press", { keys: [ENTER], hold: 30 });
    await sleep(1_500);
  }
  await stop();
  await start();
  await until("the orb", orb, 60);
});

await step("the log says nothing about the user", async () => {
  const log = readFileSync(`${DATA}\\beckon.log`, "utf8");
  assert.ok(log.includes("sign_in.done") && log.includes("link.online") && log.includes("shortcut.taken"));
  assert.ok(!/asha|example\.com|kholo|half a sentence|HOME-PC/.test(log), "no address, no name and no text");
  writeFileSync(join(pictures, "beckon.log"), log);
});

await step("the uninstaller leaves nothing behind if the user wants that", async () => {
  installing = false;
  await letGo();
  const keys = (): string => { asUser("cmd.exe", "/c \"cmdkey /list > C:\\Users\\Public\\keys.txt\""); return readFileSync("C:\\Users\\Public\\keys.txt", "latin1"); };
  assert.ok(keys().includes("in.jainavinfotech.beckon"), "the sign-in is in the Credential Manager");
  assert.equal(asUser(`${PROFILE}\\AppData\\Local\\Beckon\\uninstall.exe`, "/S /DELETEAPPDATA"), 0);
  await until("the files to go", async () => !existsSync(APP) && !existsSync(DATA), 30);
  assert.ok(!keys().includes("beckon"), "and the sign-in is gone too");
});

await step("the limits of the specification hold (8.8, 13.10)", async () => {
  const limits: [string, number][] = [["installer_mb", 40], ["shortcut_to_first_sight_ms", 100], ["idle_private_mb", 200], ["idle_cpu_percent_of_pc", 1], ["cold_start_to_icon_ms", 2_000]];
  const beyond = limits.filter(([name, limit]) => !(Math.max(...[measures[name]].flat() as number[]) <= limit));
  assert.deepEqual(beyond.map(([name, limit]) => `${name}: ${String(measures[name])}, and the limit is ${limit}`), []);
});

writeFileSync(join(pictures, "measures.json"), JSON.stringify(measures, null, 2));
say(JSON.stringify(measures, null, 2));
say(failed ? `${failed} steps failed` : "everything works");
helper.kill();
server!?.process.stdin?.end();
spawnSync("taskkill", ["/F", "/T", "/IM", "beckon.exe"], { stdio: "ignore" });
process.exit(failed ? 1 : 0);
