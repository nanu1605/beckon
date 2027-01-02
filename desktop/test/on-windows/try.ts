/**
 * Tries the installed app on a real Windows with real key presses, as a user without administrator rights. It takes a picture
 * of every step and measures what the specification sets limits for. The voice has a trial of its own, talk.ts.
 *
 *   node test/on-windows/try.ts path/to/setup.exe folder/for/pictures
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  age, ALT, APP, asUser, bar, closeMain, codeFor, control, CTRL, DATA, DOWN, ENTER, env, ESCAPE, F4, finish, firstRun, goTo, hands, J, letGo, mainWindow, measures, middle, nudge, openMain, orb, orbIsClean, page, picture, pictures, PROFILE, say, type Seen,
  server, setup, SHIFT, signIn, SPACE, start, startServer, step, stop, TALK, theAppIsNeeded, until,
} from "./pc.ts";

const EMAIL = "asha@example.com";
/** In the middle of the title bar, one sees nothing but the window itself. */
const solid = async (why: string): Promise<void> => {
  const { left, right, top } = (await mainWindow())!;
  assert.deepEqual(await hands("pixel", { x: Math.round((left + right) / 2), y: top + 24 }), [12, 31, 26], why);
};

await step("the user has no administrator rights", async () => {
  assert.notEqual(asUser("cmd.exe", "/c mkdir \"C:\\Program Files\\beckon-test\""), 0);
  assert.ok(!existsSync("C:\\Program Files\\beckon-test"));
});

await step("the installer needs no administrator", async () => {
  theAppIsNeeded(true);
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

await step("the test server starts", () => startServer());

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
  assert.ok(left > 0 && bottom > 0);
  await solid("the window is solid, so its text can be read in front of everything");
  await picture("sign-in");
});

await step("signing in with a code from the email", async () => {
  const main = await page("main");
  const { left, top } = (await mainWindow())!;
  await hands("click", { x: left + 300, y: top + 24, times: 1 });
  await signIn(EMAIL);
  await main.getByRole("heading", { name: "Who would you like to work with?" }).waitFor({ timeout: 15_000 });
  assert.equal(await orb(), undefined, "the orb comes when the three steps are done");
});

/** What Windows starts for this user when they sign in. */
const startsWithWindows = (): string => { asUser("cmd.exe", "/c \"reg query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run > C:\\Users\\Public\\run.txt 2>&1\""); return readFileSync("C:\\Users\\Public\\run.txt", "latin1"); };

