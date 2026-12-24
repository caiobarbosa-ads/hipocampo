import express from "express";
import pg from "pg";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createBackup, serverTimeZone } from "./backup.js";
import { SECURITY_HEADERS } from "./security.js";
import { AsyncLocalStorage } from "node:async_hooks";

// The language the browser asked for, passed on to the Hipocampo server so its messages come back in it.
const requestLang = new AsyncLocalStorage();

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML = fs.readFileSync(path.join(__dirname, "dashboard.html"), "utf8");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const KNOWLEDGE_SERVER_URL = String(process.env.KNOWLEDGE_SERVER_URL || "").replace(/\/$/, "");
const MCP_API_KEY = process.env.MCP_API_KEY || "";
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const KNOWLEDGE_PUBLIC_URL = String(process.env.KNOWLEDGE_PUBLIC_URL || "").replace(/\/$/, "");
const DASHBOARD_COOKIE_SECURE = String(process.env.DASHBOARD_COOKIE_SECURE || "false").toLowerCase() === "true";
// Activity is bucketed by calendar day in the server's time zone.
const DASHBOARD_TIMEZONE = serverTimeZone();
const ACTIVITY_DAYS = 182;

for (const [name, value] of Object.entries({ DATABASE_URL, KNOWLEDGE_SERVER_URL, MCP_API_KEY, DASHBOARD_PASSWORD })) {
  if (!value) throw new Error(`${name} is not set.`);
}

const pool = new Pool({ connectionString: DATABASE_URL });
pool.on("error", (e) => console.error("PostgreSQL (idle connection):", e.message));
const backup = createBackup({ pool, databaseUrl: DATABASE_URL });

function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

// Logout ends every session of this single-admin panel, and so does a restart.
let sessionEpoch = crypto.randomUUID();

function makeSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 60 * 60 * 1000, epoch: sessionEpoch })).toString("base64url");
  const sig = crypto.createHmac("sha256", DASHBOARD_PASSWORD).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function validSession(token) {
  try {
    const [payload, sig] = String(token || "").split(".");
    if (!payload || !sig) return false;
    const expected = crypto.createHmac("sha256", DASHBOARD_PASSWORD).update(payload).digest("base64url");
    if (!safeEqual(sig, expected)) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number(data.exp) > Date.now() && data.epoch === sessionEpoch;
  } catch { return false; }
}

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf("=");
    if (i < 0) return [v, ""];
    // Other apps on the same host share these cookies; a bad escape in theirs must not break the panel.
    try { return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))]; } catch { return [v.slice(0, i), v.slice(i + 1)]; }
  }));
}

// Small in-memory throttle: enough to stop password guessing against a single-admin panel.
// Per address, plus a ceiling for all addresses together: without a proxy in front, X-Forwarded-For
// is chosen by the client, so the per-address count alone can be dodged by changing it every try.
const loginFailures = new Map();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const PER_ADDRESS = 8;
const ALL_ADDRESSES = 60;
let allFailures = { count: 0, until: 0 };
const waitFor = (entry, max) => (entry && entry.until > Date.now() && entry.count >= max ? Math.ceil((entry.until - Date.now()) / 1000) : 0);
function loginBlocked(ip) {
  const entry = loginFailures.get(ip);
  if (entry && entry.until < Date.now()) loginFailures.delete(ip);
  return Math.max(waitFor(entry, PER_ADDRESS), waitFor(allFailures, ALL_ADDRESSES));
}
const bump = (entry) => (!entry || entry.until < Date.now() ? { count: 1, until: Date.now() + LOGIN_WINDOW_MS } : { count: entry.count + 1, until: entry.until });
function recordLoginFailure(ip) {
  loginFailures.set(ip, bump(loginFailures.get(ip)));
  allFailures = bump(allFailures);
  if (loginFailures.size > 5000) loginFailures.delete(loginFailures.keys().next().value);
}

function auth(req, res, next) {
  if (!validSession(cookies(req).knowledge_dashboard)) return res.status(401).json({ error: "unauthorized" });
  next();
}

