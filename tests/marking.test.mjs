// How typed answers are marked: numbers, money, dates, times, and two blanks with one shared key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { markModule } = await import("data:text/javascript;base64," + (await readFile(path.join(HERE, "../marking.js"))).toString("base64"));
const mark = (module, key, typed, hints) => markModule(module, { 1: key }, { 1: typed }, hints).rows[0].ok;
const both = (key, typed, want) => { for (const m of ["listening", "reading"]) assert.equal(mark(m, key, typed), want, `${m}: "${typed}" for "${key}"`); };

test("a decimal point counts", () => {
  both("2.5", "25", false); both("2.5", "2.5", true); both("2.5", "2,5", true);
  both("5.60", "560", false); both("£77.50", "77.50", true); both("0.8", "08", false); both("0.8", ".8", true);
  both("45", "45.00", true); both("16.6 weeks", "166 weeks", false);
});
test("figures and words are the same answer", () => {
  both("three pairs", "3 pairs", true); both("1 month", "one month", true); both("25%", "twenty-five per cent", true);
  both("50 percent", "50 %", true); both("250", "two hundred and fifty", true); both("18th century", "eighteenth century", true);
  both("1,000", "1000", true); both("1000", "one thousand", true); both("3", "four", false); both("30", "three", false);
});
test("money signs, curly apostrophes, wide slashes, accents and spaces do not matter", () => {
  both("1500", "£1,500", true); both("1500", "€1500", true); both("driver's licence", "driver’s licence", true);
  both("S／L", "S/L", true); both("café", "cafe", true); both("BD5 1STR", "bd51str", true); both("07955 240063", "07955-240063", true);
});
test("spelling and other numbers are still wrong", () => {
  both("first aid", "firstaid", true); both("photograph", "photographs", false); both("BD5 1STR", "BD51STP", false);
  both("20 minutes", "30 minutes", false); both("river", "", false);
});
test("times still follow the question", () => {
  const am = { multi: [], time: { 1: { p: "a" } } }, cue = { multi: [], time: { 1: {} } };
  assert.equal(mark("listening", "8:00", "8", am), true);
  assert.equal(mark("listening", "8:00", "8 pm", am), false);
  assert.equal(mark("listening", "9:30", "half past nine", cue), true);
  assert.equal(mark("listening", "7:15 pm", "7:15 am", cue), false);
});
test("two blanks with the same list of answers: the same word counts once", () => {
  for (const m of ["listening", "reading"]) {
    const key = { 1: "wind/rain", 2: "wind/rain", 3: "rain" };
    assert.deepEqual(markModule(m, key, { 1: "wind", 2: "rain", 3: "rain" }).rows.slice(0, 3).map((r) => r.ok), [true, true, true]);
    assert.deepEqual(markModule(m, key, { 1: "wind", 2: "Wind", 3: "" }).rows.slice(0, 3).map((r) => r.ok), [true, false, false]);
  }
  // two "choose TWO" questions in a row can both have B and D
  const four = { 23: "B/D", 24: "B/D", 25: "B/D", 26: "B/D" };
  assert.equal(markModule("reading", four, { 23: "B", 24: "D", 25: "B", 26: "D" }).score, 4);
});
