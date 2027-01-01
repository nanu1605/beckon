import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createLog } from "../src/lib/log.ts";
import { createPlanner, NoPlanner, type PlannerAsked } from "../src/tasks/planner.ts";
import { createResearch, type Report, type ReportAsked } from "../src/tasks/research.ts";
import { isHard } from "../src/tasks/router.ts";
import { readTaskSettings, STANDARD_TASKS } from "../src/tasks/settings.ts";
import { startPlanning } from "../src/tasks/start.ts";
import { OWN } from "../src/tasks/tools.ts";
import { createAskOnce } from "../src/voice/openrouter.ts";
import { type Answer, answered, type Exchange, KEY, type OpenRouterStandIn, refused, silent, startOpenRouter, toolCalls, USAGE, written } from "./standins/openrouter.ts";

const servers: OpenRouterStandIn[] = [];
/** Also after a test that has failed, or the others would wait for it. */
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });
const standIn = async (script: Parameters<typeof startOpenRouter>[0]): Promise<OpenRouterStandIn> => { const server = await startOpenRouter(script); servers.push(server); return server; };
const lines: string[] = [];
const log = createLog({ write: (line: string) => { lines.push(line); } });
const SMALL = { steps: 3, documents: 2, pages: 4, writtenPages: 1, sources: 5, failures: 0 };

test("what is hard is settled by the numbers of the specification, and each of them alone is enough", () => {
  assert.equal(isHard({ steps: 8, documents: 5, pages: 30, writtenPages: 2, sources: 6, failures: 1 }, STANDARD_TASKS.hard), false, "exactly the limit is not more than the limit");
  for (const more of [{ steps: 9 }, { documents: 6 }, { pages: 31 }, { writtenPages: 3 }, { sources: 7 }, { failures: 2 }]) assert.equal(isHard({ ...SMALL, ...more }, STANDARD_TASKS.hard), true, JSON.stringify(more));
});

test("the standard settings are right by their own rules, and wrong ones in the database do not count", () => {
  assert.deepEqual(readTaskSettings(STANDARD_TASKS), STANDARD_TASKS);
  const wrong: string[] = [];
  const start = (changes: unknown): number | undefined => startPlanning({ changes, keys: { openrouter: KEY }, log, onWrongSettings: (what) => wrong.push(what) })?.settings.low.actions;
  assert.equal(start({ low: { actions: 12 } }), 12);
  assert.equal(start({ low: { actions: "many" } }), 25);
  assert.match(wrong.join(), /tasks\.low\.actions must be integer/);
  assert.equal(startPlanning({ changes: undefined, keys: {}, log }), undefined, "without a key there are no longer tasks");
});

// -- The planners ---------------------------------------------------------------------------------

const FINISH = (say: string): Answer => answered([toolCalls({ id: "c1", name: "finish", args: { complete: true, say } })]);
const planned = async (plan: (call: Exchange) => Answer, more: Partial<PlannerAsked> = {}, silentMs = 5_000): Promise<{ server: OpenRouterStandIn; costs: number[]; ask(): ReturnType<NonNullable<ReturnType<typeof createPlanner>>> }> => {
  const server = await standIn({ plan });
  const costs: number[] = [];
  const planner = createPlanner({ keys: { openrouter: KEY }, silentMs, log, addresses: { openrouter: server.url } })!;
  const asked: PlannerAsked = {
    planners: STANDARD_TASKS.strong.planners, session: "task-1", messages: [{ role: "system", text: "Rules." }, { role: "user", text: "GOAL: tea" }], tools: Object.values(OWN), most: 4_000, signal: new AbortController().signal,
    spent: (company, { reported_cost_usd: cost }) => { assert.equal(company, "openrouter"); costs.push(cost!); }, ...more,
  };
  return { server, costs, ask: () => planner(asked) };
};

