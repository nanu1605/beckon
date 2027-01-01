import { unknownNumbers } from "../actions/numbers.ts";

/** A text model adds up like a person in a hurry. So every sum is worked out here, and a figure that nobody knows is not passed on (7.6). */

/** Numbers, + - * / and brackets. Anything else is an error, in words that the planner can use. */
export const workOut = (expression: string): number => {
  const signs = expression.replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-").replaceAll("₹", "").replace(/(?<=\d),(?=\d)/g, "").match(/\d+(?:\.\d+)?|\.\d+|\S/g) ?? [];
  let at = 0;
  const next = (): string | undefined => signs[at];
  const one = (): number => {
    const sign = signs[at++];
    if (sign === "-") return -one();
    if (sign === "+") return one();
    if (sign === "(") {
      const value = sum();
      if (signs[at++] !== ")") throw new Error("a bracket is not closed");
      return value;
    }
    const value = Number(sign);
    if (sign === undefined || !Number.isFinite(value)) throw new Error(sign === undefined ? "it ends too early" : `"${sign}" can't be worked out. Only numbers, + - * / and brackets`);
    if (next() !== "%") return value;
    at += 1;
    return value / 100;
  };
  const product = (): number => {
    let value = one();
    while (next() === "*" || next() === "/") value = signs[at++] === "*" ? value * one() : value / one();
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (next() === "+" || next() === "-") value = signs[at++] === "+" ? value + product() : value - product();
    return value;
  };
  const value = sum();
  if (at < signs.length) throw new Error(`"${signs[at]}" stands where it does not belong`);
  if (!Number.isFinite(value)) throw new Error("it divides by nothing");
  return value;
};

/** Without the crumbs that a computer leaves: 0.1 + 0.2 is 0.3. */
export const plainly = (value: number): string => String(Math.round(value * 1e6) / 1e6);

interface Sheet { name?: string; columns: string[]; rows: string[][]; totals_row?: string[]; formulas?: { cell: string }[] }
/** The number of its column, from 0: "C2" is 2. */
const columnOf = (cell: string): number => [...(/^\$?([A-Z]{1,3})/i.exec(cell.trim())?.[1] ?? "")].reduce((sum, letter) => sum * 26 + letter.toUpperCase().charCodeAt(0) - 64, 0) - 1;
/** What Excel will show in the last row of a sheet, so that it can be said and written in an email. */
export const totalsOf = (sheets: Sheet[]): Record<string, string> => {
  const totals: [string, string][] = sheets.flatMap(({ name, columns, rows, totals_row: wanted = [], formulas = [] }) => wanted.flatMap((heading): [string, string][] => {
    const at = columns.indexOf(heading);
    // What a formula gives, only Excel knows, whatever stands in the cell besides.
    if (formulas.some(({ cell }) => columnOf(cell) === at)) return [];
    const cells = rows.map((row) => String(row[at] ?? "").replace(/[₹,\s]/g, ""));
    const values = cells.map(Number);
    return at >= 0 && cells.every(Boolean) && values.every(Number.isFinite) ? [[sheets.length > 1 && name ? `${name}: ${heading}` : heading, plainly(values.reduce((all, value) => all + value, 0))]] : [];
  }));
  return Object.fromEntries(totals);
};

/** Columns that are to be added up, and hold words. Some planners name the first column, where "Total" is to stand. */
export const notToAdd = (sheets: Sheet[]): string[] => sheets.flatMap(({ columns, rows, totals_row: wanted = [] }) => wanted.filter((heading) => {
  const at = columns.indexOf(heading);
  return at < 0 || rows.some((row) => { const cell = String(row[at] ?? "").replace(/[₹,\s]/g, ""); return cell !== "" && !Number.isFinite(Number(cell)); });
}));

/** Small whole numbers are counted or are a part of a date, and a year is no figure. */
const isFigure = (number: number): boolean => (number >= 100 || !Number.isInteger(number)) && !(Number.isInteger(number) && number >= 1900 && number <= 2100);
/** The figures of a text that stand in nothing that is known. */
export const unknownFigures = (text: string, known: string[]): number[] => [...new Set(unknownNumbers(text, known).filter(isFigure))];
