import { Ajv, type ValidateFunction } from "ajv";
import { type Action, actionById, closed, inWords, type Schema } from "../actions/catalogue.ts";
import { asksFor, type Kind } from "../actions/asked.ts";
import type { ToolDefinition } from "../voice/provider.ts";

/**
 * What a planner can call. Most of it are actions of the list, and only those that a task may use by itself (11.3). The server checks every
 * call against the same list again, and so does the PC.
 */

const TEXT = (description: string): Schema => ({ type: "string", description });
const COUNT = (description: string): Schema => ({ type: "integer", minimum: 0, description });
/** Every action says which step it belongs to. So the card always shows where the task is, without a call of its own. */
const STEP: Schema = { type: "integer", minimum: 1, description: "Number of the step of your plan that this belongs to." };
const BEFORE = TEXT("Only when this begins a new step: what the step before it has brought, in at most 8 words and in the past tense, such as 'Found 6 invoices in Downloads'. In English.");

/** Used without the user having named them. */
const ALLOWED = [
  "files.find", "files.read", "files.new_folder", "files.move_rename", "files.delete", "files.open", "create.spreadsheet", "create.document", "create.note", "create.email_draft", "web.live_answer", "web.research_report", "web.open",
  "clipboard", "reminders", "memory", "app.open",
];
/** Only if the user's own words ask for it. Locking, sleep, power, typing and looking at the screen are never a part of a task. */
const ON_REQUEST: [id: string, asked: RegExp][] = [
  ["system.volume", /volume|sound|mute|awaa?z|आवाज|वॉल्यूम/iu], ["system.media", /music|song|pause|gaan[ae]|गान|म्यूज/iu], ["system.screenshot", /screenshot|स्क्रीनशॉट/iu],
  ["web.search_play", /\bplay\b|youtube|spotify|chala|चला/iu], ["app.close", /\bclose\b|\bquit\b|band kar|बंद/iu], ["pc.status", /battery|disk|memory|status|बैटरी/iu],
];
/** Of these, a task may only do a part by itself. */
const ONLY: Record<string, string[]> = { memory: ["recall", "list"], clipboard: ["write"] };
/** Where the words of the list are meant for a conversation. */
const WORDS: Record<string, string> = {
  "files.find": "Find files or folders on the PC by name, type, date or place, not by the text inside. Call it first whenever another tool needs a file reference. Give a high limit, up to 200, when the goal means all of them.",
  "files.read": "Read a document. You get back what you ask for in 'need', and never the whole text, so ask for everything that the goal needs of it: every figure, name and date. It reads no scans or pictures.",
  "files.new_folder": "Make a new folder. It does no harm if the folder is there already.",
  "files.move_rename": "Move or rename files or folders. The user has to approve it on a card, which the app shows by itself. Put everything that belongs together into one call, so that they are asked only once.",
  "files.delete": "Send files or folders to the Recycle Bin. The user has to approve it on a card, which the app shows by itself. Only if the goal asks for it.",
  "create.document": "Make a Word or PDF document. Write all of it in one call, complete and ready to use.",
  "create.email_draft": "Open a ready-written email in the user's mail app. It never sends. If an address is not known, give the person's name or leave it out. Never guess one.",
  "web.live_answer": "Find out one current fact on the web. You get a short answer and its source. For a report with several sources use web_research_report.",
  "web.research_report": "Research a topic on the web and write a report with its sources. It searches, reads the pages, writes the report and saves it, all in this one call, so in your plan it is one single step. You get back where it is and what it says in short.",
};

