import { type ComponentChildren, render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { Activity } from "../activity.tsx";
import { sendNow, useStill, Waiting } from "../approval.tsx";
import {
  addFolder, type AppState, askAgain, cancelSignIn, checkShortcut, type CheckedShortcut, closeMain, type Device, goTo, type Line, maximiseMain, messageOf, minimiseMain, moveHere, type Preferences, type Pressed, recordShortcut,
  removeFolder, reopenBrowser, saveShortcut, sendCode, setPreference, type ShortcutName, signInWays, type SignInStep, signInWithCode, signInWithGoogle, signOut, soundDevices, switchFolder, type Task,
} from "../bridge.ts";
import { CloseIcon, GoogleIcon, MailIcon, MaximiseIcon, MinimiseIcon, WarningIcon } from "../icons.tsx";
import { Light } from "../light/light.tsx";
import { colourOf } from "../light/shine.ts";
import { ACCENT, OrbView } from "../orb/orb.tsx";
import { level, modeOf, useApp } from "../state.ts";
import { FullTask, isOver, SmallTask, stepOf, useKept } from "../task.tsx";

const Note = ({ children }: { children: ComponentChildren }) => <p class="note" role="alert"><WarningIcon /><span>{children}</span></p>;

const Keys = ({ keys }: { keys: string[] }) => (
  <span class="keys">{keys.flatMap((key, i) => [...(i ? [<span key={`plus-${i}`}>+</span>] : []), <kbd key={key} class="key">{key}</kbd>])}</span>
);

/** Runs one request at a time, and keeps what went wrong for the user. */
const useRequest = () => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try { await work(); } catch (error) { setProblem(messageOf(error)); } finally { setBusy(false); }
  };
  return { busy, problem, run, clear: () => setProblem(undefined) };
};

/** Sends one change after another, so that none gets lost. What was chosen is shown at once, also while the server takes its time. */
const useChanges = (known: Preferences) => {
  const [chosen, setChosen] = useState<Partial<Preferences>>({});
  const [problem, setProblem] = useState<string>();
  const last = useRef(Promise.resolve());
  const change = <K extends keyof Preferences>(key: K, value: Preferences[K]): void => {
    setProblem(undefined);
    setChosen((now) => ({ ...now, [key]: value }));
    last.current = last.current.then(() => setPreference(key, value)).catch((error: unknown) => setProblem(messageOf(error))).then(() => {
      // From now on the program's own word counts, unless something else was chosen meanwhile.
      setChosen(({ [key]: mine, ...others }) => (mine === value ? (others as Partial<Preferences>) : { ...others, [key]: mine } as Partial<Preferences>));
    });
  };
  return { shown: { ...known, ...chosen }, problem, change };
};

/** Windows gives a device a new id and a number when it sits in another socket: "Microphone (2- USB Audio)". The app knows it all the same (core/src/devices.rs). */
const withoutNumber = (name: string): string => name.replace(/\(\d+- /, "(");
const present = (list: Device[], picked: Device | null): Device | null => (picked && (list.find(({ id }) => id === picked.id) ?? list.find(({ name }) => withoutNumber(name) === withoutNumber(picked.name)))) ?? picked;

/** Counts the seconds down until a new code can be sent. */
const useCountdown = (): [number, (seconds: number) => void] => {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setLeft(left - 1), 1_000);
    return () => clearTimeout(timer);
  }, [left]);
  return [left, setLeft];
};

type Step = { at: "start" } | { at: "browser" } | { at: "address" } | { at: "code"; email: string } | { at: "move"; other: string; left: number };

