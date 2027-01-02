// What the windows say about times, plans and routines, without a page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inWords, KIND_NAMES, KINDS, type Kind, needsYou, NEEDS_YOU, newStep, readStep, TOLD, writeStep, wrongWith } from "../src/pages/steps.ts";
import { addressOf, clockIn, clockOf, dayOf, greetingAt, leftOf, lengthOf, localOf, metersOf, momentOf, planOf, readSchedule, scheduleInWords, sizeOf, writeSchedule } from "../src/words.ts";

const at = (hour: number, minute = 0, day = 2): Date => new Date(2027, 0, day, hour, minute);

test("the greeting goes by the real time of day, and by the form of address", () => {
  assert.deepEqual([3, 4, 11, 12, 16, 17, 23].map((hour) => greetingAt(at(hour), "sir")), ["evening", "morning", "morning", "afternoon", "afternoon", "evening", "evening"].map((part) => `Good ${part}, sir.`));
  assert.equal(greetingAt(at(9), ""), "Good morning.");
});

test("a name as a form of address is never longer than the server takes, and no letter is torn", () => {
  assert.equal(addressOf("  Asha "), "Asha");
  const long = "अनिरुद्धप्रसादनारायणक्षत्रियविश्वनाथ".repeat(3);
  const short = addressOf(long);
  const letters = (text: string): string[] => [...new Intl.Segmenter().segment(text)].map(({ segment }) => segment);
  assert.ok(short.length <= 40 && short.length > 30 && long.startsWith(short));
  assert.deepEqual(letters(short), letters(long).slice(0, letters(short).length));
});

test("the title bar names the plan, and how long the trial still lasts", () => {
  const limits = { voice_minutes_a_day: 1, typed_messages_a_day: 1, live_answers_a_day: 1, complex_tasks_a_day: 1, hard_tasks_a_month: 0 };
  const trial = (ends: Date) => planOf({ id: "trial", name: "Trial", ends_at: ends.toISOString(), limits }, at(10));
  assert.deepEqual([trial(at(9, 0, 7)), trial(at(9, 0, 3)), trial(at(9))], ["Trial, 5 days left", "Trial, 1 day left", "Trial"]);
  assert.equal(planOf({ id: "standard", name: "Standard", limits }, at(10)), "Standard plan");
  assert.deepEqual([planOf({ id: "none", name: "None", limits }, at(10)), planOf(null, at(10))], ["No plan", ""]);
});

test("the meters say in words that something needs attention, and only then", () => {
  const says = (battery: number, charging: boolean, memory: number, disk: number) => metersOf({ battery: { percent: battery, charging }, memory, disk: { name: "C:", percent: disk } }).map((one) => `${one.name} ${one.says}${one.warns ? " !" : ""}`);
  assert.deepEqual(says(21, false, 91, 89), ["Battery 21%", "Memory 91%", "C: drive 89%"]);
  assert.deepEqual(says(20, false, 92, 90), ["Battery 20%, low !", "Memory 92%, high !", "C: drive 90%, nearly full !"]);
  assert.deepEqual(says(18, true, 50, 91), ["Battery 18%, charging", "Memory 50%", "C: drive 91%, nearly full !"]);
  assert.deepEqual(metersOf({ battery: null, memory: null, disk: null }), []);
});

test("times, days and sizes are said as people say them", () => {
  assert.deepEqual([clockOf(at(0, 5)), clockOf(at(12)), clockOf(at(16)), clockIn("09:30")], ["12:05 AM", "12:00 PM", "4:00 PM", "9:30 AM"]);
  assert.deepEqual([1, 2, 3].map((day) => dayOf(at(9, 0, day), at(23, 59))), ["Yesterday", "Today", "Tomorrow"]);
  assert.match(dayOf(at(9, 0, 8), at(9)), /^Friday, 8 January$/);
  assert.match(dayOf(new Date(2026, 11, 24), at(9)), /2026$/);
  assert.equal(momentOf(at(9, 0, 3), at(20)), "tomorrow at 9:00 AM");
  assert.equal(localOf(at(4, 5)), "2027-01-02T04:05");
  assert.deepEqual([leftOf(545_000), leftOf(3_729_000), leftOf(-5)], ["9:05", "1:02:09", "0:00"]);
  assert.deepEqual([lengthOf(600), lengthOf(5_400), lengthOf(61)], ["10 minutes", "1 hour 30 minutes", "1 minute 1 second"]);
  assert.deepEqual([sizeOf(10), sizeOf(48_000), sizeOf(1_480_000)], ["1 KB", "47 KB", "1.4 MB"]);
});

test("the time of a routine is read, written and said", () => {
  for (const [text, words] of [
    ["daily 09:00", "Every day at 9:00 AM"], ["weekdays 09:00", "Every weekday at 9:00 AM"], ["mon,thu 18:30", "Every Monday and Thursday at 6:30 PM"], ["sun,sat 08:05", "Every Saturday and Sunday at 8:05 AM"],
    ["2027-01-03T16:00", "Once, tomorrow at 4:00 PM"], ["mon,tue,wed 07:00", "Every Monday, Tuesday and Wednesday at 7:00 AM"],
  ] as const) {
    assert.equal(scheduleInWords(text, at(10)), words);
    assert.equal(writeSchedule(readSchedule(text)!), text);
  }
  // The server also takes these, and a voice may have written them.
  assert.equal(writeSchedule(readSchedule("weekends 9:15")!), "sun,sat 09:15");
  assert.deepEqual([readSchedule(undefined), readSchedule("now and then")], [{ how: "never" }, undefined]);
});