const PLAN: ToolDefinition = {
  name: "plan",
  description: "Your plan. Call it first, before anything else, and alone. Call it again only if the plan has to change: then the steps that are done stay the same at its beginning.",
  parameters: {
    type: "object", required: ["title", "say", "steps", "documents", "sources", "written_pages"],
    properties: {
      title: TEXT("Name of the task in two to four words, such as 'December invoices'. In English."),
      say: TEXT("What the assistant says to the user now: one sentence of at most 25 words about what you are going to do, beginning with 'I'll'. If a step moves or deletes files, add that you will ask before it. In the language of the user."),
      steps: {
        type: "array", description: "Two to eight steps, and more only if it has to be. Each needs at least one tool call of its own: no steps for thinking, comparing or checking.",
        items: {
          type: "object", required: ["label", "done"],
          properties: { label: TEXT("What the step does, in plain words and in the '-ing' form, at most 8 words, such as 'Reading the totals'. In English."), done: TEXT("The same when it is done, such as 'Read the totals'.") },
        },
      },
      documents: COUNT("How many documents you will read."), sources: COUNT("How many pages of the web a report needs. 0 without research."), written_pages: COUNT("How many pages you will write from several sources. 0 if none."),
    },
  },
};
const SUM: ToolDefinition = {
  name: "calculate",
  description: "Works out sums. Every total, difference, average or percentage that you write or say anywhere has to come from here or from a result: never add up yourself. The result of create_spreadsheet already names the totals of its columns.",
  parameters: {
    type: "object", required: ["sums", "step"],
    properties: { step: STEP, step_before: BEFORE, sums: { type: "array", description: "One or more.", items: { type: "object", required: ["what", "expression"], properties: { what: TEXT("What it is, such as 'total with tax'."), expression: TEXT("Numbers with + - * / and brackets, such as '(11800 + 2360.50) * 0.18'.") } } } },
  },
};
/** The words for the user are in their language. Some planners forget it after a long document. */
const inTheirs = (tool: ToolDefinition, language: string): ToolDefinition => JSON.parse(JSON.stringify(tool).replaceAll("in the language of the user", `in ${language}`).replaceAll("In the language of the user", `In ${language}`)) as ToolDefinition;
const ASK: ToolDefinition = {
  name: "ask_user",
  description: "Ask the user something that only they can decide, such as which of two files is meant. Only when you can't go on without it: waiting costs them time. You get their answer back.",
  parameters: { type: "object", required: ["question", "step"], properties: { question: TEXT("One short question, in the language of the user."), step: STEP, step_before: BEFORE } },
};
const FINISH: ToolDefinition = {
  name: "finish",
  description: "The task is over: everything is done, or you can't go on.",
  parameters: {
    type: "object", required: ["complete", "say"],
    properties: {
      complete: { type: "boolean", description: "True only if everything that the goal asks for is done." },
      say: TEXT("What the assistant says to the user: what was done and what came out of it, in one or two sentences of at most 40 words, with the most important figure or finding. Name no folders and no addresses. If something is not done, say what and why. In the language of the user."),
      step_before: BEFORE,
    },
  },
};
export const OWN = { plan: PLAN, sum: SUM, ask: ASK, finish: FINISH };

/** The list of one task. It stays the same to its end, because a list that changes throws away what the host remembers. */
export const toolsFor = (said: string, language: string): { tools: ToolDefinition[]; wrongWith(name: string, parameters: unknown): string | undefined } => {
  const extra = ON_REQUEST.filter(([, asked]) => asked.test(said.normalize("NFC"))).map(([id]) => id);
  const mayRead = asksFor("copied" satisfies Kind, said);
  const actions = [...ALLOWED, ...extra].map((id) => toolOf(actionById(id)!, id === "clipboard" && mayRead));
  const tools = [inTheirs(PLAN, language), ...actions, SUM, inTheirs(ASK, language), inTheirs(FINISH, language)];
  const ajv = new Ajv({ allErrors: true, strict: true });
  const checks = new Map<string, ValidateFunction>(tools.map(({ name, parameters }) => [name, ajv.compile(closed(parameters as Schema))]));
  return {
    tools,
    wrongWith(name, parameters) {
      const check = checks.get(name);
      if (!check) return `there is no tool called ${name.slice(0, 40)}`;
      return check(parameters) ? undefined : (check.errors ?? []).slice(0, 4).map(inWords).join("; ");
    },
  };
};

const toolOf = ({ id, description, parameters }: Action, everything: boolean): ToolDefinition => {
  const { properties = {}, required = [], ...rest } = parameters as Schema & { required?: string[] };
  const only = everything ? undefined : ONLY[id];
  const own = Object.fromEntries(Object.entries(properties).filter(([name]) => !(id === "files.read" && name === "path")).map(([name, value]) => [name, name === "op" && only ? { ...value, enum: only } : value]));
  return {
    name: id.replaceAll(".", "_"),
    description: WORDS[id] ?? description.split(/(?<=\.)\s+/).filter((sentence) => !/start_task|running task/.test(sentence)).join(" "),
    parameters: {
      ...rest, properties: { ...own, ...(id === "files.read" ? { need: TEXT("What to take out of it, as a full sentence: 'the invoice number, the date, the seller and the total with tax'.") } : {}), step: STEP, step_before: BEFORE },
      required: [...required, ...(id === "files.read" ? ["ref", "need"] : []), "step"],
    },
  };
};
