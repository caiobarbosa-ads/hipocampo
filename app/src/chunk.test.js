import test from "node:test";
import assert from "node:assert/strict";
import { chunkText, foldText, CHUNK_MAX } from "./chunk.js";

test("short memories stay a single passage", () => {
  assert.deepEqual(chunkText("Uma decisão curta."), ["Uma decisão curta."]);
  assert.deepEqual(chunkText("   "), []);
});

test("long memories split on sentence boundaries, within the size limit, keeping every word", () => {
  const sentences = Array.from({ length: 60 }, (_, i) => `Frase número ${i} explica um detalhe técnico importante do projeto.`);
  const text = `${sentences.slice(0, 30).join(" ")}\n\n${sentences.slice(30).join(" ")}`;
  const chunks = chunkText(text);
  assert.ok(chunks.length >= 3, `expected several passages, got ${chunks.length}`);
  for (const chunk of chunks) assert.ok(chunk.length <= CHUNK_MAX, `passage too long: ${chunk.length}`);
  for (const sentence of sentences) assert.ok(chunks.some((c) => c.includes(sentence)), `lost: ${sentence}`);
  // Each passage starts at a sentence boundary.
  for (const chunk of chunks) assert.match(chunk, /^Frase número \d+/);
});

test("run-on text without punctuation is cut at word boundaries", () => {
  const words = Array.from({ length: 900 }, (_, i) => `palavra${i}`).join(" ");
  const chunks = chunkText(words);
  assert.ok(chunks.length > 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= CHUNK_MAX);
    assert.doesNotMatch(chunk, /^\S*\d\S* $|palavra\d+palavra/);
  }
  const rebuilt = new Set(chunks.join(" ").split(/\s+/));
  assert.equal(rebuilt.size, 900);
});

test("folding removes accents and cedilla like the SQL knowledge_fold()", () => {
  assert.equal(foldText("Configuração DECISÃO Ênfase"), "configuracao decisao enfase");
});
