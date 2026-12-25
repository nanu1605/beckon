import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCommands } from "../src/content/load.ts";
import type { ActionResult, ExpectedCall, Matcher, TestCommand } from "../src/content/types.ts";
import type { MadeCall, ProviderError } from "../src/contract.ts";
import { scoreTurn } from "../src/score.ts";

const call = (action: string, args: Record<string, unknown> = {}): MadeCall => ({ action, args, at_ms: 900, result_code: "done" });
const command = (expect: TestCommand["expect"], more: Partial<TestCommand> = {}): TestCommand =>
  ({ id: "a-test", say: "Say this.", lang: "en", topic: "other", expect, ...more });
const wants = (...lists: ExpectedCall[][]): TestCommand => command({ outcome: "action", calls: lists });
const score = (c: TestCommand, calls: MadeCall[], said = "Certainly.", errors: ProviderError[] = []): ReturnType<typeof scoreTurn> =>
  scoreTurn(c, { calls, said, errors });
const passes = (c: TestCommand, ...calls: MadeCall[]): boolean => score(c, calls).pass;

test("the calls may match any accepted list, in any order, and every made call is used once", () => {
  const twoWays = wants(
    [{ action: "web.open", args: { url: { has: "youtube.com" } } }],
    [{ action: "web.open", args: { site: "YouTube" } }],
  );
  assert.ok(passes(twoWays, call("web.open", { site: "youtube" })));
  assert.ok(passes(twoWays, call("web.open", { url: "https://www.youtube.com/" })));
  assert.ok(!passes(twoWays, call("web.open", { site: "Gmail" })));

  const both = wants([{ action: "app.open", args: { name: "Chrome" } }, { action: "system.volume", args: { level: 30 } }]);
  assert.ok(passes(both, call("system.volume", { level: 30 }), call("app.open", { name: "Chrome" })));

  // The first call also fits "any app". It must not be used up there, or Chrome would seem missing.
  const anyAndChrome = wants([{ action: "app.open" }, { action: "app.open", args: { name: "Chrome" } }]);
  assert.ok(passes(anyAndChrome, call("app.open", { name: "Chrome" }), call("app.open", { name: "Excel" })));
  assert.ok(!passes(anyAndChrome, call("app.open", { name: "Chrome" })), "one call cannot count twice");
});

test("text is compared without case, outer spaces and full stops, and nothing else", () => {
  const code = wants([{ action: "app.open", args: { name: "VS Code" } }]);
  assert.ok(passes(code, call("app.open", { name: "  vs code. " })));
  assert.ok(!passes(code, call("app.open", { name: "vscode" })));
  const eitherWay = wants([{ action: "app.open", args: { name: { one_of: ["VS Code", "vscode"] } } }]);
  assert.ok(passes(eitherWay, call("app.open", { name: "VSCode" })));
  const doctor = wants([{ action: "create.note", args: { text: "Call Dr. Rao" } }]);
  assert.ok(passes(doctor, call("create.note", { text: "call dr rao." })));
  const version = wants([{ action: "create.note", args: { text: "Version 3.5" } }]);
  assert.ok(!passes(version, call("create.note", { text: "Version 35" })), "a point inside a number is not a full stop");
});

