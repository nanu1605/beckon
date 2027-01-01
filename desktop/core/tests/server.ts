// Starts the real server with a database of its own, for the tests of the app. It plays Google and the email service too.
// A second address lets the test look into the mails and change things that a user can't.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { startServer } from "../../../server/test/helpers/server.ts";
import { choose } from "../../../server/test/helpers/talk.ts";
import { type Answer, playPlanner } from "../../../server/test/helpers/tasks.ts";
import { createMockVoice, type Step } from "../../../server/test/standins/voice.ts";
import type { Helpers } from "../../../server/src/actions/helpers.ts";
import type { PlannerAsked } from "../../../server/src/tasks/planner.ts";

/** Something to say that takes longer than a word, for the trial on Windows: a WAV file with 24,000 samples a second. */
const story = process.env["REPLY_SOUND"] ? { sound: new Uint8Array(readFileSync(process.env["REPLY_SOUND"]).subarray(44)) } : {};
/** What the next turn is to do, such as calling an action. A test sets it (`/next`). */
let next: Step[] | undefined;
/** Stands in for the voice models. It says what it was asked. */
const voice = createMockVoice({
  turns: ({ how, text, ms }) => {
    if (next && how !== "prompt") {
      const steps = how === "typed" ? next : [{ heard: `I spoke for ${ms} ms.` }, ...next];
      next = undefined;
      return steps;
    }
    if (how === "typed") return [{ say: `You wrote: ${text}` }];
    if (how === "prompt") return [{ say: "Good evening, sir." }];
    return [{ heard: `I spoke for ${ms} ms.` }, { say: "One moment, sir.", ready: true }, { wait: 60 }, { say: "This is the answer.", ...story }];
  },
});
/** The other models. They keep what they were shown, and take their time as the real ones do. */
const shown: { pictures: { about: string; bytes: string }[]; texts: string[] } = { pictures: [], texts: [] };
const helpers = {
  eyes: async ({ picture }) => {
    shown.pictures.push({ about: picture.about ?? "", bytes: picture.bytes.toString("base64") });
    await new Promise((resolve) => { setTimeout(resolve, 2_500); });
    return "A window is open there.";
  },
  reader: async ({ text }) => { shown.texts.push(text); return { say: "It is a short text.", facts: undefined }; },
  live: async () => ({ say: "Petrol is at 104 rupees, says Example News.", found: true, sources: [{ title: "Petrol prices", url: "https://news.example.com/petrol" }] }),
  video: async ({ query }) => ({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: `Video for ${query}` }),
} as Helpers;
/** Stands in for what does the longer tasks. A test says what it does next (`/plan`). A PC that is away is only waited for briefly. */
const planner = playPlanner({ away_ms: 3_000 });
/** "ref of Offer 1.txt" stands for the name that the PC has given this file the last time it was found. */
const withRefs = (answer: Answer) => ({ messages }: PlannerAsked): Answer => {
  const refs = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const { ref, name } of ((JSON.parse(message.text) as { data: { files?: { ref: string; name: string }[] } }).data.files ?? [])) refs.set(name, ref);
  }
  return JSON.parse(JSON.stringify(answer), (_, value: unknown) => (typeof value === "string" && value.startsWith("ref of ") ? refs.get(value.slice(7)) ?? "unknown" : value)) as Answer;
};
const server = await startServer({}, process.env["WITH_VOICE"] ? { voices: choose(voice), helpers, planning: planner.planning } : {});
if (process.env["WITH_VOICE"]) await server.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true, \"actions\": true, \"tasks\": true}' WHERE key = 'features'");

/** What the callers say that they are, in requests and in live connections. */
const callers = new Set<string>();
for (const event of ["request", "upgrade"]) server.app.http.server.prependListener(event, ({ headers }: IncomingMessage) => callers.add(`${event} ${headers["user-agent"]}`));

const control = createServer((request, response) => {
  void (async () => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const body = text ? JSON.parse(text) : {};
    const answer = async (): Promise<unknown> => {
      switch (request.url) {
        case "/mails": return server.mails;
        case "/callers": return [...callers].sort();
        case "/voice": return { problems: voice.problems, asked: voice.sessions.flatMap((session) => session.asked), cancelled: voice.sessions.flatMap((session) => session.cancelled) };
        case "/next": next = body.steps; return null;
        // What the model was told about its calls, in order.
        case "/results": return voice.sessions.flatMap((session) => session.results.map(({ result }) => result));
        case "/plan": planner.next(...(body.answers as Answer[]).map(withRefs)); return null;
        // What the planner was told about its calls in the newest task, in order.
        case "/planned": return planner.asked.length ? planner.results() : [];
        case "/shown": return shown;
        case "/google": return { code: server.google.willSay(body) };
        case "/send": return server.app.gateway.send(body.device_id, body.message);
        case "/sql": return (await server.database.query(body.text, body.values)).rows;
        case "/cut": for (const socket of server.app.http.websocketServer.clients) socket.terminate(); return null;
        case "/stop": setTimeout(() => void server.stop().then(() => process.exit(0)), 10); return null;
        default: throw new Error("unknown");
      }
    };
    response.end(JSON.stringify((await answer()) ?? null));
  })().catch((error: unknown) => { response.statusCode = 500; response.end(String(error)); });
});
control.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ url: server.url, control: `http://127.0.0.1:${(control.address() as AddressInfo).port}` })));
// When the test ends, for whatever reason, this ends too.
process.stdin.on("end", () => void server.stop().then(() => process.exit(0))).resume();
