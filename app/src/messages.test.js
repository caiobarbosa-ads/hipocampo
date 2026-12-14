import test from "node:test";
import assert from "node:assert/strict";
import { MESSAGES, msg, languageFromRequest, currentLanguage } from "./messages.js";
import { MCP_TEXT } from "./mcp-text.js";
import { lintMemory } from "./quality.js";
import { readable } from "./curator.js";

const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();

test("every message exists in pt, es and en with the same placeholders", () => {
  for (const lang of ["es", "en"]) {
    assert.deepEqual(Object.keys(MESSAGES[lang]).sort(), Object.keys(MESSAGES.pt).sort(), lang);
    for (const [code, text] of Object.entries(MESSAGES.pt)) assert.equal(marks(MESSAGES[lang][code]), marks(text), `${lang} ${code}`);
  }
});

test("the MCP texts have the same tools and fields in every language, each in its own language", () => {
  for (const lang of ["es", "en"]) {
    assert.deepEqual(Object.keys(MCP_TEXT[lang].tools), Object.keys(MCP_TEXT.pt.tools));
    assert.deepEqual(Object.keys(MCP_TEXT[lang].fields), Object.keys(MCP_TEXT.pt.fields));
    assert.equal(MCP_TEXT[lang].instructions.length, MCP_TEXT.pt.instructions.length);
  }
  assert.match(MCP_TEXT.pt.tools.knowledge_write, /Escreva em português/u);
  assert.match(MCP_TEXT.es.tools.knowledge_write, /Escribe en español/u);
  assert.match(MCP_TEXT.en.tools.knowledge_write, /Write in plain English/u);
});

test("msg fills values, falls back to Portuguese and never leaves a known value unfilled", () => {
  assert.equal(msg("issue.duplicate", { similarity: 0.93 }, "en"), "Nearly identical (similarity 0.93).");
  assert.equal(msg("issue.duplicate", { similarity: 0.93 }, "xx"), "Quase iguais (similaridade 0.93).");
  assert.equal(msg("no.such.code", {}, "en"), "no.such.code");
});

test("each request gets the language the dashboard asks for; without the header, MEMORY_LANGUAGE", async () => {
  const run = (header) => new Promise((resolve) => languageFromRequest({ get: () => header }, {}, () => setTimeout(() => resolve(currentLanguage()), 1)));
  assert.equal(await run("es"), "es");
  assert.equal(await run("en-US"), "en");
  assert.equal(await run(undefined), currentLanguage());
  const lint = await new Promise((resolve) => languageFromRequest({ get: () => "en" }, {}, () => resolve(lintMemory({ title: "x", content: "y", type: "fato", language: "pt" }))));
  assert.equal(lint.find((p) => p.code === "no_date").message, MESSAGES.en["lint.no_date"]);
});

test("a stored curator run is read back in the reader's language", () => {
  const run = {
    actions: [{ code: "curator.split", params: { n: 3 }, title: "a" }, { action: "texto antigo", title: "b" }],
    refused: [{ title: "c", problems: [{ code: "check.lost", params: { items: "7.4" } }] }],
    notes: [{ code: "curator.no_llm", params: {} }],
  };
  const out = new Promise((resolve) => languageFromRequest({ get: () => "es" }, {}, () => resolve(readable(run))));
  return out.then((r) => {
    assert.equal(r.actions[0].action, "dividió en 3");
    assert.equal(r.actions[1].action, "texto antigo");
    assert.deepEqual(r.refused[0].problems, ["información perdida: 7.4"]);
    assert.deepEqual(r.notes, [MESSAGES.es["curator.no_llm"]]);
  });
});