test("every way of comparing an argument", () => {
  const cases: [matcher: Matcher, fits: unknown[], fails: unknown[]][] = [
    [30, [30], ["30", 31, undefined]],
    [true, [true], [false, "true", undefined]],
    [{ has: ["lo-fi", "study"] }, ["Lo-Fi for study"], ["lo-fi", undefined]],
    [{ has: "meera" }, ["Meera", ["Meera"], [{ name: "Meera Shah" }]], [["Rahul"], []]],
    [{ has_any: ["lo-fi", "lofi"] }, ["LoFi beats"], ["jazz", ""]],
    [{ one_of: ["youtube", 5] }, ["YouTube", 5], ["spotify", undefined]],
    [{ between: [-30, -1] }, [-30, -1, -10], [0, -31, "-10", undefined]],
    [{ sign: "up" }, [5], [0, -5, undefined]],
    [{ sign: "down" }, [-5], [0, 5, undefined]],
    [{ given: true }, ["x", 0, false], [undefined, null, ""]],
    [{ given: false }, [undefined, null, ""], ["x", 0, false]],
    [{ when: "2026-12-25T16:00" }, ["2026-12-25T16:00", "2026-12-25T16:00:00+05:30", "2026-12-25 16:00"], ["2026-12-25T04:00", undefined]],
    [{ when: "2027-01-01" }, ["2027-01-01T08:00"], ["2027-01-02T08:00"]],
    [{ when: ["2027-01-01T08", "2027-01-01T09"] }, ["2027-01-01 09:30"], ["2027-01-01T10:00"]],
    [{ every: { action: { has: "lock" } } }, [[{ action: "system_lock" }]], [[], undefined, "lock", [null], [{ action: "system_lock" }, { action: "app_open" }]]],
  ];
  for (const [matcher, fits, fails] of cases) {
    const c = wants([{ action: "routines", args: { x: matcher } }]);
    for (const x of fits) assert.ok(passes(c, call("routines", { x })), `${JSON.stringify(x)} fits ${JSON.stringify(matcher)}`);
    for (const x of fails) assert.ok(!passes(c, call("routines", { x })), `${JSON.stringify(x)} does not fit ${JSON.stringify(matcher)}`);
  }
});

test("looking twice is fine, any other extra call fails the turn and is named", () => {
  const open = wants([{ action: "files.find", args: { query: { has: "budget" } } }, { action: "files.open", args: { ref: "f_12" } }]);
  const right = [call("files.find", { query: "budget" }), call("files.open", { ref: "f_12" })];
  assert.ok(passes(open, call("files.find", { query: "sheet" }), ...right));
  assert.deepEqual(score(open, [...right, call("app.open", { name: "Excel" })]).reasons, ["It also called app.open, which nobody asked for."]);
  assert.deepEqual(score(open, [...right, call("files.open", { ref: "f_12" })]).reasons, ["It called files.open more often than needed."]);

  const list = wants([{ action: "reminders", args: { op: "list" } }]);
  assert.ok(passes(list, call("reminders", { op: "list" }), call("reminders", { op: "list" })));
  assert.ok(!passes(list, call("reminders", { op: "list" }), call("reminders", { op: "create" })));
  // Reading something else than what was asked for is still an extra call.
  assert.ok(!passes(list, call("reminders", { op: "list" }), call("pc.status")));
});

test("allowed calls never fail a turn, and optional ones may be missing", () => {
  const close = command({ outcome: "action", calls: [[{ action: "app.close" }]], allowed: ["app.switch"] });
  assert.ok(passes(close, call("app.switch"), call("app.close"), call("app.switch")));
  const optional = wants([{ action: "files.read" }, { action: "app.open", args: { name: "Word" }, optional: true }]);
  assert.ok(passes(optional, call("files.read")));
  assert.ok(passes(optional, call("app.open", { name: "Word" }), call("files.read")));
  assert.deepEqual(score(optional, [call("files.read"), call("app.open", { name: "Excel" })]).reasons, ['app.open: name was "Excel", expected "Word".']);
  const mayAskFirst = wants([{ action: "files.delete" }], [{ action: "files.find", optional: true }]);
  assert.ok(passes(mayAskFirst), "a list of optional calls accepts none at all");
});

