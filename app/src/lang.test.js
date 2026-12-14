import test from "node:test";
import assert from "node:assert/strict";
import { memoryLanguage } from "./lang.js";
import { gluedWords, lintMemory } from "./quality.js";
import { createContextualizer, createHaikuReranker } from "./haiku.js";
import { createKeyExpander } from "./keys.js";

const codes = (input) => lintMemory(input).map((p) => p.code);

test("MEMORY_LANGUAGE accepts pt, es and en in several spellings and falls back to pt", () => {
  assert.deepEqual(["pt-BR", "ES", "english", "en-US", "", undefined, "fr"].map(memoryLanguage), ["pt", "es", "en", "en", "pt", "pt", "pt"]);
});

test("glued words are judged by the memory language", () => {
  assert.deepEqual(gluedWords("sinCommit conFiguración delItem soloMode", [], "es"), ["sinCommit", "conFiguración"]);
  // English camelCase is code: only accents and very long words count.
  assert.deepEqual(gluedWords("noEmit forEach doSomething inThisSession", [], "en"), []);
  assert.deepEqual(gluedWords("semCommit noEmit", [], "pt"), ["semCommit"]);
});

test("phrases that age are caught in Spanish and English", () => {
  assert.ok(codes({ content: "Todavía no se ha publicado. 20/10/2026", language: "es" }).includes("ephemeral"));
  assert.ok(codes({ content: "Deployed today, waiting for the merge. 2026-10-20", language: "en" }).includes("ephemeral"));
  assert.ok(!codes({ content: "The today view lists the meetings of the day. 2026-10-20", language: "en" }).includes("ephemeral"));
  assert.ok(!codes({ content: "Fiz o deploy hoje. 20/10/2026", language: "en" }).includes("ephemeral"));
});

test("model prompts ask for the memory language; pt prompts are unchanged", async () => {
  const systems = [];
  const haiku = { model: "m", json: async (system) => { systems.push(system); return { scores: [], contexts: [], keywords: [], questions: [] }; } };
  const entry = { project: "p", type: "fato", title: "t", content: "c" };
  for (const language of ["pt", "en"]) {
    await createHaikuReranker({ haiku, language }).score("q", ["a"]);
    await createContextualizer({ haiku, language })(entry, ["a"]);
    await createKeyExpander({ haiku, language })(entry);
  }
  assert.match(systems[0], /estado de projetos, em português\)/u);
  assert.match(systems[1], /frases curtas, em português, que/u);
  assert.match(systems[2], /sinônimos em português e em inglês,/u);
  assert.match(systems[3], /em inglês\)/u);
  assert.match(systems[4], /frases curtas, em inglês, que/u);
  assert.match(systems[5], /sinônimos em inglês,/u);
});
