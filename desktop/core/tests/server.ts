// Starts the real server with a database of its own, for the tests of the app. It plays Google and the email service too.
// A second address lets the test look into the mails and change things that a user can't.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { startServer } from "../../../server/test/helpers/server.ts";
import { choose } from "../../../server/test/helpers/talk.ts";
import { createMockVoice } from "../../../server/test/standins/voice.ts";

/** Something to say that takes longer than a word, for the trial on Windows: a WAV file with 24,000 samples a second. */
const story = process.env["REPLY_SOUND"] ? { sound: new Uint8Array(readFileSync(process.env["REPLY_SOUND"]).subarray(44)) } : {};
/** Stands in for the voice models. It says what it was asked. */
const voice = createMockVoice({
  turns: ({ how, text, ms }) => {
    if (how === "typed") return [{ say: `You wrote: ${text}` }];
    if (how === "prompt") return [{ say: "Good evening, sir." }];
    return [{ heard: `I spoke for ${ms} ms.` }, { say: "One moment, sir.", ready: true }, { wait: 60 }, { say: "This is the answer.", ...story }];
  },
});
const server = await startServer({}, process.env["WITH_VOICE"] ? { voices: choose(voice) } : {});
if (process.env["WITH_VOICE"]) await server.database.query("UPDATE settings SET value = '{\"typed_chat\": true, \"voice\": true}' WHERE key = 'features'");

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
