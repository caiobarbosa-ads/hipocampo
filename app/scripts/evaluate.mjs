#!/usr/bin/env node
// Retrieval benchmark for the knowledge base.
//
// Offline (compares configurations with the real models, on an in-memory PostgreSQL):
//   node scripts/evaluate.mjs --memories memories.json --cases cases.json [--supersedes supersedes.json]
//        [--cache vectors.json] [--out report.json]
// Online (measures a running server; key from MCP_API_KEY or KNOWLEDGE_MCP_TOKEN):
//   node scripts/evaluate.mjs --url http://host:3001 --cases cases.json [--repeat 3] [--no-keys] [--no-rewrite]
//   --no-keys turns off the keyword/question signal (keys.js) to compare both ways on one deploy.
//   --no-rewrite turns off the query rewrite of low-confidence searches (retrieval.js), same idea.
//   --votes N, --rerank-candidates N and --rewrite-below X try other reranker settings on the server
//   for this run only (no restart): votes 1 to 5, candidates 3 to 50, rewrite threshold 0 to 1.
//   --effort low|medium|high sets how much Haiku thinks while reranking.
//   --fast searches exactly as the hooks do (fast: true, with its time budget).
//   An LLM reranker answers a little differently each time: compare changes by the mean of
//   several rounds (--repeat), never by a single one.
//
// cases.json: [{ "id": "q01", "query": "...", "expected": ["<uuid>"], "kind": "detail", "outdated": ["<uuid>"] }]
// memories.json: records as returned by GET /api/knowledge/:id (or the dashboard JSON export).
// Data files stay outside the repository: they contain your memories.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    memories: { type: "string" }, cases: { type: "string" }, supersedes: { type: "string" },
    cache: { type: "string" }, out: { type: "string" }, url: { type: "string" },
    limit: { type: "string", default: "10" }, repeat: { type: "string", default: "1" }, "no-keys": { type: "boolean", default: false }, "no-rewrite": { type: "boolean", default: false }, fast: { type: "boolean", default: false }, votes: { type: "string" }, "rewrite-below": { type: "string" }, "rerank-candidates": { type: "string" }, effort: { type: "string" }, only: { type: "string" }, candidates: { type: "string", default: "8" }, "max-length": { type: "string", default: "384" },
  },
});
if (!args.cases) throw new Error("Informe --cases.");
const cases = JSON.parse(fs.readFileSync(args.cases, "utf8"));
const LIMIT = Number(args.limit);
// Per-run reranker settings sent to the server (see --votes above).
const serverOverrides = Object.fromEntries([["votes", args.votes], ["candidates", args["rerank-candidates"]], ["rewriteBelow", args["rewrite-below"]], ["effort", args.effort]]
  .filter(([, v]) => v !== undefined).map(([k, v]) => [k, k === "effort" ? v : Number(v)]));

function metrics(rows) {
  const total = rows.length || 1;
  const hit = (k) => rows.filter((r) => r.rank > 0 && r.rank <= k).length / total;
  const mrr = rows.reduce((s, r) => s + (r.rank > 0 ? 1 / r.rank : 0), 0) / total;
  const current = rows.filter((r) => r.outdatedAbove !== null);
  return {
    hit1: hit(1), hit3: hit(3), hit5: hit(5), mrr,
    outdatedFirst: current.filter((r) => r.outdatedAbove).length, currentCases: current.length,
    msPerQuery: rows.reduce((s, r) => s + r.ms, 0) / total,
  };
}

async function runCases(name, searchIds) {
  const rows = [];
  for (const c of cases) {
    const started = performance.now();
    const ids = await searchIds(c.query, c);
    const ms = performance.now() - started;
    const rank = ids.findIndex((id) => c.expected.includes(id)) + 1;
    let outdatedAbove = null;
    if (c.outdated?.length) {
      const firstOutdated = ids.findIndex((id) => c.outdated.includes(id)) + 1;
      outdatedAbove = firstOutdated > 0 && (rank === 0 || firstOutdated < rank);
    }
    rows.push({ id: c.id, kind: c.kind, query: c.query, rank, outdatedAbove, ms, top: ids.slice(0, 3) });
  }
  const byKind = {};
  for (const kind of [...new Set(rows.map((r) => r.kind))]) byKind[kind] = metrics(rows.filter((r) => r.kind === kind));
  return { name, overall: metrics(rows), byKind, rows };
}

