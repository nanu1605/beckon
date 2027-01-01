import assert from "node:assert/strict";
import { test } from "node:test";
import { onlyChooses, wantsAFile } from "../src/actions/asked.ts";
import { notToAdd, plainly, totalsOf, unknownFigures, workOut } from "../src/tasks/sums.ts";

test("sums are worked out as in school, and nothing else is", () => {
  const all: [string, string][] = [["11800 + 2360.50 + 1178.82", "15339.32"], ["(11,800 + 2,360.5) * 18%", "2548.89"], ["0.1 + 0.2", "0.3"], ["2 + 3 * 4", "14"], ["-(5 - 8) / 2", "1.5"], ["₹1,20,000 − ₹18,500", "101500"], ["100 - 10 - 5", "85"], ["64 / 4 / 2", "8"]];
  for (const [expression, value] of all) assert.equal(plainly(workOut(expression)), value, expression);
  for (const wrong of ["", "2 +", "(3", "4)", "1 / 0", "a + 1", "2 ** 3", "process.exit()", "1 2"]) assert.throws(() => workOut(wrong), Error, wrong);
});

test("the totals of a sheet are those that Excel will show", () => {
  const sheet = { name: "Invoices", columns: ["Seller", "Total"], rows: [["A", "11800.00"], ["B", "2,360.50"]], totals_row: ["Total"] };
  assert.deepEqual(totalsOf([sheet]), { Total: "14160.5" });
  assert.deepEqual(totalsOf([sheet, { ...sheet, name: "More" }]), { "Invoices: Total": "14160.5", "More: Total": "14160.5" });
  assert.deepEqual(totalsOf([{ ...sheet, rows: [["A", "unknown"]] }]), {}, "no total is better than a wrong one");
  assert.deepEqual(totalsOf([{ ...sheet, rows: [["A", ""], ["B", "5"]] }]), {}, "a formula stands there");
  assert.deepEqual(notToAdd([{ ...sheet, totals_row: ["Seller", "Total", "Sum"] }]), ["Seller", "Sum"]);
  assert.deepEqual(notToAdd([{ ...sheet, rows: [["A", ""]] }]), []);
});

test("a figure that stands nowhere is found, and dates and small numbers are none", () => {
  const known = ["Grand Total Rs. 65,135.32 for 6 invoices", "INV-0412"];
  assert.deepEqual(unknownFigures("6 invoices of January 2027, in all ₹65,135.32.", known), []);
  assert.deepEqual(unknownFigures("In all ₹67,135.32, on page 14.", known), [67_135.32]);
  assert.deepEqual(unknownFigures("यह ₹६५,१३५.३२ है", known), []);
});

test("whoever wants a file or an email made is understood in all their languages", () => {
  for (const words of ["Read these three PDFs and give me a one-page summary in Word.", "Make an Excel sheet of this month's invoices with totals.", "Draft an email to my manager from my notes about the launch.", "Compare the two quotations and make a table in Word.", "Write a reply to this letter", "Is mahine ke invoices ki Excel sheet bana do", "In notes se ek mail draft karo", "इन इनवॉइस की एक्सेल शीट बना दो", "Turn it into a PDF"]) assert.equal(wantsAFile(words), true, words);
  for (const words of ["Read the PDF from Sharma.", "Is PDF ka summary batao", "What does this letter say?", "Sum up the report for me", "Read this letter and make a note of the date", "Open the Excel sheet", "Is there a mail from Meera in it?", "What do I owe according to this document?"]) assert.equal(wantsAFile(words), false, words);
  for (const words of ["The one for the shop.", "Dukaan wala", "दुकान वाला", "The second one, please", "Contract Verma shop"]) assert.equal(onlyChooses(words), true, words);
  for (const words of ["Read me the one for the shop", "Dukaan wala padho", "दुकान वाला पढ़ो", "दुकान वाला पढ़ो", "What does the shop one say?", "Open the second one"]) assert.equal(onlyChooses(words), false, words);
});
