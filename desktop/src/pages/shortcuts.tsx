import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type AppState, checkShortcut, type CheckedShortcut, type Pressed, recordShortcut, saveShortcut, type ShortcutName } from "../bridge.ts";
import { Keys, Note, useRequest } from "../parts.tsx";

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
export const Shortcuts = ({ state, only, onRecord }: { state: AppState; only?: ShortcutName; onRecord?: (on: boolean) => void }) => {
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
