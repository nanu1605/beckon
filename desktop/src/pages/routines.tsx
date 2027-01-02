import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Routine } from "../../../shared/generated/typescript/protocol.ts";
import { addRoutine, changeRoutine, deleteRoutine, messageOf, routines, runRoutine } from "../bridge.ts";
import { BackIcon, BinIcon, CrossIcon, DownIcon, PencilIcon, PlayIcon, PlusIcon, RoutinesIcon, TickIcon, UpIcon, WarningIcon } from "../icons.tsx";
import { Note, Sure, useNow, useRequest } from "../parts.tsx";
import { dateOf, DAYS, momentOf, readSchedule, scheduleInWords, writeSchedule } from "../words.ts";
import { Empty, type List, Small, Standing, Top, useAfterwards, useDraft, useList } from "./lists.tsx";
import { type Draft as Step, inWords, type KindName, KIND_NAMES, KINDS, type Kind, needsYou, newStep, readStep, type Values, writeStep, wrongWith } from "./steps.ts";

const LONGEST = { name: 80, phrase: 120 };
const MOST = { phrases: 10, steps: 20, routines: 50 };

type How = "never" | "daily" | "weekdays" | "days" | "once" | "kept";
/** A routine while it is being written. */
interface Draft {
  id?: string;
  name: string;
  phrases: string[];
  /** The phrase that stands in the field and was not added yet. */
  phrase: string;
  steps: Step[];
  how: How;
  days: number[];
  date: string;
  time: string;
  /** A schedule that this version can't read. It stays as it is until somebody chooses another one. */
  kept?: string | undefined;
  /** What it was when somebody began to write (`contentOf`). */
  begun?: string;
}
/** What would be lost if somebody left it now. */
const contentOf = ({ name, phrases, phrase, steps, how, days, date, time }: Draft): string => JSON.stringify([name.trim(), phrases, phrase.trim(), steps.map(({ kind, values }) => [kind, values]), how, how === "days" && days, how === "once" && date, how !== "never" && time]);
const tomorrow = (): string => dateOf(new Date(Date.now() + 86_400_000));
const begins = (draft: Draft): Draft => ({ ...draft, begun: contentOf(draft) });
const fresh = (): Draft => ({ name: "", phrases: [], phrase: "", steps: [], how: "never", days: [1], date: tomorrow(), time: "09:00" });
const draftOf = (routine: Routine): Draft => {
  const plan = readSchedule(routine.schedule);
  const base = { ...fresh(), id: routine.id, name: routine.name, phrases: routine.phrases, steps: routine.steps.map(readStep), kept: routine.schedule };
  if (!plan) return { ...base, how: "kept" };
  if (plan.how === "never") return base;
  if (plan.how === "once") return { ...base, how: "once", date: plan.date, time: plan.time };
  const names = plan.days.join();
  return { ...base, how: plan.days.length === 7 ? "daily" : names === "1,2,3,4,5" ? "weekdays" : "days", days: plan.days, time: plan.time };
};
const scheduleOf = ({ how, days, date, time, kept }: Draft): string | undefined =>
  (how === "kept" ? kept : writeSchedule(how === "never" ? { how } : how === "once" ? { how, date, time } : { how: "days", days: how === "daily" ? [0, 1, 2, 3, 4, 5, 6] : how === "weekdays" ? [1, 2, 3, 4, 5] : days, time }));

