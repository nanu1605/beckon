import type { ActionResult, ActivityPage, AppToServer, PersonalChangedWhat } from "../../../shared/generated/typescript/protocol.ts";
import type { Caller } from "../auth/sessions.ts";
import { Announcements } from "../conversation/announcements.ts";
import type { Database } from "../db/database.ts";
import type { Outgoing } from "../gateway/outbox.ts";
import type { Log } from "../lib/log.ts";
import type { UsageBook } from "../usage/usage.ts";
import { planOf } from "../plans/plans.ts";
import { Store } from "../tasks/store.ts";
import type { Planning } from "../tasks/start.ts";
import { Tasks } from "../tasks/tasks.ts";
import { readUser } from "../users/users.ts";
import { Activity } from "./activity.ts";
import { OLDEST_CATALOGUE, WITH_TASKS } from "./catalogue.ts";
import { Clock } from "./clock.ts";
import { Desk } from "./desk.ts";
import { Facts } from "./facts.ts";
import type { Helpers } from "./helpers.ts";
import { Lists } from "./lists.ts";
import { inRoman, inTurns } from "./reader.ts";
import { Reminders } from "./reminders.ts";
import { PerMinute } from "../lib/per-minute.ts";
import { type Content, Requests } from "./requests.ts";
import { cut, forTheUser } from "./results.ts";
import { Routines } from "./routines.ts";
import { spoken } from "./when.ts";

/** So long after the last change, the PC hears of its reminders. */
const SETTLES_MS = 150;
/** So long after a wish, the user still wants to hear what has come of it. Later, it only stands in the page "Activity". */
const STILL_NEWS_MS = 15 * 60_000;

/** The messages of an app that are about actions. */
export type ActionTalk = Extract<AppToServer, { type: "action.result" | "action.progress" | "approval.open" | "approval.resolved" | "reminder.shown" | "reminder.answer" | "activity.report" | "task.control" }>;

export interface ActionParts {
  database: Database;
  log: Log;
  usage: UsageBook;
  helpers: Helpers;
  /** What longer tasks need. Without it, there are none. */
  planning?: Planning | undefined;
  /** Returns the id of the message, or nothing without a connection. */
  sendNow(deviceId: string, message: Outgoing): string | undefined;
  /** The PC of a user that knows this version of the action list. */
  pcOf(userId: string, catalogue: number): string | undefined;
  /** The user has done something without the assistant, with a click in the app, and it has to know of it. */
  byHand?(userId: string, what: string, outside?: boolean): Promise<void>;
  /** What the assistant remembers about a user, or their routines, are others now. A conversation that is going on has to know the new ones. */
  knowsAnew?(userId: string): void;
  /** How long a PC may take for a result, and how long a page waits for a routine. Only the tests change them. */
  resultMs?: number | undefined;
  routineMs?: number | undefined;
}

/** Everything about actions in one place: what they are, who runs them, and what comes of them (12.1, "tools"). */
export interface Actions {
  desk: Desk;
  announcements: Announcements;
  /** `sentAt`: when the app has written it, by the clock of this server. */
  hear(caller: Caller, message: ActionTalk, sentAt?: Date): Promise<void>;
  /** Takes a text or a picture that belongs to a request. False if nobody has asked this device for it. */
  content(caller: Caller, requestId: string, content: Content): Promise<boolean>;
  activity(userId: string, before?: number): Promise<ActivityPage>;
  /** The user has deleted everything that was said, and their longer tasks that are still open forget what came before them. */
  forgetWords(userId: string): Promise<void>;
  /** Empties the page "Activity" of this user. */
  forgetActivity(userId: string): Promise<void>;
  /** The user's own lists, which the pages of the app show and change. */
  lists: Lists;
  /** An app has connected, and learns what is due. */
  ready(caller: Caller): Promise<void>;
  /** The device was signed out. */
  gone(deviceId: string): void;
  /** The clock of the user shows another time now, because they have another time zone. */
  moved(userId: string, timeZone: string): Promise<void>;
  /** Runs the routines that are due. The clock does it by itself, and the tests do. */
  look(): Promise<void>;
  /** Goes on with the longer tasks that the last server has left. */
  begin(): Promise<void>;
  /** Ends the longer tasks that have waited for a day. It happens by itself once an hour. */
  endOldTasks(): Promise<void>;
  /** Returns when it is written down how far everything is. */
  stop(): Promise<void>;
}

/** Before it is said what came of it: what the user has done. */
const CLICKED: Record<string, string> = {
  "undo_last": "You have just clicked Undo in the window Activity. ",
  "files.open": "You have just clicked on a file in the list. ",
};
/** An app that somebody has changed must not fill the conversation. */
const MOST_LETTERS_BY_HAND = 300;

