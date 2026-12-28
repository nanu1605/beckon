import type { ActionResult, WebSource } from "../../../shared/generated/typescript/protocol.ts";
import type { ProviderUsage } from "../voice/provider.ts";
import type { Content } from "./requests.ts";

/** What other models and services do for the actions (9.6). Without one of them, its action says that it does not work yet. */

type Spent = (provider: string, usage: ProviderUsage) => void;

export interface Helpers {
  /** Answers a question from the web, or says why not. */
  live?: (asked: { userId: string; question: string; timeZone: string; city?: string | undefined; signal?: AbortSignal | undefined; spent: Spent }) => Promise<{ text: string; sources: WebSource[] } | ActionResult>;
  /** Finds the video that fits best. */
  video?: (asked: { query: string; music: boolean; signal?: AbortSignal | undefined; spent: Spent }) => Promise<{ url: string; title: string } | undefined>;
  /** Looks at a picture of the screen and answers a question about it. The picture is used for this once, and kept nowhere (17.7). */
  eyes?: (asked: { picture: Content; question: string; signal: AbortSignal; spent: Spent }) => Promise<string>;
  /** Reads a long text and writes down what answers the question. */
  extract?: (asked: { text: string; question: string; signal?: AbortSignal | undefined; spent: Spent }) => Promise<string>;
}
