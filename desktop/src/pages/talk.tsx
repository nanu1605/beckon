import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Found, Next, offersNext, Sources } from "../answer.tsx";
import { answerHint, type AppEvent, type AppState, ask, help, type Help, type Hint, messageOf, mute, talkHere, type Task, tellTyping } from "../bridge.ts";
import { isCalm } from "../calm.ts";
import { BulbIcon, MicIcon, MicOffIcon, WarningIcon } from "../icons.tsx";
import { Light } from "../light/light.tsx";
import { colourOf } from "../light/shine.ts";
import { ACCENT, OrbView } from "../orb/orb.tsx";
import { useNow } from "../parts.tsx";
import { level, modeOf } from "../state.ts";
import { isOver, stepOf } from "../task.tsx";
import { CHARACTER, greetingAt, HELPS, OFFLINE } from "../words.ts";

const COLOUR = { sterling: colourOf(ACCENT.sterling), vesper: colourOf(ACCENT.vesper) };

/** So long an answer keeps its place. After that, something that the assistant offers may take it. */
const READS_MS = 60_000;
/** No answer takes so long while nothing goes on and nobody is asked anything. After that, one can type again. */
const PATIENCE_MS = 60_000;

/** Something that was typed here, and its answer. Or only a message that the user should see. */
interface Exchange {
  asked: string;
  answer?: string;
  help?: Help | undefined;
  /** It could not be sent. */
  failed?: boolean;
  /** Something else has been said since it came. */
  past?: boolean;
}

/**
 * What is typed and answered on the page Talk. It lives as long as the window, so that nobody loses anything who looks something up on another
 * page meanwhile. `hear` gets every event of the program.
 */
export const useTalk = () => {
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [exchange, setExchange] = useState<Exchange>();
  /** The words in the field now, and those that were sent last. They stand in the field again if that did not work. */
  const typed = useRef("");
  const sent = useRef("");
  const isBack = useRef(false);
  const waits = useRef(false);
  const wasLive = useRef(false);
  /** The program knows that somebody types, so that it closes the microphone. */
  const told = useRef(false);
  /** When the last answer came, or the last conversation ended. */
  const last = useRef(-Infinity);
  /** What the program has said last, and the words that stood there when the last answer came. */
  const now = useRef<AppState>(undefined);
  const before = useRef("");
  const patience = useRef<ReturnType<typeof setTimeout>>(undefined);

  const write = (words: string): void => { typed.current = words; setText(words); };
  const wait = (on: boolean): void => {
    waits.current = on;
    setWaiting(on);
    clearTimeout(patience.current);
    if (!on) return;
    const look = (): void => {
      // A question that waits for the user, or something that is being said, can take as long as it likes.
      if (now.current && (now.current.card || now.current.talking.mode !== "idle")) patience.current = setTimeout(look, PATIENCE_MS);
      else fail("That took too long. Send it again.");
    };
    patience.current = setTimeout(look, PATIENCE_MS);
  };
  const spokenIn = (state: AppState | undefined): string => JSON.stringify([state?.talking.hears, state?.talking.says]);
  const tell = (next: Exchange): void => { before.current = spokenIn(now.current); last.current = Date.now(); setExchange(next); };
  const fail = (words: string): void => {
    wait(false);
    tell({ asked: "", answer: words, failed: true });
    if (typed.current) return;
    isBack.current = true;
    write(sent.current);
  };
  const send = (words: string): void => {
    const plain = words.trim();
    if (!plain || waits.current) return;
    sent.current = plain;
    isBack.current = false;
    wait(true);
    setExchange({ asked: plain });
    ask(plain).catch((error: unknown) => { if (waits.current) fail(messageOf(error)); });
  };
  const hear = (event: AppEvent): void => {
    if (event.kind === "answer") {
      // The card above says the same already, with the button that helps, and it stays there as long as it is true.
      if (event.text === now.current?.trouble?.text) {
        if (waits.current) { wait(false); tell({ asked: sent.current }); }
        return;
      }
      const asked = waits.current || isBack.current ? sent.current : "";
      wait(false);
      tell({ asked, answer: event.text, help: event.help ?? undefined });
      // It has arrived after all, although the connection broke off in between, so nobody has to send it again.
      if (isBack.current) write("");
      isBack.current = false;
    }
    if (event.kind !== "state") return;
    now.current = event.state;
    const { online, talking: { live, mode, hears, says } } = event.state;
    // A new conversation has nothing to do with what stood here before, and nobody waits for a typed answer any more.
    if (live && !wasLive.current) { wait(false); setExchange(undefined); }
    // A remark, or an answer that comes late, must not hide what is said after it.
    else if (live && (hears || says) && spokenIn(event.state) !== before.current) setExchange((one) => (one?.answer === undefined || one.past ? one : { ...one, past: true }));
    if (!live && wasLive.current) last.current = Date.now();
    wasLive.current = live;
    if (mode === "listening") told.current = false;
    if (waits.current && !online) fail(OFFLINE);
  };
  return {
    text, waiting, exchange, send, hear,
    /** What was said or answered last is so new that somebody may still read it. */
    isNew: (now: Date): boolean => now.getTime() - last.current < READS_MS,
    /** Somebody else uses the app now. */
    clear: (): void => { write(""); wait(false); setExchange(undefined); isBack.current = false; last.current = -Infinity; },
    type: (words: string, isLive: boolean): void => {
      isBack.current = false;
      if (words && isLive && !told.current) {
        told.current = true;
        void tellTyping();
      }
      write(words);
    },
    submit: (): void => {
      if (waits.current) return;
      const words = typed.current;
      if (!words.trim()) return;
      write("");
      send(words);
    },
  };
};
export type TalkState = ReturnType<typeof useTalk>;

