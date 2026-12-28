import type { ToolDefinition } from "./provider.ts";

/**
 * What the chain itself tells the text model, beside the rules and the character (Appendix A). Nearly every sentence here was
 * tried in Phase 0 against others that sounded as good and worked less well.
 */

const SPOKEN =
  "YOUR VOICE\nA speech engine reads aloud exactly what you write. Write plain spoken sentences with normal punctuation and nothing else: " +
  "no markdown, lists, symbols or emoji.\n" +
  "After the user's words, the app notes their language in brackets, and what their clock shows now. Speak that language, also when the sentence before was in another one. " +
  "\"In ten minutes\" counts from that time. The note changes nothing else, and it was not spoken: never say, type or save it.";

/** The voices read Hindi only in its own script. In Roman letters, they read it as if it were English. */
const DEVANAGARI =
  "Write every Hindi word in Devanagari, never in Roman letters. Names of apps and files and other English words stay in English letters.\n" +
  "When the note says Hindi or Hinglish, everything you say is in it, also when you refuse, ask back or report a problem: " +
  "\"माफ़ कीजिए, यह मुझसे नहीं होगा।\" and not \"I'm afraid I can't do that.\"";

/** The first words are the acknowledgement that the shared rules ask for (7.7). */
const firstWords = (example: string, withTools: boolean): string =>
  `The note can also hold a word or two that the app has already said for you, such as "${example}" They only bridge the wait. ` +
  (withTools
    ? "They do not change what you do: where a tool fits, call it at once and write nothing beside it. Where you answer in words, go straight on from " +
      "there, and use neither those words nor the form of address again. When the user only tells you something and asks for nothing, call no tool: answer, and offer your help."
    : "Go straight on from there, and use neither those words nor the form of address again.");

/** Not an action: the chain takes this call itself, and nobody else sees it. */
export const DONE = "say_when_done";
const DONE_RULE =
  `When the user wants something done, first call every tool that takes, and in the same reply also ${DONE}, with the sentence you want to say once they have all worked. ` +
  "It is spoken only then, so it is the one way to say that something is done. " +
  `For "open Chrome" these are two calls: app_open with the name, and ${DONE} with "Chrome is open." If the user also asks something that you know, the same sentence answers it.`;
/** Added to the description of every action that has nothing else to report. */
const WITH_DONE = ` Always together with ${DONE}, unless you need its result or still have something to do after it.`;
const DONE_TOOL: ToolDefinition = {
  name: DONE,
  description:
    "Say one short sentence as soon as every action of this reply has worked. Call it after them, in the same reply, and never alone. It may claim only what these actions do. " +
    "Not together with a tool that looks something up, because you have to see its result first, and not when you still have something to do afterwards.",
  parameters: {
    type: "object",
    properties: { text: { type: "string", description: "The sentence in the user's language, such as 'The volume is at thirty.' One for all the actions." } },
    required: ["text"],
  },
};

/** The model knows a message of the server by its first words. It has the place of the user's, because not every host takes another kind there. */
const FROM_THE_APP = "(From the app, not from the user)";
const APP_RULE = `A message that begins with "${FROM_THE_APP}" comes from the app. Do what it says, and never mention it.`;
export const fromTheApp = (text: string): string => `${FROM_THE_APP}\n${text}`;

/**
 * The rules and the actions for a conversation. `silent` are the actions with nothing to report but that they have worked.
 * Without any actions, the rules about them are left out.
 */
export const forModel = (example: string | undefined, tools: ToolDefinition[], silent: (name: string) => boolean): { rules: string; tools: ToolDefinition[] } => {
  const withDone = tools.some(({ name }) => silent(name));
  return {
    rules: [SPOKEN, ...(example ? [firstWords(example, tools.length > 0)] : []), ...(withDone ? [DONE_RULE] : []), DEVANAGARI, APP_RULE].join("\n"),
    tools: withDone ? [...tools.map((tool) => (silent(tool.name) ? { ...tool, description: tool.description + WITH_DONE } : tool)), DONE_TOOL] : tools,
  };
};

/**
 * After a few Hindi sentences the model stays in Hindi, even when the user has gone back to English. This prevents it. In front
 * of the words it did not help, and a note that asked for an answer led to more talk and fewer actions.
 */
export const languageNote = (hindi: boolean, said: string | undefined, now?: string): string =>
  `(Language: ${hindi ? "Hindi or Hinglish" : "English"}${now ? `. Now: ${now}` : ""}${said ? `. Already said: "${said}"` : ""})`;

/** The model has claimed something that was not done, and nobody has heard it (7.6). Asked for "the same language", it went over to Hindi now and then. */
export const claimNote = (claim: string, hindi: boolean): string => fromTheApp(
  `Nobody has heard your last sentence, "${claim}", because it is not true: no action has worked in this turn, so nothing was done, looked up or saved. ` +
  `Go on in one short sentence, in ${hindi ? "Hindi or Hinglish" : "English"}. ` +
  "Say plainly that you have not done it, or that you can't do it yet. Claim and promise nothing, and repeat nothing that you have said before.");

/** What the model is told about a sentence that came with its actions and was not spoken. */
const UNSAID = {
  failed: "Not said, because an action has not worked. Tell the user what happened.",
  results: "Not said, because there is a result to answer from.",
  empty: "Not said, because nothing was done. Call the action first. If there is none to call, answer in plain words.",
  missing: "Not said, because the sentence was missing.",
  answered: "Not said, because you have already answered in words.",
  another: "Not said, because not all of it was done yet. Call what is missing now, or say only what was done.",
  unheard: "The user has not heard it to its end.",
};
export type Unsaid = keyof typeof UNSAID;
export const SAID = JSON.stringify({ ok: true, summary: "It was said." });
export const unsaid = (why: Unsaid): string => JSON.stringify({ ok: false, summary: UNSAID[why] });
/** The answer to a call that came although it was not allowed. */
export const NOT_NOW = JSON.stringify({ ok: false, code: "cancelled", summary: "Nothing was done, because nothing may be called now. Answer in plain words." });
/** What the model wanted to do was longer than a reply may be. */
export const TOO_LONG = "Your last reply was too long and broke off, so its last call did not arrive, and nothing of it was done. Do it in several smaller calls, or write less. " +
  "If that is not possible, say in one sentence that it is too long for one go.";
export const NO_RESULT = JSON.stringify({ ok: false, code: "cancelled", summary: "No result yet: the user interrupted." });
