import { actionByToolName } from "../content/load.ts";
import type { ActionDef, ActionResult, Catalogue, CommandSet, TestCommand } from "../content/types.ts";
import type { ToolCall } from "../contract.ts";

const failed = (summary: string): ActionResult => ({ ok: false, code: "failed", summary, data: {}, undo_id: null });

/** Answers tool calls from `commands.yaml`. Nothing is ever done on any PC (spec 6.2). */
export class PretendActions {
  readonly #byToolName: Map<string, ActionDef>;
  readonly #commands: CommandSet;
  readonly #command: TestCommand | undefined;
  readonly #given = new Map<string, number>();

  constructor(catalogue: Catalogue, commands: CommandSet, command: TestCommand | undefined) {
    this.#byToolName = actionByToolName(catalogue);
    this.#commands = commands;
    this.#command = command;
  }

  /** The action behind the name a model used. Null when the model made the name up. */
  idFor(toolName: string): string | null {
    return this.#byToolName.get(toolName)?.id ?? null;
  }

  answer(call: ToolCall): ActionResult {
    const id = this.idFor(call.name);
    if (id === null) return failed(`There is no tool called ${call.name}.`);
    if (call.invalidArguments !== undefined) return failed("The arguments were not valid JSON, so nothing was done.");
    const prepared = this.#command?.replies?.[id] ?? [];
    const given = this.#given.get(id) ?? 0;
    this.#given.set(id, given + 1);
    // The last prepared answer repeats, however often the model calls.
    return (
      prepared[Math.min(given, prepared.length - 1)] ??
      this.#commands.default_replies[id] ??
      failed("commands.yaml has no answer for this action.")
    );
  }
}
