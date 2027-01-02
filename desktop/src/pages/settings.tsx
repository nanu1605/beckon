import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  addFolder, allHints, type AppState, askAgain, clearActivity, deleteConversations, type Device, goTo, mute, type Preferences, removeFolder, type SettingsGroup, showLicences, signOut, soundDevices, switchFolder,
} from "../bridge.ts";
import { TickIcon } from "../icons.tsx";
import { Act, type Changes, type Choice, Choose, Note, Pills, Sure, Switch, useChanges, useGlider, useNow, useRequest } from "../parts.tsx";
import { addressOf, CHARACTER, LONGEST_ADDRESS, longDate, planOf } from "../words.ts";
import { Shortcuts } from "./shortcuts.tsx";

/** The groups of the settings (13.6), in the order in which they stand there. */
const GROUPS: [SettingsGroup, string, string][] = [
  ["assistant", "Assistant", "Who I am, and how I talk to you."],
  ["voice", "Voice and sound", "How I hear you, and how you hear me."],
  ["shortcuts", "Shortcuts", "They work anywhere in Windows."],
  ["greeting", "Greeting", "What I say when your PC starts."],
  ["appearance", "Appearance", "How I look, and what moves."],
  ["nudges", "Nudges", "Short hints that I give by myself."],
  ["game", "Game mode", "While a game is on, I hold back."],
  ["permissions", "Permissions", "What I may do without asking."],
  ["folders", "Folders", "I find, open, move and save files only here."],
  ["email", "Email", "Where I open the emails that I have written. You always send them yourself."],
  ["plan", "Plan", "What you have, and what is left of it."],
  ["privacy", "Privacy", "What is kept, and how to delete it."],
  ["general", "General", "About this app and your account."],
];