/** What the large words say while there is a task, and the line under them. "Stop" ends only the speaking, so it names the words that end the task (decision 0015). */
const wordsOfTask = ({ online, can_talk }: AppState, task: Task): [string, string] => {
  const step = stepOf(task);
  const at = (then: string): string => [step && `${step}.`, then].filter(Boolean).join(" ");
  if (isOver(task)) return [{ done: "Done", stopped: "Stopped", failed: "That did not work" }[task.state as "done"], task.title];
  const say = can_talk ? "Say" : "Type";
  const offline = "No connection.";
  if (task.state === "paused") return ["Paused", at(online ? `${say} “Carry on with the task” when you are ready.` : offline)];
  const end = `${say} “Cancel the task” to end it.`;
  if (task.state === "waiting_for_answer") return ["I need an answer", at(online ? end : offline)];
  return online ? ["Working on it", at(end)] : ["I'm offline", at("Waiting for the connection.")];
};

/** Somebody speaks, listens or thinks, and a click on the orb ends it. */
const isGoing = ({ talking: { live, mode } }: AppState): boolean => live || mode !== "idle";

/** The large words, and the line under them (16.1, 16.2). */
const wordsOf = (state: AppState, waiting: boolean, now: Date): [string, string] => {
  const { online, can_talk, plan, account, preferences, shortcuts: { talk }, talking: { mode, muted, microphone, live } } = state;
  const name = CHARACTER[account!.character];
  if (online) {
    if (mode === "speaking") return [`${name} is speaking`, microphone && !muted ? "Speak at any time to interrupt." : "Press Esc to stop."];
    if (mode === "listening" || (mode === "idle" && live && microphone)) return ["Listening", "Say what you need. Esc ends it."];
    if (mode === "working" || waiting) return ["Working on it", state.task && !isOver(state.task) ? state.task.title : "One moment."];
  }
  if (state.task) return wordsOfTask(state, state.task);
  if (!online) return ["I'm offline", "I'll be back when the connection returns."];
  const how = !can_talk && !plan ? "Connecting."
    : !can_talk ? "The voice is not set up on this server yet. You can type."
    : muted ? "Your microphone is off. You can type."
    : talk.problem ? "Click the orb, or type."
    : `Press ${talk.keys.join(" + ")}, or click the orb.`;
  return [greetingAt(now, preferences.address), how];
};

