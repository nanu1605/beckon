import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Fact } from "../../../shared/generated/typescript/protocol.ts";
import { addMemory, changeMemory, deleteMemory, forgetEverything, memories } from "../bridge.ts";
import { BinIcon, MemoryIcon, PencilIcon } from "../icons.tsx";
import { Note, Sure, useNow, useRequest } from "../parts.tsx";
import { dayOf } from "../words.ts";
import { type Afterwards, Empty, type List, Small, Standing, Top, useAfterwards, useDraft, useList, useRow } from "./lists.tsx";

/** The server takes no longer fact than this. */
const LONGEST = 300;

/** What is being changed, and the fact as it was when that began. It can be gone by now, because somebody has said "forget that". */
interface Changing { fact: Fact; at: number; text: string }

/** A new fact. What is typed stays until the server has it. */
const Add = ({ list }: { list: List<Fact[]> }) => {
  const [text, setText] = useDraft("new fact", "");
  const { busy, problem, run, clear } = useRequest();
  const add = (): void => {
    const sent = text;
    if (!sent.trim() || list.offline) return;
    void run(async () => {
      const fact = await addMemory(sent.trim());
      list.put((now) => [fact, ...now.filter(({ id }) => id !== fact.id)]);
      // Whoever has gone on typing meanwhile keeps that.
      setText((now) => (now === sent ? "" : now));
    });
  };
  return (
    <form class="add" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <input class="field" aria-label="Something that I should remember" placeholder="Something that I should remember" maxLength={LONGEST} autocomplete="off" value={text} onInput={(event) => { clear(); setText(event.currentTarget.value); }} />
      <button type="submit" class="button main" disabled={busy || list.offline || !text.trim()}>Remember it</button>
      {problem && <Note>{problem}</Note>}
    </form>
  );
};

/** One fact. It is changed where it stands. */
const Row = ({ fact, list, changing, onOpen, onChange, isGone, after }: { fact: Fact; list: List<Fact[]>; changing: Changing | undefined; onOpen: () => void; onChange: (next: Changing | undefined) => void; isGone: boolean; after: Afterwards }) => {
  const { busy, run, note } = useRow();
  const now = useNow(60_000);
  const field = useRef<HTMLTextAreaElement>(null);
  const pencil = useRef<HTMLDivElement>(null);
  const isOpen = changing !== undefined;
  const returns = useRef(false);
  useLayoutEffect(() => {
    if (!isOpen) return;
    field.current!.focus();
    field.current!.setSelectionRange(field.current!.value.length, field.current!.value.length);
    returns.current = true;
  }, [isOpen]);
  // The keyboard goes back to where it came from, as soon as that button can be pressed again.
  useLayoutEffect(() => {
    if (isOpen || busy || !returns.current) return;
    returns.current = false;
    pencil.current?.querySelector("button")?.focus();
  }, [isOpen, busy]);
  const save = (): void => {
    const text = changing!.text.trim();
    if (!text || busy || list.offline) return;
    if (text === fact.text && !isGone) { onChange(undefined); return; }
    void run(async () => {
      const next = isGone ? await addMemory(text) : await changeMemory(fact.id, text);
      list.put((all) => (isGone ? [next, ...all.filter(({ id }) => id !== next.id)] : all.map((one) => (one.id === fact.id ? next : one))));
      onChange(undefined);
    });
  };
  if (changing) {
    return (
      <li data-row={fact.id} class="changes">
        <form onSubmit={(event) => { event.preventDefault(); save(); }}>
          <textarea
            ref={field} class="field" rows={1} aria-label="Change what I remember" maxLength={LONGEST} value={changing.text}
            onInput={(event) => onChange({ ...changing, text: event.currentTarget.value.replace(/\n/g, " ") })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save(); }
              if (event.key === "Escape") { event.preventDefault(); onChange(undefined); }
            }}
          />
          {isGone && <p class="aside" role="status">This was deleted meanwhile. If you save it, I remember it again.</p>}
          {note}
          <div class="actions">
            <button type="button" class="button" onClick={() => onChange(undefined)}>Cancel</button>
            <button type="submit" class="button main" disabled={busy || list.offline || !changing.text.trim()}>Save</button>
          </div>
        </form>
      </li>
    );
  }
  const forget = (): void => {
    const gone = after.leaves(fact.id, "Forget");
    void run(async () => { await deleteMemory(fact.id); list.put((all) => all.filter(({ id }) => id !== fact.id)); }).then((worked) => { if (worked) gone("Forgotten"); });
  };
  return (
    <li data-row={fact.id} class={`glows${busy ? " goes" : ""}`}>
      <div class="what"><p>{fact.text}</p><p class="aside">Since {dayOf(new Date(fact.created_at), now).replace(/^(Today|Yesterday)$/, (day) => day.toLowerCase())}</p>{note}</div>
      <div ref={pencil} class="tools">
        <Small name="Change" what={fact.text} off={busy || list.offline} onPress={onOpen}><PencilIcon /></Small>
        <Small name="Forget" what={fact.text} off={busy || list.offline} onPress={forget}><BinIcon /></Small>
      </div>
    </li>
  );
};