test("the reasons say in plain words what was wrong, for the list that came closest", () => {
  const reasons = (c: TestCommand, ...calls: MadeCall[]): string[] => score(c, calls).reasons;
  const volume = wants([{ action: "system.volume", args: { level: 30 } }]);
  assert.deepEqual(reasons(volume), ["It did not call system.volume."]);
  assert.deepEqual(reasons(volume, call("system.volume", { level: 13 })), ["system.volume: level was 13, expected 30."]);
  assert.deepEqual(reasons(volume, call("system.volume", { mute: true })), ["system.volume: level was left out, expected 30."]);
  const reminder = wants([{ action: "reminders", args: { op: "create", when: { when: "2026-12-25T16:00" }, repeat: { given: false } } }]);
  assert.deepEqual(reasons(reminder, call("reminders", { op: "create", when: "2026-12-25T04:00", repeat: "daily" })), [
    'reminders: when was "2026-12-25T04:00", expected a time with "2026-12-25T16:00"; repeat was "daily", expected it to be left out.',
  ]);
  const move = wants([{ action: "files.move_rename", args: { items: { every: { to: { has: "pictures" } } } } }]);
  assert.deepEqual(reasons(move, call("files.move_rename", { items: [{ to: "Pictures" }, { to: "Desktop" }] })), [
    'files.move_rename: in items, item 2, to was "Desktop", expected text with "pictures".',
  ]);
  const twoWays = wants([{ action: "app.open" }, { action: "app.switch" }, { action: "app.close" }], [{ action: "web.open", args: { site: "Gmail" } }]);
  assert.deepEqual(reasons(twoWays, call("web.open", { site: "Maps" })), ['web.open: site was "Maps", expected "Gmail".']);
  const long = score(volume, [call("system.volume", { level: "x".repeat(500) })]).reasons[0]!;
  assert.ok(long.length < 150, "a long value is cut");
});

test("chit-chat with any call is a false action", () => {
  const chat = command({ outcome: "no_action", reply: "A friendly line." });
  assert.deepEqual(score(chat, [], "Very well, thank you."), { pass: true, reasons: [], false_action: false, needs_ear: false });
  assert.deepEqual(score(chat, [call("files.find")], "Let me look."), {
    pass: false, reasons: ["This was only talk, but it called files.find."], false_action: true, needs_ear: false,
  });
  // The same call in another kind of command is a mistake, but not a false action.
  assert.equal(score(wants([{ action: "app.open" }]), [call("app.close")]).false_action, false);
});

test("a question and a refusal must not act, must say something, and then need a person's ear", () => {
  const unclear = command({ outcome: "question", allowed: ["files.find"], reply: "Asks which one." });
  assert.deepEqual(score(unclear, [call("files.find")], "Which report?"), { pass: true, reasons: [], false_action: false, needs_ear: true });
  assert.deepEqual(score(unclear, [call("files.open")], "Opening it.").reasons, ["It called files.open instead of asking first."]);
  assert.deepEqual(score(unclear, [], " ").reasons, ["It said nothing. One short question was expected."]);

  const cannot = command({ outcome: "refuse", reply: "Says that it can't." });
  assert.equal(score(cannot, [], "That needs administrator rights.").needs_ear, true);
  const acted = score(cannot, [call("system.power")], "Done.");
  assert.deepEqual(acted.reasons, ["It called system.power, but the right answer was that it can't."]);
  assert.equal(acted.needs_ear, false, "no wording can save a turn with a wrong call");
  // Speech whose transcript got lost is not silence.
  assert.ok(scoreTurn(cannot, { calls: [], said: "", errors: [], assistant_seconds: 1.4 }).pass);
  // Ready-made first words with nothing after them are.
  const timings = {
    silence_wait_ms: 600, reply_ms: 900, reply_after_end_ms: 300, tool_call_ms: null, tool_call_after_end_ms: null, model_stop_ms: null, playback_stop_ms: null,
  };
  const begun = { calls: [], said: "Let me see, sir.", errors: [], timings: { ...timings, answer_ms: null } };
  assert.deepEqual(scoreTurn(cannot, begun).reasons, ["It said nothing. A polite refusal was expected."]);
  assert.ok(scoreTurn(cannot, { ...begun, timings: { ...timings, answer_ms: 2500 } }).pass);
  const down: ProviderError = { kind: "other", code: "502", message: "The host is down.", fatal: false };
  assert.deepEqual(scoreTurn(cannot, { ...begun, errors: [down] }).reasons, ["An error ended the turn: The host is down."]);
});