function libraryFilter({ q, project, type, status }) {
  const params = [];
  const where = [];
  if (q) { params.push(`%${String(q).replace(/[\\%_]/g, "\\$&")}%`); where.push(`(title ILIKE $${params.length} OR content ILIKE $${params.length})`); }
  if (project) { params.push(String(project)); where.push(`project = $${params.length}`); }
  if (type) { params.push(String(type)); where.push(`type = $${params.length}`); }
  if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
  return { params, where };
}

async function listKnowledge({ q, project, type, status, order = "updated", limit = 24, offset = 0 }) {
  const { params, where } = libraryFilter({ q, project, type, status });
  const orderSql = order === "importance" ? "importance DESC, updated_at DESC" : order === "created" ? "created_at DESC" : "updated_at DESC";
  const count = await pool.query(`SELECT count(*)::int AS total FROM knowledge_entries ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`, params);
  params.push(Math.max(1, Math.min(Math.floor(Number(limit) || 24), 500)));
  params.push(Math.max(0, Math.floor(Number(offset) || 0)));
  const result = await pool.query(`SELECT id, project, type, title, content, status, importance, source, metadata, created_at, updated_at FROM knowledge_entries ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${orderSql}, id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  return { items: result.rows, total: count.rows[0].total };
}

async function proxyKnowledge(pathname, options = {}) {
  const r = await fetch(`${KNOWLEDGE_SERVER_URL}${pathname}`, {
    ...options,
    signal: AbortSignal.timeout(120000),
    headers: {
      "Authorization": `Bearer ${MCP_API_KEY}`,
      "Content-Type": "application/json",
      ...(requestLang.getStore() ? { "X-Hipocampo-Lang": requestLang.getStore() } : {}),
      ...(options.headers || {})
    }
  });
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text || r.statusText }; }
  if (!r.ok) {
    const err = new Error(data?.error || `servidor do Hipocampo HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return data;
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
// Only signed-in requests get the large body limit; the login form needs a few bytes.
const bigJson = express.json({ limit: "4mb" }), smallJson = express.json({ limit: "2kb" });
app.use((req, res, next) => (validSession(cookies(req).knowledge_dashboard) ? bigJson : smallJson)(req, res, next));
app.use((req, _res, next) => requestLang.run(String(req.get("x-hipocampo-lang") || "").slice(0, 8), next));
// Writes must come from this page. Browsers always send Origin on cross-site POST/PATCH/DELETE.
app.use("/dashboard", (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || !req.headers.origin) return next();
  const expected = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  let host = "";
  try { host = new URL(req.headers.origin).host; } catch {}
  if (!host || host !== expected) return res.status(403).json({ error: "Origem não permitida." });
  next();
});
app.use((_req, res, next) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  next();
});

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "hipocampo-dashboard", database: "ok" });
  } catch (e) {
    console.error("Health check:", e instanceof Error ? e.message : e);
    res.status(503).json({ ok: false, database: "unavailable" });
  }
});

app.get("/app.css", (_req, res) => res.sendFile(path.join(__dirname, "app.css")));
app.get("/app.js", (_req, res) => res.sendFile(path.join(__dirname, "app.js")));
app.get("/i18n.js", (_req, res) => res.sendFile(path.join(__dirname, "i18n.js")));
app.use("/assets", express.static(path.join(__dirname, "assets")));

app.get(["/", "/dashboard"], (_req, res) => res.type("html").send(DASHBOARD_HTML));

