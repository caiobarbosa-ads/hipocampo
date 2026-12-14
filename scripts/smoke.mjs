// End-to-end check of a running installation: health, write, search, dashboard login and a
// backup export and restore. It writes test memories in the project "smoke-test" and the
// restore REPLACES THE WHOLE DATABASE, so run it only on a fresh or throwaway installation.
// Usage: node scripts/smoke.mjs --yes-replace-database [--app=http://127.0.0.1:3001] [--dashboard=http://127.0.0.1:3002]
//   [--compose=compose.local.yaml]: also makes a restore fail halfway, through docker compose.
// Reads MCP_API_KEY and DASHBOARD_PASSWORD from .env and never prints them.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
if (!process.argv.includes("--yes-replace-database")) {
  console.error("This check restores a backup, which replaces the whole database. Run it only on a throwaway installation, with --yes-replace-database.");
  process.exit(2);
}
const APP = arg("app", "http://127.0.0.1:3001");
const DASH = arg("dashboard", "http://127.0.0.1:3002");
const COMPOSE = arg("compose", "");
const env = Object.fromEntries(readFileSync(fileURLToPath(new URL("../.env", import.meta.url)), "utf8")
  .split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const KEY = { Authorization: `Bearer ${env.MCP_API_KEY}`, "Content-Type": "application/json" };

const step = (name) => console.log(`\n== ${name}`);
function check(ok, message) {
  if (!ok) { console.error(`FAILED: ${message}`); process.exit(1); }
  console.log(`ok: ${message}`);
}
async function json(url, options = {}) {
  const r = await fetch(url, { ...options, signal: AbortSignal.timeout(options.timeout || 120000) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, headers: r.headers };
}
const post = (url, body, headers = KEY, timeout) => json(url, { method: "POST", headers, body: JSON.stringify(body), timeout });

step("Health");
const appHealth = await json(`${APP}/health`);
check(appHealth.status === 200 && appHealth.body.ok === true, "app /health answers ok");
check(!("lastError" in appHealth.body) && !("config" in appHealth.body), "app /health without the key shows no details");
const appDetails = await json(`${APP}/health`, { headers: KEY });
check(Object.keys(appDetails.body).length > Object.keys(appHealth.body).length, "app /health with the key shows the details");
const dashHealth = await json(`${DASH}/health`);
check(dashHealth.status === 200 && dashHealth.body.ok === true && !("knowledgeServer" in dashHealth.body), "dashboard /health answers ok, without internal addresses");

step("API key");
check((await json(`${APP}/api/knowledge/00000000`)).status === 401, "the API refuses requests without the key");

step("Write");
const stamp = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");
const kept = await post(`${APP}/api/knowledge`, {
  project: "smoke-test", type: "fato", title: "Smoke test: the lighthouse keeper paints the door green",
  content: `Fictional memory written by scripts/smoke.mjs on ${stamp}: the lighthouse keeper of the test island paints the lighthouse door green every spring, using exactly three coats of paint.`,
  summary: "Fictional fact used by the smoke test.", tags: ["smoke-test"],
});
check([200, 201].includes(kept.status) && kept.body.id, `memory written (${kept.body.action || kept.status})`);
if (!kept.body.id) console.error(JSON.stringify(kept.body).slice(0, 500));

step("Search (the first one downloads and loads BGE-M3, which can take several minutes)");
let found = false;
for (const started = Date.now(); !found && Date.now() - started < 20 * 60000;) {
  const r = await post(`${APP}/api/search`, { query: "what colour is the lighthouse door", project: "smoke-test" }, KEY, 15 * 60000).catch((e) => ({ status: 0, body: String(e) }));
  found = r.status === 200 && r.body.results?.some((x) => String(kept.body.id).startsWith(x.id) || x.id === kept.body.id);
  if (!found) { console.log(`  not yet (${r.status}), trying again in 15 s`); await new Promise((res) => setTimeout(res, 15000)); }
}
check(found, "search finds the memory");

step("Local reranker (no ANTHROPIC_API_KEY: bge-reranker-v2-m3 on this machine)");
const details = (await json(`${APP}/health`, { headers: KEY })).body;
if (!env.ANTHROPIC_API_KEY) check(details.reranker === "local" && /bge-reranker-v2-m3/.test(details.rerankerModel), "without a key the reranker is the local model");
// The reranker only reorders two or more results, so a second fictional memory joins the first.
const second = await post(`${APP}/api/knowledge`, {
  project: "smoke-test", type: "fato", title: "Smoke test: the ferry to the test island",
  content: `Fictional memory written by scripts/smoke.mjs on ${stamp}: the ferry to the test island leaves at seven and carries the paint for the lighthouse door.`,
}, KEY);
check(second.body.id, "a second memory written");
let reranked = false;
for (const started = Date.now(); !reranked && Date.now() - started < 10 * 60000;) {
  const r = await post(`${APP}/api/search`, { query: "lighthouse door paint", project: "smoke-test" }, KEY, 10 * 60000).catch(() => ({ body: {} }));
  reranked = r.body.strategy === "rrf+rerank" && typeof r.body.results?.[0]?.rerank_score === "number";
  if (!reranked) { console.log(`  not reranked yet (${r.body.strategy}, ${r.body.results?.length} results), trying again in 15 s`); await new Promise((res) => setTimeout(res, 15000)); }
}
check(reranked, "search results carry a reranker score");

step("MCP over Streamable HTTP (what Claude Code, Codex and Antigravity use)");
const MCP_HEADERS = { ...KEY, Accept: "application/json, text/event-stream" };
const rpc = (id, method, params) => post(`${APP}/mcp`, { jsonrpc: "2.0", id, method, params }, MCP_HEADERS, 10 * 60000);
const init = await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
check(init.status === 200 && init.body.result?.serverInfo, `MCP initialize (${init.body.result?.serverInfo?.name})`);
check((await json(`${APP}/mcp`, { method: "POST", headers: { ...MCP_HEADERS, Authorization: "Bearer wrong" }, body: "{}" })).status === 401, "MCP refuses a wrong key");
const tools = await rpc(2, "tools/list", {});
const names = (tools.body.result?.tools || []).map((t) => t.name);
check(["knowledge_search", "knowledge_write", "knowledge_get", "knowledge_state"].every((n) => names.includes(n)), `MCP lists ${names.length} tools`);
const viaMcp = await rpc(3, "tools/call", { name: "knowledge_search", arguments: { query: "what colour is the lighthouse door", project: "smoke-test" } });
const mcpText = (viaMcp.body.result?.content || []).map((c) => c.text).join("\n");
check(!viaMcp.body.result?.isError && mcpText.includes(String(kept.body.id).slice(0, 8)), "knowledge_search over MCP finds the memory");

step("Simultaneous users");
// Several agents at once: writes, searches and MCP calls in flight together must all succeed.
const together = await Promise.all([
  ...[1, 2, 3, 4, 5, 6].map((i) => post(`${APP}/api/knowledge`, {
    project: "smoke-test", type: "fato", decision: "create", title: `Smoke test: simultaneous writer number ${i}`,
    content: `Fictional memory ${i} written at the same time as five others by scripts/smoke.mjs on ${stamp}.`,
  }, KEY, 10 * 60000)),
  ...[1, 2, 3, 4, 5, 6].map(() => post(`${APP}/api/search`, { query: "lighthouse door", project: "smoke-test" }, KEY, 10 * 60000)),
  ...[11, 12].map((id) => rpc(id, "tools/call", { name: "knowledge_search", arguments: { query: "lighthouse", project: "smoke-test" } })),
]);
const statuses = together.map((r) => r.status);
check(statuses.every((s) => s === 200 || s === 201) && together.slice(0, 6).every((r) => r.body.id), `14 simultaneous requests all succeeded (${statuses.join(" ")})`);

step("Dashboard");
const origin = { Origin: DASH, "Content-Type": "application/json" };
check((await post(`${DASH}/dashboard/login`, { key: "wrong" }, origin)).status === 401, "wrong password refused");
const login = await post(`${DASH}/dashboard/login`, { key: env.DASHBOARD_PASSWORD }, origin);
check(login.status === 200, "dashboard login");
const cookie = String(login.headers.get("set-cookie") || "").split(";")[0];
const session = { ...origin, Cookie: cookie };
const overview = await json(`${DASH}/dashboard/api/overview`, { headers: session });
check(overview.status === 200 && overview.body.total >= 1, `overview lists ${overview.body.total} memories`);
const system = await json(`${DASH}/dashboard/api/system`, { headers: session });
check(system.body.ok === true && system.body.app && "modelReady" in system.body.app, "Health screen reads the app details");
const foreign = await json(`${DASH}/dashboard/api/backup/export`, { method: "POST", headers: { ...session, Origin: "https://attacker.example" } });
check(foreign.status === 403, "a write from another site is refused");

step("Backup export and restore");
if (COMPOSE) {
  // Enough rows (each carries a 1024-number vector) that pg_restore's output no longer fits in the
  // pipe buffers: a restore that fails halfway must still stop pg_restore instead of leaving it blocked.
  for (let i = 1; i <= 24; i++) {
    const r = await post(`${APP}/api/knowledge`, {
      project: "smoke-test", type: "fato", decision: "create", title: `Smoke test: filler memory number ${i}`,
      content: `Fictional filler memory ${i} written by scripts/smoke.mjs on ${stamp} so the backup is large; lighthouse number ${i * 7}.`,
    }, KEY, 10 * 60000);
    if (!r.body.id) check(false, `filler memory ${i} written`);
  }
  check(true, "24 filler memories written so the backup is large");
}
const dump = await fetch(`${DASH}/dashboard/api/backup/export`, { method: "POST", headers: session, signal: AbortSignal.timeout(600000) });
const bytes = Buffer.from(await dump.arrayBuffer());
check(dump.status === 200 && bytes.subarray(0, 5).toString() === "PGDMP", `backup exported (${bytes.length} bytes)`);
const later = await post(`${APP}/api/knowledge`, {
  project: "smoke-test", type: "fato", title: "Smoke test: a memory written after the backup",
  content: `Fictional memory written by scripts/smoke.mjs on ${stamp} after the backup was exported; the restore must remove it again.`,
});
check(later.body.id, "memory written after the backup");

const upload = (body, name) => json(`${DASH}/dashboard/api/backup/validate`, { method: "POST", headers: { ...session, "Content-Type": "application/octet-stream", "X-File-Name": name }, body, timeout: 600000 });
check((await upload(bytes.subarray(0, Math.floor(bytes.length * 0.8)), "cut.dump")).status === 400, "a backup cut short is refused before anything changes");
// The connection drops halfway through an upload: the dashboard must not stay busy afterwards
// (the next upload, below, would get 409 if it did).
const dropped = new AbortController();
const halfSent = new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0, bytes.length >> 1)); setTimeout(() => dropped.abort(), 1000); } });
await fetch(`${DASH}/dashboard/api/backup/validate`, { method: "POST", headers: { ...session, "Content-Type": "application/octet-stream", "X-File-Name": "dropped.dump" }, body: halfSent, duplex: "half", signal: dropped.signal }).catch(() => {});
let afterDrop;
for (let i = 0; i < 10 && (afterDrop = await upload(bytes.subarray(0, 100), "after-drop.dump")).status === 409; i++) await new Promise((res) => setTimeout(res, 1000));
check(afterDrop.status === 400, `an upload cut off by a dropped connection does not leave the dashboard busy (${afterDrop.status})`);

