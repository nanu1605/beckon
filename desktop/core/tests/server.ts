// Starts the real server with a database of its own, for the tests of the app. It plays Google and the e-mail service too.
// A second address lets the test look into the mails and change things that a user can't.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { startServer } from "../../../server/test/helpers/server.ts";

const server = await startServer();

const control = createServer((request, response) => {
  void (async () => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const body = text ? JSON.parse(text) : {};
    const answer = async (): Promise<unknown> => {
      switch (request.url) {
        case "/mails": return server.mails;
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
