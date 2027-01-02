import { useEffect, useRef, useState } from "preact/hooks";
import type { Suggestion } from "../../shared/generated/typescript/protocol.ts";
import { copyText, type Found as One, openFound, openSource } from "./bridge.ts";
import { FileIcon, FolderIcon } from "./icons.tsx";

/** What belongs to an answer, in the quick bar and on the page Talk: what was found, where it comes from, and what one may want next (16.3). */

/** The site of an address, as people know it. */
const siteOf = (address: string): string => new URL(address).hostname.replace(/^www\./, "");

/** So many letters at the end of a name always stay. They hold the type of the file, and what tells two names apart. */
const END = 18;
/** What a reader takes for one letter. In Hindi, that can be several signs. */
const letters = new Intl.Segmenter();
/** A name that is too long for its place is cut in the middle. */
export const Middle = ({ children }: { children: string }) => {
  const all = [...letters.segment(children)].map(({ segment }) => segment);
  return <span class="middle" dir="auto"><span>{all.slice(0, -END).join("")}</span><span>{all.slice(-END).join("")}</span></span>;
};

export const Found = ({ all }: { all: One[] }) => (all.length === 0 ? null : (
  <ul class="found" aria-label="Found">
    {all.map(({ reference, name, folder, is_folder }) => (
      <li key={reference}>
        <button type="button" title={name} aria-label={`${is_folder ? "Folder" : "File"} ${name}`} aria-description={folder} onClick={() => void openFound(reference)}>
          {is_folder ? <FolderIcon /> : <FileIcon />}<Middle>{name}</Middle><small title={folder}><Middle>{folder}</Middle></small>
        </button>
      </li>
    ))}
  </ul>
));

export const Sources = ({ all }: { all: { title: string; url: string }[] }) => (all.length === 0 ? null : (
  <ul class="sources" aria-label="Sources">
    {all.map(({ title, url }) => <li key={url}><button type="button" title={title} onClick={() => void openSource(url)}>{siteOf(url)}</button></li>)}
  </ul>
));

/** An answer that is longer than this is worth copying. */
const WORTH_COPYING = 80;
/** There is room for so many buttons. */
const MOST = 2;
/** So long the button says that it has worked. */
const COPIED_MS = 2_500;

const Copy = ({ text }: { text: string }) => {
  const [came, setCame] = useState<"Copied" | "That did not work">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { setCame(undefined); return () => clearTimeout(timer.current); }, [text]);
  const say = (words: "Copied" | "That did not work"): void => {
    setCame(words);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCame(undefined), COPIED_MS);
  };
  return <button type="button" class="button" onClick={() => void copyText(text).then(() => say("Copied"), () => say("That did not work"))}><span aria-live="polite">{came ?? "Copy the answer"}</span></button>;
};

/** Whether there is a button under this answer. */
export const offersNext = (all: Suggestion[], answer: string): boolean => all.length > 0 || answer.length > WORTH_COPYING;
/** What the user may want next. The first one is the one that they want most. */
export const Next = ({ all, answer, onSay }: { all: Suggestion[]; answer: string; onSay: (words: string) => void }) => {
  const shown = all.slice(0, MOST);
  return offersNext(all, answer) ? (
    <div class="next">
      {shown.map(({ label, say }, i) => <button key={`${label} ${say}`} type="button" class={`button${i ? "" : " main"}`} onClick={(event) => { if (event.detail < 2) onSay(say); }}>{label}</button>)}
      {shown.length < MOST && answer.length > WORTH_COPYING && <Copy text={answer} />}
    </div>
  ) : null;
};
