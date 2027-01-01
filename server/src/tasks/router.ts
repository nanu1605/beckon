import type { Limits } from "../../../shared/generated/typescript/protocol.ts";
import type { TaskSettings } from "./settings.ts";

/** Which model does the work is settled by fixed rules, and not by a model (9.2, 9.3). */

export interface Size {
  /** Of the plan. */
  steps: number;
  documents: number;
  /** Of the longest document. */
  pages: number;
  /** Of what is written from several sources. */
  writtenPages: number;
  sources: number;
  /** In a row, at the same step. */
  failures: number;
}

/** Whether a task is hard, by what is known of it now. That can change while it runs: a document has 200 pages, or a step has failed twice. */
export const isHard = ({ steps, documents, pages, writtenPages, sources, failures }: Size, rules: TaskSettings["hard"]): boolean =>
  steps > rules.steps || documents > rules.documents || pages > rules.pages || writtenPages > rules.written_pages || sources > rules.sources || failures >= rules.failures;

/** Whether the plan of the user has the stronger planner at all. */
export const hasStrong = ({ hard_tasks_a_month: many }: Limits): boolean => many > 0;