const pct = (v) => `${(v * 100).toFixed(0)}%`.padStart(5);
function printReport(reports) {
  console.log("\nConfiguração                         Top1   Top3   Top5   MRR    Vigente errada  ms/consulta");
  for (const r of reports) {
    const o = r.overall;
    console.log(`${r.name.padEnd(36)} ${pct(o.hit1)}  ${pct(o.hit3)}  ${pct(o.hit5)}  ${o.mrr.toFixed(2)}   ${`${o.outdatedFirst}/${o.currentCases}`.padStart(6)}        ${o.msPerQuery.toFixed(0).padStart(6)}`);
  }
  const kinds = Object.keys(reports[0].byKind);
  console.log(`\nTop 3 por tipo de pergunta${" ".repeat(11)}${kinds.map((k) => k.padStart(15)).join("")}`);
  for (const r of reports) console.log(`${r.name.padEnd(36)} ${kinds.map((k) => pct(r.byKind[k].hit3).padStart(15)).join("")}`);
}

if (args.url) {
  const key = process.env.MCP_API_KEY || process.env.KNOWLEDGE_MCP_TOKEN;
  if (!key) throw new Error("Defina MCP_API_KEY ou KNOWLEDGE_MCP_TOKEN.");
  const base = args.url.replace(/\/$/, "");
  const rounds = Math.max(1, Math.floor(Number(args.repeat) || 1));
  const reports = [];
  for (let round = 1; round <= rounds; round++) {
    reports.push(await runCases(`servidor ${new URL(base).host}${args["no-keys"] ? " sem chaves" : ""}${args["no-rewrite"] ? " sem reescrita" : ""}${args.fast ? " rápida" : ""}${args.votes ? ` v${args.votes}` : ""}${args["rerank-candidates"] ? ` c${args["rerank-candidates"]}` : ""}${args["rewrite-below"] ? ` r<${args["rewrite-below"]}` : ""}${args.effort ? ` e:${args.effort}` : ""}${rounds > 1 ? ` #${round}` : ""}`, async (query, c) => {
      const r = await fetch(`${base}/api/search`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        // Real cases (log-to-cases.mjs) carry the project filter and home the agent used.
        body: JSON.stringify({ query, limit: LIMIT, ...(c.project ? { project: c.project } : {}), ...(c.home ? { home: c.home } : {}), ...(args["no-keys"] ? { keys: false } : {}), ...(args["no-rewrite"] ? { rewrite: false } : {}), ...(args.fast ? { fast: true } : {}), ...serverOverrides }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
      return (await r.json()).results.map((x) => x.id);
    }));
  }
  if (rounds > 1) {
    // Mean of the rounds, plus the questions whose position changed between rounds.
    const mean = (pick) => reports.reduce((s, r) => s + pick(r), 0) / rounds;
    const keys = Object.keys(reports[0].overall);
    const overall = Object.fromEntries(keys.map((k) => [k, mean((r) => r.overall[k])]));
    const byKind = Object.fromEntries(Object.keys(reports[0].byKind).map((kind) => [kind,
      Object.fromEntries(keys.map((k) => [k, mean((r) => r.byKind[kind][k])]))]));
    reports.push({ name: `média de ${rounds} rodadas`, overall, byKind, rows: [] });
    const range = (k) => `${pct(Math.min(...reports.slice(0, rounds).map((r) => r.overall[k])))} a ${pct(Math.max(...reports.slice(0, rounds).map((r) => r.overall[k])))}`;
    printReport(reports);
    console.log(`\nFaixa entre rodadas: Top1 ${range("hit1")}, Top3 ${range("hit3")}`);
    const unstable = reports[0].rows.map((row, i) => ({ id: row.id, ranks: reports.slice(0, rounds).map((r) => r.rows[i].rank) }))
      .filter((q) => new Set(q.ranks).size > 1);
    if (unstable.length) console.log(`Posição variou em ${unstable.length} perguntas: ${unstable.map((q) => `${q.id} (${q.ranks.map((r) => r || "—").join("/")})`).join(", ")}`);
  } else printReport(reports);
  const misses = reports[0].rows.filter((r) => r.rank === 0 || r.rank > 3);
  if (misses.length) console.log(`\nFora do top 3 na primeira rodada (${misses.length}): ${misses.map((m) => `${m.id} (${m.rank || "—"})`).join(", ")}`);
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(reports, null, 2));
  process.exit(0);
}