await step("the first run has three steps, and then the window closes and the orb is there", async () => {
  assert.ok(!startsWithWindows().includes("beckon.exe"), "nobody has said yes to that yet");
  await firstRun();
  assert.match(startsWithWindows(), /Beckon\s+REG_SZ\s+".*beckon\.exe" --with-windows/, "from now on it starts with Windows");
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

await step("another program is in front", async () => {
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
  const [seen, full]: [number[], number[]] = [[], []];
  for (let i = 0; i < 8; i += 1) {
    // The bar unfolds from its orb on the left, over the white Notepad. So it can be seen there first, and in its middle one sees how it
    // gets there: a light, and then the dark glass.
    const atOrb = i % 2 === 0;
    const looks = await hands<number[][]>("watch", { keys: TALK, x: atOrb ? 618 : 960, y: atOrb ? 308 : 340 });
    say(`        ${atOrb ? "at the orb" : "in the middle"}: ${looks.map(([time, ...color]) => `${time} ms: ${color}`).join("   ")}`);
    const light = looks.map(([, red, green, blue]) => red! + green! + blue!);
    assert.ok(light.length > 1 && light.at(-1)! < 230, "the bar is there");
    if (atOrb) seen.push(looks[1]![0]!);
    else {
      full.push(looks.at(-1)![0]!);
      // Windows could show the last picture of the bar for a moment: a dark one before the light.
      if (!light.every((now, n) => n === 0 || now < light[n - 1]! + 9)) flickers += 1;
    }
    await sleep(300);
    if (i < 7) {
      await hands("press", { keys: [ESCAPE], hold: 30 });
      await until("the bar to go", async () => !(await bar()));
      await until("Notepad in front again", inNotepad);
      await sleep(300);
    }
  }
  measures["shortcut_to_first_sight_ms"] = seen;
  measures["shortcut_to_full_ms"] = full;
  assert.equal(flickers, 0, "it never shows an old picture first");
  const open = (await bar())!;
  assert.deepEqual([open.left, open.top, open.right, open.bottom], [580 - 16, 302 - 16, 1340 + 16, 378 + 16], "760 x 76, and the room for the light around it");
  assert.equal((await hands<Seen>("foreground")).title, "Beckon quick bar");
  await hands("type", { text: "Chrome kholo" });
  const quickBar = await page("quick-bar");
  await until("the words in the bar", async () => (await quickBar.getByRole("textbox").inputValue()) === "Chrome kholo", 5);
  await picture("quick-bar");
});

await step("the answer of the server comes under the bar", async () => {
  await hands("press", { keys: [0x0d], hold: 30 });
  await (await page("quick-bar")).getByRole("status").getByText("can't answer yet").waitFor({ timeout: 10_000 });
  await until("the window to grow", async () => { const now = await bar(); return now && now.bottom - now.top > 172; });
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
  assert.equal((await until("the bar", bar)).top, 540 - 16);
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

await step("a space that is still held types nothing, and the next ones do", async () => {
  await until("Notepad in front", inNotepad);
  await hands("press_and_release", { down: TALK, up: [ALT, SHIFT], hold: 40 });
  await until("the bar in front", async () => (await hands<Seen>("foreground")).title === "Beckon quick bar", 5);
  // The keyboard repeats a key that stays down.
  await hands("press_and_release", { down: [SPACE], up: [SPACE], hold: 40 });
  await hands("type", { text: "open chrome" });
  const box = (await page("quick-bar")).getByRole("textbox");
  await until("the words", async () => (await box.inputValue()).endsWith("chrome"), 5);
  assert.equal(await box.inputValue(), "open chrome");
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
});

await step("a click on the orb opens the bar", async () => {
  await until("Notepad in front", inNotepad);
  await hands("point", middle((await orb())!));
  await sleep(300);
  assert.ok(await inNotepad(), "pointing at the orb takes nothing away");
  await hands("click", { ...middle((await orb())!), times: 1 });
  const clicked = Date.now();
  await until("the bar", bar);
  await until("the bar in front", async () => (await hands<Seen>("foreground")).title === "Beckon quick bar", 5);
  // Escape has closed the bar a second ago, and has to do so again.
  await until("the keyboard in the bar", async () => (await page("quick-bar")).evaluate("document.hasFocus()"), 3);
  measures["click_to_keyboard_ms"] = Date.now() - clicked;
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));
  await until("Notepad in front again", inNotepad, 5);
});

await step("a double click on the orb opens the main window", async () => {
  await sleep(700); // or the click of the step before would count as the first one
  await hands("click", { ...middle((await orb())!), times: 2 });
  await until("the main window", mainWindow);
  await (await page("main")).getByRole("navigation", { name: "Pages" }).waitFor({ timeout: 10_000 });
  await until("the bar to go", async () => !(await bar()));
  await picture("main-window");
  await orbIsClean();
  await solid("solid, because this PC has no graphics card and shows no glass");
});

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
  const settings = await page("main");
  await goTo(settings, "Settings", "Shortcuts");
  await settings.getByRole("button", { name: "Change the shortcut for Talk" }).click();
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
  await goTo(main, "Settings", "Shortcuts");
  assert.ok(await hands("take", { modifiers: 3, key: J }));
  await main.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await main.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await main.getByText("Ctrl + Alt + J is used by another app").waitFor({ timeout: 5_000 });
  await picture("recorder-taken");
  assert.ok(await hands("give_back"));
  await main.getByRole("button", { name: "Cancel" }).click();
});