// -- The steps of a routine ---------------------------------------------------------------------------

interface Schema { type?: string; enum?: string[]; minimum?: number; maximum?: number }
const ACTIONS = (JSON.parse(readFileSync(new URL("../../shared/actions/catalogue.json", import.meta.url), "utf8")) as { actions: { id: string; tier: string; parameters: { properties: Record<string, Schema>; required?: string[] } }[] }).actions;
/** Something to type into each field. */
const FILLED = { name: "Excel", site: "gmail.com", query: "lo-fi", question: "What time is it?", path: "Downloads", level: "40" };

test("every step that one can pick is one that the action list knows, with its parameters", () => {
  for (const name of KIND_NAMES) {
    const { action, fields }: Kind = KINDS[name];
    const known = ACTIONS.find(({ id }) => id === action);
    assert.ok(known, name);
    const step = newStep(name);
    // All values that one can choose, one after the other.
    const choices = fields.flatMap((field) => (field.kind === "choice" ? field.choices.map(({ value }) => ({ [field.key]: value })) : []));
    for (const chosen of choices.length ? choices : [{}]) {
      const values = { ...step.values, ...Object.fromEntries(Object.entries(FILLED).filter(([key]) => key in step.values)), ...chosen };
      assert.equal(wrongWith({ ...step, values }), undefined, name);
      const written = writeStep({ ...step, values });
      for (const [key, value] of Object.entries(written.parameters)) {
        const wanted: Schema | undefined = known.parameters.properties[key];
        assert.ok(wanted, `${name}: ${key}`);
        assert.equal(typeof value, ({ string: "string", integer: "number", boolean: "boolean" } as Record<string, string>)[wanted.type!], `${name}: ${key}`);
        if (wanted.enum) assert.ok(wanted.enum.includes(value as string), `${name}: ${String(value)}`);
      }
      for (const key of known.parameters.required ?? []) assert.ok(key in written.parameters, `${name} needs ${key}`);
      // Read again, it is the same step, and goes back as it was.
      const again = readStep(written);
      assert.equal(again.kind, name);
      assert.deepEqual(writeStep(again), written);
      assert.ok(inWords(written).length > 3);
    }
  }
});

test("a step that is empty or holds nonsense is not saved", () => {
  assert.match(wrongWith(newStep("open_app"))!, /^Open an app: /);
  assert.match(wrongWith({ ...newStep("volume"), values: { level: "101" } })!, /0 to 100/);
  assert.match(wrongWith({ ...newStep("volume"), values: { level: "" } })!, /0 to 100/);
});

test("a website is an address or the name of a site", () => {
  const site = (words: string) => writeStep({ ...newStep("website"), values: { site: words } }).parameters;
  assert.deepEqual([site("gmail.com"), site("https://example.com/a?b"), site("the railway booking site")], [{ url: "https://gmail.com" }, { url: "https://example.com/a?b" }, { site: "the railway booking site" }]);
});

test("what was made by voice is told in words, and goes back exactly as it was", () => {
  const made = [
    [{ action: "app.open", parameters: { name: "VS Code", target: "Beckon", new_window: true } }, "Open Beckon in VS Code in a new window"],
    [{ action: "create.note", parameters: { title: "Diary", text: "A day." } }, "Write the note “Diary”"],
    [{ action: "system.volume", parameters: { change: -10 } }, "Volume down by 10%"],
    [{ action: "web.search_play", parameters: { query: "cafés", where: "maps", play: false } }, "Search “cafés” on the map"],
    [{ action: "something.new", parameters: {} }, "Something that was set up by voice"],
  ] as const;
  for (const [step, words] of made) {
    const draft = readStep(step);
    assert.deepEqual([draft.kind, inWords(step)], [undefined, words]);
    assert.equal(writeStep(draft), step);
  }
  // One that the editor knows keeps what it does not show, as long as nobody changes it.
  const closes = { action: "app.close", parameters: { name: "Chrome", all_windows: true } };
  assert.equal(writeStep(readStep(closes)), closes);
  for (const { id } of ACTIONS) assert.ok(TOLD.includes(id), `there are no words for ${id}`);
});

test("what can't run at a set time is the same here and on the server", () => {
  const server = readFileSync(new URL("../../server/src/actions/routines.ts", import.meta.url), "utf8");
  const refused = [.../NOT_BY_ITSELF = new Set\(\[([^\]]+)\]\)/.exec(server)![1]!.matchAll(/"([^"]+)"/g)].map(([, id]) => id!);
  assert.deepEqual([...NEEDS_YOU].sort(), [...refused, ...ACTIONS.filter(({ tier }) => tier !== "everyday").map(({ id }) => id)].sort());
  assert.ok(needsYou(newStep("power")) && needsYou(newStep("screenshot")) && !needsYou(newStep("lock")));
  assert.ok(needsYou(readStep({ action: "type_text", parameters: { text: "Hello" } })));
});
