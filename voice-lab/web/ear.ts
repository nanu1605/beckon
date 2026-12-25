/** The replies that only a person can judge: a program sees what the model did, not how it put things. */
import type { TestCommand } from "../src/content/types.ts";
import type { TurnRecord, Verdict } from "../src/contract.ts";
import { blob, h } from "./dom.ts";
import { replyWav } from "./runs.ts";

export interface Reply {
  command: TestCommand;
  record: TurnRecord;
  /** Empty for a run that was saved earlier: the sound of a reply is not kept. */
  sound: Uint8Array[];
}

export const waiting = (replies: Reply[]): number => replies.filter((r) => r.record.verdict?.needs_ear).length;

/** Puts the owner's yes or no in place of the automatic verdict. `onMark` has to save it. */
export function earList(replies: Reply[], onMark: (reply: Reply) => void): HTMLElement {
  return h("section", { className: "panel" },
    h("h2", {}, "Was the reply right?"),
    h("p", { className: "quiet" }, "These need a person: read or listen, then choose. Every answer is saved at once, and you can change it."),
    h("ol", { className: "ear" }, ...replies.map((reply) => item(reply, onMark))));
}

function item(reply: Reply, onMark: (reply: Reply) => void): HTMLElement {
  const { command, record, sound } = reply;
  const automatic = record.verdict!;
  const button = (label: string, verdict: Verdict): HTMLButtonElement =>
    h("button", { type: "button", "aria-pressed": "false", "aria-label": `${label}: ${command.say}`, onclick: () => {
      record.verdict = verdict;
      yes.setAttribute("aria-pressed", String(verdict.pass));
      no.setAttribute("aria-pressed", String(!verdict.pass));
      onMark(reply);
    } }, label);
  const yes = button("Yes", { ...automatic, needs_ear: false });
  const no = button("No", { ...automatic, pass: false, needs_ear: false, reasons: ["You judged that the reply was not right."] });
  return h("li", {},
    h("p", {}, h("b", {}, `“${command.say}”`)),
    h("p", {}, h("span", { className: "quiet" }, "A good reply: "), command.expect.reply ?? "It fits what was said."),
    h("p", {}, h("span", { className: "quiet" }, "It said: "), record.said || "(nothing)"),
    h("div", { className: "row" },
      sound.length > 0 && h("audio", { controls: true, src: URL.createObjectURL(blob(replyWav(sound), "audio/wav")), "aria-label": `The reply to: ${command.say}` }),
      yes, no));
}
