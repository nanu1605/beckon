import { useEffect, useState } from "preact/hooks";
import { messageOf, openFound, type Report, reports, showInFolder } from "../bridge.ts";
import { FileIcon, FolderIcon, ResearchIcon } from "../icons.tsx";
import { Note, useNow, useRequest } from "../parts.tsx";
import { dayOf, clockOf, sizeOf } from "../words.ts";
import { Middle } from "../answer.tsx";
import { Empty, Top, useDraft } from "./lists.tsx";

const Row = ({ one, now }: { one: Report; now: Date }) => {
  const { problem, run } = useRequest();
  const at = new Date(one.at);
  return (
    <li class="glows">
      <span class="sign"><FileIcon /></span>
      <div class="what">
        <p title={one.name}><Middle>{one.name}</Middle></p>
        <p class="aside">{dayOf(at, now)}, {clockOf(at)}. {sizeOf(one.bytes)} in {one.folder}</p>
        {problem && <Note>{problem}</Note>}
      </div>
      <div class="tools">
        <button type="button" class="button" aria-label={`Open ${one.name}`} onClick={(event) => { if (event.detail < 2) void run(() => openFound(one.reference)); }}>Open</button>
        <button type="button" class="button" aria-label={`Show in folder: ${one.name}`} onClick={(event) => { if (event.detail < 2) void run(() => showInFolder(one.reference)); }}><FolderIcon />Show in folder</button>
      </div>
    </li>
  );
};

/** The reports that the assistant has written (13.4). They lie on this PC, so they are here without a connection too. `written` changes when a task has ended. */
export const Research = ({ written, onSay }: { written: unknown; onSay: (words: string) => void }) => {
  const [all, setAll] = useDraft<Report[] | undefined>("reports", undefined);
  const [problem, setProblem] = useState<string>();
  const now = useNow(60_000);
  const look = (): void => { void reports().then((found) => { setAll(found); setProblem(undefined); }, (error: unknown) => setProblem(messageOf(error))); };
  // The user may have moved or deleted one while another window was in front.
  useEffect(() => {
    look();
    addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, [written]);
  return (
    <main class="page">
      <Top title="Research" lead="Reports that I have written for you, each with its sources. They lie on this PC." />
      {problem && <div class="standing beside"><Note>{problem}</Note><button type="button" class="button" onClick={look}>Try again</button></div>}
      {all && all.length > 0 && <ul class="rows" aria-label="Reports">{all.map((one) => <Row key={one.reference} one={one} now={now} />)}</ul>}
      {all?.length === 0 && !problem && (
        <Empty sign={<ResearchIcon size={28} />} title="No reports yet" phrase="Research the best laptops under 80,000 rupees and write a report" onSay={onSay}>I read several pages on the web, compare them, and write down what I have found.</Empty>
      )}
    </main>
  );
};
