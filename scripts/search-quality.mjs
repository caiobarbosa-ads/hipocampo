// Search quality check of a running installation: writes the fictional memories of
// scripts/search-quality.json (project "quality-test"), waits until they are indexed, asks every
// question and fails when the right memory is in the top 3 for less than --min of them, or when
// a replaced memory comes before the one that replaced it. Run it on a throwaway installation.
// Usage: node scripts/search-quality.mjs [--app=http://127.0.0.1:3001] [--min=0.9]
// Reads MCP_API_KEY from .env and never prints it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
const APP = arg("app", "http://127.0.0.1:3001");
const MIN = Number(arg("min", "0.9"));
const env = Object.fromEntries(readFileSync(fileURLToPath(new URL("../.env", import.meta.url)), "utf8")
  .split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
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
  const { key, replacedBy, ...fields } = m;
  ids[key] = (await call("/api/knowledge", { ...fields, project: "quality-test", tags: ["quality-test"], decision })).id;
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
  const { results } = await call("/api/search", { query: c.query, limit: 10 });
  const found = results.map((r) => r.id);
  const rank = found.indexOf(ids[c.expected]) + 1;
  const replaced = data.supersedes.filter((s) => s.replacedBy === c.expected).map((s) => found.indexOf(ids[s.key]) + 1);
  rows.push({ ...c, rank, replacedFirst: replaced.some((r) => r > 0 && (rank === 0 || r < rank)) });
}

const share = (list) => list.filter((r) => r.rank > 0 && r.rank <= 3).length / list.length;
const pct = (v) => `${Math.round(v * 100)}%`;
console.log("\nkind              questions  top 1  top 3");
for (const kind of [...new Set(rows.map((r) => r.kind)), "all"]) {
  const list = kind === "all" ? rows : rows.filter((r) => r.kind === kind);
  console.log(`${kind.padEnd(18)}${String(list.length).padStart(9)}  ${pct(list.filter((r) => r.rank === 1).length / list.length).padStart(5)}  ${pct(share(list)).padStart(5)}`);
}
for (const r of rows.filter((r) => r.rank === 0 || r.rank > 3)) console.log(`outside the top 3 (${r.rank || "not found"}): "${r.query}"`);
const failures = [];
if (share(rows) < MIN) failures.push(`the right memory is in the top 3 for ${pct(share(rows))} of the questions, below ${pct(MIN)}`);
for (const r of rows.filter((r) => r.replacedFirst)) failures.push(`a replaced memory came first for "${r.query}"`);
if (failures.length) { console.error(`\nFAILED: ${failures.join("; ")}`); process.exit(1); }
console.log(`\nok: top 3 for ${pct(share(rows))} of ${rows.length} questions; replaced memories never come first`);
