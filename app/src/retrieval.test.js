import test from "node:test";
import assert from "node:assert/strict";
import { createRetriever } from "./retrieval.js";
import { createQueryRewriter } from "./haiku.js";

// A database where each phrasing finds its own rows (the fake vector says which phrasing it is),
// and a reranker that knows which memory really answers.
const row = (id, score = 0.5) => ({ id, project: "p", type: "fato", title: `Memória ${id}`, summary: "", content: id, score, updated_at: new Date().toISOString() });
function fakeWorld({ byQuery, relevance }) {
  const phrasings = Object.keys(byQuery);
  const calls = { sql: 0, rerank: [] };
  return {
    calls,
    embed: async (q) => [phrasings.indexOf(q) + 1],
    pool: { query: async (_text, values) => { calls.sql++; return { rows: (byQuery[phrasings[Number(values[0].slice(1, -1)) - 1]] || []).map((id) => row(id)) }; } },
    reranker: {
      ready: true,
      score: async (_q, docs) => { calls.rerank.push(docs.length); return docs.map((d) => relevance[d.split("\n")[0].split("Memória ")[1]] ?? 0.1); },
    },
  };
}

test("a confident search never calls the rewriter", async () => {
  const world = fakeWorld({ byQuery: { "como faço deploy": ["a", "b"] }, relevance: { a: 0.9 } });
  let asked = 0;
  const search = createRetriever({ ...world, rewriter: async () => { asked++; return []; }, rewriteBelow: 0.6, log: () => {} });
  const { results, timings } = await search({ query: "como faço deploy" });
  assert.equal(asked, 0);
  assert.equal(results[0].id, "a");
  assert.equal(timings.rewrites, undefined);
});

test("a weak search reads the candidates of other phrasings and keeps the better reading", async () => {
  const world = fakeWorld({
    byQuery: { "revisão de qualidade": ["a", "b"], "QA do projeto": ["c", "a"], "testes de aceitação": ["d"] },
    relevance: { a: 0.2, b: 0.1, c: 0.9, d: 0.4 },
  });
  const search = createRetriever({ ...world, rewriter: async () => ["QA do projeto", "testes de aceitação"], rewriteBelow: 0.6, log: () => {} });
  const { results, timings } = await search({ query: "revisão de qualidade", limit: 5 });
  assert.deepEqual(results.map((r) => r.id), ["c", "d", "a", "b"]);
  assert.equal(timings.rewriteUsed, true);
  assert.deepEqual(world.calls.rerank, [2, 4]); // the second reading has the first candidates plus the new ones
});

test("rewrite: false, a failing rewriter or a worse second reading keep the first answer", async () => {
  const byQuery = { "pergunta vaga": ["a", "b"], "outra forma": ["c"] };
  const relevance = { a: 0.3, b: 0.2, c: 0.1 };
  let world = fakeWorld({ byQuery, relevance });
  let search = createRetriever({ ...world, rewriter: async () => ["outra forma"], rewriteBelow: 0.6, log: () => {} });
  assert.deepEqual((await search({ query: "pergunta vaga", rewrite: false })).results.map((r) => r.id), ["a", "b"]);
  const worse = await search({ query: "pergunta vaga" });
  assert.deepEqual(worse.results.map((r) => r.id), ["a", "b"]);
  assert.equal(worse.results[0].rerank_score, 0.3);
  assert.equal(worse.timings.rewriteUsed, undefined);
  world = fakeWorld({ byQuery, relevance });
  search = createRetriever({ ...world, rewriter: async () => { throw new Error("API fora"); }, rewriteBelow: 0.6, log: () => {} });
  assert.deepEqual((await search({ query: "pergunta vaga" })).results.map((r) => r.id), ["a", "b"]);
});

test("the rewriter drops repeats of the question, keeps three phrasings and caches the answer", async () => {
  const calls = [];
  const haiku = { json: async (system, user) => { calls.push(user); return { queries: ["Revisão de  qualidade", "QA", "revisao de qualidade", "quality assurance", "testes", "mais uma"] }; } };
  const rewrite = createQueryRewriter({ haiku });
  assert.deepEqual(await rewrite("revisão de qualidade", { project: "acme" }), ["QA", "quality assurance", "testes"]);
  await rewrite("Revisão de qualidade ", { project: "acme" });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /Projeto filtrado na busca: acme/);
});

test("benchmarks can change candidates, votes and the rewrite threshold for one search", async () => {
  const world = fakeWorld({ byQuery: { "pergunta": ["a", "b", "c", "d", "e"], "outra": ["f"] }, relevance: { a: 0.7, f: 0.9 } });
  const seen = [];
  const reranker = { ready: true, score: async (q, docs, options) => { seen.push(options?.votes); return world.reranker.score(q, docs); } };
  const search = createRetriever({ ...world, reranker, candidates: 3, rewriter: async () => ["outra"], rewriteBelow: 0.6, log: () => {} });
  const plain = await search({ query: "pergunta", limit: 5 });
  assert.equal(plain.timings.reranked, 3);
  assert.equal(plain.results[0].id, "a");
  const tuned = await search({ query: "pergunta", limit: 5, candidates: 5, votes: 3, rewriteBelow: 0.8 });
  assert.equal(tuned.results[0].id, "f");
  assert.deepEqual(seen, [undefined, 3, 3]);
});

test("a per-search budget falls back to RRF order without slowing other searches", async () => {
  const world = fakeWorld({ byQuery: { "deploy": ["a", "b", "c", "d"] }, relevance: { d: 0.9 } });
  const slow = { ready: true, score: (_q, docs) => new Promise((ok) => setTimeout(() => ok(docs.map(() => 0.5)), 80)) };
  const search = createRetriever({ ...world, reranker: slow, rerankBudgetMs: 5000, log: () => {} });
  const fast = await search({ query: "deploy", budgetMs: 10 });
  assert.equal(fast.ranking, "rrf");
  // The fast search's timeout did not shrink how many candidates a normal search rereads.
  const normal = await search({ query: "deploy" });
  assert.equal(normal.ranking, "rrf+rerank");
  assert.equal(normal.timings.reranked, 4);
});

test("with lead on, the first result says how far ahead of the second it is, in logits", async () => {
  const world = fakeWorld({ byQuery: { "pergunta": ["a", "b", "c"] }, relevance: { a: 0.5, b: 0.01, c: 0.001 } });
  const on = await createRetriever({ ...world, lead: true, log: () => {} })({ query: "pergunta" });
  assert.equal(on.results[0].lead, 4.6); // logit(0.5) - logit(0.01)
  assert.equal(on.results[1].lead, undefined);
  const off = await createRetriever({ ...world, log: () => {} })({ query: "pergunta" });
  assert.equal(off.results[0].lead, undefined);
});