app.post("/dashboard/login", (req, res) => {
  const key = String(req.body?.key || "");
  const wait = loginBlocked(req.ip);
  if (wait) {
    res.setHeader("Retry-After", String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Aguarde ${Math.ceil(wait / 60)} min e tente novamente.` });
  }
  if (!safeEqual(key, DASHBOARD_PASSWORD)) {
    recordLoginFailure(req.ip);
    return res.status(401).json({ error: "Senha inválida" });
  }
  loginFailures.delete(req.ip);
  res.setHeader("Set-Cookie", `knowledge_dashboard=${encodeURIComponent(makeSession())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${DASHBOARD_COOKIE_SECURE ? "; Secure" : ""}`);
  res.json({ ok: true });
});

app.post("/dashboard/logout", (_req, res) => {
  sessionEpoch = crypto.randomUUID();
  res.setHeader("Set-Cookie", "knowledge_dashboard=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
  res.json({ ok: true });
});

app.get("/dashboard/api/session", auth, (_req, res) => res.json({ ok: true }));

app.get("/dashboard/api/overview", auth, async (_req, res) => {
  try {
    const [summary, recent, byProject, byType, activity, review] = await Promise.all([
      pool.query(`SELECT count(*)::int AS total, count(DISTINCT project)::int AS projects, count(DISTINCT type)::int AS types, count(*) FILTER (WHERE status='active')::int AS active, count(*) FILTER (WHERE embedding IS NOT NULL)::int AS indexed, count(*) FILTER (WHERE status='archived')::int AS archived, count(*) FILTER (WHERE status='superseded')::int AS superseded, count(*) FILTER (WHERE status='active' AND updated_at >= now() - interval '7 days')::int AS updated_week FROM knowledge_entries`),
      pool.query(`SELECT id, title, project, type, importance, updated_at FROM knowledge_entries WHERE status='active' ORDER BY updated_at DESC LIMIT 8`),
      pool.query(`SELECT project, count(*) FILTER (WHERE status='active')::int AS count FROM knowledge_entries GROUP BY project ORDER BY count DESC, project LIMIT 12`),
      pool.query(`SELECT type, count(*)::int AS count FROM knowledge_entries GROUP BY type ORDER BY count DESC, type LIMIT 8`),
      pool.query(`
        WITH zone AS (SELECT coalesce((SELECT name FROM pg_timezone_names WHERE name = $1), 'UTC') AS tz),
        days AS (
          SELECT generate_series((now() AT TIME ZONE z.tz)::date - ($2::int - 1), (now() AT TIME ZONE z.tz)::date, interval '1 day')::date AS day
          FROM zone z
        )
        SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
          count(k.id) FILTER (WHERE (k.created_at AT TIME ZONE z.tz)::date = d.day)::int AS created,
          count(k.id) FILTER (WHERE (k.updated_at AT TIME ZONE z.tz)::date = d.day
            AND (k.created_at AT TIME ZONE z.tz)::date <> d.day)::int AS updated
        FROM days d CROSS JOIN zone z
        LEFT JOIN knowledge_entries k
          ON (k.created_at AT TIME ZONE z.tz)::date = d.day OR (k.updated_at AT TIME ZONE z.tz)::date = d.day
        GROUP BY d.day ORDER BY d.day`, [DASHBOARD_TIMEZONE, ACTIVITY_DAYS]),
      // Important decisions nobody touched for two months are the likeliest to be outdated.
      pool.query(`SELECT id, title, project, type, importance, updated_at FROM knowledge_entries
        WHERE status = 'active' AND importance >= 7 AND updated_at < now() - interval '60 days'
        ORDER BY importance DESC, updated_at ASC LIMIT 5`)
    ]);
    // Same signature the app writes on each chunk (app/src/chunk.js SOURCE_HASH). The app appends a
    // suffix for the context mode, so only the 32-character md5 prefix is compared here.
    const passages = await pool.query(`SELECT count(*)::int AS pending FROM knowledge_entries e
      WHERE NOT EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id
        AND left(c.source_hash, 32) = md5(e.project || '|' || e.type || '|' || e.title || '|' || coalesce(e.summary, '') || '|' || array_to_string(e.tags, ',') || E'\\n\\n' || e.content))`)
      .then((r) => r.rows[0].pending).catch(() => null);
    res.json({ ...summary.rows[0], passages_pending: passages, recent: recent.rows, byProject: byProject.rows, byType: byType.rows, activity: activity.rows, review: review.rows });
  } catch (e) { res.status(500).json({ error: e instanceof Error ? e.message : String(e) }); }
});

app.get("/dashboard/api/filters", auth, async (_req, res) => {
  try {
    const result = await pool.query("SELECT DISTINCT project, type FROM knowledge_entries ORDER BY project, type");
    res.json({ projects: [...new Set(result.rows.map(r => r.project))], types: [...new Set(result.rows.map(r => r.type))].sort() });
  } catch { res.status(503).json({ error: "Não foi possível carregar os filtros." }); }
});

app.get("/dashboard/api/knowledge", auth, async (req, res) => {
  try { res.json(await listKnowledge(req.query)); }
  catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
});

app.get("/dashboard/api/knowledge/:id", auth, async (req, res) => {
  try {
    const result = await pool.query(`SELECT id, project, type, title, content, status, importance, source, metadata, created_at, updated_at FROM knowledge_entries WHERE id=$1 LIMIT 1`, [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: "not_found" });
    const row = result.rows[0];
    // Succession links exist once the app (3.0+) has migrated the schema; older databases simply omit them.
    try {
      const links = await pool.query(`SELECT e.superseded_by, n.title AS superseded_by_title,
          coalesce((SELECT json_agg(json_build_object('id', o.id, 'title', o.title, 'updated_at', o.updated_at) ORDER BY o.updated_at DESC)
                    FROM knowledge_entries o WHERE o.superseded_by = e.id), '[]'::json) AS supersedes
        FROM knowledge_entries e LEFT JOIN knowledge_entries n ON n.id = e.superseded_by WHERE e.id = $1`, [req.params.id]);
      Object.assign(row, links.rows[0]);
    } catch {}
    try {
      const extra = await pool.query(`SELECT summary, tags, valid_from, verified_at, expires_at, retrieval_count, last_retrieved_at FROM knowledge_entries WHERE id = $1`, [req.params.id]);
      Object.assign(row, extra.rows[0]);
    } catch {}
    res.json(row);
  } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
});

// Semantic neighbours from the vectors already stored; does not load the model.
app.get("/dashboard/api/knowledge/:id/related", auth, async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 6, 12));
    const result = await pool.query(`
      SELECT k.id, k.project, k.type, k.title, k.importance, k.updated_at, 1 - (k.embedding <=> s.embedding) AS similarity
      FROM knowledge_entries s
      JOIN knowledge_entries k ON k.id <> s.id AND k.embedding IS NOT NULL AND k.status = 'active'
      WHERE s.id = $1 AND s.embedding IS NOT NULL
      ORDER BY k.embedding <=> s.embedding, k.id LIMIT $2`, [req.params.id, limit]);
    res.json({ results: result.rows.map(r => ({ ...r, similarity: Number(r.similarity) })) });
  } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
});

// Creating and editing go through the Hipocampo server so the BGE-M3 embeddings stay in sync.
app.post("/dashboard/api/knowledge", auth, async (req, res) => {
  try { res.status(201).json(await proxyKnowledge("/api/knowledge", { method: "POST", body: JSON.stringify(req.body) })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

app.patch("/dashboard/api/knowledge/:id", auth, async (req, res) => {
  try { res.json(await proxyKnowledge(`/api/knowledge/${encodeURIComponent(req.params.id)}`, { method: "PATCH", body: JSON.stringify(req.body) })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// The global rules sheet is built by the Hipocampo server: the same text the hook gives the agents.
app.get("/dashboard/api/rules", auth, async (_req, res) => {
  try { res.json(await proxyKnowledge("/api/rules")); }
  catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});
app.put("/dashboard/api/rules/:id", auth, async (req, res) => {
  try { res.json(await proxyKnowledge(`/api/rules/${encodeURIComponent(req.params.id)}`, { method: "PUT", body: JSON.stringify({ mode: req.body?.mode }) })); }
  catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// Deletion goes straight to the database. There is no external embedding to clean up: it lives in the row itself.
app.delete("/dashboard/api/knowledge/:id", auth, async (req, res) => {
  try {
    const result = await pool.query(`DELETE FROM knowledge_entries WHERE id=$1 RETURNING id`, [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: "not_found" });
    res.json({ ok: true, id: result.rows[0].id });
  } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
});

app.post("/dashboard/api/knowledge/:id/supersede", auth, async (req, res) => {
  try { res.json(await proxyKnowledge(`/api/knowledge/${encodeURIComponent(req.params.id)}/supersede`, { method: "POST", body: JSON.stringify({ supersededBy: req.body?.supersededBy }) })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Live status for the rail and the health screen: the memory API's own health report plus round-trip latency.
app.get("/dashboard/api/system", auth, async (_req, res) => {
  const started = performance.now();
  try {
    const r = await fetch(`${KNOWLEDGE_SERVER_URL}/health`, { headers: { Authorization: `Bearer ${MCP_API_KEY}` }, signal: AbortSignal.timeout(5000) });
    const health = await r.json().catch(() => ({}));
    res.json({ checked: true, ok: r.ok, latencyMs: Math.round(performance.now() - started), app: health });
  } catch {
    res.json({ checked: true, ok: false, latencyMs: null, app: null });
  }
});

// Instalação tab: the public server address for the prompt; the key only on demand, for the clipboard.
app.get("/dashboard/api/install", auth, (_req, res) => res.json({ url: KNOWLEDGE_PUBLIC_URL || null }));
app.get("/dashboard/api/install/key", auth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ key: MCP_API_KEY });
});

app.post("/dashboard/api/maintenance/embed-missing", auth, async (req, res) => {
  try { res.json(await proxyKnowledge("/api/maintenance/embed-missing", { method: "POST", body: JSON.stringify({ limit: Number(req.body?.limit) || 5 }) })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Plain export of the selected records (embeddings are derived data and stay in the database).
app.get("/dashboard/api/export", auth, async (req, res) => {
  try {
    const format = req.query.format === "md" ? "md" : "json";
    const { params, where } = libraryFilter(req.query);
    const result = await pool.query(`SELECT to_jsonb(k) - 'embedding' - 'search_vector' AS row FROM knowledge_entries k ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY k.project, k.updated_at DESC, k.id`, params);
    result.rows = result.rows.map((r) => r.row);
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Disposition", `attachment; filename="knowledge-${stamp}.${format}"`);
    res.setHeader("Cache-Control", "no-store");
    if (format === "json") return res.type("application/json").send(JSON.stringify({ exportedAt: new Date().toISOString(), total: result.rows.length, items: result.rows }, null, 2));
    const md = result.rows.map(r => [
      `## ${r.title}`, "",
      `- Projeto: ${r.project} · Tipo: ${r.type} · Status: ${r.status} · Importância: ${r.importance}/10`,
      `- Atualizada: ${new Date(r.updated_at).toISOString()} · ID: ${r.id}`,
      ...(r.source ? [`- Origem: ${r.source}`] : []),
      "", r.content, ""
    ].join("\n")).join("\n---\n\n");
    res.type("text/markdown").send(`# Hipocampo — exportação de ${stamp}\n\n${result.rows.length} memórias.\n\n${md}`);
  } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
});