await step("the recorder takes a new shortcut", async () => {
  const main = await page("main");
  await main.getByRole("button", { name: "Change the shortcut for Talk" }).click();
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
  await main.getByRole("button", { name: "Change the shortcut for Talk" }).waitFor({ timeout: 5_000 });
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
  await goTo(again, "Settings", "Shortcuts");
  await again.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await again.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: TALK, hold: 60 });
  await again.locator(".recorder kbd", { hasText: "Space" }).waitFor({ timeout: 5_000 });
  await again.getByRole("button", { name: "Use this shortcut" }).click();
  await again.getByRole("button", { name: "Change the shortcut for Talk" }).waitFor({ timeout: 5_000 });
  await closeMain();
  await hands("press", { keys: TALK, hold: 60 });
  await until("the bar", bar);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  await until("the bar to go", async () => !(await bar()));

  // The other one once more, for the steps that follow.
  const last = await openMain();
  await goTo(last, "Settings", "Shortcuts");
  await last.getByRole("button", { name: "Change the shortcut for Talk" }).click();
  await last.getByRole("textbox", { name: "Press the new shortcut" }).waitFor();
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await last.locator(".recorder kbd", { hasText: "J" }).waitFor({ timeout: 5_000 });
  await last.getByRole("button", { name: "Use this shortcut" }).click();
  await last.getByRole("button", { name: "Change the shortcut for Talk" }).waitFor({ timeout: 5_000 });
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
  // To where the desktop is bare: now and then, a program of GitHub's own machine has a window further up.
  await hands("drag", { ...half, to_x: 400, to_y: 850 });
  await sleep(900);
  const { x, y } = middle((await orb())!);
  assert.ok(Math.abs(x - 400) < 12 && Math.abs(y - 850) < 12, `${x}, ${y}`);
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