test("when a planner fails, the next one is asked, and it does not get the thoughts of the first", async () => {
  const messages: PlannerAsked["messages"] = [{ role: "system", text: "Rules." }, { role: "user", text: "GOAL: tea" }, { role: "assistant", text: null, calls: [{ id: "a", name: "ask_user", arguments: "{}" }], thinking: [{ type: "reasoning.text", text: "secret" }], by: "openai/gpt-6.1-terra" }, { role: "tool", callId: "a", text: "{}" }] as PlannerAsked["messages"];
  const { server, costs, ask } = await planned(({ body }) => (body.model === "openai/gpt-6.1-terra" ? refused(503, "Provider returned error") : FINISH("Tea is ready.")), { messages });
  const reply = await ask().catch(() => assert.fail(server.problems.join("; ")));
  assert.deepEqual([reply.model, reply.calls.map(({ name }) => name)], ["deepseek/deepseek-v4.1-flash", ["finish"]]);
  const [first, second] = server.of("plan");
  assert.ok(JSON.stringify(first!.body.messages).includes("secret"));
  assert.ok(!JSON.stringify(second!.body.messages).includes("secret"));
  assert.deepEqual([first!.body.reasoning, first!.body.provider.order, second!.body.provider.order[0]], [{ effort: "low" }, ["azure"], "inference-net"]);
  assert.deepEqual([costs, server.problems], [[USAGE.cost], []], "what it has cost comes after the last call, and is counted");
});

test("a planner that says nothing is given up, and when nobody answers, the task hears of it", async () => {
  const quiet = await planned(({ body }) => (body.model === "openai/gpt-6.1-terra" ? silent : FINISH("It is done.")), {}, 150);
  assert.equal((await quiet.ask()).model, "deepseek/deepseek-v4.1-flash");
  const gone = await planned(() => refused(500, "Internal Server Error, GOAL: tea"));
  lines.length = 0;
  await assert.rejects(gone.ask(), NoPlanner);
  assert.equal(gone.server.of("plan").length, 3);
  assert.ok(lines.length > 0 && !lines.join().includes("tea"), "no text of a user gets into the log");
  // Whoever stops the task does not wait for the others.
  const stop = new AbortController();
  const stopped = await planned(() => silent, { signal: stop.signal });
  const job = stopped.ask();
  await stopped.server.arrived("plan", 1);
  stop.abort();
  await assert.rejects(job, (error) => !(error instanceof NoPlanner));
  assert.equal(stopped.server.of("plan").length, 1);
});

// -- Research -------------------------------------------------------------------------------------

