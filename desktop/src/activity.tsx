import { useEffect, useRef, useState } from "preact/hooks";
import { activity, type Line, type Lines, messageOf, undo } from "./bridge.ts";
import { WarningIcon } from "./icons.tsx";

const SOURCE: Record<Line["source"], string> = { voice: "By voice", typed: "Typed", phone: "From the phone", routine: "By a routine", task: "In a task", app: "In the app" };
const DAY_MS = 86_400_000;

const dayOf = (at: Date): string => new Date(at.getFullYear(), at.getMonth(), at.getDate()).toDateString();
const nameOf = (at: Date, now: Date): string => {
  if (dayOf(at) === dayOf(now)) return "Today";
  if (dayOf(at) === dayOf(new Date(now.getTime() - DAY_MS))) return "Yesterday";
  return at.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
};
const timeOf = (at: Date): string => at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** One thing that was done, or was not. What it says is a sentence of the program itself, never of a model. */
const Entry = ({ line, onUndone }: { line: Line; onUndone: () => void }) => {
  const [busy, setBusy] = useState(false);
  const [came, setCame] = useState<string>();
  const at = new Date(line.at);
  const back = async (): Promise<void> => {
    setBusy(true);
    try { setCame(await undo(line.undo_id!)); } catch (error) { setCame(messageOf(error)); }
    setBusy(false);
    onUndone();
  };
  return (
    <li>
      <time dateTime={line.at}>{timeOf(at)}</time>
      <div>
        <p>{line.code !== "done" && <WarningIcon />}<span>{line.summary}</span></p>
        <p class="aside">{SOURCE[line.source]}{line.code !== "done" ? ", not done" : ""}</p>
        {came && <p class="aside" role="status">{came}</p>}
      </div>
      {line.can_undo && <button type="button" class="button" disabled={busy} aria-label={`Undo: ${line.summary}`} onClick={() => void back()}>Undo</button>}
    </li>
  );
};

/** Everything that the assistant has done or was asked to do in the last 30 days (13.4). `added` is what has just come. */
export const Activity = ({ added }: { added: Line | undefined }) => {
  const [lines, setLines] = useState<Lines>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const newest = useRef(0);

  const load = async (before?: number): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    try {
      const page = await activity(before);
      newest.current = Math.max(newest.current, page.items[0]?.activity_id ?? 0);
      setLines((now) => (before && now ? { ...page, items: [...now.items, ...page.items] } : page));
    } catch (error) { setProblem(messageOf(error)); }
    setBusy(false);
  };
  useEffect(() => void load(), []);
  useEffect(() => {
    if (!added) return;
    // One that is there already ends differently from what was known: the PC could say only later what has come of it.
    const isNew = added.activity_id > newest.current;
    if (isNew) newest.current = added.activity_id;
    setLines((now) => now && { ...now, items: isNew ? [added, ...now.items] : now.items.map((one) => (one.activity_id === added.activity_id ? added : one)) });
  }, [added]);
  /** Only the program knows what can still be undone. */
  const look = async (): Promise<void> => {
    const page = await activity().catch(() => undefined);
    if (page) setLines((now) => now && { ...now, items: now.items.map((one) => page.items.find(({ activity_id }) => activity_id === one.activity_id) ?? one) });
  };

  const now = new Date();
  const days = new Map<string, Line[]>();
  for (const line of lines?.items ?? []) {
    const day = nameOf(new Date(line.at), now);
    days.set(day, [...(days.get(day) ?? []), line]);
  }
  return (
    <section class="activity" aria-label="Activity">
      {lines?.old && <p class="muted small">I'm offline, so this is what was here the last time.</p>}
      {problem && <p class="note" role="alert"><WarningIcon /><span>{problem}</span></p>}
      {lines && lines.items.length === 0 && <p class="muted">Nothing yet. What I do on this PC will stand here for 30 days.</p>}
      {[...days].map(([day, all]) => (
        <section key={day}>
          <h2>{day}</h2>
          <ul>{all.map((line) => <Entry key={line.activity_id} line={line} onUndone={() => void look()} />)}</ul>
        </section>
      ))}
      {lines?.more && <button type="button" class="button" disabled={busy} onClick={() => void load(lines.items.at(-1)!.activity_id)}>Show older ones</button>}
      {!lines && problem && <button type="button" class="button" disabled={busy} onClick={() => void load()}>Try again</button>}
    </section>
  );
};
