import { useEffect, useRef, useState } from "preact/hooks";
import { activity, type Line, type Lines, messageOf, undo } from "./bridge.ts";
import { WarningIcon } from "./icons.tsx";

const SOURCE: Record<Line["source"], string> = { voice: "By voice", typed: "Typed", phone: "From the phone", routine: "By a routine", task: "In a task", app: "In the app" };
const DAY_MS = 86_400_000;
/**
 * With these codes, nothing was done. With the others, only the sentence of the line knows: typing can stop in the middle, and without an
 * answer nobody can say what has become of it.
 */
const NOT_DONE: Line["code"][] = ["not_found", "needs_choice", "denied", "needs_admin", "not_supported", "out_of_scope"];

const dayOf = (at: Date): string => new Date(at.getFullYear(), at.getMonth(), at.getDate()).toDateString();
const nameOf = (at: Date, now: Date): string => {
  if (dayOf(at) === dayOf(now)) return "Today";
  if (dayOf(at) === dayOf(new Date(now.getTime() - DAY_MS))) return "Yesterday";
  return at.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
};
const timeOf = (at: Date): string => at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
/** How it has ended, if that has to be said. What left something to undo was done in part. */
const endOf = ({ code, undo_id }: Line): string => (code === "done" ? "" : undo_id ? ", only in part" : NOT_DONE.includes(code) ? ", not done" : "");

/** The newest lines, together with what is there already. */
const joined = (now: Lines, page: Lines): Lines => {
  const [first, last] = [page.items[0]?.activity_id ?? Infinity, page.items.at(-1)?.activity_id];
  // Something can have been done while the page was on its way.
  const newer = now.items.filter(({ activity_id }) => activity_id > first);
  // What is older stays only if nothing is missing in between.
  const at = now.old || !page.more ? -1 : now.items.findIndex(({ activity_id }) => activity_id === last);
  return at < 0 ? { ...page, items: [...newer, ...page.items] } : { ...now, items: [...newer, ...page.items, ...now.items.slice(at + 1)] };
};

/** One thing that was done, or was not. What it says is a sentence of the program itself, never of a model. */
const Entry = ({ line, onUndone }: { line: Line; onUndone: () => Promise<void> }) => {
  const [busy, setBusy] = useState(false);
  const [came, setCame] = useState<string>();
  const at = new Date(line.at);
  const back = async (): Promise<void> => {
    setBusy(true);
    try { setCame(await undo(line.undo_id!)); } catch (error) { setCame(messageOf(error)); }
    await onUndone();
    setBusy(false);
  };
  return (
    <li>
      <time dateTime={line.at}>{timeOf(at)}</time>
      <div>
        <p>{line.code !== "done" && <WarningIcon />}<span>{line.summary}</span></p>
        <p class="aside">{SOURCE[line.source]}{endOf(line)}</p>
        {came && <p class="aside" role="status">{came}</p>}
      </div>
      {line.can_undo && <button type="button" class="button" disabled={busy} aria-label={`Undo: ${line.summary}`} onClick={() => void back()}>Undo</button>}
    </li>
  );
};

/** Everything that the assistant has done or was asked to do in the last 30 days (13.4). `added` is what has just come. */
export const Activity = ({ added, online }: { added: Line | undefined; online: boolean }) => {
  const [lines, setLines] = useState<Lines>();
  /** `older`: it was about older lines. Then it stands beside the button for them, which can be far down. */
  const [problem, setProblem] = useState<{ text: string; older: boolean }>();
  const [busy, setBusy] = useState(false);
  const shown = useRef<Line[]>([]);
  shown.current = lines?.items ?? [];
  /** Only the last request counts. One from before can fail when the connection is long back. */
  const asked = useRef(0);

  const load = async (before?: number): Promise<void> => {
    const mine = (asked.current += 1);
    setBusy(true);
    setProblem(undefined);
    const page = await activity(before).catch((error: unknown) => messageOf(error));
    if (mine !== asked.current) return;
    setBusy(false);
    if (typeof page === "string") setProblem({ text: page, older: before !== undefined });
    else setLines((now) => (!now ? page : before ? { ...page, items: [...now.items, ...page.items] } : joined(now, page)));
  };
  /** Only the program knows what can still be undone. It is asked again for every line that has the button, page by page. */
  const look = async (): Promise<void> => {
    const known = new Set<number>();
    const renew = async (before?: number): Promise<void> => {
      const page = new Map((await activity(before)).items.map(({ activity_id, can_undo }) => [activity_id, can_undo]));
      for (const id of page.keys()) known.add(id);
      setLines((now) => now && { ...now, items: now.items.map((one) => ({ ...one, can_undo: page.get(one.activity_id) ?? one.can_undo })) });
    };
    const open = shown.current.filter(({ can_undo }) => can_undo);
    try {
      if (open.length > 0) await renew();
      for (const { activity_id } of open) if (!known.has(activity_id)) await renew(activity_id + 1);
    } catch { /* What it does not say now stays as it is. */ }
  };
  // When the connection is back, some lines are missing here, and others can have been undone.
  useEffect(() => {
    if (!lines) void load();
    else if (online) void load().then(look);
  }, [online]);
  useEffect(() => {
    if (!added) return;
    setLines((now) => {
      if (!now) return now;
      // One that is there already ends differently from what was known: the PC could say only later what has come of it.
      const isNew = added.activity_id > (now.items[0]?.activity_id ?? 0);
      return { ...now, items: isNew ? [added, ...now.items] : now.items.map((one) => (one.activity_id === added.activity_id ? added : one)) };
    });
    // Also when somebody has only said "undo that".
    if (added.action === "undo_last") void look();
  }, [added]);

  const now = new Date();
  const days = new Map<string, Line[]>();
  for (const line of lines?.items ?? []) {
    const day = nameOf(new Date(line.at), now);
    days.set(day, [...(days.get(day) ?? []), line]);
  }
  const note = problem && <p class="note" role="alert"><WarningIcon /><span>{problem.text}</span></p>;
  return (
    <section class="activity" aria-label="Activity">
      {(problem ? !problem.older : lines?.old) && (
        <div class="beside">
          {note ?? <p class="muted small">I'm offline, so this is what was here the last time.</p>}
          <button type="button" class="button" disabled={busy} onClick={() => void load()}>Try again</button>
        </div>
      )}
      {lines && lines.items.length === 0 && <p class="muted">Nothing yet. What I do on this PC will stand here for 30 days.</p>}
      {[...days].map(([day, all]) => (
        <section key={day}>
          <h2>{day}</h2>
          <ul>{all.map((line) => <Entry key={line.activity_id} line={line} onUndone={look} />)}</ul>
        </section>
      ))}
      {lines?.more && (
        <div class="beside">
          <button type="button" class="button" disabled={busy} onClick={() => void load(lines.items.at(-1)!.activity_id)}>Show older ones</button>
          {problem?.older && note}
        </div>
      )}
    </section>
  );
};
