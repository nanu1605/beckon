/**
 * Proves that the sound lines work, for an administrator and for the user of the app, and measures how exactly.
 *
 *   node test/on-windows/sound/prove.ts
 *
 * prepare.ps1, build.ps1 and install.ps1 have to run first. It is made for the machines of GitHub and changes the PC.
 */
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { type Device, LOUDSPEAKER, MICROPHONE, ROOM, Room, SPARE } from "./room.ts";

/** The job runs in PowerShell 7, whose modules the older one of Windows cannot load. Without this variable, it takes its own. */
const { PSModulePath: _, ...env } = process.env;
const powershell = (file: string, ...given: string[]): number | null =>
  spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, file), ...given], { stdio: "inherit", env }).status;
const asUser = (program: string, given: string, ...more: string[]): number | null => powershell("../as-user.ps1", "-Program", program, "-Arguments", given, ...more);

/** Starts the tool as this administrator. */
const room = async (...given: string[]): Promise<any> => JSON.parse((await promisify(execFile)(ROOM, given)).stdout);
/** The same as the user of the app. Nobody sees what a program of another user writes, so it goes into a file. */
const ANSWER = "C:\\Users\\Public\\answer.txt";
const roomOfUser = async (given: string, seconds = 0): Promise<any> => {
  rmSync(ANSWER, { force: true });
  asUser(ROOM, `${given} --answer ${ANSWER}`, ...(seconds ? ["-NoWait"] : []));
  await sleep(seconds * 1_000);
  const text = existsSync(ANSWER) ? readFileSync(ANSWER, "utf8") : "nothing";
  return text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text;
};
const microphone = (value: "Allow" | "Deny"): void => { assert.equal(asUser("cmd.exe", `/c C:\\Users\\Public\\microphone.cmd ${value}`), 0); };

const show = (what: string, found: unknown): void => { console.log(`        ${what}: ${JSON.stringify(found)}`); };
const step = async (name: string, work: () => Promise<void>): Promise<void> => {
  const began = performance.now();
  const failed = await work().then(() => undefined, (error: Error) => error);
  console.log(`${failed ? "FAILED " : "ok     "} ${name} (${((performance.now() - began) / 1000).toFixed(1)} s)${failed ? `: ${failed.stack}` : ""}`);
  if (failed) process.exitCode = 1;
};

/** What the driver and the sound engine of Windows need together (LINE in room/src/tape.rs). */
const LINE = 21.33;
const LINES = [MICROPHONE, LOUDSPEAKER, SPARE];
interface Line { level_db: number; noise_db: number; delay_ms: number[]; torn: number; in_another_line_db: number; clock: { lost: number; without_time: number; off_ms: number[]; arrives_after_ms: number[] } }
const see = (found: Record<string, Line>, torn = 0): void => {
  for (const [name, line] of Object.entries(found)) {
    show(name, line);
    assert.ok(Math.abs(line.level_db) < 0.1 && line.noise_db < -60, "what comes out is what went in");
    assert.ok(line.in_another_line_db < -100, "and nothing of it is in another line");
    assert.ok(line.torn <= torn && line.clock.lost <= torn, `${line.torn} pieces of 10 ms are torn`);
    assert.ok(line.delay_ms.every((ms) => Math.abs(ms - LINE) < 0.5), "always after the same time");
    assert.ok(line.clock.without_time === 0 && line.clock.off_ms.every((ms) => Math.abs(ms) < 0.5) && line.clock.arrives_after_ms[0]! > -0.1, "Windows gives right times");
  }
};

await step("both users have the same standard devices", async () => {
  const [mine, hers]: Device[][] = [await room("devices"), await roomOfUser("devices")];
  const standard = (devices: Device[]): string[] => devices.filter((device) => device.standard && device.standard_for_calls).map((device) => device.name);
  assert.deepEqual(standard(mine!), ["Speakers (Test line B)", "Microphone (Test line A)"]);
  assert.deepEqual(hers, mine);
  // Microphones that can do without the effects of Windows, and loudspeakers (EndpointFormFactor).
  assert.ok(mine!.every((device) => (device.does === "plays" ? device.form === 1 : device.form === 4 && device.raw)));
});

await step("a minute without a gap, on all lines at the same time", async () => see(await room("check", ...LINES, "--seconds", "60"), 3));

await step("the same for the user of the app, with raw streams", async () => see(await roomOfUser(`check ${LINES.map((name) => `"${name}"`).join(" ")} --seconds 10 --raw`), 1));

await step("while all processors are busy", async () => {
  const busy = cpus().map(() => spawn(process.execPath, ["-e", "for (;;);"], { stdio: "ignore" }));
  try { see(await room("check", ...LINES, "--seconds", "20"), 100); } finally { busy.forEach((one) => one.kill()); }
});

await step("the clock of a loudspeaker for which Windows converts the sound, as for the app's", async () => {
  const found = (await room("check", LOUDSPEAKER, "--seconds", "10", "--converted"))[LOUDSPEAKER] as Line;
  show("converted", found);
  assert.ok(Math.abs(found.level_db) < 4 && found.torn <= 1);
  assert.ok(found.delay_ms[2]! - found.delay_ms[0]! < 0.5, "always after the same time");
});