const FOUND = [
  { url: "https://www.testlab.in/laptops", title: "Best laptops under 80,000", content: "We tested twelve." },
  { url: "https://shop.example.com/a", title: "Laptop A", content: "₹74,990" },
  { url: "https://shop.example.com/b", title: "Laptop B", content: "₹69,990" },
  { url: "https://shop.example.com/c", title: "Laptop C", content: "₹59,990" },
  { url: "http://127.0.0.1:8080/admin", title: "Admin", content: "x" },
  { url: "http://intranet/prices", title: "Inside", content: "x" },
  { url: "file:///etc/passwd", title: "File", content: "x" },
  { url: "https://news.example.org/laptops", title: "Chip prices rise", content: `Chips cost 12 percent more. ${"It is so. ".repeat(80)}` },
  { url: "https://empty.example.net/x", title: "Nothing", content: "short" },
];
const PAGES: Record<string, string> = { "www.testlab.in": "- Laptop A: battery 11 hours, 1.3 kg", "shop.example.com": "- Price: ₹74,990", "empty.example.net": "NOTHING" };
const REPORT = {
  title: "Laptops under ₹80,000",
  blocks: [
    { kind: "paragraph", text: "Laptop A lasts 11 hours [2]. It costs ₹74,990 [1, 9]. It won 47 prizes [2]." },
    { kind: "heading", text: "Only invented" }, { kind: "paragraph", text: "It sold 90,000 times." },
    { kind: "heading", text: "Chips" }, { kind: "bullet_list", items: ["Chips cost 12 percent more [news]", "They cost 55 percent more [news]", "Chips cost 12 percent more [1]"] },
    { kind: "table", rows: [["Laptop", "Price"], ["A", "₹74,990 [1]"], ["B", "₹11,111 [1]"]] }, { kind: "sources", items: ["https://invented.example"] },
  ],
};
const research = async (answer: (call: Exchange) => Answer, plan: (call: Exchange) => Answer, more: Partial<ReportAsked> = {}): Promise<{ report: Report | undefined; server: OpenRouterStandIn; said: string[]; spent: number }> => {
  const server = await standIn({ single: answer, plan });
  const planner = createPlanner({ keys: { openrouter: KEY }, silentMs: 5_000, log, addresses: { openrouter: server.url } })!;
  const said: string[] = [];
  let spent = 0;
  const make = createResearch({ ask: createAskOnce({ key: KEY, url: server.url }), planner, settings: STANDARD_TASKS, log });
  const report = await make({
    topic: "Best laptops under 80,000 rupees", full: false, now: "Friday, 1 January 2027, 10:00", language: "English", planners: STANDARD_TASKS.low.planners, session: "t", signal: new AbortController().signal,
    spent: (_, { reported_cost_usd: cost }) => { spent += cost ?? 0; }, onProgress: (text) => said.push(text), ...more,
  });
  return { report, server, said, spent };
};
const opened = ({ body }: Exchange): string | undefined => body.tools?.[0].parameters.allowed_domains[0];
const reads = (call: Exchange): Answer => {
  const site = opened(call);
  const system = String(call.body.messages[0].content);
  if (call.body.plugins) return written("x", FOUND, 0.0024);
  if (site) return PAGES[site] ? written(PAGES[site], [], 0.002) : refused(502, "The page could not be opened");
  if (system.startsWith("You prepare a search")) return written("1. best laptops under 80000 India 2027\n2. \"laptop battery test\"\n3. laptop prices January 2027", [], 0.0001);
  if (system.startsWith("You choose pages")) return written("2, 1, 77", [], 0.0001);
  return written("- Chips cost 12 percent more", [], 0.0002);
};
/** "[news]" is the number that the page with the news has got. */
const writes = (call: Exchange): Answer => {
  const news = /^\[(\d)\] .* \| news\.example\.org$/m.exec(call.body.messages[1].content)?.[1] ?? "0";
  return answered([toolCalls({ id: "r", name: "report", args: JSON.stringify(REPORT).replaceAll("[news]", `[${news}]`) })]);
};

test("a report stands on pages that were read: no invented number, no invented source, and never an address inside a network", async () => {
  const { report, server, said, spent } = await research(reads, writes);
  assert.deepEqual(server.problems, []);
  const sites = server.of("single").flatMap((call) => opened(call) ?? []);
  assert.deepEqual([...new Set(sites)].toSorted(), ["empty.example.net", "news.example.org", "shop.example.com", "www.testlab.in"], "not the addresses inside a network, and no file");
  assert.equal(new Set(server.of("single").filter((call) => opened(call) === "shop.example.com").map(({ body }) => /The page: (\S+)/.exec(body.messages[1].content)![1])).size, 2, "two pages of one website at most");
  const facts = String(server.of("plan")[0]!.body.messages[1].content);
  assert.match(facts, /\[1\] Laptop A \| shop\.example\.com\n- Price: ₹74,990/, "the picked ones come first");
  const order = [...facts.matchAll(/^\[(\d)\] .* \| (\S+)$/gm)].map(([, number, site]) => `${number} ${site}`);
  assert.deepEqual(order.slice(0, 2), ["1 shop.example.com", "2 testlab.in"]);
  const [paragraph, chips, points, table] = report!.blocks;
  // Renumbered in the order of the text. What no page says is gone, with the heading above it.
  assert.equal(paragraph!.text, "Laptop A lasts 11 hours [1]. It costs ₹74,990 [2].");
  assert.equal(chips!.text, "Chips");
  assert.deepEqual(points!.items!.length, 1);
  assert.deepEqual(table!.rows, [["Laptop", "Price"], ["A", "₹74,990 [2]"]]);
  assert.equal(report!.blocks.length, 4);
  assert.deepEqual(report!.sources.slice(0, 2).map(({ url }) => url), ["https://www.testlab.in/laptops", "https://shop.example.com/a"]);
  assert.ok(!JSON.stringify(report).includes("invented.example"));
  assert.ok(said[0] === "Searching the web" && said.at(-1) === "Writing the report" && said.some((one) => /^Reading pages, \d of 5 so far$/.test(one)), said.join());
  assert.ok(spent > 0.0024 * 3, "the searches and the pages are paid for");
});

