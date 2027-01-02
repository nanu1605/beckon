import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ChangeReminder, Reminder, Repeat } from "../../../shared/generated/typescript/protocol.ts";
import { addReminder, changeReminder, deleteReminder, reminders } from "../bridge.ts";
import { BinIcon, ClockIcon, PencilIcon, PlusIcon, RemindersIcon } from "../icons.tsx";
import { Note, useNow, useRequest } from "../parts.tsx";
import { clockOf, dateOf, dayOf, leftOf, lengthOf, REPEATS } from "../words.ts";
import { Empty, type List, Small, Standing, Top, useDraft, useList, useRow } from "./lists.tsx";

type Page = Awaited<ReturnType<typeof reminders>>;
const LONGEST = 500;
/** A timer can run for a week. */
const MOST_MINUTES = 7 * 24 * 60;
const MINUTE = 60_000;
const SNOOZES = [{ minutes: 10, text: "10 minutes" }, { minutes: 60, text: "1 hour" }, { minutes: 24 * 60, text: "1 day" }];

const nameOf = ({ text, kind, seconds }: Reminder): string => text || (kind === "timer" ? `Timer${seconds ? ` of ${lengthOf(seconds)}` : ""}` : "Reminder");
/** The next one first, whoever has changed it. */
const inOrder = (all: Reminder[]): Reminder[] => all.toSorted((a, b) => a.due_at.localeCompare(b.due_at));
/** The list with this reminder as it is now. */
const withOne = (page: Page, one: Reminder): Page => {
  const rest = { coming: page.coming.filter(({ id }) => id !== one.id), past: page.past.filter(({ id }) => id !== one.id) };
  return one.state === "waiting" ? { ...rest, coming: inOrder([...rest.coming, one]) } : one.state === "done" ? { ...rest, past: [one, ...rest.past] } : rest;
};

/** A reminder while it is being written. `id`: an old one is being changed. */
interface Draft { id?: string; old?: Reminder; text: string; date: string; time: string; repeat: Repeat | "never" }
/** In an hour or so, at the full hour. */
const fresh = (): Draft => { const at = new Date(Date.now() + 60 * MINUTE); return { text: "", date: dateOf(at), time: `${String(at.getHours()).padStart(2, "0")}:00`, repeat: "never" }; };
const draftOf = (one: Reminder): Draft => ({ id: one.id, old: one, text: one.text, date: one.when.slice(0, 10), time: one.when.slice(11), repeat: one.repeat ?? "never" });

/** Writes a reminder, or changes one. What is typed stays until the server has it. */
const Write = ({ list, draft, setDraft }: { list: List<Page>; draft: Draft; setDraft: (next: Draft | undefined) => void }) => {
  const { busy, problem, run } = useRequest();
  const [wrong, setWrong] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { const { length } = field.current!.value; field.current!.focus(); field.current!.setSelectionRange(length, length); }, [draft.id]);
  const isTimer = draft.old?.kind === "timer";
  const isGone = draft.id !== undefined && list.all !== undefined && ![...list.all.coming, ...list.all.past].some(({ id }) => id === draft.id);
  const change = (part: Partial<Draft>): void => { setWrong(undefined); setDraft({ ...draft, ...part }); };
  const save = (): void => {
    if (list.offline || busy) return;
    const [text, when] = [draft.text.trim(), `${draft.date}T${draft.time}`];
    if (!text && !isTimer) { setWrong("Write what it is about."); return; }
    if (!isTimer && !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(when)) { setWrong("Choose a day and a time."); return; }
    const isNew = draft.id === undefined || isGone;
    const old = draft.old;
    // One that comes again may have begun long ago. The server finds its next time.
    if (!isTimer && (isNew || when !== old?.when) && draft.repeat === "never" && new Date(when) <= new Date()) { setWrong("That time has already passed. Choose a later one."); return; }
    void run(async () => {
      if (isNew) {
        const one = await addReminder({ text, when, ...(draft.repeat === "never" ? {} : { repeat: draft.repeat }) });
        list.put((page) => withOne(page, one));
      } else {
        const changes: ChangeReminder = { ...(text && text !== old!.text ? { text } : {}), ...(isTimer || when === old!.when ? {} : { when }), ...(isTimer || draft.repeat === (old!.repeat ?? "never") ? {} : { repeat: draft.repeat }) };
        if (Object.keys(changes).length > 0) { const one = await changeReminder(draft.id!, changes); list.put((page) => withOne(page, one)); }
      }
      setDraft(undefined);
    });
  };
  return (
    <form class="writes-one" aria-label={draft.id ? "Change the reminder" : "New reminder"} noValidate onSubmit={(event) => { event.preventDefault(); save(); }} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setDraft(undefined); } }}>
      <label class="wide"><span>{isTimer ? "Name of the timer" : "What shall I remind you of?"}</span><input ref={field} class="field" maxLength={LONGEST} autocomplete="off" value={draft.text} onInput={(event) => change({ text: event.currentTarget.value })} /></label>
      {!isTimer && (
        <div class="fields">
          <label><span>Day</span><input class="field" type="date" min={dateOf(new Date())} value={draft.date} onInput={(event) => change({ date: event.currentTarget.value })} /></label>
          <label><span>Time</span><input class="field" type="time" value={draft.time} onInput={(event) => change({ time: event.currentTarget.value })} /></label>
          <label><span>How often</span>
            <select class="field" value={draft.repeat} onChange={(event) => change({ repeat: event.currentTarget.value as Draft["repeat"] })}>
              <option value="never">Once</option>{Object.entries(REPEATS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
        </div>
      )}
      {isGone && <p class="aside" role="status">This one was deleted meanwhile. If you save it, it is a new one.</p>}
      {(wrong ?? problem) && <Note>{wrong ?? problem}</Note>}
      <div class="actions">
        <button type="button" class="button" onClick={() => setDraft(undefined)}>Cancel</button>
        <button type="submit" class="button main" disabled={busy || list.offline}>{draft.id && !isGone ? "Save" : "Add"}</button>
      </div>
    </form>
  );
};