/** What one can say about a step. */
const Fields = ({ kind, values, onChange }: { kind: KindName; values: Values; onChange: (values: Values) => void }) => {
  const { fields }: Kind = KINDS[kind];
  return fields.length === 0 ? null : (
    <div class="fields">
      {fields.map((field) => {
        const value = values[field.key] ?? "";
        const set = (next: string): void => onChange({ ...values, [field.key]: next });
        return (
          <label key={field.key} class={field.kind === "text" ? "most" : field.kind === "percent" ? "brief percent" : "brief"}>
            {field.kind === "choice" ? <select class="field" aria-label={field.name} value={value} onChange={(event) => set(event.currentTarget.value)}>{field.choices.map((one) => <option key={one.value} value={one.value}>{one.text}</option>)}</select>
              : field.kind === "percent" ? <input class="field" aria-label={field.name} inputMode="numeric" maxLength={3} autocomplete="off" value={value} onInput={(event) => set(event.currentTarget.value.replace(/\D/g, ""))} />
              : <input class="field" aria-label={field.name} title={value} maxLength={field.longest} placeholder={field.hint} autocomplete="off" spellcheck={false} value={value} onInput={(event) => set(event.currentTarget.value)} />}
          </label>
        );
      })}
    </div>
  );
};

/** What the routine does, one after another. Each step can be changed, moved and taken away. */
const Steps = ({ steps, atATime, onChange }: { steps: Step[]; atATime: boolean; onChange: (steps: Step[]) => void }) => {
  const box = useRef<HTMLOListElement>(null);
  /** Where the keyboard goes after a step was moved, added or taken away. */
  const goes = useRef<{ key: number; to: string }>(undefined);
  useLayoutEffect(() => {
    if (!goes.current) return;
    const { key, to } = goes.current;
    goes.current = undefined;
    const row = box.current?.querySelector(`[data-step="${key}"]`);
    (row?.querySelector<HTMLElement>(`${to}:not(:disabled)`) ?? row?.querySelector<HTMLElement>("input, select, button:not(:disabled)"))?.focus();
  }, [steps]);
  const move = (i: number, by: -1 | 1): void => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    goes.current = { key: steps[i]!.key, to: by < 0 ? ".up" : ".down" };
    onChange(next);
  };
  return (
    <ol ref={box} class="parts">
      {steps.map((step, i) => {
        const says = inWords(step);
        return (
          <li key={step.key} data-step={step.key}>
            <span class="number" aria-hidden="true">{i + 1}</span>
            <div class="what">
              <p>{step.kind ? KINDS[step.kind].name : says}</p>
              {step.kind ? <Fields kind={step.kind} values={step.values} onChange={(values) => onChange(steps.map((one) => (one === step ? { ...step, values } : one)))} /> : <p class="aside">You have set this up by voice. I keep it as it is.</p>}
              {atATime && needsYou(step) && <p class="aside warns"><WarningIcon />This needs you at the PC, so it can't run at a set time.</p>}
            </div>
            <div class="tools">
              <button type="button" class="tiny up" title="Earlier" aria-label={`Earlier: ${says}`} disabled={i === 0} onClick={() => move(i, -1)}><UpIcon /></button>
              <button type="button" class="tiny down" title="Later" aria-label={`Later: ${says}`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}><DownIcon /></button>
              <Small name="Take away" what={says} onPress={() => { const near = steps[i + 1] ?? steps[i - 1]; if (near) goes.current = { key: near.key, to: ".tiny:last-child" }; onChange(steps.filter((one) => one !== step)); }}><CrossIcon /></Small>
            </div>
          </li>
        );
      })}
      {steps.length < MOST.steps && (
        <li class="adds">
          <span class="number" aria-hidden="true"><PlusIcon /></span>
          <select
            class="field" aria-label="Add a step" value=""
            onChange={(event) => { const step = newStep(event.currentTarget.value as KindName); event.currentTarget.value = ""; goes.current = { key: step.key, to: "input, select" }; onChange([...steps, step]); }}
          >
            <option value="" disabled>{steps.length ? "Add another step" : "Add the first step"}</option>
            {KIND_NAMES.map((kind) => <option key={kind} value={kind}>{KINDS[kind].name}</option>)}
          </select>
        </li>
      )}
    </ol>
  );
};