/** Below this height there is no room for a large orb above the words, so it stands beside them. */
const LOW = 430;
/** What the page needs besides the orb and what was said: the words under the orb, the field at the bottom, and the space between them. */
const BESIDES = 208;
/** So much room there is always for an answer or a card, so that the orb stays as it is when a short one comes. */
const ANSWER = 100;
/** Up to this height the page is as the design draws it. In a larger window, the orb grows slowly. */
const USUAL = 710;
const SIZE = { usual: 300, atWork: 270, least: 88, most: 440, low: 92, beside: 150 };
/** How large the orb is, from the room that the page has. Only for a long answer it makes room, and no more than it has to. `says` is how high the answer is. */
const useRoom = (box: { current: HTMLElement | null }, atWork: boolean, says: number): { size: number; isLow: boolean } => {
  const [height, setHeight] = useState(USUAL);
  useLayoutEffect(() => {
    const look = (): void => setHeight(box.current!.clientHeight || USUAL);
    look();
    const watcher = new ResizeObserver(look);
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);
  if (height < LOW) return { size: SIZE.low, isLow: true };
  const most = (atWork ? SIZE.atWork : SIZE.usual) + Math.max(0, height - USUAL) * 0.32;
  const alone = Math.min(SIZE.most, most, Math.max(SIZE.least, height - BESIDES - ANSWER));
  return { size: Math.round(Math.max(Math.min(SIZE.beside, alone), Math.min(alone, height - BESIDES - says))), isLow: false };
};

const GLIDES_MS = 320;
/**
 * Something that gets another place or size because a task comes or an answer needs room glides there. When the window itself changes, it
 * follows at once. Only `transform` moves. If it has to go somewhere else on its way, it goes on from where one sees it. Words do not grow: other
 * words have another width anyway.
 */
const useGlide = (box: { current: HTMLElement | null }, grows: boolean): void => {
  const last = useRef<{ x: number; y: number; width: number; around: string }>(undefined);
  const way = useRef<{ motion: Animation; x: number; y: number; scale: number }>(undefined);
  useLayoutEffect(() => {
    const { offsetLeft, offsetTop: y, offsetWidth } = box.current!;
    const [x, width] = grows ? [offsetLeft, offsetWidth] : [offsetLeft + offsetWidth / 2, 1];
    const [before, now] = [last.current, { x, y, width, around: `${innerWidth} ${innerHeight}` }];
    last.current = now;
    if (!before || (before.x === x && before.y === y && before.width === width)) return;
    const { motion, ...from } = way.current ?? { x: 0, y: 0, scale: 1 };
    /** How much of the last way is still to go. */
    const left = 1 - (motion?.effect?.getComputedTiming().progress ?? 1);
    motion?.cancel();
    way.current = undefined;
    if (before.around !== now.around || isCalm() || document.hidden) return;
    const next = { x: before.x + from.x * left - x, y: before.y + from.y * left - y, scale: (before.width * (1 + (from.scale - 1) * left)) / width };
    way.current = { ...next, motion: box.current!.animate([{ transformOrigin: "0 0", transform: `translate(${next.x}px, ${next.y}px) scale(${next.scale})` }, { transformOrigin: "0 0", transform: "none" }], { duration: GLIDES_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }) };
  });
};

/** Something short and useful that the assistant offers by itself (13.8). */
const HintCard = ({ hint }: { hint: Hint }) => {
  const [said, setSaid] = useState(false);
  const say = (answer: "yes" | "later" | "never") => (event: MouseEvent): void => { if (event.detail < 2 && !said) { setSaid(true); void answerHint(hint.id, answer).catch(() => setSaid(false)); } };
  return (
    <section class={`offers${hint.warns ? " warns" : ""}`} aria-label="A suggestion">
      {hint.warns ? <WarningIcon /> : <BulbIcon />}
      <div>
        <p role="status">{hint.text}</p>
        {hint.may_end && <button type="button" class="link quiet" onClick={say("never")}>Don't show this again</button>}
      </div>
      {hint.button && <button type="button" class="button main" onClick={say("yes")}>{hint.button}</button>}
      <button type="button" class="button" onClick={say("later")}>{hint.button ? "Not now" : "OK"}</button>
    </section>
  );
};

/** What is wrong, as long as it is, with a button that helps (13.13). */
interface Wrong { text: string; help: Help | null }
const wrongIn = ({ trouble, shortcuts }: AppState): Wrong | undefined => {
  if (trouble) return trouble;
  // Another app has one of the shortcuts. Nothing else on this page would say so.
  const taken = Object.values(shortcuts).find(({ problem }) => problem)?.problem;
  return taken ? { text: taken, help: "shortcuts" } : undefined;
};
const TroubleCard = ({ trouble }: { trouble: Wrong }) => (
  <section class="offers warns" role="alert">
    <WarningIcon />
    <div><p>{trouble.text}</p></div>
    {trouble.help && <button type="button" class="button main" onClick={() => void help(trouble.help!)}>{HELPS[trouble.help]}</button>}
  </section>
);

/** The field in which one types, and the button for the microphone. */
const Composer = ({ state, talk }: { state: AppState; talk: TalkState }) => {
  const { account, can_talk, plan, talking: { mode, muted, microphone } } = state;
  const field = useRef<HTMLInputElement>(null);
  const going = isGoing(state);
  const does = talk.waiting && mode === "idle" ? "working" : mode;
  useEffect(() => {
    // Whoever begins to type on this page means the field, wherever they have clicked before.
    const press = (event: KeyboardEvent): void => {
      if (document.activeElement === document.body && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.altKey && !event.metaKey) field.current?.focus();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);
  return (
    <form class="composer" onSubmit={(event) => { event.preventDefault(); talk.submit(); }}>
      <div class="writes">
        <input
          ref={field} aria-label="Message" placeholder="Or type a message" maxLength={4000} autocomplete="off" spellcheck={false}
          value={talk.text} onInput={(event) => talk.type(event.currentTarget.value, state.talking.live)}
        />
        {/* While somebody speaks or works, the same light runs around it as around the bar. At rest there is none. */}
        <Light rounded={24} colour={COLOUR[account!.character]} mode={does} on={does !== "idle" || microphone} home="left" level={level} />
      </div>
      {/* Until the server has said what it can do, the button keeps its place. */}
      {(can_talk || !plan) && (
        <button
          type="button" class={`mic${microphone && !muted ? " open" : going ? " going" : ""}`} disabled={!can_talk} aria-label={going ? "End the conversation" : muted ? "Switch the microphone on" : "Talk"}
          onClick={(event) => { if (event.detail < 2) void (muted && !going ? mute() : talkHere(!going)); }}
        >{muted ? <MicOffIcon /> : <MicIcon />}</button>
      )}
    </form>
  );
};

/** So near to its end, the last words are in sight. */
const NEAR = 24;
/** What was said or typed last, and what came of it. */
const Said = ({ state, talk, onHeight }: { state: AppState; talk: TalkState; onHeight: (height: number) => void }) => {
  const { exchange } = talk;
  const { hears, says } = state.talking;
  // Without captions, nothing of what is spoken stands here, so an older answer stays as it is.
  const spoken = state.preferences.captions && (!exchange || exchange.past === true);
  const answer = spoken ? says : (exchange?.answer ?? "");
  const [box, all] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const [question, reply] = [useRef<HTMLParagraphElement>(null), useRef<HTMLParagraphElement>(null)];

  // What is being said stays in sight, also above the files and sources that stand under it. Whoever has scrolled away to read stays there.
  const follows = useRef(true);
  const sizes = useRef("");
  const size = (): string => `${box.current!.clientHeight} ${all.current!.offsetHeight}`;
  const place = (): number => {
    const words = reply.current ?? question.current;
    return words ? Math.max(0, words.offsetTop + words.offsetHeight - all.current!.offsetTop - box.current!.clientHeight) : 0;
  };
  const follow = useRef((): void => undefined);
  follow.current = () => {
    sizes.current = size();
    if (spoken && follows.current) box.current!.scrollTop = place();
  };
  useLayoutEffect(() => { if (!says) follows.current = true; follow.current(); }, [spoken, hears, says]);
  // A typed answer is read from its beginning.
  useLayoutEffect(() => { if (!spoken) box.current!.scrollTop = 0; }, [exchange]);
  useLayoutEffect(() => {
    const look = (): void => { onHeight(all.current!.offsetHeight); follow.current(); };
    const watcher = new ResizeObserver(look);
    watcher.observe(all.current!);
    watcher.observe(box.current!);
    return () => { watcher.disconnect(); onHeight(0); };
  }, []);

  const { found, sources, suggestions } = state;
  const failed = !spoken && exchange?.failed;
  const isDone = !talk.waiting && state.talking.mode !== "working";
  const has = Boolean(exchange || (spoken && (hears || says)) || (isDone && (found.length || sources.length || offersNext(suggestions, answer))));
  return (
    <div
      ref={box} class={`said-here${has ? "" : " empty-here"}`}
      // If the size has changed in between, the browser has moved it, and not the user.
      onScroll={() => { if (sizes.current === size()) follows.current = Math.abs(box.current!.scrollTop - place()) < NEAR; }}
    >
      <div ref={all}>
        {spoken && hears && <p ref={question} class="heard">You said: {hears}</p>}
        {!spoken && exchange?.asked && <p class="heard wrote">You wrote: {exchange.asked}</p>}
        {/* Nobody has to be told what they hear anyway, so only what is typed or remarked is announced. */}
        {spoken && says && <p ref={reply} class="spoken"><span>{says}</span></p>}
        <div role="status">{exchange?.answer && <p class={spoken ? "aside" : `spoken${failed ? " failed" : ""}`}>{failed && <WarningIcon />}<span>{exchange.answer}</span></p>}</div>
        {exchange?.help && <button type="button" class="button main" onClick={() => void help(exchange.help!)}>{HELPS[exchange.help]}</button>}
        {isDone && <Found all={found} />}
        {isDone && <Sources all={sources} />}
        {isDone && !failed && <Next all={suggestions} answer={answer} onSay={talk.send} />}
      </div>
    </div>
  );
};

/** The page Talk (16.1, 16.2): the orb, what goes on, what was said, and the field to type in. */
export const Talk = ({ state, talk }: { state: AppState; talk: TalkState }) => {
  const { account, talking, preferences, hint, card } = state;
  const wrong = wrongIn(state);
  const now = useNow(20_000);
  const page = useRef<HTMLElement>(null);
  const [orb, head] = [useRef<HTMLButtonElement>(null), useRef<HTMLDivElement>(null)];
  const [says, setSays] = useState(0);
  const { size, isLow } = useRoom(page, state.task !== null || card !== null, says);
  useGlide(orb, true);
  useGlide(head, false);
  const going = isGoing(state);
  const [headline, line] = wordsOf(state, talk.waiting, now);
  const mode = talk.waiting && talking.mode === "idle" ? "working" : modeOf(state);

  useEffect(() => {
    if (!going) return undefined;
    // A dialog, a field that is being changed or a question takes it first.
    const escape = (event: KeyboardEvent): void => { if (event.key === "Escape" && !event.repeat && !event.defaultPrevented) void talkHere(false); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [going]);

  const offers = hint && !wrong && !going && !talk.waiting && !talk.isNew(now) ? hint : undefined;
  return (
    <main ref={page} class={`talk${isLow ? " low" : ""}`}>
      <button
        ref={orb} type="button" class={`large-orb${state.online ? "" : " offline"}`} disabled={!state.can_talk} aria-label={going ? "Stop" : `Talk to ${CHARACTER[account!.character]}`}
        onClick={(event) => { if (event.detail < 2) void talkHere(!going); }}
      >
        <OrbView character={account!.character} mode={mode} muted={talking.muted} microphone={talking.microphone} level={level} size={size} beside={talking.mode === "idle" && !talk.waiting} follows={preferences.follow_mouse} />
      </button>
      {/* It says once what goes on, for whoever can't see the orb. */}
      <div ref={head} class="headline" role="status"><h1>{headline}</h1><p class="lead">{line}</p></div>
      {wrong && <TroubleCard trouble={wrong} />}
      {offers ? <><HintCard key={offers.id} hint={offers} /><div class="said-here empty-here" /></> : <Said state={state} talk={talk} onHeight={setSays} />}
      <Composer state={state} talk={talk} />
    </main>
  );
};