/** Starts a timer. */
const Timer = ({ list, draft, setDraft }: { list: List<Page>; draft: { minutes: string; text: string }; setDraft: (next: { minutes: string; text: string } | undefined) => void }) => {
  const { busy, problem, run } = useRequest();
  const [wrong, setWrong] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []);
  const start = (): void => {
    const minutes = Number(draft.minutes.replace(",", "."));
    if (!(minutes > 0) || minutes > MOST_MINUTES) { setWrong(minutes > MOST_MINUTES ? "A timer can run for a week at most. Add a reminder in its place." : "Write how many minutes."); return; }
    void run(async () => {
      const one = await addReminder({ seconds: Math.max(1, Math.round(minutes * 60)), ...(draft.text.trim() ? { text: draft.text.trim() } : {}) });
      list.put((page) => withOne(page, one));
      setDraft(undefined);
    });
  };
  const change = (part: object): void => { setWrong(undefined); setDraft({ ...draft, ...part }); };
  return (
    <form class="writes-one" aria-label="New timer" noValidate onSubmit={(event) => { event.preventDefault(); start(); }} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setDraft(undefined); } }}>
      <div class="fields">
        <label class="brief"><span>Minutes</span><input ref={field} class="field" inputMode="decimal" maxLength={6} autocomplete="off" value={draft.minutes} onInput={(event) => change({ minutes: event.currentTarget.value })} /></label>
        <label class="most"><span>What it is for, if you like</span><input class="field" maxLength={LONGEST} autocomplete="off" value={draft.text} onInput={(event) => change({ text: event.currentTarget.value })} /></label>
      </div>
      {(wrong ?? problem) && <Note>{wrong ?? problem}</Note>}
      <div class="actions">
        <button type="button" class="button" onClick={() => setDraft(undefined)}>Cancel</button>
        <button type="submit" class="button main" disabled={busy || list.offline}>Start</button>
      </div>
    </form>
  );
};

const Row = ({ one, list, now, onEdit }: { one: Reminder; list: List<Page>; now: Date; onEdit?: () => void }) => {
  const { busy, run, note } = useRow();
  const [snoozes, setSnoozes] = useState(false);
  const at = new Date(one.due_at);
  const isPast = one.state !== "waiting";
  const runs = one.kind === "timer" && !isPast;
  // Those that have come are from thirty days, so each of them names its day.
  const aside = [isPast && dayOf(at, now), runs && `Timer, until ${clockOf(at)}`, !runs && one.kind === "timer" && one.text && "Timer", one.repeat && REPEATS[one.repeat]].filter(Boolean).join(". ");
  return (
    <li data-reminder={one.id} class={`glows${busy ? " goes" : ""}`}>
      <time dateTime={one.due_at} class={isPast ? "over" : undefined}>{runs ? leftOf(at.getTime() - now.getTime()) : clockOf(at)}</time>
      <div class="what">
        <p>{nameOf(one)}</p>
        {aside && <p class="aside">{aside}</p>}
        {snoozes && (
          <div class="snoozes" role="group" aria-label="Remind me later">
            <span class="aside">{isPast ? "Once more in" : "Later by"}</span>
            {SNOOZES.map(({ minutes, text }) => <button key={minutes} type="button" class="button" disabled={busy || list.offline} onClick={() => void run(async () => { const next = await changeReminder(one.id, { snooze_minutes: minutes }); list.put((page) => withOne(page, next)); setSnoozes(false); })}>{text}</button>)}
          </div>
        )}
        {note}
      </div>
      <div class="tools">
        <Small name="Remind me later" what={nameOf(one)} pressed={snoozes} off={busy || list.offline} onPress={() => setSnoozes(!snoozes)}><ClockIcon /></Small>
        {onEdit && <Small look="change" name="Change" what={nameOf(one)} off={busy || list.offline} onPress={onEdit}><PencilIcon /></Small>}
        <Small name="Delete" what={nameOf(one)} off={busy || list.offline} onPress={() => void run(async () => { await deleteReminder(one.id); list.put((page) => ({ coming: page.coming.filter(({ id }) => id !== one.id), past: page.past.filter(({ id }) => id !== one.id) })); })}><BinIcon /></Small>
      </div>
    </li>
  );
};

