import type { ActionProgressMessage, ActionResult, ActionResultMessage, ApprovalOpenMessage, ApprovalQuestion, Source } from "../../../shared/generated/typescript/protocol.ts";
import type { Outgoing } from "../gateway/outbox.ts";
import { not } from "./results.ts";

/** What a PC is asked to do, and what becomes of it (12.4, C.3). The PC decides by itself whether the user has to approve it. */

/** So long a PC may take for a result. A long action says in between how far it is. */
const RESULT_MS = 15_000;
/** The PC gives the user two minutes for an answer, from when the question is on the card, and says so by itself. This is for the case that it says nothing. */
const APPROVAL_MS = 130_000;
/** After this, the conversation does not wait any longer for a PC that is still at it. How it ends is told later. */
const GOES_ON_MS = 14_000;
/** Whoever holds a request for longer than this is not working on it any more. A large film can take an hour to a slow stick, and the PC says that it goes on. */
const LONGEST_MS = 3 * 60 * 60_000;
/** So long another model may take for what the PC has sent. It has a limit of its own, which is much shorter. */
const MODEL_MS = 15 * 60_000;

/** A text or a picture that belongs to a result, and is too large for a message. It is held here until the request is over, and never written down. */
export interface Content {
  type: string;
  bytes: Buffer;
  /** What the PC says about a picture: which screen it is, and where the pointer stands. */
  about?: string;
}

export interface Request {
  userId: string;
  /** The conversation it belongs to, or the routine. */
  conversationId: string;
  action: string;
  parameters: Record<string, unknown>;
  source: Source;
  /** The task that wants it. */
  taskId?: string | undefined;
  /** Text from outside is in play (10.4). */
  outside: boolean;
  /** Why the user has to be asked in any case. */
  mustAsk?: string | undefined;
  /** Nobody may be there, because a routine runs at its time. What needs an approval is not done then (10.4, rule 5). */
  alone?: true | undefined;
  /** Takes the content while the PC waits. What it returns is the result, and the one of the PC does not count any more. */
  onContent?: (content: Content, signal: AbortSignal) => Promise<ActionResult | undefined>;
}

export interface Answer {
  result: ActionResult;
  /** With it, what the PC reports much later still finds its line in the page "Activity". */
  requestId?: string;
  content?: Content;
  waitedMs?: number;
}
/** What comes first: the result, or that the user has to approve it, or that it takes long. Then `later` brings the result. `waits`: the user can still say no. `cancel` takes only this one back. */
export type First = Answer | { approval?: ApprovalQuestion; later: Promise<Answer>; waits: () => boolean; cancel: () => void };

interface Open extends Request {
  deviceId: string;
  since: number;
  timer: NodeJS.Timeout;
  stop: AbortController;
  content?: Content;
  approval?: ApprovalQuestion;
  /** The user has answered it. */
  answered?: true;
  tell: (first: First) => void;
  /** Whoever has asked was told that the result comes later. */
  told?: true;
  later: PromiseWithResolvers<Answer>;
}

export interface RequestParts {
  /** Returns the id of the message, or nothing if the device is not there. */
  send(deviceId: string, message: Outgoing): string | undefined;
  /** A result for something that nobody waits for any more: the connection was away for too long, or this server is a new one. */
  onLate(deviceId: string, requestId: string, result: ActionResult): void;
  resultMs?: number | undefined;
  goesOnMs?: number | undefined;
}

export class Requests {
  readonly #parts: RequestParts;
  readonly #open = new Map<string, Open>();
  /** The PC has answered these, and does them only in a few seconds. Until then, the user can stop them. */
  readonly #counting = new Map<string, { userId: string; deviceId: string }>();
  readonly #resultMs: number;
  readonly #goesOnMs: number;

  constructor(parts: RequestParts) {
    this.#parts = parts;
    this.#resultMs = parts.resultMs ?? RESULT_MS;
    this.#goesOnMs = parts.goesOnMs ?? GOES_ON_MS;
  }

  #send(deviceId: string, message: Outgoing): string | undefined { return this.#parts.send(deviceId, message); }

  get size(): number { return this.#open.size; }

  ask(deviceId: string, request: Request): Promise<First> {
    const { conversationId, action, parameters, source, taskId, outside, mustAsk, alone } = request;
    const id = this.#send(deviceId, { type: "action.request", action, parameters, source, conversation_id: conversationId, untrusted_content: outside, ...(taskId ? { task_id: taskId } : {}), ...(mustAsk ? { must_ask: mustAsk } : {}), ...(alone ? { unattended: true } : {}) });
    if (!id) return Promise.resolve({ result: not("offline", "The PC is not connected.") });
    const { promise, resolve } = Promise.withResolvers<First>();
    this.#open.set(id, { ...request, deviceId, since: performance.now(), stop: new AbortController(), timer: setTimeout(() => this.#late(id), this.#resultMs), tell: resolve, later: Promise.withResolvers() });
    return promise;
  }

  /** The request of this device. Nobody can answer for somebody else (17.6). */
  #of(deviceId: string, id: string): Open | undefined {
    const open = this.#open.get(id);
    return open?.deviceId === deviceId ? open : undefined;
  }

