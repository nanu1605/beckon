import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Character } from "../../../shared/generated/typescript/protocol.ts";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { type AppState, finishSetUp, hearSample, help, messageOf, setPreference, tryMicrophone } from "../bridge.ts";
import { useCalm } from "../calm.ts";
import { MicIcon, PauseIcon, PlayIcon, TickIcon } from "../icons.tsx";
import { OrbView } from "../orb/orb.tsx";
import { Note, Switch, useChanges, useRequest } from "../parts.tsx";
import { level } from "../state.ts";
import { addressOf, CHARACTER, greetingAt, HELPS, LONGEST_ADDRESS } from "../words.ts";
import { ChooseDevice, useDevices } from "./devices.tsx";
import { Shortcuts } from "./shortcuts.tsx";

const MANNER: Record<Character, string> = { sterling: "Composed, precise and quietly amused.", vesper: "Poised, quick and a step ahead." };

/** How large an orb can be in this window: as high as what the rest of the page leaves. If that is less than `least`, the page scrolls. */
const useOrbSize = (rest: number, most: number, least: number): number => {
  const [height, setHeight] = useState(innerHeight);
  useEffect(() => {
    const look = (): void => setHeight(innerHeight);
    addEventListener("resize", look);
    return () => removeEventListener("resize", look);
  }, []);
  return Math.min(most, Math.max(least, height - rest));
};

/** One step: what is asked, one line of help, the choices, and at the bottom how far it is (16.4). */
const Step = ({ title, lead, line, children, buttons }: { title: string; lead: string; line: string; children: ComponentChildren; buttons?: ComponentChildren }) => {
  const head = useRef<HTMLHeadingElement>(null);
  // Who uses a screen reader hears where they are now, and goes on from there.
  useLayoutEffect(() => head.current!.focus(), []);
  return (
    <main class="welcome setup">
      <h1 ref={head} tabIndex={-1}>{title}</h1>
      <p class="lead">{lead}</p>
      {children}
      {buttons && <div class="ways">{buttons}</div>}
      <p class="line">{line}</p>
    </main>
  );
};

/** Who would you like to work with? The one who speaks has the orb of somebody who speaks, and it follows the real voice. */
const Who = ({ state, onChosen }: { state: AppState; onChosen: () => void }) => {
  const { busy, problem, run } = useRequest();
  const sample = useRequest();
  const size = useOrbSize(446, 210, 96);
  const chosen = state.preferences.character;
  // Whoever goes on does not want to hear the end of it.
  useEffect(() => () => void hearSample(null), []);
  return (
    <Step title="Who would you like to work with?" lead="Both speak English, Hindi and Hinglish. You can switch at any time." line="Step 1 of 3. Next: how they should address you.">
      <div class="two">
        {(["sterling", "vesper"] as const).map((who) => {
          const [name, speaks] = [CHARACTER[who], state.sample === who];
          return (
            <section key={who} class={`who${who === chosen ? " chosen" : ""}`} data-character={who} aria-label={name}>
              {who === chosen && <span class="tick" title={`${name} is chosen`}><TickIcon /><span class="unseen">Chosen</span></span>}
              <OrbView character={who} mode={speaks ? "speaking" : "idle"} level={level} size={size} />
              <h2>{name}</h2>
              <p>{MANNER[who]}</p>
              <div>
                <button type="button" class="button" onClick={(event) => { if (event.detail < 2) void sample.run(() => hearSample(speaks ? null : who)); }}>{speaks ? <PauseIcon /> : <PlayIcon />}{speaks ? "Stop the sample" : `Hear ${name}`}</button>
                <button type="button" class="button main" disabled={busy} onClick={() => void run(() => setPreference("character", who)).then((worked) => { if (worked) onChosen(); })}>Choose {name}</button>
              </div>
            </section>
          );
        })}
      </div>
      {(problem ?? sample.problem) && <Note>{problem ?? sample.problem}</Note>}
    </Step>
  );
};

type Called = "sir" | "ma'am" | "boss" | "name" | "";
const CALLED: { value: Called; text: string }[] = [{ value: "sir", text: "Sir" }, { value: "ma'am", text: "Ma'am" }, { value: "boss", text: "Boss" }, { value: "name", text: "My first name" }, { value: "", text: "Nothing" }];