if (COMPOSE) {
  // Another session holds a lock on the memories past the restore's 60 s lock_timeout, so the
  // restore fails after it started: the single transaction must leave every memory in place.
  const held = (await upload(bytes, "locked.dump")).body.token;
  const locker = spawn("docker", ["compose", "-f", COMPOSE, "exec", "-T", "postgres", "psql", "-U", "hipocampo", "-d", "knowledge", "-c",
    "BEGIN; LOCK TABLE knowledge_entries IN ACCESS SHARE MODE; SELECT pg_sleep(90); COMMIT;"], { stdio: "ignore" });
  await new Promise((res) => setTimeout(res, 3000));
  const failed = await post(`${DASH}/dashboard/api/backup/restore`, { token: held, confirm: "RESTAURAR" }, session, 600000);
  locker.kill();
  check(failed.status === 500, "a restore that fails halfway reports the failure");
  await new Promise((res) => setTimeout(res, 2000));
  const left = spawnSync("docker", ["compose", "-f", COMPOSE, "exec", "-T", "dashboard", "pgrep", "-x", "pg_restore"], { encoding: "utf8" });
  check(left.status === 1, `no pg_restore is left running after the failed restore (${left.stdout.trim() || "none"})`);
  check((await json(`${APP}/api/knowledge/${later.body.id}`, { headers: KEY })).status === 200, "after the failed restore every memory is still there");
}
const validated = await json(`${DASH}/dashboard/api/backup/validate`, { method: "POST", headers: { ...session, "Content-Type": "application/octet-stream", "X-File-Name": "smoke.dump" }, body: bytes, timeout: 600000 });
check(validated.status === 200 && validated.body.token, `backup validated (${validated.body.summary?.entries} memories in the file)`);
const restored = await post(`${DASH}/dashboard/api/backup/restore`, { token: validated.body.token, confirm: "RESTAURAR" }, session, 600000);
check(restored.status === 200 && restored.body.ok, `backup restored in ${restored.body.seconds} s`);
check((await json(`${APP}/api/knowledge/${kept.body.id}`, { headers: KEY })).status === 200, "the memory from before the backup is back");
check((await json(`${APP}/api/knowledge/${later.body.id}`, { headers: KEY })).status === 404, "the memory written after the backup is gone");

if (COMPOSE) {
  step("Database connection dropped");
  // The search leaves idle connections in the app's pool; restarting PostgreSQL kills them.
  const docker = (...args) => spawnSync("docker", ["compose", "-f", COMPOSE, ...args], { encoding: "utf8" });
  const restarts = () => spawnSync("docker", ["inspect", "-f", "{{.RestartCount}} {{.State.StartedAt}}", docker("ps", "-q", "app").stdout.trim()], { encoding: "utf8" }).stdout.trim();
  await post(`${APP}/api/search`, { query: "lighthouse door paint", project: "smoke-test" }, KEY, 120000);
  const before = restarts();
  check(docker("restart", "postgres").status === 0, "PostgreSQL restarted");
  let health = {};
  for (let i = 0; i < 30 && health.body?.ok !== true; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    health = await json(`${APP}/health`).catch(() => ({}));
  }
  check(health.body?.ok === true, "the app answers again after the database came back");
  check(restarts() === before, `the app did not crash when its connections dropped (${before} -> ${restarts()})`);
  check((await json(`${APP}/api/knowledge/${kept.body.id}`, { headers: KEY })).status === 200, "the app reads memories again");
}

console.log("\nSMOKE TEST PASSED");
