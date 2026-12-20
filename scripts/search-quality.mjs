// Search quality check of a running installation: writes the fictional memories of
// scripts/search-quality.json (projects "quality-test", "quality-other" and "global"), waits until
// they are indexed and asks every question. It fails when the right memory is in the top 3 for less
// than --min of the answerable questions, when a replaced memory comes before the one that replaced
// it, or when the hooks would show a memory for more than --max-false of the questions nothing answers.
// Run it on a throwaway installation.
// Usage: node scripts/search-quality.mjs [--app=http://127.0.0.1:3001] [--min=0.9] [--max-false=0.2] [--hook-score=0.6] [--hook-lead=8]
// Reads MCP_API_KEY from .env (or the environment) and never prints it.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
const APP = arg("app", "http://127.0.0.1:3001");
const MIN = Number(arg("min", "0.9"));
const MAX_FALSE = Number(arg("max-false", "0.2"));
// The hooks show a memory only at or above this score (KNOWLEDGE_HOOK_MIN_SCORE).
const HOOK_SCORE = Number(arg("hook-score", "0.6"));
// ...or, for the first result of the own project, when it leads the second by this much (KNOWLEDGE_HOOK_MIN_LEAD).
const HOOK_LEAD = Number(arg("hook-lead", "8"));
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const env = existsSync(envFile) ? Object.fromEntries(readFileSync(envFile, "utf8")
  .split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : process.env;
const HEADERS = { Authorization: `Bearer ${env.MCP_API_KEY}`, "Content-Type": "application/json" };
const data = JSON.parse(readFileSync(fileURLToPath(new URL("./search-quality.json", import.meta.url)), "utf8"));

async function call(path, body) {
  const r = await fetch(`${APP}${path}`, { method: body ? "POST" : "GET", headers: HEADERS, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15 * 60000) });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

const ids = {};
const write = async (m, decision) => {
  const { key, replacedBy, project = "quality-test", ...fields } = m;
  ids[key] = (await call("/api/knowledge", { ...fields, project, tags: [project], decision })).id;
  if (!ids[key]) throw new Error(`no id for ${key}`);
};
for (const m of data.supersedes) await write(m, "create");
for (const m of data.memories) {
  const old = data.supersedes.find((s) => s.replacedBy === m.key);
  await write(m, old ? `supersede:${ids[old.key]}` : "create");
}
console.log(`${data.memories.length + data.supersedes.length} memories written; waiting for the passages to be indexed`);
for (const started = Date.now(); ;) {
  const health = await call("/health");
  if (health.chunksPending === 0 && !health.keysPending) break;
  if (Date.now() - started > 20 * 60000) throw new Error(`still indexing after 20 minutes: ${health.chunksPending} passages pending`);
  await new Promise((r) => setTimeout(r, 3000));
}

const rows = [];
for (const c of data.cases) {
  const { results } = await call("/api/search", { query: c.query, limit: 10, ...(c.home ? { home: c.home } : {}), ...(c.asOf ? { asOf: c.asOf } : {}) });
  const found = results.map((r) => r.id);
  const rank = c.expected ? found.indexOf(ids[c.expected]) + 1 : 0;
  const replaced = data.supersedes.filter((s) => s.replacedBy === c.expected).map((s) => found.indexOf(ids[s.key]) + 1);
  rows.push({
    ...c, rank, replacedFirst: replaced.some((r) => r > 0 && (rank === 0 || r < rank)),
    // Reranker score of the right memory, and the best score among the results (null without a reranker).
    score: rank ? results[rank - 1].rerank_score ?? null : null, top: results[0]?.rerank_score ?? null,
    // How far the first result leads the second (local reranker only), and whether it is another project's.
    lead: results[0]?.lead ?? null, firstOther: Boolean(c.home && results[0] && ![c.home, "global"].includes(results[0].project)),
  });
}

// Wilson score interval (95%): with few questions a share is only known within this range.
function wilson(hits, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = hits / n, d = 1 + z * z / n, mid = (p + z * z / (2 * n)) / d;
  const half = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
const pct = (v) => `${Math.round(v * 100)}%`;
const inTop3 = (r) => r.rank > 0 && r.rank <= 3;
const answerable = rows.filter((r) => r.expected);
const unanswerable = rows.filter((r) => !r.expected);
const scored = rows.some((r) => r.top !== null);
// The hooks would show the right memory: in the top 3 with a score at or above the threshold.
// Same rule as pick() in integrations/claude-code/knowledge-lib.mjs.
const byLead = (r) => !r.firstOther && (r.lead ?? 0) >= HOOK_LEAD && Math.round((r.top ?? 0) * 100) >= 1;
const shown = (r, t) => inTop3(r) && ((r.score ?? 0) >= t || (r.rank === 1 && byLead(r)));
const falseAlarm = (r, t) => (r.top ?? 0) >= t || byLead(r);

console.log("\nkind              questions  top 1  top 3");
for (const kind of [...new Set(answerable.map((r) => r.kind)), "all"]) {
  const list = kind === "all" ? answerable : answerable.filter((r) => r.kind === kind);
  console.log(`${kind.padEnd(18)}${String(list.length).padStart(9)}  ${pct(list.filter((r) => r.rank === 1).length / list.length).padStart(5)}  ${pct(list.filter(inTop3).length / list.length).padStart(5)}`);
}
for (const split of [...new Set(answerable.map((r) => r.split).filter(Boolean))]) {
  const list = answerable.filter((r) => r.split === split);
  const hits = list.filter(inTop3).length;
  const [lo, hi] = wilson(hits, list.length);
  console.log(`${split} set: top 3 for ${hits}/${list.length} (${pct(hits / list.length)}, 95% interval ${pct(lo)} to ${pct(hi)})`);
}
const hits3 = answerable.filter(inTop3).length, hits1 = answerable.filter((r) => r.rank === 1).length;
const [lo3, hi3] = wilson(hits3, answerable.length), [lo1, hi1] = wilson(hits1, answerable.length);
console.log(`all: top 1 for ${hits1}/${answerable.length} (95% interval ${pct(lo1)} to ${pct(hi1)}), top 3 for ${hits3}/${answerable.length} (${pct(lo3)} to ${pct(hi3)})`);

if (scored && unanswerable.length) {
  // What the hooks would do at each threshold: show the right memory, or show something when nothing answers.
  console.log(`\nhook threshold (lead ${HOOK_LEAD})  right memory shown  shown when nothing answers (${unanswerable.length} questions)`);
  for (const t of [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    console.log(`${t.toFixed(2).padStart(23)}  ${pct(answerable.filter((r) => shown(r, t)).length / answerable.length).padStart(18)}  ${pct(unanswerable.filter((r) => falseAlarm(r, t)).length / unanswerable.length).padStart(26)}`);
  }
}
for (const r of answerable.filter((r) => !inTop3(r))) console.log(`outside the top 3 (${r.rank || "not found"}): "${r.query}"`);
if (scored) for (const r of unanswerable.filter((r) => falseAlarm(r, HOOK_SCORE))) console.log(`shown although nothing answers (score ${r.top.toFixed(2)}): "${r.query}"`);

const failures = [];
if (hits3 / answerable.length < MIN) failures.push(`the right memory is in the top 3 for ${pct(hits3 / answerable.length)} of the answerable questions, below ${pct(MIN)}`);
for (const r of rows.filter((r) => r.replacedFirst)) failures.push(`a replaced memory came first for "${r.query}"`);
const alarms = scored ? unanswerable.filter((r) => falseAlarm(r, HOOK_SCORE)).length : 0;
if (unanswerable.length && alarms / unanswerable.length > MAX_FALSE) failures.push(`the hooks would show a memory for ${pct(alarms / unanswerable.length)} of the questions nothing answers, above ${pct(MAX_FALSE)}`);
if (failures.length) { console.error(`\nFAILED: ${failures.join("; ")}`); process.exit(1); }
console.log(`\nok: top 3 for ${pct(hits3 / answerable.length)} of ${answerable.length} answerable questions; replaced memories never come first${unanswerable.length ? `; the hooks stay silent for ${unanswerable.length - alarms} of ${unanswerable.length} questions nothing answers` : ""}${scored ? `; the hooks show the right memory for ${pct(answerable.filter((r) => shown(r, HOOK_SCORE)).length / answerable.length)} of the answerable ones` : ""}`);