/** Reminders and timers, those to come and those that have come (13.4). */
export const Reminders = ({ online, changed, onSay }: { online: boolean; changed: number; onSay: (words: string) => void }) => {
  const list = useList("reminders", reminders, online, changed);
  const [draft, setDraft] = useDraft<Draft | undefined>("reminder", undefined);
  const [timer, setTimer] = useDraft<{ minutes: string; text: string } | undefined>("timer", undefined);
  const { coming = [], past = [] } = list.all ?? {};
  // A timer counts down. Otherwise nobody sees the seconds.
  const now = useNow(coming.some(({ kind }) => kind === "timer") ? 1_000 : 15_000);
  const days = new Map<string, Reminder[]>();
  for (const one of coming) { const day = dayOf(new Date(one.due_at), now); days.set(day, [...(days.get(day) ?? []), one]); }
  const page = useRef<HTMLElement>(null);
  /** What the keyboard goes back to when nobody writes any more: the one that was changed, or the button for a new one. */
  const returns = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (draft || timer) { returns.current = draft?.id ?? (timer ? "timer" : "new"); return; }
    if (returns.current === undefined) return;
    const [changed, [first, second]] = [page.current!.querySelector<HTMLElement>(`[data-reminder="${returns.current}"] .change`), page.current!.querySelectorAll<HTMLElement>(".top button")];
    (changed ?? (returns.current === "timer" ? second : first))?.focus();
    returns.current = undefined;
  }, [draft, timer]);
  const writes = (one: Reminder): boolean => draft?.id === one.id;
  // One that is being changed can have been deleted or come meanwhile. Then it stands at the top, with what was typed.
  const isLoose = draft !== undefined && !coming.some(writes);
  return (
    <main ref={page} class="page">
      <Top title="Reminders" lead="They come at their time, also without the internet.">
        <button type="button" class="button main" disabled={list.offline} onClick={() => { setTimer(undefined); setDraft(draft ?? fresh()); }}><PlusIcon />Reminder</button>
        <button type="button" class="button" disabled={list.offline} onClick={() => { setDraft(undefined); setTimer(timer ?? { minutes: "10", text: "" }); }}><PlusIcon />Timer</button>
      </Top>
      {isLoose && <Write key={draft.id ?? "new"} list={list} draft={draft} setDraft={setDraft} />}
      {timer && <Timer list={list} draft={timer} setDraft={setTimer} />}
      <Standing list={list} what="Your reminders" />
      {[...days].map(([day, all]) => (
        <section key={day} class="group">
          <h2>{day}</h2>
          <ul class="rows">{all.map((one) => (writes(one) ? <li key={one.id} class="changes"><Write list={list} draft={draft!} setDraft={setDraft} /></li> : <Row key={one.id} one={one} list={list} now={now} onEdit={() => { setTimer(undefined); setDraft(draftOf(one)); }} />))}</ul>
        </section>
      ))}
      {list.all && coming.length === 0 && !list.problem && !draft && !timer && (
        <Empty sign={<RemindersIcon size={28} />} title="Nothing planned" phrase="Remind me in 20 minutes to stretch" onSay={onSay}>I can remind you once, or every day, week, month or year.</Empty>
      )}
      {past.length > 0 && (
        <section class="group past">
          <h2>Have come</h2>
          <ul class="rows">{past.map((one) => <Row key={one.id} one={one} list={list} now={now} />)}</ul>
        </section>
      )}
    </main>
  );
};

