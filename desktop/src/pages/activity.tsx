import { useEffect, useRef, useState } from "preact/hooks";
import { activity, clearActivity, type Line, type Lines, messageOf, undo } from "../bridge.ts";
import { ActivityIcon, WarningIcon } from "../icons.tsx";
import { Pills, Sure, useNow } from "../parts.tsx";
import { clockOf, dayOf } from "../words.ts";
import { Empty, Top, useAfterwards, useDraft } from "./lists.tsx";

const SOURCE: Record<Line["source"], string> = { voice: "By voice", typed: "Typed", phone: "From the phone", routine: "By a routine", task: "In a task", app: "In the app" };
/**
 * With these codes, nothing was done. With the others, only the sentence of the line knows: typing can stop in the middle, and without an
 * answer nobody can say what has become of it.
 */
const NOT_DONE: Line["code"][] = ["not_found", "needs_choice", "denied", "needs_admin", "not_supported", "out_of_scope"];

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
    <li class="glows">
      <time dateTime={line.at}>{clockOf(at)}</time>
      <div>
        <p>{line.code !== "done" && <WarningIcon />}<span>{line.summary}</span></p>
        <p class="aside">{SOURCE[line.source]}{endOf(line)}</p>
        {came && <p class="aside" role="status">{came}</p>}
      </div>
      {line.can_undo && <button type="button" class="button" disabled={busy} aria-label={`Undo: ${line.summary}`} onClick={() => void back()}>Undo</button>}
    </li>
  );
};

/** Which day one looks at. Every other one is named by its own name. */
type Filter = "all" | "today" | "yesterday" | (string & {});
const NEAR: Record<string, Filter> = { Today: "today", Yesterday: "yesterday" };

/** Everything that the assistant has done or was asked to do in the last 30 days (13.4). `added` is what has just come. */
export const Activity = ({ added, online, onSay }: { added: Line | undefined; online: boolean; onSay: (words: string) => void }) => {
  const [lines, setLines] = useState<Lines>();
  const [filter, setFilter] = useDraft<Filter>("day", "all");
  const [asks, setAsks] = useState(false);
  const { page: main, told, settle } = useAfterwards();
  /** `older`: it was about older lines. Then it stands beside the button for them, which can be far down. */
  const [problem, setProblem] = useState<{ text: string; older: boolean }>();
  const [busy, setBusy] = useState(false);
  const here = useRef<Line[]>([]);
  here.current = lines?.items ?? [];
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
    const open = here.current.filter(({ can_undo }) => can_undo);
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

  const now = useNow(60_000);
  const days = new Map<string, Line[]>();
  for (const line of lines?.items ?? []) {
    const day = dayOf(new Date(line.at), now);
    days.set(day, [...(days.get(day) ?? []), line]);
  }
  const earlier = [...days.keys()].filter((day) => !NEAR[day]);
  // The day that was chosen can have no lines any more, or be another one since midnight.
  const isNear = filter === "all" || filter === "today" || filter === "yesterday";
  const chosen = isNear || earlier.includes(filter) ? filter : "all";
  const shown = [...days].filter(([day]) => chosen === "all" || (NEAR[day] ?? day) === chosen);
  // Older lines can still belong to the last day that is here. All days before it are not known yet.
  const mayHaveMore = lines?.more && (chosen === "all" || shown.length === 0 || shown.at(-1)![0] === [...days.keys()].at(-1));
  const note = problem && <p class="note" role="alert"><WarningIcon /><span>{problem.text}</span></p>;
  const has = (lines?.items.length ?? 0) > 0;
  return (
    <main ref={main} class="page">
      <Top title="Activity" lead="Everything that I have done on this PC in the last 30 days.">
        {has && <button type="button" class="button" disabled={!online} onClick={() => setAsks(true)}>Clear activity</button>}
      </Top>
      {told}
      {has && (
        <div class="filter">
          <Pills title="Which day" name="day" value={isNear || chosen === "all" ? (chosen as "all") : undefined} choices={[{ value: "all", text: "All" }, { value: "today", text: "Today" }, { value: "yesterday", text: "Yesterday" }]} onChoose={setFilter} />
          {earlier.length > 0 && (
            <select class={`choose${isNear ? "" : " chosen"}`} aria-label="An earlier day" value={isNear ? "" : chosen} onChange={(event) => setFilter(event.currentTarget.value)}>
              <option value="" disabled>Earlier</option>
              {earlier.map((day) => <option key={day} value={day}>{day}</option>)}
            </select>
          )}
        </div>
      )}
      <section class="activity" aria-label="Activity">
        {(problem ? !problem.older : lines?.old) && (
          <div class="beside">
            {note ?? <p class="muted small">I'm offline, so this is what was here the last time.</p>}
            <button type="button" class="button" disabled={busy} onClick={() => void load()}>Try again</button>
          </div>
        )}
        {shown.map(([day, all]) => (
          <section key={day}>
            <h2>{day}</h2>
            <ul>{all.map((line) => <Entry key={line.activity_id} line={line} onUndone={look} />)}</ul>
          </section>
        ))}
        {has && shown.length === 0 && <p class="muted">Nothing on this day.</p>}
        {mayHaveMore && (
          <div class="beside">
            <button type="button" class="button" disabled={busy} onClick={() => void load(lines.items.at(-1)!.activity_id)}>Show older ones</button>
            {problem?.older && note}
          </div>
        )}
      </section>
      {lines && !has && <Empty sign={<ActivityIcon size={28} />} title="Nothing yet." phrase="Open the calculator" onSay={onSay}>What I do on this PC stands here for 30 days, and what can be undone has a button for that.</Empty>}
      {asks && (
        <Sure
          title="Clear the whole list?" yes="Clear activity" onClose={() => setAsks(false)}
          onYes={async () => {
            await clearActivity();
            // A page that is on its way still knows the old lines.
            asked.current += 1;
            setBusy(false);
            setFilter("all");
            setLines({ items: [], more: false, old: false });
            settle("Deleted", () => null);
          }}
        >The list can't be brought back, and the longer tasks that are over go with it. What was done stays as it is, and what can be undone you can still undo by voice.</Sure>
      )}
    </main>
  );
};