/** Signing in (13.5, step 1). When it is done, the program says so in the state, and this page goes away by itself. */
const SignIn = ({ signedOut }: { signedOut: string | null }) => {
  const [step, setStep] = useState<Step>({ at: "start" });
  const [ways, setWays] = useState<{ google: boolean; email: boolean }>();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [wait, setWait] = useCountdown();
  const { busy, problem, run, clear } = useRequest();
  const field = useRef<HTMLInputElement>(null);

  const load = () => run(async () => setWays(await signInWays()));
  useEffect(() => void load(), []);
  useLayoutEffect(() => field.current?.focus(), [step.at]);

  const follow = (result: SignInStep): void => {
    if (result.step === "device_taken") setStep({ at: "move", other: result.other_device, left: result.moves_left });
  };
  const back = (): void => { clear(); setCode(""); setStep({ at: "start" }); };
  const google = () => run(async () => {
    setStep({ at: "browser" });
    try { follow(await signInWithGoogle()); } catch (error) { setStep({ at: "start" }); throw error; }
  });
  const askForCode = (address: string) => run(async () => {
    setWait(await sendCode(address));
    setCode("");
    setStep({ at: "code", email: address });
  });

  const page = (title: string, lead: string, content: ComponentChildren) => (
    <main class="page">
      <OrbView character="sterling" size={180} mode={busy && step.at !== "browser" ? "working" : "idle"} />
      <h1>{title}</h1>
      <p class="lead">{lead}</p>
      <div class="stack">{content}{problem && <Note>{problem}</Note>}</div>
    </main>
  );

  switch (step.at) {
    case "start":
      return page(`Welcome to ${SHORT_NAME}`, "Sign in to start your free trial.", ways ? (
        <>
          {ways.google && <button type="button" class="button google" disabled={busy} onClick={google}><GoogleIcon />Continue with Google</button>}
          {ways.email && <button type="button" class="button" disabled={busy} onClick={() => { clear(); setStep({ at: "address" }); }}><MailIcon />Continue with email</button>}
          {!ways.google && !ways.email && <Note>Signing in is not set up on the server yet.</Note>}
          <p class="muted small">By continuing, you confirm that you are 18 or older.</p>
          {signedOut && !problem && <Note>{signedOut}</Note>}
        </>
      ) : problem ? <button type="button" class="button main" onClick={load}>Try again</button> : null);

    case "browser":
      return page("Go on in your browser", `Choose your Google account there, then come back to ${SHORT_NAME}.`, (
        <>
          <button type="button" class="button" onClick={() => void reopenBrowser()}>Open the page again</button>
          <button type="button" class="link" onClick={() => void cancelSignIn()}>Cancel</button>
        </>
      ));

    case "address":
      return page("What is your email address?", "We send you a code with six digits. You need no password.", (
        <form class="stack" style={{ marginTop: 0 }} onSubmit={(event) => { event.preventDefault(); void askForCode(email.trim()); }}>
          <input ref={field} class="field" type="email" required maxLength={254} aria-label="Email address" placeholder="you@example.com" value={email} onInput={(event) => setEmail(event.currentTarget.value)} />
          <button type="submit" class="button main" disabled={busy || !email.trim()}>Send the code</button>
          <button type="button" class="link" onClick={back}>Back</button>
        </form>
      ));

    case "code":
      return page("Type the code", `It is in the email that we have just sent to ${step.email}.`, (
        <form class="stack" style={{ marginTop: 0 }} onSubmit={(event) => { event.preventDefault(); void run(async () => follow(await signInWithCode(code))); }}>
          <input
            ref={field} class="field" inputMode="numeric" required maxLength={64} pattern="[0-9]{6}" autocomplete="off" aria-label="Code with six digits" placeholder="123456" value={code}
            onInput={(event) => { const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 6); event.currentTarget.value = digits; setCode(digits); }}
          />
          <button type="submit" class="button main" disabled={busy || code.length !== 6}>Sign in</button>
          {wait > 0 ? <p class="muted small waiting">You can ask for a new code in {wait} seconds.</p> : <button type="button" class="link" disabled={busy} onClick={() => void askForCode(step.email)}>Send a new code</button>}
          <button type="button" class="link" onClick={back}>Use another way</button>
        </form>
      ));

    case "move":
      return page(`Move ${SHORT_NAME} to this PC?`, `Your account is in use on ${step.other}. It would be signed out there.`, (
        <>
          <button type="button" class="button main" disabled={busy || step.left === 0} onClick={() => void run(async () => follow(await moveHere()))}>Move it to this PC</button>
          <button type="button" class="button" onClick={back}>Cancel</button>
          <p class="muted small">{step.left === 0 ? "You have moved it too often. It works again when the first of these moves is 30 days old." : `You can still do this ${step.left === 1 ? "once" : `${step.left} times`} in the next 30 days.`}</p>
        </>
      ));
  }
};