/** Windows gives a device a new id and a number when it sits in another socket: "Microphone (2- USB Audio)". The app knows it all the same (core/src/devices.rs). */
const withoutNumber = (name: string): string => name.replace(/\(\d+- /, "(");
const present = (list: Device[], picked: Device | null): Device | null => (picked && (list.find(({ id }) => id === picked.id) ?? list.find(({ name }) => withoutNumber(name) === withoutNumber(picked.name)))) ?? picked;
/** What was chosen elsewhere, or is unplugged now, stays in the list, or the page would show something else than what counts. */
const withPresent = (choices: Choice[], value: string, text: string): Choice[] => (choices.some((choice) => choice.value === value) ? choices : [...choices, { value, text }]);

/** What each group gets: the settings as they are shown, and how to change them. */
interface Given { state: AppState; changes: Changes }

/** What did not work stands below the setting that it is about. */
const Failed = ({ changes, of }: { changes: Changes; of: (keyof Preferences)[] }) => (changes.failed && of.includes(changes.failed.key) ? <Note>{changes.failed.text}</Note> : null);

/** A setting that one types. It is sent when one leaves the field, or with Enter, and nothing that changes in the app takes it out of the field. */
const Typed = ({ title, help, value, hint, longest, onChange }: { title: string; help?: string; value: string; hint: string; longest: number; onChange: (words: string) => void }) => {
  const [typed, setTyped] = useState<string>();
  return (
    <label class="row">
      <span class="words"><span>{title}</span>{help && <small>{help}</small>}</span>
      <input
        class="field short" aria-label={title} maxLength={longest} autocomplete="off" spellcheck={false} placeholder={hint} value={typed ?? value} onInput={(event) => setTyped(event.currentTarget.value)}
        onChange={(event) => { const words = event.currentTarget.value.trim(); setTyped(undefined); if (words !== value) onChange(words); }}
        // Whoever only looks something up in another window goes on typing afterwards. Then the field is still the active one.
        onBlur={(event) => { if (document.activeElement !== event.currentTarget) setTyped(undefined); }}
      />
    </label>
  );
};

const USUAL_ADDRESSES: Choice[] = [{ value: "sir", text: "Sir" }, { value: "ma'am", text: "Ma'am" }, { value: "boss", text: "Boss" }];
/** Stands for the name of the user in the list, because the name can change. */
const BY_NAME = "\u0000name";

const Assistant = ({ changes }: Given) => {
  const { shown, change } = changes;
  const { character, address, name, humour, hindi_script, reply_length } = shown;
  const called = addressOf(name ?? "");
  /** The user wants to be called by their name, and has not said it yet. */
  const [wantsName, setWantsName] = useState(false);
  const byName = wantsName || (called !== "" && address === called);
  const addresses = [...USUAL_ADDRESSES, { value: BY_NAME, text: called ? `My first name, ${called}` : "My first name" }, { value: "", text: "Nothing" }];
  const choose = (value: string): void => {
    setWantsName(value === BY_NAME && !called);
    if (value !== BY_NAME) change("address", value);
    else if (called) change("address", called);
  };
  return (
    <>
      <div class="row">
        <span class="words"><span id="character">Character</span></span>
        <div class="pair" role="radiogroup" aria-labelledby="character">
          {(["sterling", "vesper"] as const).map((who) => (
            <label key={who} class={who === character ? "chosen" : undefined} data-character={who}>
              <input type="radio" name="character" value={who} checked={who === character} onChange={() => change("character", who)} />{CHARACTER[who]}
            </label>
          ))}
        </div>
      </div>
      <Failed changes={changes} of={["character"]} />
      <Choose title="How to address me" value={byName ? BY_NAME : address} choices={byName ? addresses : withPresent(addresses, address, address)} onChoose={choose} />
      <Typed
        title="My name" {...(wantsName ? { help: "Type your first name here, and I call you by it." } : {})} value={name ?? ""} hint="Not set" longest={LONGEST_ADDRESS}
        onChange={(words) => {
          change("name", words || null);
          // Whoever is called by their name is called by the new one from now on.
          if (byName) change("address", addressOf(words));
          setWantsName(false);
        }}
      />
      <Failed changes={changes} of={["address", "name"]} />
      <Choose title="Humour" value={humour} choices={[{ value: "serious", text: "Serious" }, { value: "light", text: "Light" }, { value: "playful", text: "Playful" }]} onChoose={(value) => change("humour", value as Preferences["humour"])} />
      <Choose title="How much I say" help="You can always ask me for more." value={reply_length} choices={[{ value: "short", text: "Short" }, { value: "normal", text: "Normal" }]} onChoose={(value) => change("reply_length", value as Preferences["reply_length"])} />
      <Choose title="Hindi in writing" value={hindi_script} choices={[{ value: "roman", text: "Theek hai" }, { value: "devanagari", text: "ठीक है" }]} onChoose={(value) => change("hindi_script", value as Preferences["hindi_script"])} />
      <Failed changes={changes} of={["humour", "reply_length", "hindi_script"]} />
    </>
  );
};

/** How loud the assistant speaks. While one moves it, it only shows the number, and sends it when it is let go. */
const Volume = ({ value, onChange }: { value: number; onChange: (percent: number) => void }) => {
  const [moved, setMoved] = useState<number>();
  const percent = moved ?? value;
  return (
    <label class="row">
      <span class="words"><span>My volume</span><small>The volume of Windows stays as it is.</small></span>
      <span class="slides-to">
        <input type="range" min={0} max={100} step={5} aria-label="My volume" aria-valuetext={`${percent} percent`} value={percent} style={{ "--part": percent / 100 }} onInput={(event) => setMoved(Number(event.currentTarget.value))} onChange={(event) => { setMoved(undefined); onChange(Number(event.currentTarget.value)); }} />
        <span class="amount">{percent}%</span>
      </span>
    </label>
  );
};

const Voice = ({ state, changes }: Given) => {
  const { shown, change } = changes;
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof soundDevices>>>({ microphones: [], speakers: [] });
  // The user may have plugged something in while another window was in front.
  useEffect(() => {
    const look = (): void => { soundDevices().then(setDevices, () => undefined); };
    look();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  const [microphone, speaker] = [present(devices.microphones, shown.microphone), present(devices.speakers, shown.speaker)];
  const device = (list: Device[], picked: Device | null): Choice[] => withPresent([{ value: "", text: "As in Windows" }, ...list.map(({ id, name: text }) => ({ value: id, text }))], picked?.id ?? "", `${picked?.name}, not connected`);
  const pick = (key: "microphone" | "speaker", list: Device[]) => (id: string): void => change(key, list.find((one) => one.id === id) ?? null);
  return (
    <>
      <Choose title="Microphone" value={microphone?.id ?? ""} choices={device(devices.microphones, microphone)} onChoose={pick("microphone", devices.microphones)} />
      <Switch title="Mute microphone" help="While it is muted, I hear nothing at all." on={state.talking.muted} onChange={() => void mute()} />
      <Failed changes={changes} of={["microphone"]} />
      {state.trouble?.kind === "microphone" && <Note>{state.trouble.text}</Note>}
      <Choose title="Speaker" value={speaker?.id ?? ""} choices={device(devices.speakers, speaker)} onChoose={pick("speaker", devices.speakers)} />
      <Volume value={shown.volume} onChange={(percent) => change("volume", percent)} />
      <Switch title="Keep listening after a reply" help="For a few seconds, you can go on talking without the shortcut." on={shown.follow_up} onChange={(on) => change("follow_up", on)} />
      <Switch title="Sounds" help="A short sound when I begin to listen, and when I have heard you." on={shown.sounds} onChange={(on) => change("sounds", on)} />
      <Failed changes={changes} of={["speaker", "volume", "follow_up", "sounds"]} />
    </>
  );
};

const Greeting = ({ changes }: Given) => {
  const { shown: { greeting, greeting_weather, greeting_news, greeting_pc, city }, change } = changes;
  const off = greeting === "off";
  return (
    <>
      <Choose title="Greeting" help={greeting === "text" ? "It stands in a small bubble beside the orb." : undefined} value={greeting} choices={[{ value: "spoken", text: "Spoken" }, { value: "text", text: "Text only" }, { value: "off", text: "Off" }]} onChoose={(value) => change("greeting", value as Preferences["greeting"])} />
      <Switch title="Weather" help={city || off ? undefined : "For this, I need to know your city."} on={greeting_weather} off={off} onChange={(on) => change("greeting_weather", on)} />
      <Typed title="My city, for the weather" value={city} hint="Not set" longest={80} onChange={(words) => change("city", words)} />
      <Switch title="One headline from the news" on={greeting_news} off={off} onChange={(on) => change("greeting_news", on)} />
      <Switch title="How the PC is doing" help="Only when something needs attention, such as a full drive." on={greeting_pc} off={off} onChange={(on) => change("greeting_pc", on)} />
      <Failed changes={changes} of={["greeting", "greeting_weather", "city", "greeting_news", "greeting_pc"]} />
    </>
  );
};

const Appearance = ({ changes }: Given) => {
  const { shown: { glass, orb, follow_mouse, captions, reduce_motion }, change } = changes;
  return (
    <>
      <Switch title="Glass" help="Your desktop shines through this window." on={glass} onChange={(on) => change("glass", on)} />
      <Choose title="Floating orb" value={orb} choices={[{ value: "always", text: "Always" }, { value: "active", text: "Only while active" }]} onChoose={(value) => change("orb", value as Preferences["orb"])} />
      <Switch title="The large orb follows the mouse" on={follow_mouse} off={reduce_motion} onChange={(on) => change("follow_mouse", on)} />
      <Switch title="Live captions" help="What you and I say stands on the screen too." on={captions} onChange={(on) => change("captions", on)} />
      <Switch title="Reduce motion" help="Nothing moves, and two presses take the place of holding a button." on={reduce_motion} onChange={(on) => change("reduce_motion", on)} />
      <Failed changes={changes} of={["glass", "orb", "follow_mouse", "captions", "reduce_motion"]} />
    </>
  );
};

const Nudges = ({ state, changes }: Given) => {
  const { shown: { nudges, nudges_a_day, quiet_hours, quiet_from, quiet_to, quiet_mode }, change } = changes;
  const { busy, problem, run } = useRequest();
  /** An empty field is no time, and the last one counts until there is one. */
  const time = (key: "quiet_from" | "quiet_to", name: string, value: string) => <input type="time" class="field" aria-label={name} disabled={!quiet_hours} value={value} onChange={(event) => { const words = event.currentTarget.value; if (words) change(key, words); else event.currentTarget.value = value; }} />;
  return (
    <>
      <Switch title="Nudges" help="A full drive, a reminder that is close, or something that you have not tried." on={nudges} onChange={(on) => change("nudges", on)} />
      <Choose title="At most" value={String(nudges_a_day)} choices={[1, 2, 3, 4, 5].map((many) => ({ value: String(many), text: many === 1 ? "1 a day" : `${many} a day` }))} onChoose={(value) => change("nudges_a_day", Number(value))} />
      {state.hints_off > 0 && (
        <Act title={state.hints_off === 1 ? "One kind is switched off" : `${state.hints_off} kinds are switched off`}>
          <button type="button" class="button" disabled={busy} onClick={() => void run(allHints)}>Show all kinds again</button>
        </Act>
      )}
      {problem && <Note>{problem}</Note>}
      <Failed changes={changes} of={["nudges", "nudges_a_day"]} />
      <h3>Quiet</h3>
      <Switch title="Quiet hours" help="No nudges, and reminders come without my voice." on={quiet_hours} onChange={(on) => change("quiet_hours", on)} />
      <div class={`row times${quiet_hours ? "" : " off"}`}><span class="words"><span>From and until</span></span><span class="from-to">{time("quiet_from", "Quiet from", quiet_from)}<span aria-hidden="true">–</span>{time("quiet_to", "Quiet until", quiet_to)}</span></div>
      <Switch title="Quiet mode" help="The same at any time, until you switch it off." on={quiet_mode} onChange={(on) => change("quiet_mode", on)} />
      <Failed changes={changes} of={["quiet_hours", "quiet_from", "quiet_to", "quiet_mode"]} />
    </>
  );
};

const Game = ({ state, changes }: Given) => {
  const { shown: { game }, change } = changes;
  return (
    <>
      <div class="row"><span class="words"><span>Game mode</span><small>{{ automatic: "It begins when a game, a film or a presentation fills the screen.", on: "It is on until you choose something else.", off: "I never hold back, also in a game." }[game]}</small></span><Pills title="Game mode" name="game" value={game} choices={[{ value: "automatic", text: "Automatic" }, { value: "on", text: "On" }, { value: "off", text: "Off" }]} onChoose={(value) => change("game", value)} /></div>
      <Failed changes={changes} of={["game"]} />
      <p class="muted small about">{state.game ? "It is on now. " : ""}The floating orb hides, nothing moves, and I say nothing by myself. Your shortcut still works.</p>
    </>
  );
};

/** What the user has always allowed, with a switch to take it back (10.4). */
const Permissions = ({ state, changes }: Given) => {
  const { always } = state.rules;
  return (
    <>
      <Act title="Always allowed" help={always.length ? "I do this without asking. Switch it off, and I ask again." : "Nothing. I ask before I move, delete or shut down."}>{null}</Act>
      {always.map(({ kind, covers }) => <Switch key={kind} title={covers} on onChange={() => void askAgain(kind)} />)}
      <Switch title="Sound when I need your approval" on={changes.shown.approval_sounds} onChange={(on) => changes.change("approval_sounds", on)} />
      <Failed changes={changes} of={["approval_sounds"]} />
    </>
  );
};

/** The folders in which the assistant may work (10.5). */
const Folders = ({ state }: Given) => {
  const { busy, problem, run } = useRequest();
  const { usual, added } = state.rules;
  return (
    <>
      {usual.map(({ which, name, on }) => <Switch key={which} title={name} on={on} onChange={(now) => void switchFolder(which, now)} />)}
      {added.map((path) => (
        <div key={path} class="row">
          <span class="path" title={path}>{path}</span>
          <button type="button" class="button" aria-label={`Remove ${path}`} onClick={() => void removeFolder(path)}>Remove</button>
        </div>
      ))}
      <Act title="Another folder"><button type="button" class="button" disabled={busy} onClick={() => void run(addFolder)}>Add</button></Act>
      {problem && <Note>{problem}</Note>}
    </>
  );
};

const Email = ({ changes }: Given) => (
  <>
    <Choose title="Write emails in" value={changes.shown.email} choices={[{ value: "program", text: "My mail app" }, { value: "gmail", text: "Gmail in the browser" }, { value: "outlook", text: "Outlook.com" }, { value: "outlook_work", text: "Outlook for work" }]} onChoose={(value) => changes.change("email", value as Preferences["email"])} />
    <Failed changes={changes} of={["email"]} />
  </>
);

/** What the plan gives for a day, in words. What it does not have at all is not hidden. */
const limitsOf = ({ typed_messages_a_day: typed, live_answers_a_day: answers, complex_tasks_a_day: tasks, hard_tasks_a_month: hard, voice_minutes_a_day: voice }: NonNullable<AppState["plan"]>["limits"]): [string, string][] => [
  ["Voice", `${voice} ${voice === 1 ? "minute" : "minutes"} a day`], ["Typed messages", `${typed} a day`], ["Answers from the web", `${answers} a day`], ["Longer tasks", `${tasks} a day`], ["Hard tasks", hard ? `${hard} a month` : "None"],
];

const PlanGroup = ({ state: { plan, minutes } }: Given) => {
  const now = useNow(60_000);
  if (!plan) return <p class="muted small about">I can't see your plan while I'm offline.</p>;
  const ends = plan.ends_at ? new Date(plan.ends_at) : undefined;
  return (
    <>
      <Act title={planOf(plan, now)} help={plan.id === "none" ? "Your plan has ended. Choose a plan to carry on." : ends ? `Until ${longDate(ends)}` : undefined}>{null}</Act>
      {minutes && (
        <div class="row stands">
          <span class="words"><span>Voice minutes left today</span></span><span class="amount">{minutes.left} of {minutes.of}</span>
          <div class="meter"><div class="track" role="meter" aria-label="Voice minutes left today" aria-valuemin={0} aria-valuemax={minutes.of} aria-valuenow={minutes.left}><div class="fill" style={{ "--part": minutes.of ? Math.min(1, minutes.left / minutes.of) : 0 }} /></div></div>
        </div>
      )}
      {plan.id !== "none" && <dl class="limits">{limitsOf(plan.limits).map(([name, many]) => <div key={name}><dt>{name}</dt><dd>{many}</dd></div>)}</dl>}
    </>
  );
};

const Privacy = ({ state }: Given) => {
  const [asks, setAsks] = useState<"activity" | "conversations">();
  const [came, setCame] = useState<string[]>([]);
  const gone = <span class="gone" role="status"><TickIcon />Deleted</span>;
  const button = (what: "activity" | "conversations", text: string) => (came.includes(what) ? gone : <button type="button" class="button" disabled={!state.online} onClick={() => setAsks(what)}>{text}</button>);
  return (
    <>
      <p class="about">What you say and type, and the list of what I have done, are deleted after 30 days. The sound of your voice is never stored.</p>
      <Act title="Conversations" help="What you have said and typed, and what I have answered.">{button("conversations", "Delete now")}</Act>
      <Act title="Activity" help="The list of what I have done on this PC.">{button("activity", "Clear activity")}</Act>
      <Act title="Memory" help="What I remember about you stays until you delete it."><button type="button" class="button" onClick={() => void goTo("memory")}>Open</button></Act>
      {!state.online && <p class="muted small">I'm offline. You can delete this when the connection is back.</p>}
      {asks === "conversations" && <Sure title="Delete all conversations?" yes="Delete them" onClose={() => setAsks(undefined)} onYes={async () => { await deleteConversations(); setCame((all) => [...all, "conversations"]); }}>They can't be brought back, and I no longer know what we have talked about. Longer tasks that are over are deleted too, and one that is still open keeps what you have asked for until it is over. Your reminders, your routines and what I remember stay.</Sure>}
      {asks === "activity" && <Sure title="Clear the whole list?" yes="Clear activity" onClose={() => setAsks(undefined)} onYes={async () => { await clearActivity(); setCame((all) => [...all, "activity"]); }}>The list can't be brought back, and the longer tasks that are over go with it. What was done stays as it is, and what can be undone you can still undo by voice.</Sure>}
    </>
  );
};

const General = ({ state, changes }: Given) => {
  const out = useRequest();
  const licences = useRequest();
  return (
    <>
      <Switch title="Start with Windows" help="I wait in the corner of your screen, and open no window." on={changes.shown.start_with_windows} onChange={(on) => changes.change("start_with_windows", on)} />
      <Failed changes={changes} of={["start_with_windows"]} />
      <Act title="Account" help={state.account!.email}><button type="button" class="button" disabled={out.busy} onClick={() => void out.run(signOut)}>Sign out</button></Act>
      {out.problem && <Note>{out.problem}</Note>}
      <Act title="Version" help={state.version}>{null}</Act>
      <Act title="Licences" help="Of the software that this app is made with."><button type="button" class="button" onClick={() => void licences.run(showLicences)}>Show</button></Act>
      {licences.problem && <Note>{licences.problem}</Note>}
    </>
  );
};

const CONTENT: Record<Exclude<SettingsGroup, "shortcuts">, (given: Given) => ComponentChildren> = {
  assistant: Assistant, voice: Voice, greeting: Greeting, appearance: Appearance, nudges: Nudges, game: Game, permissions: Permissions, folders: Folders, email: Email, plan: PlanGroup, privacy: Privacy, general: General,
};

/** All settings (13.6): their groups on the left, and one of them at a time on the right. */
export const Settings = ({ state }: { state: AppState }) => {
  const changes = useChanges(state.preferences);
  const { group } = state;
  const list = useRef<HTMLElement>(null);
  const glider = useGlider(list, "[aria-current]", group);
  // In a low window, the group that was opened by voice can be out of sight.
  useLayoutEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [group]);
  const [, title, lead] = GROUPS.find(([name]) => name === group) ?? GROUPS[0]!;
  const Content = group === "shortcuts" ? undefined : CONTENT[group];
  return (
    <main class="page settings">
      <nav ref={list} class="groups" aria-label="Groups of settings">
        <h1>Settings</h1>
        <span ref={glider} class="glider" aria-hidden="true" />
        {GROUPS.map(([name, text]) => <button key={name} type="button" aria-current={name === group ? "true" : undefined} onClick={() => void goTo("settings", name)}>{text}</button>)}
      </nav>
      <section key={group} class="group-of" aria-label={title}>
        <h2>{title}</h2>
        <p class="lead">{lead}</p>
        {Content ? <div class="card"><Content state={state} changes={changes} /></div> : <Shortcuts state={state} />}
      </section>
    </main>
  );
};
