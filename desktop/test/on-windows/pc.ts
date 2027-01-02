/**
 * What the trials on a real Windows have in common (try.ts and talk.ts): real keys and a real mouse, the windows of the app and
 * their pages, the test server in the place of the real one, pictures of every step, and what was measured.
 *
 * A trial is started with the installer and a folder for the pictures. prepare.ps1 has to run first. It is made for the machines
 * of GitHub and changes the PC, so do not run it on your own.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { version } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer as createSecureServer } from "node:tls";

/** Playwright is installed on the machine and not a package of this project, so its types are not known here. */
export type Page = any;
const { chromium } = createRequire(import.meta.url)("playwright-core") as Page;

export const [setup, pictures] = [resolve(process.argv[2]!), resolve(process.argv[3]!)];
export const HERE = import.meta.dirname;
/** Most trials use the app as a user without administrator rights, who has never signed in at the screen. With AS=self, it is the user of the machine, to whom the taskbar and Windows' own services belong. */
export const SELF = process.env["AS"] === "self";
/** The Windows of most people, and not the Server. */
export const WINDOWS_11 = !version().includes("Server");
export const PROFILE = SELF ? process.env["USERPROFILE"]! : "C:\\Users\\asha";
export const APP = `${PROFILE}\\AppData\\Local\\Beckon\\beckon.exe`;
export const DATA = `${PROFILE}\\AppData\\Local\\in.jainavinfotech.beckon`;
export const [BACKSPACE, ENTER, SHIFT, CTRL, ALT, SPACE, ESCAPE, DOWN, J, M, F4] = [0x08, 0x0d, 0x10, 0x11, 0x12, 0x20, 0x1b, 0x28, 0x4a, 0x4d, 0x73] as const;
export const TALK = [ALT, SHIFT, SPACE];
mkdirSync(pictures, { recursive: true });

export interface Seen { handle: number; title: string; process: string; left: number; top: number; right: number; bottom: number; visible: boolean; style: number }

/** The job runs in PowerShell 7, whose modules the older one of Windows cannot load. Without this variable, it takes its own. */
export const { PSModulePath: _, ...env } = process.env;
export const POWERSHELL = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];

const helper = spawn("powershell", [...POWERSHELL, join(HERE, "hands.ps1")], { stdio: ["pipe", "pipe", "inherit"], env });
const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
/** What happens stands in the log of GitHub and beside the pictures. */
export const say = (text: string): void => { console.log(text); appendFileSync(join(pictures, "trial.txt"), `${text}\n`); };

/** Asks the helper to do something. The questions run one after the other. */
let turn: Promise<unknown> = Promise.resolve();
export const hands = <T = boolean>(what: string, more: Record<string, unknown> = {}): Promise<T> => {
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

export const until = async <T>(what: string, look: () => Promise<T | undefined | false>, seconds = 15): Promise<T> => {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (performance.now() > end) throw new Error(`waited ${seconds} s for: ${what}`);
    await sleep(50);
  }
};

const asSelf = (program: string, given: string, wait: boolean): number | null => {
  const options = { stdio: "ignore", env, windowsVerbatimArguments: true, ...(wait ? {} : { detached: true }) } as const;
  if (wait) return spawnSync(program, given ? [given] : [], options).status;
  spawn(program, given ? [given] : [], options).unref();
  return 0;
};
export const asUser = (program: string, given = "", wait = true): number | null =>
  SELF ? asSelf(program, given, wait) : spawnSync("powershell", [...POWERSHELL, join(HERE, "as-user.ps1"), "-Program", program, ...(given ? ["-Arguments", given] : []), ...(wait ? [] : ["-NoWait"])], { stdio: "inherit", env }).status;

