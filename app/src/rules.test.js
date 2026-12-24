import test from "node:test";
import assert from "node:assert/strict";
import { buildSheet, LIMIT } from "./rules.js";

const make = (n, tags, size = 1200, from = 0) => Array.from({ length: n }, (_, i) => ({
  id: `${String(from + i).padStart(8, "0")}-x`, title: `Rule ${from + i} ${"t".repeat(60)}`, content: "c".repeat(size), tags,
}));

test("the sheet never passes the limit, whatever the number of rules, and loses none silently", () => {
  for (const [whole, title] of [[3, 0], [3, 23], [8, 0], [9, 91], [0, 300], [100, 0]]) {
    const sheet = buildSheet([...make(whole, ["sempre"]), ...make(title, ["sempre-titulo"], 1200, whole), ...make(5, [], 1200, 900)]);
    assert.ok(sheet.text.length <= LIMIT, `${whole}+${title}: ${sheet.text.length}`);
    assert.equal(sheet.size, sheet.text.length);
    const sent = (kind) => sheet.rules.filter((r) => r.sent === kind);
    assert.equal(sent("whole").length + sent("title").length + sheet.missing, whole + title);
    for (const r of [...sent("whole"), ...sent("title")]) assert.ok(sheet.text.includes(r.id.slice(0, 8)));
    assert.equal(sheet.text.includes("knowledge_search"), sheet.missing > 0);
    assert.doesNotMatch(sheet.text, /000009/); // "none" stays out
  }
});

test("a whole rule too big for what is left goes as a title and smaller ones still go whole", () => {
  const { rules, want } = buildSheet([...make(1, ["sempre"], 6000), ...make(1, ["sempre"], 6000, 1), ...make(1, ["sempre"], 500, 2)]);
  assert.deepEqual(rules.map((r) => r.sent), ["whole", "title", "whole"]);
  assert.ok(want > LIMIT);
  assert.equal(buildSheet(make(4, [])).text, "");
});