/** A large window of another program. Without a frame, it covers the whole screen, as a game or a film does. */
const largeWindow = (title: string, frame: "None" | "Sizable"): { end(): void } => {
  const form = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.FormBorderStyle = '${frame}'; $f.WindowState = 'Maximized'; $f.BackColor = 'Navy'; $f.Text = '${title}'; $f.TopMost = ('${frame}' -eq 'None'); $f.Add_Shown({ $f.Activate() }); [void]$f.ShowDialog()`;
  const game = spawn("powershell", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", form], { stdio: "ignore", env });
  return { end: () => void game.kill() };
};

await step("while a game fills the screen, the orb is gone and the bar still opens, without its light", async () => {
  const game = largeWindow("A game", "None");
  try {
    await until("the game", async () => (await hands<Seen[]>("all_windows")).find((w) => w.title === "A game"), 15);
    await hands("click", { x: 960, y: 200, times: 1 });
    await until("the orb to go", async () => !(await orb()), 12);
    await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
    await until("the bar", bar, 5);
    await picture("game-mode");
    await hands("press", { keys: [ESCAPE], hold: 30 });
    await until("the bar to go", async () => !(await bar()));
  } finally { game.end(); }
  await hands("front", { handle: notepad.handle });
  await until("the orb to come back", orb, 12);
});

await step("whoever wants the orb only while something happens has it for ten seconds", async () => {
  const main = await openMain();
  await goTo(main, "Settings", "Appearance");
  await main.getByRole("combobox", { name: /orb/i }).selectOption({ label: "Only while active" });
  await closeMain();
  const began = Date.now();
  await until("the orb to go", async () => !(await orb()), 25);
  say(`        gone after ${Date.now() - began} ms`);
  await hands("press", { keys: [CTRL, ALT, J], hold: 60 });
  await until("the orb", orb, 5);
  await hands("press", { keys: [ESCAPE], hold: 30 });
  const again = await openMain();
  await goTo(again, "Settings", "Appearance");
  await again.getByRole("combobox", { name: /orb/i }).selectOption({ label: "Always" });
  await closeMain();
  await until("the orb to stay", orb, 5);
});

/** What the app needs in so many seconds, while nobody looks into its pages. */
const needs = async (name: string, seconds: number): Promise<void> => {
  await letGo();
  await sleep(6_000);
  interface Use { processes: number; private_mb: number; cpu_seconds: number; cores: number }
  const first = await hands<Use>("measure", { process: "beckon" });
  await sleep(seconds * 1_000);
  const second = await hands<Use>("measure", { process: "beckon" });
  measures[`${name}_private_mb`] = second.private_mb;
  measures[`${name}_processes`] = second.processes;
  measures[`${name}_cpu_percent_of_pc`] = +((second.cpu_seconds - first.cpu_seconds) / seconds / second.cores * 100).toFixed(2);
};
await step("what the app needs while it does nothing", () => needs("idle", 20));

await step("what the main window needs while one sees it, and behind another window", async () => {
  await openMain();
  await needs("main_open", 10);
  const other = largeWindow("A large window", "Sizable");
  try {
    await until("the large window", async () => (await hands<Seen[]>("all_windows")).find((w) => w.title === "A large window"), 15);
    await needs("main_covered", 10);
    const main = await page("main");
    // How often its page would draw now.
    measures["main_covered_draws_in_2_s"] = await main.evaluate("new Promise((done) => { let times = 0; const draw = () => { times += 1; requestAnimationFrame(draw); }; requestAnimationFrame(draw); setTimeout(() => done(times), 2000); })");
    measures["main_covered_is"] = await main.evaluate("document.visibilityState");
  } finally { other.end(); }
  await hands("front", { handle: notepad.handle });
  await closeMain();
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
  assert.ok(Math.abs(x - 400) < 12 && Math.abs(y - 850) < 12, `${x}, ${y}`);
  await (await page("main")).getByRole("navigation", { name: "Pages" }).waitFor({ timeout: 15_000 });
});

await step("a bubble says that another app has the shortcut", async () => {
  const bubble = await until("the bubble", nudge);
  const beside = (await orb())!;
  assert.equal(bubble.left + 8, beside.right - 8 + 12, "on the right, because there is no room on the left");
  const main = await page("main");
  await goTo(main, "Settings", "Shortcuts");
  await main.getByText("Ctrl + Alt + J is used by another app").waitFor();
  await picture("shortcut-taken");
  assert.ok(await hands("give_back"));
});

await step("when Windows starts the app, no window opens", async () => {
  await stop();
  assert.equal(asUser(APP, "--with-windows", false), 0);
  await until("the orb", orb, 60);
  await sleep(2_500);
  assert.equal(await mainWindow(), undefined);
  // Windows starting it once more changes nothing, and the user starting it opens the window.
  assert.equal(asUser(APP, "--with-windows", false), 0);
  await sleep(2_000);
  assert.equal(await mainWindow(), undefined);
  await start();
  await until("the main window", mainWindow);
});

await step("with the glass of Windows, the app looks by itself whether it is there", async () => {
  await stop();
  // No machine at GitHub has a graphics card. With this, the app tries it all the same, and what it has seen stands in the log.
  const database = new DatabaseSync(join(DATA, "beckon.db"));
  database.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('glass_anyway', '')");
  database.close();
  await start();
  await until("the main window", mainWindow, 60);
  const seen = await until("what the app has seen", async () => {
    const lines = readFileSync(`${DATA}\\beckon.log`, "utf8").split("\n").slice(-60).filter((line) => line.includes("glass."));
    return lines.some((line) => line.includes("glass.is_there")) || lines.length >= 4 ? lines : undefined;
  }, 20).catch(() => ["nothing"]);
  measures["glass"] = seen.map((line) => line.split(" ").slice(1).join(" "));
  await picture("glass");
  await stop();
  const again = new DatabaseSync(join(DATA, "beckon.db"));
  again.exec("DELETE FROM settings WHERE key = 'glass_anyway'");
  again.close();
  await start();
  await until("the main window", mainWindow, 60);
  await sleep(1_500);
  await solid("and without it, the window is solid");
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

/** Goes through the pages of the installer while the app runs, as somebody does who already has it. */
const installOver = async (name: string, older: boolean, second: number[]): Promise<void> => {
  if (await mainWindow()) await closeMain();
  await letGo();
  if (older) assert.equal(asUser("reg.exe", "add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Beckon /v DisplayVersion /d 0.1.0 /f"), 0);
  const seen = async (process: string): Promise<Seen | undefined> => ((await hands<Seen[] | null>("windows", { process })) ?? []).find((w) => w.visible && w.right - w.left > 200);
  // It hides while the uninstaller of the older version is at work, and for a moment neither of them is there.
  const installer = async (): Promise<Seen | undefined> => (await seen("uninstall")) ?? seen("setup");
  const goesOn = async (): Promise<boolean> => {
    for (const end = Date.now() + 5_000; Date.now() < end; await sleep(200)) if (await installer()) return true;
    return false;
  };
  assert.equal(asUser("C:\\Users\\Public\\setup.exe", "", false), 0);
  const { handle, left, right, top } = await until("the installer", installer, 30);
  // After a double click, it is in front. Started by a program in the background, it can come up behind others.
  await hands("front", { handle });
  await hands("click", { x: Math.round((left + right) / 2), y: top + 12, times: 1 });
  // Enter on every page, and also when it asks whether it may end the app. The second page asks what to do with the present one.
  for (let page = 1; await goesOn(); page += 1) {
    assert.ok(page < 20, "the installer comes to an end");
    if (page === 2) for (const key of second) await hands("press", { keys: [key], hold: 30 });
    await picture(`${name}-${page}`);
    if (await installer()) await hands("press", { keys: [ENTER], hold: 30 });
    await sleep(1_500);
  }
  await stop();
  await start();
  await until("the orb", orb, 60);
};
for (const [how, name, older, second] of [
  ["a newer version goes over the older one without uninstalling it, and the user is still signed in", "over-the-older-one", true, [DOWN]],
  ["the same if the older one is uninstalled first, as the installer suggests it", "after-uninstalling", true, []],
  ["the same version can be installed once more", "once-more", false, []],
] as const) await step(how, () => installOver(name, older, [...second]));

await step("the log says nothing about the user", async () => {
  const log = readFileSync(`${DATA}\\beckon.log`, "utf8");
  assert.ok(log.includes("sign_in.done") && log.includes("link.online") && log.includes("shortcut.taken"));
  assert.match(log, /pc\.status disk \d+ battery (\d+|unknown)/, "what the greeting can speak of");
  assert.ok(!/asha|example\.com|kholo|half a sentence|HOME-PC/.test(log), "no address, no name and no text");
  writeFileSync(join(pictures, "beckon.log"), log);
});

await step("the uninstaller leaves nothing behind if the user wants that", async () => {
  theAppIsNeeded(false);
  await letGo();
  const keys = (): string => { asUser("cmd.exe", "/c \"cmdkey /list > C:\\Users\\Public\\keys.txt\""); return readFileSync("C:\\Users\\Public\\keys.txt", "latin1"); };
  assert.ok(keys().includes("in.jainavinfotech.beckon"), "the sign-in is in the Credential Manager");
  // The part of Edge that shows the pages can hold its files for a moment longer than the app runs. Here, somebody holds one on purpose and lets nobody delete it. Node would allow that.
  const holder = spawn("powershell", ["-NoProfile", "-Command", `$held = [IO.File]::Open('${DATA}\\beckon.log', 'Open', 'Read', 'ReadWrite'); 'held'; Start-Sleep 60`], { stdio: ["ignore", "pipe", "inherit"], env });
  await once(holder.stdout, "data");
  assert.equal(asUser(`${PROFILE}\\AppData\\Local\\Beckon\\uninstall.exe`, "/S /DELETEAPPDATA", false), 0);
  await until("the app to go", async () => !existsSync(APP), 30);
  await sleep(2_000);
  assert.ok(existsSync(DATA), "it can't be deleted as long as it is held");
  holder.kill();
  await until("the files to go", async () => !existsSync(DATA), 30).catch((error: unknown) => {
    say(`left behind: ${readdirSync(DATA, { recursive: true }).slice(0, 12).join(", ")}`);
    throw error;
  });
  assert.ok(!keys().includes("beckon"), "and the sign-in is gone too");
  assert.ok(!startsWithWindows().includes("beckon.exe"), "Windows does not start what is gone");
});

await step("the limits of the specification hold (8.8, 13.10)", async () => {
  const limits: [string, number][] = [["installer_mb", 40], ["shortcut_to_first_sight_ms", 100], ["idle_private_mb", 200], ["idle_cpu_percent_of_pc", 1], ["cold_start_to_icon_ms", 2_000]];
  const beyond = limits.filter(([name, limit]) => !(Math.max(...[measures[name]].flat() as number[]) <= limit));
  assert.deepEqual(beyond.map(([name, limit]) => `${name}: ${String(measures[name])}, and the limit is ${limit}`), []);
});

finish();