if (!args.memories) throw new Error("Informe --memories (modo offline) ou --url (modo online).");
const { env } = await import("@huggingface/transformers");
const { PGlite } = await import("@electric-sql/pglite");
const { vector } = await import("@electric-sql/pglite-pgvector");
const { ensureSchema } = await import("../src/schema.js");
const { createEmbedder } = await import("../src/embedding.js");
const { createReranker } = await import("../src/rerank.js");
const { createChunkIndexer } = await import("../src/chunk.js");
const { createRetriever } = await import("../src/retrieval.js");
const { createQueryCache } = await import("../src/search.js");

env.cacheDir = process.env.TRANSFORMERS_CACHE || path.join(os.homedir(), ".cache", "hipocampo-models");
const embedder = createEmbedder({ model: process.env.EMBEDDING_MODEL || "Xenova/bge-m3", dtype: process.env.EMBEDDING_DTYPE || "q8" });
const reranker = createReranker({ model: process.env.RERANK_MODEL || "onnx-community/bge-reranker-v2-m3-ONNX", dtype: process.env.RERANK_DTYPE || "q8", maxLength: Number(args["max-length"]) });

// Embeddings are deterministic; caching them makes repeated benchmark runs fast.
const vectorCache = args.cache && fs.existsSync(args.cache) ? JSON.parse(fs.readFileSync(args.cache, "utf8")) : {};
let cacheDirty = false;
async function embed(text) {
  const key = crypto.createHash("sha1").update(text).digest("hex");
  if (!vectorCache[key]) { vectorCache[key] = await embedder.embed(text); cacheDirty = true; }
  return vectorCache[key];
}

const exported = JSON.parse(fs.readFileSync(args.memories, "utf8"));
const memories = Array.isArray(exported) ? exported : exported.items; // dashboard export is { items }
const db = new PGlite({ extensions: { vector } });
await ensureSchema(db, { dimensions: 1024, log: () => {} });
console.log(`Indexando ${memories.length} memórias…`);
for (const m of memories) {
  await db.query(
    `INSERT INTO knowledge_entries (id, project, type, title, content, status, importance, source, metadata, embedding, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::vector,$11,$12)`,
    [m.id, m.project, m.type, m.title, m.content, m.status, m.importance, m.source, JSON.stringify(m.metadata || {}),
      `[${(await embed(`${m.title}\n\n${m.content}`)).join(",")}]`, m.created_at, m.updated_at],
  );
}
const indexer = createChunkIndexer({ pool: db, embed });
let indexed;
do indexed = await indexer.indexPending({ limit: 200 }); while (indexed.remaining > 0 && indexed.indexed > 0);
const { rows: [chunkStats] } = await db.query("SELECT count(*)::int AS chunks, max(chunk_index) + 1 AS largest FROM knowledge_chunks");
console.log(`Trechos: ${chunkStats.chunks} (até ${chunkStats.largest} por memória); pendentes ${indexed.remaining}.`);
if (cacheDirty && args.cache) fs.writeFileSync(args.cache, JSON.stringify(vectorCache));

