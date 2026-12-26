/**
 * Proves that the two sound lines work, for an administrator and for a user without rights, and measures how exactly.
 *
 *   node test/on-windows/sound/prove.ts
 *
 * prepare.ps1, build.ps1 and install.ps1 have to run first. It is made for the machines of GitHub and changes the PC.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Device, LOUDSPEAKER, MICROPHONE, ROOM, Room } from "./room.ts";

const HERE = import.meta.dirname;
/** The job runs in PowerShell 7, whose modules the older one of Windows cannot load. Without this variable, it takes its own. */
const { PSModulePath: _, ...env } = process.env;
const powershell = (file: string, ...given: string[]): number | null =>
  spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(HERE, file), ...given], { stdio: "inherit", env }).status;
const asUser = (program: string, given: string): number | null => powershell("../as-user.ps1", "-Program", program, "-Arguments", given);

/** The tool as this administrator. */
const room = (...given: string[]): any => {
  const { status, stdout, stderr } = spawnSync(ROOM, given, { encoding: "utf8" });
  return status === 0 ? JSON.parse(stdout) : stderr.trim();
};
/** The same as the user of the app. Nobody sees what a program of another user writes, so it goes into a file. */
const ANSWER = "C:\\Users\\Public\\answer.txt";
const roomOfUser = (...given: string[]): any => {
  rmSync(ANSWER, { force: true });
  asUser(ROOM, [...given.map((word) => (word.includes(" ") ? `"${word}"` : word)), "--answer", ANSWER].join(" "));
  const text = existsSync(ANSWER) ? readFileSync(ANSWER, "utf8") : "no answer";
  return text.startsWith("room:") || text === "no answer" ? text : JSON.parse(text);
};
const show = (what: string, found: unknown): void => { console.log(`${what}: ${typeof found === "string" ? found : JSON.stringify(found, null, 1).replace(/\n\s*/g, " ")}`); };
const part = async (name: string, work: () => unknown): Promise<void> => {
  const began = performance.now();
  console.log(`\n== ${name}`);
  try { await work(); } catch (error) { console.log(`FAILED: ${(error as Error).stack}`); process.exitCode = 1; }
  console.log(`   ${((performance.now() - began) / 1000).toFixed(1)} s`);
};

const KEY = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
const reg = (...given: string[]): string => { const { stdout, stderr } = spawnSync("reg", given, { encoding: "utf8" }); return (stdout + stderr).trim().replace(/\s+/g, " "); };
const SHORT = [MICROPHONE, "--seconds", "1"];

await part("what the machine has", () => {
  show("this user", reg("query", `HKCU\\${KEY}`, "/s"));
  show("the machine", reg("query", `HKLM\\${KEY}`, "/s"));
  show("untouched", room("listen", ...SHORT));
  spawnSync("cmd", ["/c", join(HERE, "microphone.cmd"), "Allow"], { stdio: "inherit" });
  show("allowed", room("listen", ...SHORT));
  show("raw", room("listen", ...SHORT, "--raw"));
});

await part("both lines, alone and together", () => {
  show("10 seconds", room("check", MICROPHONE, LOUDSPEAKER, "--seconds", "10"));
  show("raw", room("check", MICROPHONE, LOUDSPEAKER, "--seconds", "10", "--raw"));
  show("a minute", room("check", MICROPHONE, LOUDSPEAKER, "--seconds", "60"));
});

await part("another user", async () => {
  // Meanwhile something is said, so that silence means something.
  const see = async (what: string): Promise<void> => {
    const noise = spawn(ROOM, ["sing", MICROPHONE, "--seconds", "30"], { stdio: "ignore" });
    await sleep(500);
    show(what, roomOfUser("listen", ...SHORT));
    show(`${what}, raw`, roomOfUser("listen", ...SHORT, "--raw"));
    noise.kill();
  };
  const user = (name: string, value: string): void => { asUser("reg.exe", `add HKCU\\${KEY}${name} /v Value /t REG_SZ /d ${value} /f`); };
  const POLICY = "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\AppPrivacy";
  show("devices", (roomOfUser("devices") as Device[]).filter((device) => device.standard));
  await see("untouched");
  asUser("cmd.exe", `/c "reg query HKCU\\${KEY} /s > C:\\Users\\Public\\key.txt 2>&1"`);
  show("her key", readFileSync("C:\\Users\\Public\\key.txt", "utf8").replace(/\s+/g, " "));
  user("", "Allow"); await see("allowed for all programs");
  user("\\NonPackaged", "Allow"); await see("allowed for desktop programs too");
  user("\\NonPackaged", "Deny"); await see("denied for desktop programs only");
  user("\\NonPackaged", "Allow"); user("", "Deny"); await see("denied for all programs only");
  user("\\NonPackaged", "Deny"); await see("denied for both");
  spawnSync("powershell", ["-NoProfile", "-Command", "Restart-Service audiosrv -Force"], { stdio: "inherit", env });
  await see("denied for both, and the sound service started again");
  user("\\NonPackaged", "Allow"); user("", "Allow"); await see("allowed again");
  const before = reg("query", `HKLM\\${KEY}`, "/v", "Value");
  reg("add", `HKLM\\${KEY}`, "/v", "Value", "/t", "REG_SZ", "/d", "Deny", "/f"); await see("denied for the whole machine");
  reg("add", `HKLM\\${KEY}`, "/v", "Value", "/t", "REG_SZ", "/d", /Deny/.test(before) ? "Deny" : "Allow", "/f");
  reg("add", POLICY, "/v", "LetAppsAccessMicrophone", "/t", "REG_DWORD", "/d", "2", "/f"); await see("denied by a policy");
  reg("delete", POLICY, "/v", "LetAppsAccessMicrophone", "/f"); await see("without the policy");
  show("both lines", roomOfUser("check", MICROPHONE, LOUDSPEAKER, "--seconds", "10", "--raw"));
});

await part("another standard device", () => { show("change", room("change", MICROPHONE, LOUDSPEAKER)); show("devices", room("devices")); });

await part("a voice of Windows, and the room", async () => {
  spawnSync("powershell", ["-NoProfile", "-Command", "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo | Select-Object Name, Culture, Gender, Enabled | Format-List }"], { stdio: "inherit", env });
  const began = performance.now();
  const file = "C:\\beckon-test\\open.wav";
  if (powershell("voice.ps1", "Open Chrome, please.", file) !== 0) throw new Error("no voice");
  show("the voice took ms", Math.round(performance.now() - began));
  const both = new Room();
  show("no echo", await both.sounds_like({}));
  show("said", await both.say(file));
  // The app's part: what is played into the loudspeaker's line arrives as sound of the app.
  const from = Date.now();
  const played = spawn(ROOM, ["sing", LOUDSPEAKER, "--seconds", "2"], { stdio: "ignore" });
  const first = await both.sound_after(from, 5_000);
  const last = await both.silence_after(first!, 300, 8_000);
  show("the app was heard for ms", last! - first!);
  show("heard", await both.heard(first!, last!, "C:\\beckon-test\\heard.wav"));
  played.kill();
  show("with an echo", await both.sounds_like({ echo_db: -6, delay_ms: 150 }));
  show("too early", await both.sounds_like({ echo_db: -6, delay_ms: 20 }).catch(String));
  await both.close();
});
