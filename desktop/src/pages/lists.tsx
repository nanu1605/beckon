import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { messageOf } from "../bridge.ts";
import { isLost, Note, useRequest } from "../parts.tsx";

/**
 * What the pages keep while another one is open: the lists, as they were the last time, and what somebody has begun to write. It belongs to one
 * user, and whoever signs in next finds nothing of it.
 */
const shelf = new Map<string, unknown>();
let owner: string | undefined;
export const belongsTo = (user: string | undefined): void => {
  if (user === owner) return;
  owner = user;
  shelf.clear();
};

/** Like `useState`, but it is still there when one comes back to the page. */
export const useDraft = <T,>(name: string, first: T): [T, (next: T | ((now: T) => T)) => void] => {
  const [value, setValue] = useState<T>(() => (shelf.has(name) ? (shelf.get(name) as T) : first));
  const last = useRef(value);
  return [value, (next) => {
    last.current = typeof next === "function" ? (next as (now: T) => T)(last.current) : next;
    shelf.set(name, last.current);
    setValue(() => last.current);
  }];
};

export interface List<T> {
  /** Undefined as long as nobody knows it. */
  all: T | undefined;
  problem: string | undefined;
  /** There is no connection, so nothing can be changed. */
  offline: boolean;
  busy: boolean;
  load: () => Promise<void>;
  /** What a change has made of it. The server says the same a moment later. */
  put: (change: (now: T) => T) => void;
}

/**
 * One of the lists of the user. It comes again when the connection is back, and when the server says that it is another one now (`changed` counts
 * that). What was there stays until then.
 */
export const useList = <T,>(name: string, get: () => Promise<T>, online: boolean, changed: unknown): List<T> => {
  const [all, setAll] = useState<T | undefined>(() => shelf.get(name) as T | undefined);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Only the last answer counts. An earlier one can come later, and does not know the last change. */
  const asked = useRef(0);
  const waits = useRef(false);
  const load = async (): Promise<void> => {
    const mine = (asked.current += 1);
    setBusy(true);
    waits.current = true;
    const got = await get().then((list) => ({ list }), (error: unknown) => ({ problem: messageOf(error) }));
    if (mine !== asked.current) return;
    waits.current = false;
    setBusy(false);
    if ("list" in got) {
      shelf.set(name, got.list);
      setAll(() => got.list);
      setProblem(undefined);
    } else setProblem(got.problem);
  };
  useEffect(() => { if (online) void load(); else { asked.current += 1; waits.current = false; setBusy(false); setProblem(undefined); } }, [online, changed]);
  useEffect(() => () => { asked.current += 1; }, []);
  return {
    all, problem, offline: !online, busy, load,
    put: (change) => {
      setAll((now) => {
        if (now === undefined) return now;
        const next = change(now);
        shelf.set(name, next);
        return next;
      });
      // A list that is on its way was asked for before this change.
      if (waits.current) void load();
    },
  };
};

/** The top of a page: its name, one line that says what it is for, and what one can do with all of it. */
export const Top = ({ title, lead, children }: { title: string; lead: string; children?: ComponentChildren }) => (
  <header class="top">
    <div><h1 tabIndex={-1}>{title}</h1><p class="lead">{lead}</p></div>
    {children && <div class="does">{children}</div>}
  </header>
);

/** What stands above a list if it is not what the server says now: nobody can change it, or nobody knows it. */
export const Standing = <T,>({ list, what }: { list: List<T>; what: string }) => (
  list.offline ? <p class="standing muted small" role="status">{list.all === undefined ? `I'm offline. ${what} will be here when the connection returns.` : "I'm offline, so this is what was here the last time. You can change it when the connection is back."}</p>
    : list.problem ? <div class="standing beside"><Note>{list.problem}</Note><button type="button" class="button" disabled={list.busy} onClick={() => void list.load()}>Try again</button></div>
    : list.all === undefined ? <p class="standing late muted small">One moment.</p> : null
);

/** What an empty page is for, and one thing to try (13.4). A click says it. */
export const Empty = ({ sign, title, children, phrase, onSay }: { sign: ComponentChildren; title: string; children?: ComponentChildren; phrase: string; onSay: (words: string) => void }) => (
  <div class="empty">
    <span class="sign" aria-hidden="true">{sign}</span>
    <h2>{title}</h2>
    {children && <p>{children}</p>}
    <p class="muted small">Try saying, or click:</p>
    <button type="button" class="phrase glows" onClick={() => onSay(phrase)}>“{phrase}”</button>
  </div>
);

/** The small buttons at the end of a row. Their words are for whoever can't see the sign, and for whoever rests the mouse on it. */
export const Small = ({ look = "", name, what, off = false, pressed, onPress, children }: { look?: string; name: string; what: string; off?: boolean; pressed?: boolean; onPress: () => void; children: ComponentChildren }) => (
  // The second click of a double click hits what has come to this place meanwhile.
  <button type="button" class={`tiny ${look}`} title={name} aria-label={`${name}: ${what}`} aria-expanded={pressed} disabled={off} onClick={(event) => { if (event.detail < 2) onPress(); }}>{children}</button>
);

/**
 * What comes after something was deleted or put off: a word for whoever can't see that it has worked, and a place for the keyboard, because the
 * button that was pressed has gone. Each row says with `data-row` which one it is, and its buttons are known by their `title`.
 */
export const useAfterwards = () => {
  const page = useRef<HTMLElement>(null);
  const [words, setWords] = useState("");
  // The same words once more would not be said again.
  useEffect(() => {
    if (!words) return undefined;
    const heard = setTimeout(() => setWords(""), 5_000);
    return () => clearTimeout(heard);
  }, [words]);
  const rows = (): HTMLElement[] => [...(page.current?.querySelectorAll<HTMLElement>(".rows > [data-row]") ?? [])];
  const settle = (says: string, find: () => Element | null | undefined): void => {
    setWords(says);
    // First everything has to be drawn, so that the button that gets the focus can take it. Whoever is somewhere else by now stays there.
    setTimeout(() => { if (isLost()) ((find() as HTMLElement | null | undefined) ?? page.current?.querySelector("h1"))?.focus(); });
  };
  const buttonOf = (row: HTMLElement | undefined, button: string) => row?.querySelector(`[title="${button}"]:enabled`);
  return {
    page,
    told: <p class="unseen" role="status">{words}</p>,
    settle,
    /** Asked before the row goes. Afterwards the same button of the next one has the focus, or that of the one before. */
    leaves: (row: string, button: string) => {
      const at = rows().findIndex(({ dataset }) => dataset["row"] === row);
      setWords("");
      return (says: string): void => settle(says, () => { const now = rows(); return buttonOf(now[at], button) ?? buttonOf(now[at - 1], button); });
    },
    /** The row is still there, perhaps at another place. */
    stays: (row: string, button: string, says: string): void => settle(says, () => buttonOf(rows().find(({ dataset }) => dataset["row"] === row), button)),
  };
};
export type Afterwards = ReturnType<typeof useAfterwards>;

/** When a row goes that was switched off or taken away, and the keyboard was on it, the name of the group gets it. */
export const useShrinking = (many: number): void => {
  const had = useRef(many);
  useLayoutEffect(() => {
    if (many < had.current && isLost()) document.querySelector<HTMLElement>(".group-of h2")?.focus({ preventScroll: true });
    had.current = many;
  }, [many]);
};

/** A row that can be taken away. It says beside itself what went wrong. */
export const useRow = () => {
  const { busy, problem, run } = useRequest();
  return { busy, run, note: problem ? <Note>{problem}</Note> : null };
};
