#!/usr/bin/env node
// Turns real MCP searches into candidate evaluation cases.
//
//   node scripts/log-to-cases.mjs --url http://host:3001 [--days 30] [--existing cases.json] --out candidatos.json
//
// A search counts as a case when an agent opened (knowledge_get) a memory from its results within
// 30 minutes: the opened memory is taken as the expected answer. Candidates are a starting point,
// not ground truth: review each one before adding it to the cases file (an agent may open a memory
// that did not answer, or the answer may be in a memory that was never returned). Repeated questions
// are merged; questions already in --existing are skipped. Key from MCP_API_KEY or KNOWLEDGE_MCP_TOKEN.
// The output contains your questions: keep it outside the repository.
import fs from "node:fs";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: { url: { type: "string" }, days: { type: "string", default: "30" }, existing: { type: "string" }, out: { type: "string" } },
});
if (!args.url || !args.out) throw new Error("Informe --url e --out.");
const key = process.env.MCP_API_KEY || process.env.KNOWLEDGE_MCP_TOKEN;
if (!key) throw new Error("Defina MCP_API_KEY ou KNOWLEDGE_MCP_TOKEN.");

const base = args.url.replace(/\/$/, "");
const response = await fetch(`${base}/api/search-log?opened=1&limit=2000&days=${Number(args.days) || 30}`, {
  headers: { authorization: `Bearer ${key}` },
});
if (!response.ok) throw new Error(`search-log respondeu ${response.status}`);
const { results } = await response.json();

const fold = (s) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const known = new Set(args.existing ? JSON.parse(fs.readFileSync(args.existing, "utf8")).map((c) => fold(c.query)) : []);

const byQuery = new Map();
for (const row of results) {
  const q = fold(row.query);
  if (known.has(q)) continue;
  const opened = [...new Set(row.opened_ids)];
  const entry = byQuery.get(q) || { query: row.query, project: row.project, home: row.home, expected: new Map(), searches: 0, ranks: [] };
  entry.searches++;
  for (const id of opened) {
    entry.expected.set(id, (entry.expected.get(id) || 0) + 1);
    entry.ranks.push(row.result_ids.indexOf(id) + 1);
  }
  byQuery.set(q, entry);
}

const cases = [...byQuery.values()].map((e, i) => ({
  id: `log${String(i + 1).padStart(3, "0")}`,
  query: e.query,
  // shortcut: the same question asked from two projects keeps the first one's filter; split by project if that ever matters.
  ...(e.project ? { project: e.project } : {}),
  ...(e.home ? { home: e.home } : {}),
  expected: [...e.expected.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id),
  kind: "real",
  note: `${e.searches} busca(s)${e.project ? ` em ${e.project}` : ""}; posição de quem foi aberto: ${e.ranks.join(", ")}. Revisar antes de usar.`,
}));
fs.writeFileSync(args.out, JSON.stringify(cases, null, 2));
console.log(`${results.length} buscas com memória aberta, ${cases.length} casos candidatos novos em ${args.out}.`);