/** What the assistant remembers about the user (13.4). */
export const Memory = ({ online, changed, onSay }: { online: boolean; changed: number; onSay: (words: string) => void }) => {
  const list = useList("memories", memories, online, changed);
  /** The fact that is being changed, and every other one that somebody has begun to change. */
  const [open, setOpen] = useDraft<string | undefined>("open fact", undefined);
  const [drafts, setDrafts] = useDraft<Record<string, Changing>>("changed facts", {});
  const [asks, setAsks] = useState(false);
  const after = useAfterwards();
  const all = list.all ?? [];
  const changing = open === undefined ? undefined : drafts[open];
  const begin = (fact: Fact): void => {
    // What was typed the last time is still there. What was only looked at may be another one by now.
    setDrafts((now) => (now[fact.id] && now[fact.id]!.text !== now[fact.id]!.fact.text ? now : { ...now, [fact.id]: { fact, at: all.indexOf(fact), text: fact.text } }));
    setOpen(fact.id);
  };
  const change = (id: string) => (next: Changing | undefined): void => {
    setDrafts(({ [id]: _, ...others }) => (next ? { ...others, [id]: next } : others));
    // Somebody can have gone on to another one while this one was being saved.
    if (!next) setOpen((now) => (now === id ? undefined : now));
  };
  const isGone = changing !== undefined && list.all !== undefined && !all.some(({ id }) => id === changing.fact.id);
  // What somebody is changing keeps its place, also if the list has lost it.
  const shown = isGone ? all.toSpliced(Math.max(0, changing.at), 0, changing.fact) : all;
  return (
    <main ref={after.page} class="page">
      <Top title="Memory" lead="What I know about you, because you have told me. Passwords and card numbers I never keep.">
        {all.length > 0 && <button type="button" class="button" disabled={list.offline} onClick={() => setAsks(true)}>Forget everything</button>}
      </Top>
      {after.told}
      <Add list={list} />
      <Standing list={list} what="What I remember" />
      {shown.length > 0 && (
        <ul class="rows" aria-label="What I remember">
          {shown.map((fact) => <Row key={fact.id} fact={fact} list={list} changing={open === fact.id ? changing : undefined} onOpen={() => begin(fact)} onChange={change(fact.id)} isGone={isGone && open === fact.id} after={after} />)}
        </ul>
      )}
      {list.all && shown.length === 0 && !list.problem && (
        <Empty sign={<MemoryIcon size={28} />} title="Nothing yet" phrase="Remember that my car is due for service in March" onSay={onSay}>Tell me something about you once, and I use it from then on.</Empty>
      )}
      {asks && (
        <Sure
          title="Forget everything?" yes="Forget everything" onClose={() => setAsks(false)}
          onYes={async () => { await forgetEverything(); list.put(() => []); setDrafts({}); setOpen(undefined); after.settle("Forgotten", () => null); }}
        >{all.length === 1 ? "I remember one thing about you." : `I remember ${all.length} things about you.`} It can't be brought back.</Sure>
      )}
    </main>
  );
};