/** How should they address you? Nobody guesses it from a voice or a name (7.2), so it is asked. Below it stands how it sounds. */
const How = ({ state, onBack, onDone }: { state: AppState; onBack: () => void; onDone: () => void }) => {
  const { address, name: known, character } = state.preferences;
  const [called, setCalled] = useState<Called>(() => (["sir", "ma'am", "boss", ""].includes(address) ? (address as Called) : "name"));
  // "sir" from the last time is no name.
  const [name, setName] = useState(() => addressOf(known ?? (CALLED.some(({ value }) => value === address) ? "" : address)));
  const field = useRef<HTMLInputElement>(null);
  const { busy, problem, run, clear } = useRequest();
  const clicked = useRef(false);
  const room = useOrbSize(560, 150, 0);
  // A very small one would only look lost.
  const size = room < 80 ? 0 : room;
  useLayoutEffect(() => { if (clicked.current && called === "name") field.current?.focus(); }, [called]);
  const words = called === "name" ? addressOf(name) : called;
  const next = (): void => {
    if (called === "name" && !words) return;
    void run(async () => {
      if (called === "name" && words !== known) await setPreference("name", words);
      await setPreference("address", words);
    }).then((worked) => { if (worked) onDone(); });
  };
  return (
    <form class="around" onSubmit={(event) => { event.preventDefault(); next(); }}>
      <Step
        title={`How should ${CHARACTER[character]} address you?`} lead="You can change this at any time." line="Step 2 of 3. Next: how you call them."
        buttons={<><button type="button" class="button" onClick={onBack}>Back</button><button type="submit" class="button main" disabled={busy || (called === "name" && !words)}>Next</button></>}
      >
        <div class="called" role="radiogroup" aria-label="Form of address">
          {CALLED.map(({ value, text }) => (
            <label key={value} class={`glows${value === called ? " chosen" : ""}`}>
              <input type="radio" name="called" checked={value === called} onChange={() => { clicked.current = true; clear(); setCalled(value); }} /><span>{text}</span><span class="tick" aria-hidden="true"><TickIcon /></span>
            </label>
          ))}
        </div>
        {/* It keeps its place, so that nothing jumps when it is needed. */}
        <div class={`named${called === "name" ? "" : " away"}`}><input ref={field} class="field" aria-label="Your first name" placeholder="Your first name" maxLength={LONGEST_ADDRESS} autocomplete="off" spellcheck={false} value={name} onInput={(event) => { clear(); setName(event.currentTarget.value); }} /></div>
        {size > 0 && <div class="hears"><OrbView character={character} size={size} /></div>}
        <p class="sounds" aria-live="polite">“{greetingAt(new Date(), words)}”</p>
        {problem && <Note>{problem}</Note>}
      </Step>
    </form>
  );
};

/** The microphone hears something, and not only the noise of the room (`level.rs`). */
const VOICE = 0.3;
/** Whether the microphone that is being tried has heard somebody. The moving orb alone says it to nobody who can't see it, or for whom nothing may move. */
const useHeard = (tries: boolean): boolean => {
  const [heard, setHeard] = useState(false);
  useEffect(() => {
    setHeard(false);
    if (!tries) return undefined;
    // What was loud before can still stand there.
    const before = level();
    const look = setInterval(() => { if (level() > VOICE && level() !== before) setHeard(true); }, 100);
    return () => clearInterval(look);
  }, [tries]);
  return tries && heard;
};