export const createActions = ({ database, log, usage, helpers, planning, sendNow, pcOf, byHand, knowsAnew, resultMs, routineMs }: ActionParts): Actions => {
  const pc = (userId: string): string | undefined => pcOf(userId, OLDEST_CATALOGUE);
  const pcWithTasks = (userId: string): string | undefined => pcOf(userId, WITH_TASKS);

  const tellReminders = async (userId: string): Promise<void> => {
    const device = pc(userId);
    if (!device) return;
    const [reminders, { settings }] = await Promise.all([all.upcoming(userId), readUser(database, userId)]);
    const shown = await inTurns(reminders, (one) => ({ ...one, text: settings.hindi_script === "roman" ? inRoman(one.text) : one.text }));
    sendNow(device, { type: "reminders.upcoming", reminders: shown });
  };
  const soon = (work: Promise<unknown>): void => void work.catch((err: unknown) => log.error({ err }, "actions.failed"));

  /** After a break, an app tells of several things in one go. The PC hears the end of it, and nothing from in between. */
  const changed = new Map<string, NodeJS.Timeout>();
  const settle = (key: string, tell: () => void): void => {
    clearTimeout(changed.get(key));
    changed.set(key, setTimeout(() => { changed.delete(key); tell(); }, SETTLES_MS));
  };
  /** A page that shows this list asks for it again. Whoever opens one later gets the new one anyway. */
  const personal = (userId: string, what: PersonalChangedWhat): void => settle(`${what} ${userId}`, () => { const device = pc(userId); if (device) sendNow(device, { type: "personal.changed", what }); });
  const all = new Reminders(database, (userId, pcKnows) => {
    personal(userId, "reminders");
    if (!pcKnows) settle(userId, () => soon(tellReminders(userId)));
  });
  const activity = new Activity(database, (userId, item) => { const device = pc(userId); if (device) sendNow(device, { type: "activity.added", item }); });
  /** The PC has done something for which nobody waits any more. Its line in the page "Activity" is corrected, and the user hears of it if they have only just asked for it. */
  const late = async (deviceId: string, requestId: string, result: ActionResult): Promise<void> => {
    const { rows } = await database.query<{ user_id: string }>("SELECT user_id FROM devices WHERE id = $1", [deviceId]);
    const userId = rows[0]?.user_id;
    const line = userId ? await activity.correct(userId, requestId, result) : undefined;
    if (userId && line && line.ageMs < STILL_NEWS_MS) announcements.offer(userId, deviceId, { kind: "finished", result: result.summary });
  };
  const requests = new Requests({ send: sendNow, onLate: (...told) => soon(late(...told)), resultMs, goesOnMs: resultMs });
  const routines = new Routines(database, (userId, what) => {
    personal(userId, "routines");
    if (what === "changed") void clock.look();
    // It was to run only once, and nobody can ask for it any more.
    if (what === "gone") knowsAnew?.(userId);
  });
  const facts = new Facts(database, (userId) => personal(userId, "memories"));
  const desk: Desk = new Desk({ log, requests, pcOf: pc, activity, reminders: all, facts, routines, helpers, tasks: (userId) => (pcWithTasks(userId) ? tasks : undefined) });
  const lists = new Lists({
    database, log, usage, desk, reminders: all, facts, routines, waitMs: routineMs,
    async byHand(userId, what, known) {
      await byHand?.(userId, what);
      if (known) knowsAnew?.(userId);
    },
  });
  const announcements = new Announcements({
    sendNow,
    async reminder(userId, id) {
      const [due, { settings }] = await Promise.all([all.justShown(userId, id), readUser(database, userId)]);
      if (!due) return undefined;
      const when = spoken(due.for, settings.time_zone, new Date());
      if (due.kind === "timer" && due.late) return { kind: "timer_missed", when, text: due.text || "nothing in particular" };
      if (due.kind === "timer") return due.text ? { kind: "timer_for", text: due.text } : { kind: "timer" };
      return { kind: due.late ? "missed" : "reminder", text: due.text, when };
    },
  });
  const tasks: Tasks | undefined = planning && new Tasks({
    desk, log, ...planning, store: new Store(database), pcOf: pcWithTasks,
    send: (deviceId, message) => { sendNow(deviceId, message); },
    about: async (userId) => { const [{ settings }, known] = await Promise.all([readUser(database, userId), facts.forContext(userId)]); return { settings, facts: known }; },
    limits: async (userId) => (await planOf(database, userId)).limits,
    usage: {
      tasksLeft: (userId) => usage.tasksLeft(userId), takeTask: (userId) => usage.takeTask(userId), returnTask: (userId) => usage.returnTask(userId), takeHard: (userId) => usage.takeHard(userId), capReached: (userId) => usage.capReached(userId),
      pay: ({ id, userId, lane }, company, used) => usage.writeCost(userId, undefined, lane === 3 ? "hard_task" : "task", company, used, id),
    },
    announce: (...told) => announcements.offer(...told),
    happened: (userId, what, outside) => { if (byHand) soon(byHand(userId, what, outside)); },
    wrote: (userId, result) => soon(activity.write(userId, "task", "start_task", result)),
  });
  const clock: Clock = new Clock(routines, (userId) => pc(userId) !== undefined, async (routine, late) => {
    // Without a plan, the assistant does nothing, also not by itself (12.7). The same holds when the money of the day is used up.
    const { plan } = await usage.left(routine.user_id);
    if (plan.id === "none") return desk.didNotRun(routine, "the plan has ended");
    if (await usage.capReached(routine.user_id)) return desk.didNotRun(routine, "the limit for today is reached");
    const { settings: { time_zone: timeZone, city, hindi_script } } = await readUser(database, routine.user_id);
    const result = await desk.atItsTime(routine, late, { timeZone, city, roman: hindi_script === "roman", spent: (kind, provider, used) => soon(usage.writeCost(routine.user_id, undefined, kind, provider, used)) });
    const device = pc(routine.user_id);
    if (result && device) announcements.offer(routine.user_id, device, { kind: "routine", name: routine.name, result: result.text }, result.outside);
  }, log);
  void clock.look();
  // The PC knows the next days. An app that is never closed has to hear of the days after them.
  const twiceADay = setInterval(() => { for (const userId of connected) soon(tellReminders(userId)); }, 12 * 60 * 60_000);
  twiceADay.unref();
  const connected = new Set<string>();
  const reports = new PerMinute(60);

  return {
    desk, announcements, lists,
    async hear({ userId, deviceId }, message, sentAt = new Date()) {
      switch (message.type) {
        case "action.result": return requests.result(deviceId, message);
        case "action.progress": return requests.progress(deviceId, message);
        case "approval.open": return requests.approval(deviceId, message);
        case "approval.resolved": return requests.resolved(deviceId, message.approval_id, message.outcome === "once" || message.outcome === "always");
        // A break waits for what the PC is doing, and the messages of the PC come one after the other. So nobody waits here.
        case "task.control": return tasks && soon(tasks.press(userId, message.task_id, message.command));
        case "reminder.shown": return all.shown(userId, message.reminder_id, message.due_at, sentAt.getTime() - Date.parse(message.ts));
        case "reminder.answer": return all.answer(userId, message.reminder_id, message.answer, message.minutes, sentAt);
        case "activity.report": {
          // A click is one line. More than this in a minute comes from no person, and would fill the disk.
          if (!reports.allows(userId)) return log.warn({ code: "activity.report" }, "actions.too_many");
          const isNew = await activity.write(userId, "app", message.action, { summary: message.summary, code: message.code, undo_id: null }, message.id);
          if (isNew) await byHand?.(userId, (CLICKED[message.action] ?? "") + cut(forTheUser(message.summary), MOST_LETTERS_BY_HAND));
          return;
        }
      }
    },
    content: ({ deviceId }, requestId, content) => requests.content(deviceId, requestId, content),
    activity: (userId, before) => activity.page(userId, before),
    forgetWords: async (userId) => tasks?.forget(userId),
    forgetActivity: (userId) => activity.empty(userId),
    async ready({ userId, deviceId }) {
      if (pc(userId) !== deviceId) return;
      connected.add(userId);
      tasks?.ready(userId);
      // A routine that was due while the PC was away for a moment runs now.
      void clock.look();
      await tellReminders(userId);
    },
    gone: (deviceId) => requests.gone(deviceId),
    async moved(userId, timeZone) { await Promise.all([all.moved(userId, timeZone), routines.moved(userId, timeZone)]); },
    look: () => clock.look(),
    begin: async () => tasks?.begin(),
    endOldTasks: async () => tasks?.expire(),
    async stop() {
      // The questions on the cards close, and what is going on is written down as it is now.
      const left = tasks?.stop();
      clearInterval(twiceADay);
      for (const timer of changed.values()) clearTimeout(timer);
      clock.stop();
      requests.stop();
      await left?.catch((err: unknown) => log.error({ err }, "tasks.failed"));
    },
  };
};
