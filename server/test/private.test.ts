import assert from "node:assert/strict";
import { test } from "node:test";

import { agrees, privateIn } from "../src/tasks/private.ts";

const FILES = `asha@mail.example
2 March 1979
Patient: Asha Rao, UHID 4471920, phone +91 98765 43210
Rent 35000 2500 37500
State Bank of India, MG Road, Indore. Income Tax, Provident Fund, Samsung Galaxy S26, New Delhi, US Dollar. HbA1c 7.2 percent
मरीज़: आशा राव`;

test("nothing private out of a file goes to the web, in whatever form it is asked for", () => {
  for (const question of [
    "Who is asha@mail.example, born 2 March 1979", "UHID 4471920 2026", "is 35000 a fair rent", "Asha Kumari Rao", "RAO, ASHA", "asha rao hiv", "आशा राव कौन है",
    "born 02/03/1979", "March 2, 1979 horoscope", "1979-03-02", "phone 9876543210", "call 98765 43210",
  ]) assert.notDeepEqual(privateIn(question, FILES, "Explain it"), [], question);
});

test("questions that tell nobody anything are asked, although their words stand in the file", () => {
  for (const question of [
    "income tax slabs in India for 2026-27", "Provident Fund interest rate", "price of the Samsung Galaxy S26", "weather in New Delhi", "US Dollar to rupee", "What does an HbA1c of 7.2 percent mean?",
    "State Bank of India home loan rate", "best doctors in Indore 2026",
  ]) assert.deepEqual(privateIn(question, FILES, "Explain it"), [], question);
});

test("what the user has said themselves may go out, and only their own yes is one", () => {
  assert.deepEqual(privateIn("Who is Asha Rao?", FILES, "look up asha rao"), []);
  for (const words of ["Yes", "Yes, you can look her up", "हाँ, देख लीजिए", "haan ji", "Okay, go ahead."]) assert.ok(agrees(words), words);
  for (const words of ["No, never do that", "yes but not her name", "Only the first", "Yes, without the name", "हाँ, लेकिन नाम मत भेजो", "Yesterday"]) assert.ok(!agrees(words), words);
});