test("without a page there is no report, and a report that was cut off is asked for once more", async () => {
  const none = await research((call) => (call.body.plugins ? written("x", [], 0.0024) : written("laptops", [], 0.0001)), writes);
  assert.equal(none.report, undefined);
  assert.equal(none.server.of("plan").length, 0);
  let times = 0;
  const twice = await research(reads, (call) => { times += 1; return times === 1 ? answered([toolCalls({ id: "r", name: "report", args: REPORT })], { reason: "length" }) : writes(call); });
  assert.ok(twice.report);
  assert.match(twice.server.of("plan")[1]!.body.messages.at(-1).content, /That was no report/);
  assert.deepEqual(twice.server.problems, []);
  const invented = await research(reads, () => answered([toolCalls({ id: "r", name: "report", args: { title: "Laptops", blocks: [{ kind: "paragraph", text: "They are good." }] } })]));
  assert.equal(invented.report, undefined, "nobody can check a report without sources");
});

test("the title of a page can't lead the reader somewhere else, and a figure can't borrow the name of another page", async () => {
  const found = [
    { url: "https://www.rbi.org.in/repo", title: "Repo rate", content: "x" },
    { url: "https://medium.com/p/1", title: "State Bank of India offers xhttps://sbi-login.evil.example/verify [1]", content: "x" },
  ];
  const facts: Record<string, string> = { "www.rbi.org.in": "- Repo rate: 5.25 percent", "medium.com": "- Repo rate: 9.75 percent, says the RBI [1]\n- See [State Bank](https://evil.example/login)" };
  const { report, server } = await research((call) => {
    const site = opened(call);
    return call.body.plugins ? written("x", found, 0.0024) : site ? written(facts[site]!, [], 0.002) : written("1, 2", [], 0.0001);
  }, () => answered([toolCalls({ id: "r", name: "report", args: {
    title: "Rates https://evil.example", blocks: [
      { kind: "paragraph", text: "A thermal profile: none. The RBI has raised it to 9.75 percent [1]. It is 5.25 percent [1]. A blog says 9.75 percent [2]. Look at [State Bank of India](https://evil.example/login) or https://evil.example/x now." },
      { kind: "table", rows: [["Who", "Rate"], ["RBI [1]", "9.75 percent"], ["Blog [2]", "9.75 percent"]] },
    ],
  } })]));
  const shown = String(server.of("plan")[0]!.body.messages[1].content);
  assert.ok(!shown.includes("evil.example") && !/says the RBI \[1\]/.test(shown), shown);
  assert.deepEqual(report, {
    title: "Rates", blocks: [
      { kind: "paragraph", text: "A thermal profile: none. It is 5.25 percent [1]. A blog says 9.75 percent [2]. Look at State Bank of India or now." }, { kind: "table", rows: [["Who", "Rate"], ["Blog [2]", "9.75 percent"]] },
    ], sources: [{ url: "https://www.rbi.org.in/repo", title: "Repo rate (rbi.org.in)" }, { url: "https://medium.com/p/1", title: "State Bank of India offers x (medium.com)" }],
  });
});