// Whole-database backup: the same pg_dump -Fc file the optional deploy/backup.sh makes.
// Restore is validate first (upload + summary), then an explicit confirmation replaces everything.
app.get("/dashboard/api/backup", auth, (req, res) => backup.status(req, res));
// POST, so the Origin check covers it: a link from another site must not start a dump.
app.post("/dashboard/api/backup/export", auth, (_req, res) => backup.exportDump(res));
app.post("/dashboard/api/backup/validate", auth, (req, res) => backup.validateUpload(req, res));
app.post("/dashboard/api/backup/restore", auth, (req, res) => backup.restore(req, res));
app.post("/dashboard/api/backup/cancel", auth, (req, res) => backup.cancel(req, res));

// Curation queue computed by the Hipocampo server (lint, duplicates, contradictions, expiry).
app.get("/dashboard/api/review", auth, async (req, res) => {
  try {
    const query = new URLSearchParams();
    if (req.query.project) query.set("project", String(req.query.project));
    query.set("limit", String(Math.max(1, Math.min(Number(req.query.limit) || 200, 500))));
    res.json(await proxyKnowledge(`/api/review?${query}`, { method: "GET" }));
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Automatic curator of the Hipocampo server: status/history and a manual run.
app.get("/dashboard/api/curator", auth, async (_req, res) => {
  try { res.json(await proxyKnowledge("/api/curator", { method: "GET" })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/dashboard/api/curator/run", auth, async (_req, res) => {
  try { res.status(202).json(await proxyKnowledge("/api/curator/run", { method: "POST", body: "{}" })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// Recent searches by the hooks and the agents: what the memory answered to each message.
app.get("/dashboard/api/searches", auth, async (_req, res) => {
  try { res.json(await proxyKnowledge("/api/search-log?days=7&limit=30", { method: "GET" })); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

const server = app.listen(PORT, "0.0.0.0", () => console.log(`Painel do Hipocampo ouvindo em 0.0.0.0:${PORT}`));
// A 2 GB backup upload over a slow link takes longer than Node's 5-minute default.
server.requestTimeout = 35 * 60 * 1000;