/** Records a new shortcut (7.9, 13.6). It shows the keys while they are pressed, and says what speaks against them. */
const Recorder = ({ name, onDone }: { name: ShortcutName; onDone: () => void }) => {
  const [checked, setChecked] = useState<CheckedShortcut>();
  const [hears, setHears] = useState(true);
  const { busy, problem, run } = useRequest();
  const box = useRef<HTMLDivElement>(null);

  // The present shortcuts sleep only while the box has the focus. Whoever leaves the recorder open and works elsewhere needs them.
  useLayoutEffect(() => {
    box.current?.focus();
    return () => void recordShortcut(false);
  }, []);

  // The keys whose press has come here, and what was held at the last press.
  const down = useRef(new Set<string>());
  const held = useRef<Omit<Pressed, "code" | "key">>(undefined);

  const press = (event: KeyboardEvent): void => {
    // Tab moves on and Escape cancels, as everywhere. With Ctrl or Alt they can be part of a shortcut.
    if (!event.ctrlKey && !event.altKey && (event.key === "Tab" || event.key === "Escape")) {
      if (event.key === "Escape") onDone();
      return;
    }
    event.preventDefault();
    if (event.repeat) return;
    down.current.add(event.code);
    held.current = { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, win: event.metaKey, alt_graph: event.getModifierState("AltGraph") };
    void checkShortcut(name, { ...held.current, code: event.code, key: event.key }).then(setChecked);
  };
  // If another app has the shortcut, Windows gives it the press of the last key, and only the release comes here. The
  // program finds out that it is taken, and says so.
  const release = (event: KeyboardEvent): void => {
    const missed = !down.current.delete(event.code);
    if (missed && held.current && (held.current.ctrl || held.current.alt || held.current.shift || held.current.alt_graph)) void checkShortcut(name, { ...held.current, code: event.code, key: event.key }).then(setChecked);
  };
  const verdict = checked?.verdict;

  return (
    <>
      <div ref={box} class="recorder" tabIndex={0} role="textbox" aria-label="Press the new shortcut" onFocus={() => { down.current.clear(); held.current = undefined; setHears(true); void recordShortcut(true); }} onBlur={() => { setHears(false); void recordShortcut(false); }} onKeyDown={press} onKeyUp={release}>
        {checked?.keys.length ? <Keys keys={checked.keys} /> : <span class="muted">{hears ? "Press the new shortcut" : "Click here, then press the new shortcut"}</span>}
      </div>
      {verdict && verdict.kind !== "good" && <Note>{verdict.text}</Note>}
      {problem && <Note>{problem}</Note>}
      <div class="actions">
        <button type="button" class="button" onClick={onDone}>Cancel</button>
        <button type="button" class="button main" disabled={busy || !checked?.saved || verdict?.kind === "refused"} onClick={() => void run(async () => { await saveShortcut(name, checked!.saved!); onDone(); })}>Use this shortcut</button>
      </div>
    </>
  );
};

const SHORTCUTS: [ShortcutName, string, string][] = [
  ["talk", "Talk", "Tap it to talk or type. Hold it to speak."],
  ["mute", "Mute microphone", "Switches the microphone off and on."],
  ["stop", "Stop everything", "Silences the assistant, closes the bar, and pauses a task."],
];

/** The three shortcuts. While one is recorded, the others step aside. */
const Shortcuts = ({ state, only, onRecord }: { state: AppState; only?: ShortcutName; onRecord?: (on: boolean) => void }) => {
  const [recording, setRecording] = useState<ShortcutName>();
  const record = (name?: ShortcutName): void => { setRecording(name); onRecord?.(name !== undefined); };
  return (
    <section class="card" aria-label="Shortcuts">
      {SHORTCUTS.filter(([name]) => (!only || name === only) && (!recording || name === recording)).map(([name, title, does]) => {
        const { keys, problem } = state.shortcuts[name];
        return (
          <div key={name} class="stacked">
            <div class="row">
              <div>
                <h2>{title}</h2>
                <p>{name === "talk" && !state.can_talk ? "Opens the bar where you can type." : does}</p>
                {recording !== name && <Keys keys={keys} />}
              </div>
              {recording !== name && <button type="button" class="button" aria-label={`Change the shortcut for ${title}`} onClick={() => record(name)}>Change</button>}
            </div>
            {recording === name && <Recorder name={name} onDone={() => record()} />}
            {recording !== name && problem && <Note>{problem}</Note>}
          </div>
        );
      })}
    </section>
  );
};

interface Choice { value: string; text: string }