  #wait(id: string, open: Open, ms: number): void {
    clearTimeout(open.timer);
    open.timer = setTimeout(() => this.#late(id), ms);
  }

  #late(id: string): void {
    const open = this.#open.get(id);
    if (!open) return;
    this.#send(open.deviceId, { type: "action.cancel", request_id: id });
    this.#finish(id, open, not("timeout", open.approval && !open.answered ? "The user has not answered, so nothing was done." : "The PC has not answered in time, so it is not known whether it was done."));
  }

  #finish(id: string, open: Open, result: ActionResult, waitedMs?: number): void {
    if (!this.#open.delete(id)) return;
    clearTimeout(open.timer);
    open.stop.abort();
    const answer = { result, requestId: id, ...(open.content ? { content: open.content } : {}), ...(waitedMs === undefined ? {} : { waitedMs }) };
    if (open.told) open.later.resolve(answer);
    else open.tell(answer);
  }

  #tellLater(id: string, open: Open): void {
    if (open.told) return;
    open.told = true;
    open.tell({ ...(open.approval ? { approval: open.approval } : {}), later: open.later.promise, waits: () => open.approval !== undefined && !open.answered, cancel: () => void this.#send(open.deviceId, { type: "action.cancel", request_id: id }) });
  }

  result(deviceId: string, { request_id: id, result, waited_ms: waitedMs }: ActionResultMessage): void {
    const open = this.#of(deviceId, id);
    // Only "done" is done (10.1).
    if (!open) return this.#parts.onLate(deviceId, id, { ...result, ok: result.code === "done" });
    const seconds = result.data["countdown_seconds"];
    if (typeof seconds === "number" && seconds > 0 && seconds < 60) {
      this.#counting.set(id, { userId: open.userId, deviceId });
      setTimeout(() => this.#counting.delete(id), (seconds + 1) * 1_000).unref();
    }
    this.#finish(id, open, { ...result, ok: result.code === "done" }, waitedMs);
  }

  progress(deviceId: string, { request_id: id }: ActionProgressMessage): void {
    const open = this.#of(deviceId, id);
    if (!open || (open.approval && !open.answered)) return;
    const ms = performance.now() - open.since;
    if (ms < LONGEST_MS) this.#wait(id, open, this.#resultMs);
    if (ms > this.#goesOnMs) this.#tellLater(id, open);
  }

  approval(deviceId: string, { approval }: ApprovalOpenMessage): void {
    const open = this.#of(deviceId, approval.request_id);
    if (!open || open.approval) return;
    open.approval = approval;
    // The questions before it have their own two minutes.
    const before = [...this.#open.values()].filter((one) => one !== open && one.deviceId === deviceId && one.approval && !one.answered).length;
    this.#wait(approval.request_id, open, APPROVAL_MS * (before + 1));
    this.#tellLater(approval.request_id, open);
  }

  /** The user has answered, and after a yes the PC works on it. Its result says what the answer was. */
  resolved(deviceId: string, approvalId: string, allowed = true): void {
    for (const [id, open] of this.#open) {
      if (open.deviceId !== deviceId || open.approval?.approval_id !== approvalId) continue;
      if (allowed) open.answered = true;
      this.#wait(id, open, this.#resultMs * 2);
    }
  }

  /** Takes what belongs to a request. False if nobody has asked for it. It returns when the content is not needed any more. */
  async content(deviceId: string, id: string, content: Content): Promise<boolean> {
    const open = this.#of(deviceId, id);
    if (!open) return false;
    if (!open.onContent) {
      open.content = content;
      this.#wait(id, open, this.#resultMs);
      return true;
    }
    // A model is asked now, and that has its own time limit.
    this.#wait(id, open, MODEL_MS);
    const result = await open.onContent(content, open.stop.signal);
    if (result) this.#finish(id, open, result);
    return true;
  }

  /** What a user can still stop: a countdown, which ends by itself, or a question on the card, which does not. */
  waits(userId: string): "countdown" | "approval" | undefined {
    if ([...this.#counting.values()].some((one) => one.userId === userId)) return "countdown";
    return [...this.#open.values()].some((one) => one.userId === userId && one.approval && !one.answered) ? "approval" : undefined;
  }

  /**
   * The user does not want it any more: a question for an approval closes, and a countdown stops. What has begun goes on. With `pc`, everything
   * closes that waits for them there, also a question after a click, of which this server knows nothing.
   */
  cancel(userId: string, pc?: string): void {
    for (const [id, open] of [...this.#open, ...this.#counting]) if (open.userId === userId) this.#send(open.deviceId, { type: "action.cancel", request_id: id });
    if (pc) this.#send(pc, { type: "action.cancel" });
    for (const [id, one] of this.#counting) if (one.userId === userId) this.#counting.delete(id);
  }

  /** The device is gone for good, or signed out. */
  gone(deviceId: string): void {
    for (const [id, open] of this.#open) if (open.deviceId === deviceId) this.#finish(id, open, not("offline", "The PC has lost its connection, so it is not known whether it was done."));
  }

  stop(): void {
    for (const [id, open] of this.#open) this.#finish(id, open, not("cancelled", "The server was stopped, so it is not known what has come of it.")); }
}