await step("opened and closed again and again", async () => {
  for (let i = 0; i < 8; i += 1) see(await room("check", SPARE, "--seconds", "1"));
});

await step("open streams go on when another device becomes the standard one", async () => {
  const check = room("check", MICROPHONE, LOUDSPEAKER, "--seconds", "6");
  for (const [records, plays] of [[SPARE, SPARE], [MICROPHONE, LOUDSPEAKER]] as const) {
    await sleep(3_000);
    const began = performance.now();
    await room("standard", "records", records);
    const devices = (await room("standard", "plays", plays)) as Device[];
    show("changed after ms", Math.round(performance.now() - began));
    assert.deepEqual(devices.filter((device) => device.standard).map((device) => device.name), [`Speakers (Test ${plays})`, `Microphone (Test ${records})`]);
  }
  see(await check, 1);
});

await step("a voice of Windows, spoken by the person, and by the app with an echo", async () => {
  const file = "C:\\beckon-test\\sentence.wav";
  assert.equal(powershell("voice.ps1", "Please open the browser, and then tell me what the weather will be like tomorrow.", file), 0);
  // The second one plays the app: its loudspeaker is the line that the first one hears, and the other way round.
  const [person, app] = [new Room(), new Room(LOUDSPEAKER, MICROPHONE)];
  try {
    const said = await person.say(file);
    const heard = await app.heard(said.from_ms - 200, said.to_ms + 200);
    show("the person said, and the app heard", [said, heard]);
    // The app hears it when `say` tells. The other side only knows when its loudspeaker would have played it.
    assert.ok(Math.abs(heard.first_ms! + LINE - said.from_ms) < 2 && Math.abs(heard.last_ms! + LINE - said.to_ms) < 2);
    const { least_delay_ms } = await person.sounds_like({});
    show("the least delay of an echo in ms", least_delay_ms);
    const delay_ms = Math.max(120, least_delay_ms + 5);
    await person.sounds_like({ echo_db: -12, delay_ms, tail_ms: 0 });
    const answer = "C:\\beckon-test\\answer.wav";
    assert.equal(powershell("voice.ps1", "It will be sunny, with a light wind in the evening.", answer, "Microsoft David Desktop", "24000"), 0);
    const spoken = await app.say(answer);
    const played = await person.heard(spoken.from_ms - 100, spoken.to_ms + 100);
    const echo = await app.heard(spoken.from_ms, spoken.to_ms + 200);
    show("the app said, the person heard, and what came back to the app", [spoken, played, echo]);
    assert.ok(Math.abs(played.first_ms! - (spoken.from_ms - LINE)) < 2, "the person hears it when the loudspeaker plays it");
    // It is weaker, so its first sound is a little less near to the beginning of the first word.
    assert.ok(Math.abs(echo.first_ms! + LINE - played.first_ms! - delay_ms) < 30, "the echo comes when it should");
    assert.ok(Math.abs(echo.level_db - played.level_db + 12) < 2, "and is as loud as it should be");
    await assert.rejects(person.sounds_like({ echo_db: -12, delay_ms: 10 }), /at least/);
  } finally { await Promise.all([person.close(), app.close()]); }
});

await step("nobody can open a forbidden microphone, but one that is open goes on", async () => {
  const person = new Room();
  try {
    const running = roomOfUser(`listen "${MICROPHONE}" --seconds 6`, 9);
    await sleep(2_000);
    microphone("Deny");
    show("an open microphone, by half seconds", await running);
    for (const raw of ["", " --raw"]) {
      const refused = await roomOfUser(`listen "${MICROPHONE}"${raw}`);
      show("a new one", refused);
      assert.match(refused, /0x80070005/);
    }
    microphone("Allow");
    // An administrator can forbid it for everybody. Then Windows gives another error.
    const ways = [
      ["HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone", "Value", "REG_SZ", "Deny"],
      ["HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\AppPrivacy", "LetAppsAccessMicrophone", "REG_DWORD", "2"],
    ] as const;
    for (const [key, name, type, no] of ways) {
      spawnSync("reg", ["add", key, "/v", name, "/t", type, "/d", no, "/f"]);
      const refused = await roomOfUser(`listen "${MICROPHONE}"`);
      show(`${name} is ${no} for the whole machine`, refused);
      if (type === "REG_SZ") spawnSync("reg", ["add", key, "/v", name, "/t", type, "/d", "Allow", "/f"]);
      else spawnSync("reg", ["delete", key, "/v", name, "/f"]);
      assert.match(refused, /0x8007000[56]/);
    }
    const { level_db } = await roomOfUser(`listen "${MICROPHONE}"`);
    show("allowed again", level_db);
    assert.ok(level_db.every((db: number) => Math.abs(db + 70) < 3), "the noise of a quiet room");
  } finally { await person.close(); }
});