/** A window that came to the front, also one that was gone again after a moment. */
export interface Came { at: number; process: string; title: string; kind: string; age: number }
/** Everything that has come to the front since then, in words, and whether it was something else than the app and the window that was there before. */
export const cameToTheFront = async (since: number, before?: Seen): Promise<{ words: string; stranger: boolean }> => {
  const all = (await hands<Came[] | null>("fronts", { since })) ?? [];
  return {
    words: all.map(({ at, process, title, kind, age }) => `${new Date(at).toISOString().slice(11, 23)} ${process || "a program that is gone"} "${title.slice(0, 60)}" (${kind}${age < 0 ? "" : `, its program ${age} ms old`})`).join(" | ") || "nothing",
    stranger: all.some(({ process, title }) => process !== "beckon" && !(before && process === before.process && title === before.title)),
  };
};
export const windows = async (): Promise<Seen[]> => (await hands<Seen[] | null>("windows", { process: "beckon" })) ?? [];
export const windowNamed = async (title: string, visible = true): Promise<Seen | undefined> => (await windows()).find((window) => window.title === title && window.visible === visible);
/** The small windows and the main one have the same name for people. They differ in their size. */
export const orb = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.right - w.left === 92 && w.bottom - w.top === 92 && w.left > -20_000);
export const mainWindow = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.right - w.left >= 960);
export const nudge = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.bottom - w.top < 90 && w.left > -20_000 && w.right - w.left > 100);
/** The card above the orb. */
export const card = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.right - w.left === 432 && w.left > -20_000);
export const chip = async (): Promise<Seen | undefined> => (await windows()).find((w) => w.visible && w.title === "Beckon" && w.bottom - w.top === 56 && w.top === 14 && w.left > -20_000);
export const bar = (visible = true): Promise<Seen | undefined> => windowNamed("Beckon quick bar", visible);
export const middle = (window: Seen): { x: number; y: number } => ({ x: Math.round((window.left + window.right) / 2), y: Math.round((window.top + window.bottom) / 2) });

/** Around the circle of the orb, one sees only the desktop: no frame and no title bar of its window. */
export const orbIsClean = async (): Promise<void> => {
  const window = (await orb())!;
  const { x, y } = middle(window);
  for (const [name, inside, beside] of [["above", [x, window.top + 2], [x, window.top - 3]], ["on the left", [window.left + 2, y], [window.left - 3, y]]] as const) {
    const [one, other] = [await hands<number[]>("pixel", { x: inside[0], y: inside[1] }), await hands<number[]>("pixel", { x: beside[0], y: beside[1] })];
    assert.ok(one.every((value, i) => Math.abs(value - other[i]!) < 40), `${name} of the orb: ${one} and beside it ${other}`);
  }
};

let number = 0;
export const picture = async (name: string): Promise<void> => {
  await sleep(350);
  number += 1;
  await hands("picture", { file: join(pictures, `${String(number).padStart(2, "0")}-${name}.png`), left: 0, top: 0, width: 1920, height: 1080 });
};

let browser: Page;
/** As long as Playwright listens, the pages of hidden windows stay awake. So it goes before anything is measured. */
export const letGo = async (): Promise<void> => {
  await browser?.close().catch(() => undefined);
  browser = undefined;
  await sleep(500);
};
/** The page in one of the windows, for reading and for clicking on what has a name. */
export const page = (name: string): Promise<Page> => until(`the page ${name}`, async () => {
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP("http://127.0.0.1:9222").catch(() => undefined);
  return browser?.contexts().flatMap((context: Page) => context.pages()).find((p: Page) => p.url().endsWith(`/${name}.html`));
});

export let server: { process: ChildProcess; url: string; control: string };
export const control = async (path: string, body: unknown = {}): Promise<any> => {
  const ask = (): Promise<Response> => fetch(server.control + path, { method: "POST", body: JSON.stringify(body) });
  // While the disk has a lot to do, a connection that was not used for a while can break off just when it is used again.
  const answer = await ask().catch(async (error: unknown) => { say(`        once more, because of: ${String((error as Error).cause ?? error)}`); await sleep(500); return ask(); });
  return answer.json();
};
export const codeFor = async (email: string): Promise<string> => {
  const mails = (await control("/mails")) as { to: string; subject: string }[];
  return mails.findLast((mail) => mail.to === email && /^\d{6}/.test(mail.subject))!.subject.slice(0, 6);
};

