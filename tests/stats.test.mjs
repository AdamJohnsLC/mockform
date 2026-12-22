import test from "node:test"; import assert from "node:assert/strict"; import { createRequire } from "node:module";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
// The browser file, loaded as it is.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stats-")); fs.copyFileSync(new URL("../public/stats.js", import.meta.url), dir + "/stats.cjs");
const Stats = createRequire(import.meta.url)(dir + "/stats.cjs");
const run = (type, marks, from = 1) => marks.map((m, i) => [from + i, type, m]);
const test1 = { test: "Test 1", at: "2026-10-01T10:00:00Z", marks: { reading: [...run("headings", [0, 0, 1, 2]), ...run("tfng", [1, 1, 1, 1], 5)] } };
const test2 = { test: "Test 2", at: "2026-11-01T10:00:00Z", marks: { reading: [...run("headings", [1, 1, 1, 0]), ...run("tfng", [1, 1, 1, 1], 5)], listening: run("gap-fill", [1, 0]) } };

test("counts right, wrong and empty by type, hardest first", () => {
  const s = Stats.read([test2, test1]), h = s.types.find((e) => e.type === "headings");
  assert.equal(s.questions, 18); assert.equal(s.right, 13);
  assert.deepEqual([h.n, h.right, h.empty, h.rate], [8, 4, 1, 0.5]);
  assert.equal(s.focus[0].type, "headings");
  assert.ok(!s.focus.some((e) => e.type === "tfng"), "a strong type is not something to work on");
});
test("shows whether the last test went better, whichever order the tests come in", () => {
  for (const list of [[test1, test2], [test2, test1]]) assert.ok(Stats.read(list).types.find((e) => e.type === "headings").change > 0);
});
test("a test without a date counts as the oldest", () => { assert.deepEqual(Stats.newest([{ test: "none" }, test1, test2]).map((t) => t.test), ["Test 2", "Test 1", "none"]); });
test("two questions are too few to call a type weak", () => { assert.ok(!Stats.read([test2]).focus.some((e) => e.type === "gap-fill")); });
test("older tests with bands only, and no tests at all, give an empty picture", () => {
  for (const list of [[], [{ test: "Test 1", at: "2026-01-01", listening: "6,0", marks: null }]]) { const s = Stats.read(list); assert.equal(s.questions, 0); assert.deepEqual(s.focus, []); }
});
test("bands are read with a comma or a dot", () => { assert.equal(Stats.band("6,5"), 6.5); assert.equal(Stats.band("7.0"), 7); assert.equal(Stats.band("-"), null); assert.equal(Stats.band(""), null); });
