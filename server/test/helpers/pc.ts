import type { ActionRequestMessage, ActionResult, ServerToApp } from "../../../shared/generated/typescript/protocol.ts";
import type { Line } from "./server.ts";

type Answer = Partial<ActionResult> | undefined;

/** Plays a PC that carries out actions. It says "done" to everything that the test has no answer for. */
export class FakePc {
  readonly line: Line;
  readonly asked: ActionRequestMessage[] = [];
  readonly cancelled: string[] = [];
  /** So often everything that waits for the user had to close. */
  closed = 0;
  /** By the id of the action. An answer that is undefined is never given. */
  readonly answers: Record<string, (request: ActionRequestMessage) => Answer | Promise<Answer>> = {};

  constructor(line: Line) {
    this.line = line;
    line.socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const message = JSON.parse((data as Buffer).toString("utf8")) as ServerToApp;
      if (message.type === "action.cancel") { if (message.request_id) this.cancelled.push(message.request_id); else this.closed += 1; }
      if (message.type === "action.request") void this.#do(message);
    });
  }

  async #do(request: ActionRequestMessage): Promise<void> {
    this.asked.push(request);
    const answer = request.action in this.answers ? await this.answers[request.action]!(request) : {};
    if (answer) this.result(request.id, answer);
  }

  result(requestId: string, answer: Partial<ActionResult>, waitedMs?: number): void {
    const code = answer.code ?? "done";
    this.line.send({ type: "action.result", request_id: requestId, result: { ok: code === "done", code, summary: "Done.", data: {}, undo_id: null, ...answer }, ...(waitedMs === undefined ? {} : { waited_ms: waitedMs }) });
  }

  /** The card with the question is on the screen. Returns what answers it. */
  asks(request: ActionRequestMessage, question: string): (outcome: "once" | "always" | "cancelled" | "timed_out") => void {
    const approval_id = `appr-${this.asked.length}`;
    this.line.send({ type: "approval.open", approval: { approval_id, request_id: request.id, action: request.action, tier: "risky", question, details: [], may_always_allow: true, expires_at: new Date(Date.now() + 120_000).toISOString() } });
    return (outcome) => this.line.send({ type: "approval.resolved", approval_id, outcome, answered_on: outcome === "timed_out" ? "nobody" : "pc" });
  }

  /** What was asked, in short. */
  get wishes(): [string, Record<string, unknown>][] { return this.asked.map(({ action, parameters }) => [action, parameters]); }
}