// Frozen copy of the production query before passages (app 2.2): one vector and one
// lexical index per whole memory, accent-sensitive terms. This is the baseline.
const LEGACY_STOP = new Set("a ao aos aquela aquele aquilo as até com como da das de dela dele deles do dos e é ela ele eles em entre era essa esse esta este eu foi for há isso isto já la lhe mais mas me meu minha muito na nas nem no nos nossa nosso o os ou para pela pelo por qual quais quando que quem se sem ser seu sua são só também te tem tu um uma umas uns vai vou você vocês an and are as at be by can do does for from has have how i in is it its of on or our so that the this to was we what when where which who why will with you your".split(" "));
function legacyLexical(query) {
  const seen = new Set();
  for (const t of query.toLocaleLowerCase("pt-BR").normalize("NFC").match(/[\p{L}\p{N}]+/gu) || []) {
    if (t.length < 2 || LEGACY_STOP.has(t)) continue;
    seen.add(t.length > 6 ? `${t.slice(0, Math.max(5, t.length - 3))}:*` : t.length >= 4 ? `${t}:*` : t);
    if (seen.size === 16) break;
  }
  return [...seen].join(" | ");
}
const legacyCache = createQueryCache();
async function legacySearch(query) {
  const v = await legacyCache(query, () => embed(query));
  const { rows } = await db.query(`WITH eligible AS MATERIALIZED (
      SELECT id, embedding, search_vector FROM knowledge_entries WHERE status = 'active'
    ), terms AS MATERIALIZED (SELECT CASE WHEN $2 = '' THEN NULL ELSE to_tsquery('simple', $2) END AS q
    ), semantic AS (
      SELECT id, row_number() OVER (ORDER BY embedding <=> $1::vector, id) AS rank
      FROM eligible WHERE embedding IS NOT NULL ORDER BY embedding <=> $1::vector, id LIMIT 100
    ), lexical AS (
      SELECT e.id, row_number() OVER (ORDER BY ts_rank_cd(e.search_vector, t.q) DESC, e.id) AS rank
      FROM eligible e CROSS JOIN terms t WHERE t.q IS NOT NULL AND e.search_vector @@ t.q
      ORDER BY ts_rank_cd(e.search_vector, t.q) DESC, e.id LIMIT 100
    ), fused AS (
      SELECT coalesce(s.id, l.id) AS id, coalesce(1.0 / (60 + s.rank), 0) + coalesce(1.0 / (60 + l.rank), 0) AS score
      FROM semantic s FULL OUTER JOIN lexical l ON s.id = l.id
    ) SELECT e.id FROM fused f JOIN knowledge_entries e ON e.id = f.id
    ORDER BY f.score DESC, e.importance DESC, e.updated_at DESC, e.id LIMIT $3`, [`[${v.join(",")}]`, legacyLexical(query), LIMIT]);
  return rows.map((r) => r.id);
}

const passages = createRetriever({ pool: db, embed, reranker: null });
const reranked = createRetriever({ pool: db, embed, reranker, candidates: Number(args.candidates), waitForReranker: true });
const only = args.only ? args.only.split(",") : null;
const reports = [];
const want = (key) => !only || only.includes(key);
if (want("legacy")) reports.push(await runCases("1. atual (memória inteira)", legacySearch));
if (want("passages")) reports.push(await runCases("2. + trechos e sem acento", async (q) => (await passages({ query: q, limit: LIMIT })).results.map((r) => r.id)));
if (want("rerank")) {
  console.log("Carregando o reranker (o primeiro download leva alguns minutos)…");
  await reranker.load(); // Load time is excluded from the per-query timing, as in production.
  reports.push(await runCases(`3. + reranker (${args.candidates} cand., ${args["max-length"]} tokens)`, async (q) => (await reranked({ query: q, limit: LIMIT })).results.map((r) => r.id)));
}
if (want("supersede") && args.supersedes) {
  const pairs = JSON.parse(fs.readFileSync(args.supersedes, "utf8"));
  // A memory can be overtaken by several newer ones; the most recent successor wins.
  for (const { old, new: next } of pairs) {
    await db.query("UPDATE knowledge_entries SET status = 'superseded', superseded_by = $2 WHERE id = $1", [old, next]);
  }
  reports.push(await runCases("4. + substituídas fora da busca", async (q) => (await reranked({ query: q, limit: LIMIT })).results.map((r) => r.id)));
}
printReport(reports);
const misses = reports.at(-1).rows.filter((r) => r.rank === 0 || r.rank > 3);
if (misses.length) {
  console.log(`\nPerguntas fora do top 3 na última configuração (${misses.length}):`);
  for (const m of misses) console.log(`  ${m.id} [${m.kind}] posição ${m.rank || "—"}: ${m.query}`);
}
if (args.out) fs.writeFileSync(args.out, JSON.stringify(reports, null, 2));
await db.close();