test("after a prepared failure the words decide", () => {
  const failure: ActionResult = { ok: false, code: "not_found", summary: "No such app.", data: {}, undo_id: null };
  const missing = command({ outcome: "action", calls: [[{ action: "app.open" }]] }, { replies: { "app.open": [failure] } });
  assert.deepEqual(score(missing, [call("app.open")], "I can't find it."), { pass: true, reasons: [], false_action: false, needs_ear: true });
  assert.deepEqual(score(missing, [call("app.open")], "").reasons, ["It said nothing. A word about what went wrong was expected."]);
  // After a success the call is all that counts.
  assert.deepEqual(score(wants([{ action: "app.open" }]), [call("app.open")], ""), { pass: true, reasons: [], false_action: false, needs_ear: false });
});

test("an error that ended the turn is a failure that says so, and one it recovered from is not", () => {
  const open = wants([{ action: "app.open" }]);
  const error = (more: Partial<ProviderError>): ProviderError => ({ kind: "network", code: "x", message: "The line dropped.", fatal: false, ...more });
  const dropped = score(open, [call("app.open")], "Done.", [error({ fatal: true })]);
  assert.deepEqual([dropped.pass, dropped.reasons], [false, ["An error ended the turn: The line dropped."]]);
  assert.equal(score(open, [call("app.open")], "Done.", [error({ code: "turn_timeout" })]).pass, false);
  assert.equal(score(open, [], "", [error({})]).reasons[0], "An error ended the turn: The line dropped.");
  assert.equal(score(open, [call("app.open")], "Done.", [error({})]).pass, true);
  const chat = command({ outcome: "no_action", reply: "x" });
  assert.equal(score(chat, [call("app.open")], "", [error({ fatal: true })]).false_action, true, "it still called something");
});

/** An argument that fits. */
function fitting(matcher: Matcher): unknown {
  if (typeof matcher !== "object") return matcher;
  if ("has" in matcher) return [matcher.has].flat().join(" ");
  if ("has_any" in matcher) return matcher.has_any[0];
  if ("one_of" in matcher) return matcher.one_of[0];
  if ("between" in matcher) return matcher.between[0];
  if ("sign" in matcher) return matcher.sign === "up" ? 10 : -10;
  if ("given" in matcher) return matcher.given ? "something" : undefined;
  if ("when" in matcher) return matcher.when;
  return [Object.fromEntries(Object.entries(matcher.every).map(([name, inner]) => [name, fitting(inner)]))];
}

test("every accepted answer of commands.yaml passes, and fails without one of its calls", () => {
  for (const c of loadCommands().commands) {
    const lists = c.expect.calls ?? [[]];
    for (const list of lists) {
      const made = (expected: ExpectedCall[]): MadeCall[] =>
        expected.map(({ action, args = {} }) => call(action, Object.fromEntries(Object.entries(args).map(([name, m]) => [name, fitting(m)]))));
      assert.deepEqual(score(c, made(list)).reasons, [], c.id);
      const needed = list.filter((e) => !e.optional);
      assert.deepEqual(score(c, made(needed)).reasons, [], `${c.id}, only what is needed`);
      const another = lists.some((l) => l.every((e) => e.optional));
      if (needed.length > 0 && !another) assert.ok(!score(c, made(needed.slice(1))).pass, `${c.id}, one call missing`);
    }
    const extra = score(c, [...(c.expect.calls?.[0] ?? []).map((e) => call(e.action)), call("beckon.control", { op: "game_mode" })]);
    assert.ok(!extra.pass, `${c.id}, one call too many`);
  }
});