/** One setting with a few values to choose from. */
const Choose = ({ title, value, choices, onChoose }: { title: string; value: string; choices: Choice[]; onChoose: (value: string) => void }) => (
  <label class="row">
    <span>{title}</span>
    <select class="choose" value={value} onChange={(event) => onChoose(event.currentTarget.value)}>
      {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.text}</option>)}
    </select>
  </label>
);

const Switch = ({ title, on, onChange }: { title: string; on: boolean; onChange: (on: boolean) => void }) => (
  <label class="row"><span>{title}</span><input type="checkbox" role="switch" class="switch" checked={on} onChange={(event) => onChange(event.currentTarget.checked)} /></label>
);

/** The settings of the assistant that this version needs. The whole list comes in Phase 5 (13.6). */
const Assistant = ({ state }: { state: AppState }) => {
  const { shown, problem, change } = useChanges(state.preferences);
  /** The city as it is being typed. Nothing that changes in the app takes it out of the field. */
  const [typed, setTyped] = useState<string>();
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof soundDevices>>>({ microphones: [], speakers: [] });
  // The user may have plugged something in while another window was in front.
  useEffect(() => {
    const look = (): void => { soundDevices().then(setDevices, () => undefined); };
    look();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  const { character, address, name, greeting, hindi_script, city, follow_up, sounds, email } = shown;
  const [microphone, speaker] = [present(devices.microphones, shown.microphone), present(devices.speakers, shown.speaker)];
  const set = <K extends keyof Preferences>(key: K) => (value: unknown): void => change(key, value as Preferences[K]);

  // What was chosen elsewhere, or is unplugged now, stays in the list, or the page would show something else than what counts.
  const withPresent = (choices: Choice[], value: string, text: string): Choice[] => (choices.some((choice) => choice.value === value) ? choices : [...choices, { value, text }]);
  const addresses = withPresent([
    { value: "sir", text: "Sir" }, { value: "ma'am", text: "Ma'am" }, { value: "boss", text: "Boss" }, ...(name && !["sir", "ma'am", "boss"].includes(name) ? [{ value: name, text: name }] : []), { value: "", text: "Nothing" },
  ], address, address);
  const device = (list: Device[], picked: Device | null): Choice[] =>
    withPresent([{ value: "", text: "As in Windows" }, ...list.map(({ id, name: text }) => ({ value: id, text }))], picked?.id ?? "", `${picked?.name}, not connected`);
  const pick = (key: "microphone" | "speaker", list: Device[]) => (id: string): void => set(key)(list.find((one) => one.id === id) ?? null);

  return (
    <section class="card" aria-label="Assistant">
      <div class="row">
        <span id="character">Character</span>
        <div class="pair" role="radiogroup" aria-labelledby="character">
          {(["sterling", "vesper"] as const).map((who) => (
            <label key={who} class={who === character ? "chosen" : undefined}>
              <input type="radio" name="character" value={who} checked={who === character} onChange={() => set("character")(who)} />{who === "vesper" ? "Vesper" : "Sterling"}
            </label>
          ))}
        </div>
      </div>
      <Choose title="How to address me" value={address} choices={addresses} onChoose={set("address")} />
      <Choose title="Greeting" value={greeting} choices={[{ value: "spoken", text: "Spoken" }, { value: "text", text: "Text only" }, { value: "off", text: "Off" }]} onChoose={set("greeting")} />
      <Choose title="Hindi in writing" value={hindi_script} choices={[{ value: "roman", text: "Theek hai" }, { value: "devanagari", text: "ठीक है" }]} onChoose={set("hindi_script")} />
      <label class="row">
        <span>My city, for the weather</span>
        <input
          class="field short" maxLength={80} autocomplete="off" spellcheck={false} placeholder="Not set" value={typed ?? city} onInput={(event) => setTyped(event.currentTarget.value)}
          onChange={(event) => { const words = event.currentTarget.value.trim(); setTyped(undefined); if (words !== city) set("city")(words); }}
          // Whoever only looks something up in another window goes on typing afterwards. Then the field is still the active one.
          onBlur={(event) => { if (document.activeElement !== event.currentTarget) setTyped(undefined); }}
        />
      </label>
      <Choose title="Write emails in" value={email} choices={[{ value: "program", text: "My mail app" }, { value: "gmail", text: "Gmail in the browser" }, { value: "outlook", text: "Outlook.com" }, { value: "outlook_work", text: "Outlook for work" }]} onChoose={set("email")} />
      <Choose title="Microphone" value={microphone?.id ?? ""} choices={device(devices.microphones, microphone)} onChoose={pick("microphone", devices.microphones)} />
      <Choose title="Speaker" value={speaker?.id ?? ""} choices={device(devices.speakers, speaker)} onChoose={pick("speaker", devices.speakers)} />
      <Switch title="Keep listening after a reply" on={follow_up} onChange={set("follow_up")} />
      <Switch title="Sounds" on={sounds} onChange={set("sounds")} />
      {problem && <Note>{problem}</Note>}
    </section>
  );
};

/** The folders in which the assistant may work (10.5, 13.6). */
const Folders = ({ state }: { state: AppState }) => {
  const { busy, problem, run } = useRequest();
  const { usual, added } = state.rules;
  return (
    <section class="card" aria-label="Folders">
      <div class="row">
        <div><h2>Folders</h2><p>I find, open, move and save files only here.</p></div>
        <button type="button" class="button" disabled={busy} onClick={() => void run(addFolder)}>Add</button>
      </div>
      {problem && <Note>{problem}</Note>}
      {added.map((path) => (
        <div key={path} class="row">
          <span class="path" title={path}>{path}</span>
          <button type="button" class="button" aria-label={`Remove ${path}`} onClick={() => void removeFolder(path)}>Remove</button>
        </div>
      ))}
      <div class="usual">{usual.map(({ which, name, on }) => <Switch key={which} title={name} on={on} onChange={(now) => void switchFolder(which, now)} />)}</div>
    </section>
  );
};

/** What the user has always allowed, with a switch to take it back (10.4). */
const Permissions = ({ state }: { state: AppState }) => (
  <section class="card" aria-label="Permissions">
    <div class="row"><div><h2>Always allowed</h2><p>{state.rules.always.length ? "I do this without asking. Switch it off, and I ask again." : "Nothing. I ask before I move, delete or shut down."}</p></div></div>
    {state.rules.always.map(({ kind, covers }) => <Switch key={kind} title={covers} on onChange={() => void askAgain(kind)} />)}
  </section>
);

const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };

/** What the large words say while there is a task, and the line under them. "Stop" ends only the speaking, so it names the words that end the task (decision 0015). */
const wordsOf = ({ online, can_talk }: AppState, task: Task): [string, string] => {
  const step = stepOf(task);
  const at = (then: string): string => [step && `${step}.`, then].filter(Boolean).join(" ");
  if (isOver(task)) return [{ done: "Done", stopped: "Stopped", failed: "That did not work" }[task.state as "done"], task.title];
  const say = can_talk ? "Say" : "Type";
  const offline = "No connection.";
  if (task.state === "paused") return ["Paused", at(online ? `${say} “Carry on with the task” when you are ready.` : offline)];
  const end = `${say} “Cancel the task” to end it.`;
  if (task.state === "waiting_for_answer") return ["I need an answer", at(online ? end : offline)];
  return online ? ["Working on it", at(end)] : ["I'm offline", at("Waiting for the connection.")];
};

/** While there is a task, it has the upper part of the window: the orb at work and what is said, and beside them all steps (16.2). */
const AtWork = ({ state, task }: { state: AppState; task: Task }) => {
  const { account, talking } = state;
  const [headline, line] = wordsOf(state, task);
  const kept = useKept();
  return (
    <>
      <div class="tells">
        <OrbView character={account!.character} mode={modeOf(state)} muted={talking.muted} level={level} size={208} beside={talking.mode === "idle"} />
        <h1>{headline}</h1>
        <p class="lead" role="status">{line}</p>
        {talking.hears && <p class="heard">You said: {talking.hears}</p>}
        {talking.says && <p class="spoken">{talking.says}</p>}
      </div>
      <div class="lit-card" {...kept}>
        <FullTask key={task.id} state={state} task={task} />
        <Light rounded={20} colour={COLOUR[account!.character]} on home="bottom right" round={`${task.id} ${isOver(task)}`} />
      </div>
    </>
  );
};

/** What there is to set in this version. The full window comes in Phase 5. */
const Home = ({ state, first }: { state: AppState; first: boolean }) => {
  const [recording, setRecording] = useState(false);
  const { busy, run } = useRequest();
  const { account, minutes, can_talk, talking } = state;
  const name = account!.character === "vesper" ? "Vesper" : "Sterling";
  return (
    <main class={`page${first ? "" : " wide"}`}>
      {(first || !state.task) && <header>
        <OrbView character={account!.character} mode={talking.mode} muted={talking.muted} level={level} size={!first ? 96 : recording ? 120 : 180} />
        <div>
          <h1>{first ? `How do you want to call ${name}?` : state.online ? `${SHORT_NAME} is ready` : `${SHORT_NAME} is offline`}</h1>
          <p class="lead">{first ? "Press this shortcut anywhere in Windows. You can also click the orb at the bottom right of your screen."
            : !state.online ? "I'm offline. I'll be back when the connection returns."
            : !can_talk ? "The voice is not set up on this server yet. You can type."
            : minutes ? `${minutes.left} of ${minutes.of} voice minutes left today.` : "Press the shortcut anywhere in Windows, or click the orb."}</p>
        </div>
      </header>}
      {first ? <Shortcuts state={state} only="talk" onRecord={setRecording} /> : (
        <div class="columns">
          <div>
            <Shortcuts state={state} />
            <Folders state={state} />
          </div>
          <div>
            <Assistant state={state} />
            <Permissions state={state} />
            <section class="card" aria-label="Account">
              <div class="row">
                <div><h2>Account</h2><p>{account!.email}</p></div>
                <button type="button" class="button" disabled={busy} onClick={() => void run(signOut)}>Sign out</button>
              </div>
            </section>
          </div>
        </div>
      )}
      {first && !recording && <div class="stack"><button type="button" class="button main" onClick={() => void closeMain()}>Done</button></div>}
      <p class="footer">{state.version}</p>
    </main>
  );
};

/** The two pages of this version. The rail with all of them comes in Phase 5 (13.4). */
const Tabs = ({ state }: { state: AppState }) => (
  <nav class="tabs" aria-label="Pages">
    {([["home", "Settings"], ["activity", "Activity"]] as const).map(([page, name]) => (
      <button key={page} type="button" aria-current={state.page === page ? "page" : undefined} onClick={() => void goTo(page)}>{name}</button>
    ))}
  </nav>
);

const MainWindow = () => {
  const [added, setAdded] = useState<Line>();
  const state = useStill(useApp((event) => { if (event.kind === "activity") setAdded(event.line); }));
  // Who has just signed in gets to know the shortcut first.
  const signedOutBefore = useRef(false);
  if (state && !state.account) signedOutBefore.current = true;
  const isFirst = signedOutBefore.current;
  const task = isFirst ? null : state?.task;
  /** On the first page, a task has more room, and what waits for the user stands below it. */
  const isAtWork = Boolean(task) && state?.page === "home";
  const asks = useRef<HTMLDivElement>(null);
  // In a low window, the question would begin below its edge.
  useLayoutEffect(() => { if (isAtWork) asks.current?.scrollIntoView({ block: "nearest" }); }, [state?.card?.id, isAtWork]);
  return (
    <div class="window">
      <header class="titlebar">
        <img src="wordmark.svg" alt={SHORT_NAME} />
        <div>
          <button type="button" aria-label="Minimise" onClick={() => void minimiseMain()}><MinimiseIcon /></button>
          <button type="button" aria-label="Maximise" onClick={() => void maximiseMain()}><MaximiseIcon /></button>
          <button type="button" aria-label="Close to tray" onClick={() => { sendNow(); void closeMain(); }}><CloseIcon /></button>
        </div>
      </header>
      {state && !state.account && <SignIn signedOut={state.signed_out} />}
      {state?.account && !isFirst && <Tabs state={state} />}
      {state?.account && (
        <div class={`stage${isAtWork ? " work" : ""}`}>
          {/* What waits for the user stands above everything else, whichever page is open (10.4). In this place of the page it stays the same, also if a task comes or goes, and the style puts it where it belongs. */}
          {state.card && <div key={state.card.id} ref={asks} class="waits"><Waiting card={state.card} /></div>}
          {task && (isAtWork ? <AtWork key="work" state={state} task={task} /> : <div key="beside" class="beside-page"><SmallTask key={task.id} state={state} task={task} /></div>)}
          {state.page === "activity" ? <main key="activity" class="page wide top"><Activity added={added} online={state.online} /></main> : <Home key="home" state={state} first={isFirst} />}
        </div>
      )}
    </div>
  );
};

render(<MainWindow />, document.getElementById("root")!);
