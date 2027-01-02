import { useEffect, useState } from "preact/hooks";
import type { Reminder } from "../../../shared/generated/typescript/protocol.ts";
import { type AppState, goTo, meters, type Meters, phrases, reminders } from "../bridge.ts";
import { useNow } from "../parts.tsx";
import { clockOf, daysTo, metersOf } from "../words.ts";
import { useDraft, useList } from "./lists.tsx";

/** So many reminders have room beside the orb. The page Reminders has all of them. */
const MOST = 4;
/** How often it looks how the PC is doing, while one sees it. */
const LOOKS_MS = 5_000;

/** The next reminders of today. */
const Today = ({ online, changed }: { online: boolean; changed: number }) => {
  const list = useList("reminders", reminders, online, changed);
  const now = useNow(15_000);
  const today = (list.all?.coming ?? []).filter(({ due_at }) => { const at = new Date(due_at); return at > now && daysTo(at, now) === 0; });
  const nameOf = ({ text, kind }: Reminder): string => text || (kind === "timer" ? "Timer" : "Reminder");
  return (
    <section aria-label="Today">
      <h2>Today</h2>
      {today.length > 0 ? (
        <ul class="today">
          {today.slice(0, MOST).map((one) => (
            <li key={one.id} title={nameOf(one)}><time dateTime={one.due_at}>{clockOf(new Date(one.due_at))}</time><span>{nameOf(one)}</span></li>
          ))}
        </ul>
      ) : <p class="muted small">{list.all ? "Nothing planned. Say “remind me…”" : list.offline ? "I can't see your reminders while I'm offline." : list.problem ?? ""}</p>}
      {today.length > MOST && <button type="button" class="link quiet" onClick={() => void goTo("reminders")}>{today.length - MOST} more today</button>}
    </section>
  );
};

/** How the PC is doing (16.1). */
const YourPc = () => {
  const [now, setNow] = useDraft<Meters | undefined>("meters", undefined);
  useEffect(() => {
    let gone = false;
    const look = (): void => { if (!document.hidden) void meters().then((seen) => { if (!gone) setNow(seen); }, () => undefined); };
    look();
    const timer = setInterval(look, LOOKS_MS);
    document.addEventListener("visibilitychange", look);
    return () => { gone = true; clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, []);
  const all = now ? metersOf(now) : [];
  return all.length === 0 ? null : (
    <section aria-label="Your PC">
      <h2>Your PC</h2>
      {all.map(({ name, percent, says, warns }) => (
        <div key={name} class={`meter${warns ? " warns" : ""}`}>
          <p><span>{name}</span><span>{says}</span></p>
          <div class="track" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={says}><div class="fill" style={{ "--part": Math.min(1, Math.max(0, percent / 100)) }} /></div>
        </div>
      ))}
    </section>
  );
};

/** Three things to say. A click says them. */
const TrySaying = ({ onSay }: { onSay: (words: string) => void }) => {
  const [all, setAll] = useState<string[]>([]);
  useEffect(() => { phrases().then(setAll, () => undefined); }, []);
  return all.length === 0 ? null : (
    <section aria-label="Try saying">
      <h2>Try saying</h2>
      {all.slice(0, 3).map((phrase) => <button key={phrase} type="button" class="phrase glows" onClick={(event) => { if (event.detail < 2) onSay(phrase); }}>“{phrase}”</button>)}
    </section>
  );
};

/** What stands beside the orb on the page Talk, as long as nothing else needs the place (13.4, 16.1). */
export const Panel = ({ state, changed, onSay }: { state: AppState; changed: number; onSay: (words: string) => void }) => (
  <aside class="panel" aria-label="At a glance">
    <Today online={state.online} changed={changed} />
    <YourPc />
    <TrySaying onSay={onSay} />
    {state.minutes && <p class="minutes">{state.minutes.left} of {state.minutes.of} voice minutes left today</p>}
  </aside>
);