/** How do you want to call them? The shortcut, a try with the microphone, and whether the app starts with Windows. */
const Call = ({ state, starts, setStarts, onBack }: { state: AppState; starts: boolean; setStarts: (on: boolean) => void; onBack: () => void }) => {
  const { character, tries } = { character: state.preferences.character, tries: state.tries_microphone };
  const name = CHARACTER[character];
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { busy, run } = useRequest();
  const microphone = useRequest();
  const size = useOrbSize(520, 108, 76);
  const trouble = state.trouble?.kind === "microphone" ? state.trouble : undefined;
  const [heard, calm] = [useHeard(tries), useCalm()];
  // The settings can't be opened yet, so another microphone is chosen here. The list stays when that has helped.
  const { shown, failed, change } = useChanges(state.preferences);
  const { microphones } = useDevices();
  const [picks, setPicks] = useState(false);
  useEffect(() => { if (trouble?.help === "microphone") setPicks(true); }, [trouble]);
  const says = trouble ? `${trouble.text}${trouble.help === "privacy" ? " Switch on “Let desktop apps access your microphone” there." : ""}`
    : !tries ? "Try whether I can hear you. Nothing of it is sent."
    : heard ? "I can hear you." : calm ? "Say something." : "Say something. The orb moves with your voice.";
  useEffect(() => () => void tryMicrophone(false), []);
  const finish = (): void => {
    void run(async () => {
      setProblem(undefined);
      try { await setPreference("start_with_windows", starts); } catch (error) {
        // Nobody should be kept here because Windows does not allow that. The next press goes on without it.
        setStarts(false);
        setProblem(messageOf(error));
        return;
      }
      try { await finishSetUp(); forgetStep(); } catch (error) { setProblem(messageOf(error)); }
    });
  };
  return (
    <Step
      title={`How do you want to call ${name}?`} lead="Press this shortcut anywhere in Windows, or click the orb at the bottom right." line="Step 3 of 3. Then you are ready."
      buttons={recording ? undefined : <><button type="button" class="button" onClick={onBack}>Back</button><button type="button" class="button main" disabled={busy} onClick={finish}>Finish</button></>}
    >
      <div class="calls">
        <Shortcuts state={state} only="talk" onRecord={setRecording} />
        {!recording && state.can_talk && (
          <section class={`card tries${tries ? " on" : ""}`} aria-label="Microphone">
            <OrbView character={character} mode={tries ? "listening" : "idle"} level={level} size={size} />
            <div>
              <h2>Microphone</h2>
              <p role="status">{says}</p>
              {picks && <ChooseDevice title="Which microphone" list={microphones} picked={shown.microphone} onPick={(one) => change("microphone", one)} />}
              {failed && <Note>{failed.text}</Note>}
              <div>
                <button type="button" class="button" onClick={(event) => { if (event.detail < 2) void microphone.run(() => tryMicrophone(!tries)); }}><MicIcon />{tries ? "Stop" : "Try the microphone"}</button>
                {trouble?.help === "privacy" && <button type="button" class="button main" onClick={() => void help("privacy")}>{HELPS.privacy}</button>}
              </div>
              {microphone.problem && <Note>{microphone.problem}</Note>}
            </div>
          </section>
        )}
        {!recording && <div class="card"><Switch title={`Start ${SHORT_NAME} when Windows starts`} on={starts} onChange={setStarts} /></div>}
      </div>
      {problem && <Note>{problem}</Note>}
    </Step>
  );
};

/**
 * Where somebody is in the first run. When they allow the microphone in Windows, the app starts itself anew (`wait_for_the_microphone`), and they
 * go on where they were. The browser may refuse to keep anything. Then it begins at the beginning, as it always can.
 */
const KEPT = "first-run";
/** Is there if the app shall not start with Windows. */
const STAYS_OFF = "first-run-stays-off";
const keptStep = (): number => { try { const step = Number(localStorage.getItem(KEPT)); return step === 2 || step === 3 ? step : 1; } catch { return 1; } };
const keepStep = (step: number): void => { try { localStorage.setItem(KEPT, String(step)); } catch { /* It is only a help. */ } };
const keptStart = (): boolean => { try { return localStorage.getItem(STAYS_OFF) === null; } catch { return true; } };
const keepStart = (on: boolean): void => { try { if (on) localStorage.removeItem(STAYS_OFF); else localStorage.setItem(STAYS_OFF, "1"); } catch { /* It is only a help. */ } };
/** It is over, or somebody else signs in now. */
export const forgetStep = (): void => { try { localStorage.removeItem(KEPT); localStorage.removeItem(STAYS_OFF); } catch { /* Nothing was kept. */ } };

/** The first run (13.5, 16.4), after somebody has signed in. They can go back, and what they have chosen is still chosen. */
export const FirstRun = ({ state }: { state: AppState }) => {
  const [step, goTo] = useState(keptStep);
  /** Whether the app starts with Windows. It does unless somebody switches it off, and Windows learns of it at the end. */
  const [starts, setIt] = useState(keptStart);
  const setStarts = (on: boolean): void => { keepStart(on); setIt(on); };
  const setStep = (next: number): void => { keepStep(next); goTo(next); };
  return step === 1 ? <Who key="who" state={state} onChosen={() => setStep(2)} />
    : step === 2 ? <How key="how" state={state} onBack={() => setStep(1)} onDone={() => setStep(3)} />
    : <Call key="call" state={state} starts={starts} setStarts={setStarts} onBack={() => setStep(2)} />;
};