export const start = async (): Promise<void> => {
  assert.equal(asUser(APP, "", false), 0);
};
/** How long it took from the start of the app until now. */
export const age = async (): Promise<number> => Date.now() - (await hands<number>("started", { process: "beckon" }));
export const stop = async (): Promise<void> => {
  await letGo();
  spawnSync("taskkill", ["/F", "/T", "/IM", "beckon.exe"], { stdio: "ignore" });
  await until("the app to end", async () => (await windows()).length === 0);
  await sleep(1_000);
};

export const measures: Record<string, unknown> = {};
let failed = 0;
/** Without the app there is nothing to try. */
let needed = false;
export const theAppIsNeeded = (now: boolean): void => { needed = now; };
/** For a step without which all others would only wait in vain. */
export const endIfFailed = (): void => { if (failed) finish(); };
export const step = async (name: string, work: () => Promise<void>): Promise<void> => {
  const began = performance.now();
  try {
    await work();
    say(`ok      ${name} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed += 1;
    await hands("press", { keys: [ESCAPE], hold: 30 }).catch(() => undefined); // so that an open menu does not spoil the next step
    say(`FAILED  ${name}: ${(error as Error).stack}`);
    const all = await Promise.all([hands<Seen>("foreground"), hands<Seen[]>("all_windows")]).catch(() => undefined);
    if (all) say(`        in front: ${all[0].process}, "${all[0].title}". All windows: ${all[1].map(({ title, process, left, top, right, bottom }) => `${process} "${title}" ${left},${top} to ${right},${bottom}`).join(" | ")}`);
    say(readFileSync(join(DATA, "beckon.log"), { encoding: "utf8", flag: "a+" }).trimEnd().split("\n").slice(-6).map((line) => `        ${line}`).join("\n"));
    await picture(`failed-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`).catch((e: unknown) => say(`        no picture: ${String(e)}`));
    if (!existsSync(APP) && needed) process.exit(1);
  }
};

/** Starts the real server with a database of its own. The app calls it by its real name, with the certificate from prepare.ps1. On the real server, Caddy stands in this place. */
export const startServer = async (more: Record<string, string> = {}): Promise<void> => {
  const process_ = spawn("node", [join(HERE, "../../core/tests/server.ts")], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...more } });
  const { value } = await createInterface({ input: process_.stdout! })[Symbol.asyncIterator]().next();
  server = { process: process_, ...(JSON.parse(value as string) as { url: string; control: string }) };
  const port = Number(new URL(server.url).port);
  const files = (name: string): Buffer => readFileSync(`C:\\beckon-test\\${name}.pem`);
  const front = createSecureServer({ cert: files("server"), key: files("server-key") }, (socket) => {
    const onward = connect(port, "127.0.0.1");
    socket.pipe(onward).pipe(socket);
    for (const [one, other] of [[socket, onward], [onward, socket]] as const) one.on("error", () => other.destroy()).on("close", () => other.destroy());
  });
  front.on("tlsClientError", (error) => say(`        ${String(error)}`));
  await new Promise<void>((resolve, reject) => { front.on("error", reject).listen(443, "127.0.0.1", resolve); });
};

/** After the first sign-in, the Start menu of Windows 11 can be open, in front of everything. A person closes it. */
const closeStart = async (): Promise<void> => {
  const isOpen = async (): Promise<boolean> => ["SearchHost", "StartMenuExperienceHost"].includes((await hands<Seen>("foreground")).process);
  if (await isOpen()) await hands("press", { keys: [ESCAPE], hold: 30 });
  await sleep(500);
  if (await isOpen()) spawnSync("taskkill", ["/F", "/IM", "SearchHost.exe", "/IM", "StartMenuExperienceHost.exe"], { stdio: "ignore" });
  await sleep(500);
};
/** Clicks with the real mouse on something in the main window. */
const clickInto = async (main: Page, what: Page): Promise<void> => {
  const [window, box] = [(await mainWindow())!, await what.boundingBox()];
  const scale = (await main.evaluate("devicePixelRatio")) as number;
  await hands("click", { x: Math.round(window.left + (box.x + box.width / 2) * scale), y: Math.round(window.top + (box.y + box.height / 2) * scale), times: 1 });
  await sleep(300);
};

/** Signs in on the first page of the main window, with real keys, so that the test finds out whether the window has the focus. */
export const signIn = async (email: string): Promise<void> => {
  const main = await page("main");
  await main.getByRole("button", { name: "Continue with email" }).click();
  await main.getByLabel("Email address").waitFor();
  // Windows 11 leaves the window of a program behind that nobody has started with a click. There, one clicks into it first.
  if (WINDOWS_11) {
    await closeStart();
    await clickInto(main, main.getByLabel("Email address"));
  }
  await hands("type", { text: email });
  await until("the address in the field", async () => (await main.getByLabel("Email address").inputValue()) === email, 5);
  await main.getByRole("button", { name: "Send the code" }).click();
  await main.getByLabel("Code with six digits").waitFor();
  // Nobody reads a code from an email in less time than the field needs to get the keyboard. This test would, on a slow machine.
  await until("the keyboard in the field", () => main.evaluate("document.hasFocus() && document.activeElement?.getAttribute('aria-label') === 'Code with six digits'"), 10);
  const began = Date.now();
  const code = await codeFor(email);
  const inFront = await hands<string>("type", { text: code });
  await until("the code in the field", async () => (await main.getByLabel("Code with six digits").inputValue()) === code, 5).catch(async (error: unknown) => { say(`        in front was ${inFront}. To the front came: ${(await cameToTheFront(began - 500)).words}`); throw error; });
  await main.getByRole("button", { name: "Sign in" }).click();
};

export const closeMain = async (): Promise<void> => {
  await (await page("main")).getByRole("button", { name: "Close to tray" }).click();
  await until("the main window to go", async () => !(await mainWindow()));
};
export const openMain = async (): Promise<Page> => {
  await sleep(700);
  await hands("click", { ...middle((await orb())!), times: 2 });
  await until("the main window", mainWindow);
  const main = await page("main");
  await main.getByRole("navigation", { name: "Pages" }).waitFor({ timeout: 10_000 });
  return main;
};
/** Goes to one of the pages on the left, and there to a group of the settings. */
export const goTo = async (main: Page, name: string, group?: string): Promise<void> => {
  await main.getByRole("navigation", { name: "Pages" }).getByRole("button", { name }).click();
  if (group) await main.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: group }).click();
};

/** Goes through the three steps after the first sign-in (13.5), up to the end, with a picture of each. */
export const firstRun = async (who = "Sterling"): Promise<void> => {
  const main = await page("main");
  await main.getByRole("heading", { name: "Who would you like to work with?" }).waitFor({ timeout: 15_000 });
  await picture("first-run-1");
  await main.getByRole("button", { name: `Choose ${who}` }).click();
  await main.getByRole("heading", { name: `How should ${who} address you?` }).waitFor({ timeout: 10_000 });
  await main.getByRole("radio", { name: "Sir", exact: true }).check({ force: true });
  await picture("first-run-2");
  await main.getByRole("button", { name: "Next" }).click();
  await main.getByRole("heading", { name: `How do you want to call ${who}?` }).waitFor({ timeout: 10_000 });
  await picture("first-run-3");
  assert.equal(await orb(), undefined, "the orb comes at the end");
  await main.getByRole("button", { name: "Finish" }).click();
  await until("the main window to go", async () => !(await mainWindow()));
  await until("the orb", orb);
};

/** Says how the trial went, and ends everything that it has started. */
export const finish = (): never => {
  writeFileSync(join(pictures, "measures.json"), JSON.stringify(measures, null, 2));
  say(JSON.stringify(measures, null, 2));
  say(failed ? `${failed} steps failed` : "everything works");
  // It holds no word of the user, so it can stay with the pictures.
  if (existsSync(join(DATA, "beckon.log"))) copyFileSync(join(DATA, "beckon.log"), join(pictures, "beckon.log"));
  helper.kill();
  server?.process.stdin?.end();
  spawnSync("taskkill", ["/F", "/T", "/IM", "beckon.exe"], { stdio: "ignore" });
  process.exit(failed ? 1 : 0);
};