/** Creates a routine, or changes one (13.4). What is typed stays until the server has it, or until somebody cancels it. */
const Editor = ({ list, draft, setDraft, onSaved, onLeave }: { list: List<Routine[]>; draft: Draft; setDraft: (next: Draft | undefined) => void; onSaved: (id: string) => void; onLeave: () => void }) => {
  const { busy, problem, run } = useRequest();
  const [wrong, setWrong] = useState<{ at: "name" | "steps" | "when" | "all"; text: string }>();
  const name = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (!draft.name) name.current?.focus(); }, []);
  const isGone = draft.id !== undefined && list.all !== undefined && !list.all.some(({ id }) => id === draft.id);
  const change = (part: Partial<Draft>): void => { setWrong(undefined); setDraft({ ...draft, ...part }); };
  const withPhrase = ({ phrases, phrase }: Draft): string[] => { const words = phrase.trim(); return words && !phrases.some((one) => one.toLowerCase() === words.toLowerCase()) ? [...phrases, words].slice(0, MOST.phrases) : phrases; };
  const addPhrase = (): void => change({ phrases: withPhrase(draft), phrase: "" });
  const atATime = draft.how !== "never";
  const check = (): typeof wrong => {
    if (!draft.name.trim()) return { at: "name", text: "Give it a name." };
    if (draft.steps.length === 0) return { at: "steps", text: "Add at least one step." };
    const missing = draft.steps.map(wrongWith).find(Boolean);
    if (missing) return { at: "steps", text: missing };
    if (atATime && draft.steps.some(needsYou)) return { at: "when", text: "At a set time, nobody may be at the PC. Take away the marked steps, or choose “Only when I say so”." };
    if (draft.how === "days" && draft.days.length === 0) return { at: "when", text: "Choose at least one day." };
    if (atATime && draft.how !== "kept" && !/^\d\d:\d\d$/.test(draft.time)) return { at: "when", text: "Choose a time." };
    if (draft.how === "once" && !(new Date(`${draft.date}T${draft.time}`) > new Date())) return { at: "when", text: "That time has already passed. Choose a later one." };
    return undefined;
  };
  const save = (): void => {
    if (busy || list.offline) return;
    const found = check();
    setWrong(found);
    if (found) return;
    const schedule = scheduleOf(draft);
    const routine = { name: draft.name.trim(), phrases: withPhrase(draft), steps: draft.steps.map(writeStep), ...(schedule === undefined ? {} : { schedule }) };
    void run(async () => {
      const saved = draft.id === undefined || isGone ? await addRoutine(routine) : await changeRoutine(draft.id, routine);
      list.put((all) => [...all.filter(({ id }) => id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
      setDraft(undefined);
      onSaved(saved.id);
    });
  };
  const note = (at: NonNullable<typeof wrong>["at"]) => wrong?.at === at && <Note>{wrong.text}</Note>;
  return (
    <form class="editor" aria-label={draft.id ? "Change the routine" : "New routine"} noValidate onSubmit={(event) => { event.preventDefault(); save(); }}>
      <section>
        <label class="wide"><span>Name</span><input ref={name} class="field" maxLength={LONGEST.name} placeholder="Start my work day" autocomplete="off" value={draft.name} onInput={(event) => change({ name: event.currentTarget.value })} /></label>
        {note("name")}
        <div class="wide">
          <label for="phrase">What else you say to start it</label>
          {draft.phrases.length > 0 && (
            <ul class="chips" aria-label="Phrases">
              {draft.phrases.map((phrase) => <li key={phrase}><span>“{phrase}”</span><button type="button" aria-label={`Take away: ${phrase}`} onClick={() => { change({ phrases: draft.phrases.filter((one) => one !== phrase) }); document.getElementById("phrase")?.focus(); }}><CrossIcon /></button></li>)}
            </ul>
          )}
          {draft.phrases.length < MOST.phrases && (
            <div class="beside">
              <input
                id="phrase" class="field" maxLength={LONGEST.phrase} placeholder="Good morning, let's work" autocomplete="off" value={draft.phrase} onInput={(event) => change({ phrase: event.currentTarget.value })}
                // In this field, Enter adds the phrase, and does not save all of it.
                onKeyDown={(event) => { if (event.key === "Enter" && draft.phrase.trim()) { event.preventDefault(); addPhrase(); } }}
              />
              <button type="button" class="button" disabled={!draft.phrase.trim()} onClick={addPhrase}>Add</button>
            </div>
          )}
        </div>
      </section>
      <section aria-labelledby="steps">
        <h2 id="steps">What I do</h2>
        <Steps steps={draft.steps} atATime={atATime} onChange={(steps) => change({ steps })} />
        {note("steps")}
      </section>
      <section aria-labelledby="when">
        <h2 id="when">When it runs</h2>
        <div class="fields">
          <label><span>When</span>
            <select class="field" value={draft.how} onChange={(event) => change({ how: event.currentTarget.value as How })}>
              <option value="never">Only when I say so</option><option value="daily">Every day</option><option value="weekdays">On weekdays</option><option value="days">On some days</option><option value="once">Once</option>
              {draft.how === "kept" && <option value="kept">{draft.kept}</option>}
            </select>
          </label>
          {draft.how === "once" && <label><span>Day</span><input class="field" type="date" min={dateOf(new Date())} value={draft.date} onInput={(event) => change({ date: event.currentTarget.value })} /></label>}
          {atATime && draft.how !== "kept" && <label class="brief"><span>Time</span><input class="field" type="time" value={draft.time} onInput={(event) => change({ time: event.currentTarget.value })} /></label>}
        </div>
        {draft.how === "days" && (
          <div class="week" role="group" aria-label="Days">
            {DAYS.map(({ day, name: full, short }) => <label key={day} class={draft.days.includes(day) ? "chosen" : undefined}><input type="checkbox" aria-label={full} checked={draft.days.includes(day)} onChange={(event) => change({ days: event.currentTarget.checked ? [...draft.days, day] : draft.days.filter((one) => one !== day) })} />{short}</label>)}
          </div>
        )}
        {atATime && <p class="aside">{draft.how === "once" ? "It runs once, and then it is gone. " : ""}The PC has to be on, and you signed in.</p>}
        {note("when")}
      </section>
      {isGone && <p class="aside" role="status">This routine was deleted meanwhile. If you save it, it is a new one.</p>}
      {problem && <Note>{problem}</Note>}
      <div class="actions">
        <button type="button" class="button" onClick={onLeave}>Cancel</button>
        <button type="submit" class="button main" disabled={busy || list.offline}>Save</button>
      </div>
    </form>
  );
};

/** One routine: what starts it, what it does, and when it runs by itself. */
const Card = ({ routine, list, now, onEdit, onDelete }: { routine: Routine; list: List<Routine[]>; now: Date; onEdit: () => void; onDelete: () => void }) => {
  const [runs, setRuns] = useState(false);
  const [came, setCame] = useState<{ ok: boolean; text: string }>();
  const run = (): void => {
    if (runs || list.offline) return;
    setRuns(true);
    setCame(undefined);
    void runRoutine(routine.id).then(({ ok, summary }) => ({ ok, text: summary }), (error: unknown) => ({ ok: false, text: messageOf(error) })).then((result) => { setCame(result); setRuns(false); });
  };
  const { name, phrases, steps, schedule, next_run } = routine;
  const isOnce = readSchedule(schedule)?.how === "once";
  return (
    <li class="routine glows" data-row={routine.id}>
      <div class="what">
        <h2>{name}</h2>
        {phrases.length > 0 && <p class="aside">{phrases.map((phrase) => `“${phrase}”`).join(", ")}</p>}
        <ol class="does">{steps.map((step, i) => <li key={i}>{inWords(step)}</li>)}</ol>
        {schedule && <p class="aside when">{scheduleInWords(schedule, now)}.{next_run && !isOnce ? ` The next time is ${momentOf(new Date(next_run), now)}.` : ""}</p>}
        <div role="status">{came && <p class={`came ${came.ok ? "done" : "failed"}`}>{came.ok ? <TickIcon /> : <WarningIcon />}<span>{came.text}</span></p>}</div>
      </div>
      <div class="tools">
        <button type="button" class="button" aria-label={`Run now: ${name}`} aria-disabled={runs || list.offline} onClick={(event) => { if (event.detail < 2) run(); }}><PlayIcon />{runs ? "Running" : "Run now"}</button>
        <Small name="Change" what={name} off={list.offline} onPress={onEdit}><PencilIcon /></Small>
        <Small name="Delete" what={name} off={list.offline} onPress={onDelete}><BinIcon /></Small>
      </div>
    </li>
  );
};

/** Named sets of actions, which run when the user says so, or at a set time (13.4). */
export const Routines = ({ online, changed, onSay }: { online: boolean; changed: number; onSay: (words: string) => void }) => {
  const list = useList("routines", routines, online, changed);
  const [draft, setDraft] = useDraft<Draft | undefined>("routine", undefined);
  const [deletes, setDeletes] = useState<Routine>();
  const [leaves, setLeaves] = useState(false);
  /** The one that was just saved gets the keyboard, or the button for a new one. */
  const saved = useRef<string>(undefined);
  const { page, told, leaves: goes } = useAfterwards();
  const now = useNow(30_000);
  const all = list.all ?? [];
  const was = useRef(false);
  useLayoutEffect(() => {
    if (was.current && !draft) (page.current!.querySelector<HTMLElement>(`[data-row="${saved.current}"] .tiny`) ?? page.current!.querySelector<HTMLElement>(".top button"))?.focus();
    was.current = draft !== undefined;
  }, [draft !== undefined]);
  if (draft) {
    // A routine can be a quarter of an hour of work, and one click beside the right button must not throw it away.
    const leave = (): void => { if (contentOf(draft) === draft.begun) setDraft(undefined); else setLeaves(true); };
    return (
      <main ref={page} key="editor" class="page">
        <header class="top"><div class="back"><button type="button" class="tiny" title="Back" aria-label="Back to the list" onClick={leave}><BackIcon /></button><h1>{draft.id ? "Change the routine" : "New routine"}</h1></div></header>
        {list.offline && <p class="standing muted small" role="status">I'm offline. You can go on writing, and save it when the connection is back.</p>}
        <Editor list={list} draft={draft} setDraft={setDraft} onSaved={(id) => { saved.current = id; }} onLeave={leave} />
        {leaves && <Sure title="Leave it unsaved?" yes="Throw it away" onClose={() => setLeaves(false)} onYes={async () => { setLeaves(false); setDraft(undefined); }}>What you have written here is not saved yet.</Sure>}
      </main>
    );
  }
  return (
    <main ref={page} key="list" class="page">
      <Top title="Routines" lead="One phrase, and I do several things one after another.">
        <button type="button" class="button main" disabled={list.offline || all.length >= MOST.routines} onClick={() => { saved.current = undefined; setDraft(begins(fresh())); }}><PlusIcon />New routine</button>
      </Top>
      {told}
      <Standing list={list} what="Your routines" />
      {all.length > 0 && <ul class="rows cards" aria-label="Routines">{all.map((one) => <Card key={one.id} routine={one} list={list} now={now} onEdit={() => { saved.current = one.id; setDraft(begins(draftOf(one))); }} onDelete={() => setDeletes(one)} />)}</ul>}
      {list.all && all.length === 0 && !list.problem && (
        <Empty sign={<RoutinesIcon size={28} />} title="No routines yet" phrase="Create a routine called Start my work day" onSay={onSay}>A routine opens your apps, sets the volume and plays your music, all with one phrase.</Empty>
      )}
      {/* The next question can come before the browser has said that the last one is closed. */}
      {deletes && <Sure key={deletes.id} title={`Delete “${deletes.name}”?`} yes="Delete it" onClose={() => setDeletes((now_) => (now_ === deletes ? undefined : now_))} onYes={async () => { const gone = goes(deletes.id, "Delete"); await deleteRoutine(deletes.id); list.put((now_) => now_.filter(({ id }) => id !== deletes.id)); gone("Deleted"); }}>It can't be brought back. What it has done stays as it is.</Sure>}
    </main>
  );
};
