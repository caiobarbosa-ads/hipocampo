import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import pg from "pg";
import { z } from "zod";
import { env } from "@huggingface/transformers";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { createKnowledgeUpdater, createVectorRepair, createSupersede, publicColumns, isDay } from "./update.js";
import { ensureSchema } from "./schema.js";
import { createEmbedder } from "./embedding.js";
import { createChunkIndexer } from "./chunk.js";
import { createReranker } from "./rerank.js";
import { createRetriever } from "./retrieval.js";
import { createMemory, MemoryError } from "./memory.js";
import { MODE_TAGS } from "./rules.js";
import { createCurator, createLlm } from "./curator.js";
import { createHaiku, createHaikuReranker, createContextualizer, createQueryRewriter } from "./haiku.js";
import { TYPES, TYPE_NAMES, normalizeType, lintMemory, projectSlug, parseProjectAliases, folderProject } from "./quality.js";
import { compactResult } from "./search.js";
import { createLinks, isIdOrPrefix } from "./links.js";
import { createKeyExpander, createKeyIndexer } from "./keys.js";
import { MEMORY_LANGUAGE } from "./lang.js";
import { msg, languageFromRequest } from "./messages.js";
import { MCP_TEXT } from "./mcp-text.js";
const { Pool } = pg;

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const MCP_API_KEY = process.env.MCP_API_KEY;
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "Xenova/bge-m3";
const EMBEDDING_DTYPE = process.env.EMBEDDING_DTYPE || "q8";
const EMBEDDING_DIM = 1024;
// Claude Haiku 5.5 (haiku.js) does the language work when ANTHROPIC_API_KEY is set: reranking,
// passage context and curation. Without the key the server falls back to the local models.
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "";
const haiku = createHaiku({ apiKey: ANTHROPIC_API_KEY });
const off = (value) => ["0", "false", "off", "no"].includes(String(value).toLowerCase());
// RERANKER: "haiku" (default with a key), "local" (bge-reranker on this CPU) or "off".
const RERANKER_MODE = off(process.env.RERANKER ?? "on") ? "off"
  : String(process.env.RERANKER || "").toLowerCase() === "local" || !haiku ? "local" : "haiku";
const RERANKER_ENABLED = RERANKER_MODE !== "off";
const CONTEXTUAL_CHUNKS = Boolean(haiku) && !off(process.env.CONTEXTUAL_CHUNKS ?? "on");
// KEY_EXPANSION: the model writes keywords, synonyms and questions for each memory (keys.js).
const KEY_EXPANSION = Boolean(haiku) && !off(process.env.KEY_EXPANSION ?? "on");
// RERANK_LLM_MODEL tries another Claude model for reranking only (measure with npm run eval first);
// RERANK_VOTES asks it N times in parallel and averages, for a steadier order (costs N times more).
const RERANK_LLM_MODEL = process.env.RERANK_LLM_MODEL || haiku?.model;
const RERANK_VOTES = Math.max(1, Math.min(Math.floor(Number(process.env.RERANK_VOTES) || 3), 5));
const RERANK_MODEL = RERANKER_MODE === "haiku" ? RERANK_LLM_MODEL : process.env.RERANK_MODEL || "onnx-community/bge-reranker-v2-m3-ONNX";
const RERANK_DTYPE = process.env.RERANK_DTYPE || "q8";
// Haiku rereads many candidates in one call; the local cross-encoder pays per candidate.
const RERANK_CANDIDATES = Math.max(3, Math.min(Number(process.env.RERANK_CANDIDATES) || (RERANKER_MODE === "haiku" ? 25 : 16), 50));
const RERANK_MAX_LENGTH = Math.max(128, Math.min(Number(process.env.RERANK_MAX_LENGTH) || 256, 1024));
// Past this budget a search answers in RRF order instead of waiting for a slow CPU (0 = no limit).
const RERANK_BUDGET_MS = Math.max(0, Number(process.env.RERANK_BUDGET_MS ?? 8000) || 0);
// QUERY_REWRITE: when the reranker's best score stays below QUERY_REWRITE_BELOW (0 to 1), Haiku
// writes other phrasings of the question and the search reads their candidates too (retrieval.js).
const QUERY_REWRITE = RERANKER_MODE === "haiku" && !off(process.env.QUERY_REWRITE ?? "on");
const QUERY_REWRITE_BELOW = Math.max(0, Math.min(Number(process.env.QUERY_REWRITE_BELOW ?? 0.9) || 0, 1));

// Automatic curator (curator.js): nightly upkeep plus a local language model behind strict checks.
const CURATOR_ENABLED = !["0", "false", "off", "no"].includes(String(process.env.CURATOR || "on").toLowerCase());
// With Haiku the curator needs no local model; CURATOR_LLM_URL still points at a llama.cpp server if wanted.
const CURATOR_LLM_URL = process.env.CURATOR_LLM_URL || "";
const CURATOR_HOUR = Math.max(0, Math.min(23, Number(process.env.CURATOR_HOUR ?? 3) || 0));
const CURATOR_MAX_TASKS = Math.max(1, Math.min(Number(process.env.CURATOR_MAX_TASKS) || (haiku ? 40 : 8), 200));
const CURATOR_MAX_MINUTES = Math.max(5, Math.min(Number(process.env.CURATOR_MAX_MINUTES) || 150, 600));

// PROJECT_ALIASES="old=new,other=new": names agents invented for an existing project (kept out of git).
const PROJECT_ALIASES = parseProjectAliases(process.env.PROJECT_ALIASES);
const slug = (project) => (project ? projectSlug(project, PROJECT_ALIASES) || undefined : project);
// The project of whoever asks (home, state read): a folder named unlike its project still finds it.
// Writes keep the exact name, so a new project can still be created.
let known = { at: 0, names: [] };
// remote (the git origin repository name) is the second clue when the folder name says nothing.
async function homeProject(name, remote) {
  const own = slug(name);
  if (!own) return own;
  if (Date.now() - known.at > 60_000) {
    const { rows } = await pool.query("SELECT DISTINCT project FROM knowledge_entries WHERE status = 'active'");
    known = { at: Date.now(), names: rows.map((r) => r.project) };
  }
  const found = folderProject(own, known.names);
  if (known.names.includes(found) || !remote) return found;
  const other = folderProject(slug(remote) || "", known.names);
  return known.names.includes(other) ? other : found;
}
// Fast mode (the Claude Code prompt hook): one reranker vote, few candidates, no rewrite and a
// short budget; past it the search answers in RRF order and the hook shows nothing.
// The owner prefers right answers to speed: 10 s budget and effort medium (09/12/2026: Top3 97% and MRR 0.93 in 3.4 s, low 92% and 0.88).
const FAST_SEARCH = { votes: 1, rewrite: false, candidates: 25, effort: "medium", budgetMs: Math.max(500, Number(process.env.FAST_BUDGET_MS) || 10000) };

if (!DATABASE_URL) throw new Error("DATABASE_URL is not set.");
if (!MCP_API_KEY) throw new Error("MCP_API_KEY is not set.");

env.cacheDir = process.env.TRANSFORMERS_CACHE || "/data/models";
env.allowLocalModels = true;
env.allowRemoteModels = true;

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000
});
// An idle connection dropped by PostgreSQL (restart, network) must not crash the whole app.
pool.on("error", (error) => console.error("PostgreSQL (idle connection):", error.message));

const embedder = createEmbedder({ model: EMBEDDING_MODEL, dtype: EMBEDDING_DTYPE, dimensions: EMBEDDING_DIM });
const embed = embedder.embed;
const getExtractor = embedder.load;

function vectorLiteral(values) {
  return `[${values.join(",")}]`;
}

const RELATED_COLUMNS = "k.id, k.project, k.type, k.title, k.importance, k.updated_at";

const links = createLinks({ pool });

// Explicit links (citations by id and supersede chains) first, then embedding neighbours.
// Every row keeps the old fields (similarity included) and says why it is related.
async function relatedKnowledge({ id: given, limit = 6, project: rawProject }) {
  const project = slug(rawProject);
  const id = await links.resolveId(given);
  if (!id) return [];
  const max = Math.max(1, Math.min(Math.floor(Number(limit) || 6), 20));
  const source = (await pool.query("SELECT id, content FROM knowledge_entries WHERE id = $1", [id])).rows[0];
  if (!source) return [];
  const explicit = ((await links.linksOf([source])).get(id) || []).filter((l) => !project || l.project === project);
  const neighbours = await similarKnowledge({ id, limit: max, project });
  const sims = explicit.length
    ? new Map((await pool.query(
        `SELECT k.id, 1 - (k.embedding <=> s.embedding) AS similarity FROM knowledge_entries s JOIN knowledge_entries k ON k.id = ANY($2::uuid[])
         WHERE s.id = $1 AND s.embedding IS NOT NULL AND k.embedding IS NOT NULL`, [id, explicit.map((l) => l.id)])).rows.map((r) => [r.id, Number(r.similarity)]))
    : new Map();
  const seen = new Set(explicit.map((l) => l.id));
  return [
    ...explicit.map((l) => ({ ...l, similarity: sims.get(l.id) ?? null })),
    ...neighbours.filter((n) => !seen.has(n.id)).map((n) => ({ ...n, relation: "parecida" })),
  ].slice(0, Math.max(max, explicit.length));
}

async function similarKnowledge({ id, limit = 6, project }) {
  const params = [id, Math.max(1, Math.min(Math.floor(Number(limit) || 6), 20))];
  let filter = "";
  if (project) { params.push(project); filter = `AND k.project = $${params.length}`; }
  const result = await pool.query(
    `SELECT ${RELATED_COLUMNS}, 1 - (k.embedding <=> s.embedding) AS similarity
     FROM knowledge_entries s
     JOIN knowledge_entries k ON k.id <> s.id AND k.embedding IS NOT NULL AND k.status = 'active' ${filter}
     WHERE s.id = $1 AND s.embedding IS NOT NULL
     ORDER BY k.embedding <=> s.embedding, k.id LIMIT $2`,
    params
  );
  return result.rows.map(r => ({ ...r, similarity: Number(r.similarity) }));
}

// Accepts the full id or its first 8+ characters (memories cite each other as "decisão 0cf115d0").
async function getKnowledge(given, { withLinks = false } = {}) {
  const id = await links.resolveId(given);
  if (!id) return null;
  const result = await pool.query(
    `SELECT e.id, e.project, e.type, e.title, e.content, e.status, e.importance, e.source, e.metadata,
            e.summary, e.tags, e.valid_from, e.verified_at, e.expires_at, e.retrieval_count, e.last_retrieved_at,
            e.superseded_by, n.title AS superseded_by_title, e.created_at, e.updated_at,
            coalesce((SELECT json_agg(json_build_object('id', o.id, 'title', o.title, 'updated_at', o.updated_at) ORDER BY o.updated_at DESC)
                      FROM knowledge_entries o WHERE o.superseded_by = e.id), '[]'::json) AS supersedes
     FROM knowledge_entries e
     LEFT JOIN knowledge_entries n ON n.id = e.superseded_by
     WHERE e.id = $1`,
    [id]
  );
  const row = result.rows[0];
  if (!row || !withLinks) return row || null;
  return { ...row, links: (await links.linksOf([row])).get(row.id) || [] };
}

const chunks = createChunkIndexer({ pool, embed, contextualize: CONTEXTUAL_CHUNKS ? createContextualizer({ haiku }) : null });
const keys = KEY_EXPANSION ? createKeyIndexer({ pool, embed, expand: createKeyExpander({ haiku }) }) : null;
// One background indexing job at a time keeps CPU free for searches.
let chunkQueue = Promise.resolve();
function queueChunks(id) {
  chunkQueue = chunkQueue
    .then(() => chunks.indexEntry(id, { onlyIfStale: true }))
    .catch(error => console.error(`Passages of ${id} left pending:`, error instanceof Error ? error.message : error))
    .then(() => keys?.indexEntry(id, { onlyIfStale: true }))
    .catch(error => console.error(`Keywords of ${id} left pending:`, error instanceof Error ? error.message : error));
  return chunkQueue;
}
const reranker = RERANKER_MODE === "haiku" ? createHaikuReranker({ haiku, model: RERANK_LLM_MODEL, votes: RERANK_VOTES, effort: process.env.RERANK_EFFORT || "medium" })
  : RERANKER_MODE === "local" ? createReranker({ model: RERANK_MODEL, dtype: RERANK_DTYPE, maxLength: RERANK_MAX_LENGTH }) : null;
const search = createRetriever({
  pool, embed, reranker, candidates: RERANK_CANDIDATES, rerankBudgetMs: RERANK_BUDGET_MS,
  rewriter: QUERY_REWRITE ? createQueryRewriter({ haiku }) : null, rewriteBelow: QUERY_REWRITE_BELOW, lead: RERANKER_MODE === "local",
});
const supersede = createSupersede({ pool });

const updateKnowledgeRecord = createKnowledgeUpdater({ pool, embed });
// Fields that appear in the passage header (see chunk.js) also require rebuilding passages.
const HEADER_FIELDS = ["title", "content", "summary", "tags", "type", "project"];
async function updateKnowledge(id, patch, options) {
  if (patch.type !== undefined) {
    const type = normalizeType(patch.type);
    if (!type) throw new MemoryError(msg("write.unknown_type", { type: patch.type, types: TYPE_NAMES.join(", ") }));
    patch = { ...patch, type };
  }
  if (patch.project !== undefined) patch = { ...patch, project: slug(patch.project) || "global" };
  if (patch.content !== undefined) {
    const errors = lintMemory({ title: patch.title || "", content: patch.content, type: patch.type }).filter((p) => p.level === "error");
    if (errors.length) throw new MemoryError(errors.map((p) => p.message).join(" "), 422);
  }
  const row = await updateKnowledgeRecord(id, patch, options);
  if (row && HEADER_FIELDS.some((key) => patch[key] !== undefined)) queueChunks(id);
  // Warnings describe the record as it is now, so the agent can fix the rest in the same turn.
  return row ? { ...row, warnings: lintMemory(row).filter((p) => p.level === "warning") } : row;
}
const memory = createMemory({ pool, embed, updateKnowledge, supersede, onTextChange: queueChunks, slug: (p) => slug(p) || "" });
const writeKnowledge = (input, options) => memory.write(input, options);
const curator = createCurator({
  pool, memory, updateKnowledge, supersede,
  llm: !CURATOR_ENABLED ? null : haiku || (CURATOR_LLM_URL ? createLlm({ url: CURATOR_LLM_URL }) : null),
  maxTasks: CURATOR_MAX_TASKS, maxMinutes: CURATOR_MAX_MINUTES,
});
// Usage counts are bookkeeping: they never slow down or break a search.
const noteRetrieved = (ids) => memory.markRetrieved(ids).catch((error) => console.error("Usage count:", error.message));
const embedMissing = createVectorRepair({ pool, embed });

// Browsing without a query: agents resume a project by its latest or most important records.
async function listKnowledge({ project: rawProject, type, status = "active", order = "updated", limit = 20, offset = 0 }) {
  const project = slug(rawProject);
  const params = [];
  const where = [];
  if (project) { params.push(project); where.push(`project = $${params.length}`); }
  if (type) { params.push(type); where.push(`type = $${params.length}`); }
  if (status && status !== "all") { params.push(status); where.push(`status = $${params.length}`); }
  const orderSql = order === "importance" ? "importance DESC, updated_at DESC" : order === "created" ? "created_at DESC" : "updated_at DESC";
  params.push(limit, offset);
  const result = await pool.query(
    `SELECT id, project, type, title, left(content, 280) AS excerpt, length(content) > 280 AS truncated,
            status, importance, updated_at, count(*) OVER()::int AS total
     FROM knowledge_entries ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY ${orderSql}, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return {
    total: result.rows[0]?.total ?? 0,
    items: result.rows.map(({ total, ...row }) => row)
  };
}

// source "mcp" and "hook" are agents at work: they count as use and go to the search log. The
// REST route serves benchmarks and scripts, which must not inflate either.
// compact: short results (compactResult) without links; fast: the hooks' quick settings.
async function hybridSearch(rawInput, { source = "api" } = {}) {
  const { fast, compact, homeRemote, ...rest } = rawInput;
  const input = { ...(fast ? FAST_SEARCH : {}), ...rest, project: slug(rest.project), home: await homeProject(rest.home, homeRemote) };
  const type = input.type ? normalizeType(input.type) || input.type : undefined;
  const started = performance.now();
  const found = await search({ ...input, type });
  if (compact) {
    log(found);
    found.results = found.results.map((r) => compactResult(r, input.home));
    return found;
  }
  // Links of each result (memories it cites, that cite it, its newer or older versions).
  const linked = await links.linksOf(found.results).catch((error) => {
    console.error("Search links:", error.message);
    return new Map();
  });
  found.results = found.results.map((r) => ({ ...r, links: linked.get(r.id) || [] }));
  log(found);
  return found;

  function log({ results }) {
    if (source === "api") return;
    noteRetrieved(results.map((r) => r.id));
    pool.query(
      `INSERT INTO knowledge_search_log (source, query, project, home, result_ids, top_score, duration_ms) VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7)`,
      [source, input.query.slice(0, 500), input.project || null, input.home || null, results.map((r) => r.id),
        results[0]?.rerank_score ?? null, Math.round(performance.now() - started)],
    ).catch((error) => console.error("Search log:", error.message));
  }
}

// Opening a memory shortly after a search that returned it is the "click" of agent memory.
function noteOpened(id) {
  pool.query(
    `UPDATE knowledge_search_log SET opened_ids = array_append(opened_ids, $1::uuid)
     WHERE id = (SELECT id FROM knowledge_search_log WHERE $1::uuid = ANY(result_ids) AND at > now() - interval '30 minutes' ORDER BY at DESC LIMIT 1)
       AND NOT ($1::uuid = ANY(opened_ids))`, [id],
  ).catch((error) => console.error("Search log:", error.message));
}

const EXPECTED_AUTH = Buffer.from(`Bearer ${MCP_API_KEY}`);

function authorized(req) {
  const given = Buffer.from(String(req.headers.authorization || ""));
  return given.length === EXPECTED_AUTH.length && crypto.timingSafeEqual(given, EXPECTED_AUTH);
}

function auth(req, res, next) {
  if (!authorized(req)) return res.status(401).json({ error: "unauthorized" });
  next();
}

function errorBody(error) {
  return { error: error instanceof Error ? error.message : String(error), ...(error?.details || {}) };
}

const M = MCP_TEXT[MEMORY_LANGUAGE];
// Free text here would reach the dashboard's HTML and hide memories from search.
const STATUSES = ["active", "archived", "superseded"];
const WRITE_SCHEMA = {
  project: z.string().optional(),
  type: z.string().optional().describe(M.fields.type.replace("{types}", TYPE_NAMES.join(", "))),
  title: z.string().trim().min(2).max(300),
  content: z.string().trim().min(2),
  summary: z.string().trim().max(240).optional().describe(M.fields.summary),
  tags: z.array(z.string()).max(12).optional(),
  validFrom: z.string().optional().describe(M.fields.validFrom),
  expiresAt: z.string().optional().describe(M.fields.expiresAt),
  decision: z.string().optional().describe(M.fields.decision),
  status: z.enum(STATUSES).optional(),
  importance: z.number().int().min(1).max(10).optional(),
  source: z.string().max(500).optional().describe(M.fields.source),
  metadata: z.record(z.unknown()).optional()
};
const PATCH_SCHEMA = {
  project: z.string().optional(),
  type: z.string().optional(),
  title: z.string().trim().min(2).max(300).optional(),
  content: z.string().trim().min(2).optional(),
  summary: z.string().trim().max(240).optional(),
  tags: z.array(z.string()).max(12).optional(),
  validFrom: z.string().optional(),
  expiresAt: z.string().optional(),
  verified: z.boolean().optional(),
  status: z.enum(STATUSES).optional(),
  importance: z.number().int().min(1).max(10).optional(),
  source: z.string().max(500).optional(),
  metadata: z.record(z.unknown()).optional()
};
// API names (camelCase) to columns.
function patchInput({ validFrom, expiresAt, tags, ...patch }) {
  return {
    ...patch,
    ...(validFrom !== undefined ? { valid_from: validFrom } : {}),
    ...(expiresAt !== undefined ? { expires_at: expiresAt } : {}),
    ...(tags !== undefined ? { tags: tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) } : {})
  };
}
// A refused write (unknown type, too long) is an answer for the agent, not a transport failure.
async function toolCall(run) {
  try {
    return asToolResult(await run());
  } catch (error) {
    if (error instanceof MemoryError || error?.status) return asToolResult(errorBody(error));
    throw error;
  }
}

function asToolResult(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }]
  };
}

// Sent to every MCP client at connection: Claude Code puts it in the system prompt, so the rules
// of use do not depend on each machine's CLAUDE.md.
const MCP_INSTRUCTIONS = M.instructions.join("\n");
// One version for the package, the MCP server and the release tag.
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function buildMcpServer() {
  const server = new McpServer({
    name: "hipocampo",
    version: PACKAGE_VERSION
  }, { instructions: MCP_INSTRUCTIONS });

  server.tool(
    "knowledge_search",
    M.tools.knowledge_search,
    {
      query: z.string().trim().min(2).max(2000),
      home: z.string().optional().describe(M.fields.home),
      project: z.string().optional().describe(M.fields.project),
      type: z.string().optional(),
      limit: z.number().int().min(1).max(20).optional(),
      includeGlobal: z.boolean().optional(),
      asOf: z.string().refine(isDay).optional().describe(M.fields.asOf),
      detail: z.enum(["compact", "full"]).optional().describe(M.fields.detail)
    },
    async ({ detail, ...input }) => asToolResult((await hybridSearch({ ...input, compact: detail !== "full" }, { source: "mcp" })).results)
  );

  server.tool(
    "knowledge_get",
    M.tools.knowledge_get,
    { id: z.string().trim().refine(isIdOrPrefix, { error: () => msg("error.id_format") }) },
    async ({ id }) => toolCall(async () => {
      const row = await getKnowledge(id, { withLinks: true });
      if (row) { noteRetrieved([row.id]); noteOpened(row.id); }
      return row ?? { error: "not_found" };
    })
  );

  server.tool(
    "knowledge_list",
    M.tools.knowledge_list,
    {
      project: z.string().optional(),
      type: z.string().optional(),
      status: z.string().optional(),
      order: z.enum(["updated", "importance", "created"]).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      offset: z.number().int().min(0).optional()
    },
    async (input) => asToolResult(await listKnowledge(input))
  );

  server.tool(
    "knowledge_related",
    M.tools.knowledge_related,
    {
      id: z.string().trim().refine(isIdOrPrefix, { error: () => msg("error.id_format") }),
      project: z.string().optional(),
      limit: z.number().int().min(1).max(20).optional()
    },
    async (input) => toolCall(() => relatedKnowledge(input))
  );

  server.tool(
    "knowledge_supersede",
    M.tools.knowledge_supersede,
    {
      id: z.string().uuid().describe(M.fields.oldId),
      supersededBy: z.string().uuid().describe(M.fields.supersededBy)
    },
    async ({ id, supersededBy }) => asToolResult(await supersede(id, supersededBy))
  );

  server.tool(
    "knowledge_write",
    M.tools.knowledge_write,
    WRITE_SCHEMA,
    async (input) => toolCall(() => writeKnowledge(input))
  );

  server.tool(
    "knowledge_update",
    M.tools.knowledge_update,
    { id: z.string().uuid(), ...PATCH_SCHEMA },
    async ({ id, ...patch }) => toolCall(async () => (await updateKnowledge(id, patchInput(patch))) ?? { error: "not_found" })
  );

  server.tool(
    "knowledge_state",
    M.tools.knowledge_state,
    {
      project: z.string().trim().min(1),
      content: z.string().trim().min(2).optional(),
      title: z.string().trim().min(2).max(300).optional(),
      summary: z.string().trim().max(240).optional()
    },
    async (input) => toolCall(() => memory.state(input))
  );

  server.tool(
    "knowledge_review",
    M.tools.knowledge_review,
    {
      project: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional()
    },
    async (input) => toolCall(() => memory.review(input))
  );

  return server;
}

const app = express();
app.disable("x-powered-by");
// Bodies are parsed only for requests that carry the key: anyone else gets 401 without the work.
const parseJson = express.json({ limit: "4mb" });
app.use((req, res, next) => (authorized(req) ? parseJson(req, res, next) : next()));
app.use(languageFromRequest);

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    // Without the key, only what a health check needs: no configuration, usage or error details.
    if (!authorized(req)) return res.json({ ok: true, service: "hipocampo", database: "ok", modelReady: embedder.ready });
    const chunksPending = await chunks.pendingCount().catch(() => null);
    const keysPending = keys ? await keys.pendingCount().catch(() => null) : null;
    res.json({
      ok: true,
      service: "hipocampo",
      memoryLanguage: MEMORY_LANGUAGE,
      database: "ok",
      embeddings: "local",
      modelReady: embedder.ready,
      searchStrategy: reranker ? "rrf+rerank" : "rrf",
      retrievalUnits: "passages",
      chunksPending,
      keyExpansion: KEY_EXPANSION,
      keysPending,
      queryRewrite: QUERY_REWRITE ? { below: QUERY_REWRITE_BELOW } : false,
      rerankerModel: reranker ? RERANK_MODEL : null,
      reranker: RERANKER_MODE,
      contextualChunks: CONTEXTUAL_CHUNKS,
      haiku: haiku ? { model: haiku.model, calls: haiku.stats.calls, failures: haiku.stats.failures, inputTokens: haiku.stats.inputTokens, outputTokens: haiku.stats.outputTokens, lastError: haiku.stats.lastError } : null,
      rerankerReady: reranker ? reranker.ready : false,
      rerankCandidates: RERANK_CANDIDATES,
      rerankVotes: RERANKER_MODE === "haiku" ? RERANK_VOTES : null,
      rerankMaxLength: RERANK_MAX_LENGTH,
      rerankBudgetMs: RERANK_BUDGET_MS,
      curator: CURATOR_ENABLED ? { hour: CURATOR_HOUR, llm: haiku ? haiku.model : CURATOR_LLM_URL || null, running: curator.running } : "off",
      embeddingModel: EMBEDDING_MODEL,
      embeddingDtype: EMBEDDING_DTYPE,
      embeddingDimensions: EMBEDDING_DIM,
      mcpRevision: "hooks-home-2026-12-09"
    });
  } catch (error) {
    console.error("Health check:", error instanceof Error ? error.message : error);
    res.status(503).json({ ok: false, database: "unavailable" });
  }
});

app.post("/api/search", auth, async (req, res) => {
  try {
    const input = z.object({
      query: z.string().trim().min(2).max(2000),
      project: z.string().optional(),
      home: z.string().optional(),
      homeRemote: z.string().max(200).optional(),
      type: z.string().optional(),
      limit: z.number().int().min(1).max(20).optional(),
      includeGlobal: z.boolean().optional(),
      asOf: z.string().refine(isDay).optional(),
      fast: z.boolean().optional(),
      compact: z.boolean().optional(),
      // "hook": an agent's hook searched, so it counts as use and goes to the search log.
      origin: z.enum(["hook"]).optional(),
      // Benchmarks only: false turns the keyword/question signal (keys) or the query rewrite off to compare both ways.
      keys: z.boolean().optional(),
      rewrite: z.boolean().optional(),
      // Benchmarks only: try other reranker settings on one deploy, without a restart.
      candidates: z.number().int().min(3).max(50).optional(),
      votes: z.number().int().min(1).max(5).optional(),
      rewriteBelow: z.number().min(0).max(1).optional(),
      effort: z.enum(["low", "medium", "high"]).optional()
    }).parse(req.body);

    const started = performance.now();
    const { origin, ...query } = input;
    const { results, ranking, timings } = await hybridSearch(query, { source: origin || "api" });
    res.json({ results, strategy: ranking, durationMs: Math.round(performance.now() - started), timings });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/knowledge", auth, async (req, res) => {
  try {
    const input = z.object(WRITE_SCHEMA).parse(req.body);
    const result = await writeKnowledge(input, { requireDecision: Boolean(input.decision) });
    res.status(result.action === "created" ? 201 : 200).json(result);
  } catch (error) {
    res.status(error.status || 400).json(errorBody(error));
  }
});

app.get("/api/review", auth, async (req, res) => {
  try {
    const { project, limit } = z.object({ project: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).parse(req.query);
    res.json(await memory.review({ project, limit }));
  } catch (error) {
    res.status(error.status || 400).json(errorBody(error));
  }
});


// Same answer as knowledge_state without content: used by the Claude Code SessionStart hook.
app.get("/api/state/:project", auth, async (req, res) => {
  try {
    const remote = z.string().max(200).optional().parse(req.query.remote || undefined);
    const project = await homeProject(z.string().trim().min(1).max(120).parse(req.params.project), remote);
    res.json(await memory.state({ project }));
  } catch (error) {
    res.status(error.status || 400).json(errorBody(error));
  }
});

// The global rules sheet: the knowledge-rules hook uses `text`, the dashboard the whole answer.
app.get("/api/rules", auth, async (_req, res) => {
  try { res.json(await memory.rules()); }
  catch (error) { res.status(error.status || 500).json(errorBody(error)); }
});
app.put("/api/rules/:id", auth, async (req, res) => {
  try {
    const { id, mode } = z.object({ id: z.string().uuid(), mode: z.enum(Object.keys(MODE_TAGS)) }).parse({ id: req.params.id, mode: req.body?.mode });
    res.json(await memory.setRule(id, mode));
  } catch (error) {
    res.status(error.status || 400).json(errorBody(error));
  }
});

// Files of the new-PC installer (Instalação tab): install.mjs, the hooks and the memory rules.
// In the image they sit in /integrations (compose additional context); in the repo, two folders up as well.
const INSTALL_DIR = new URL("../../integrations/claude-code/", import.meta.url);
const INSTALL_FILES = new Set(["install.mjs", "knowledge-lib.mjs", "knowledge-session-start.mjs", "knowledge-rules.mjs", "knowledge-prompt.mjs", "knowledge-stop.mjs", "regras-knowledge.md"]);
app.get("/api/install/:name", auth, (req, res) => {
  if (!INSTALL_FILES.has(req.params.name)) return res.status(404).json({ error: "not found" });
  try {
    // The memory rules go out in the memory language (regras-knowledge.es.md, .en.md; pt is the plain file).
    const name = req.params.name === "regras-knowledge.md" && MEMORY_LANGUAGE !== "pt" ? `regras-knowledge.${MEMORY_LANGUAGE}.md` : req.params.name;
    res.type("text/plain; charset=utf-8").send(fs.readFileSync(new URL(name, INSTALL_DIR), "utf8"));
  } catch {
    res.status(404).json({ error: "installer files missing from this build" });
  }
});

// MCP searches and what was opened afterwards (questions and ids only), to build evaluation cases.
app.get("/api/search-log", auth, async (req, res) => {
  try {
    const { days, limit, opened } = z.object({
      days: z.coerce.number().int().min(1).max(365).optional(),
      limit: z.coerce.number().int().min(1).max(2000).optional(),
      opened: z.enum(["1", "0"]).optional()
    }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT l.id, l.at, l.source, l.query, l.project, l.home, l.result_ids, l.top_score, l.duration_ms, l.opened_ids,
         (SELECT coalesce(json_agg(json_build_object('id', e.id, 'title', e.title, 'project', e.project, 'type', e.type)
            ORDER BY array_position(l.result_ids, e.id)), '[]') FROM knowledge_entries e WHERE e.id = ANY(l.result_ids)) AS memories
       FROM knowledge_search_log l WHERE l.at > now() - make_interval(days => $1)
       ${opened === "1" ? "AND cardinality(l.opened_ids) > 0" : ""}
       ORDER BY l.at DESC LIMIT $2`, [days ?? 30, limit ?? 500]);
    res.json({ results: rows });
  } catch (error) {
    res.status(error.status || 400).json(errorBody(error));
  }
});

app.get("/api/types", auth, (_req, res) => res.json({ types: TYPES }));

app.get("/api/curator", auth, async (_req, res) => {
  try {
    res.json({ enabled: CURATOR_ENABLED, hour: CURATOR_HOUR, maxTasks: CURATOR_MAX_TASKS, maxMinutes: CURATOR_MAX_MINUTES, ...(await curator.status()) });
  } catch (error) {
    res.status(500).json(errorBody(error));
  }
});

// Starts a run in the background; the result appears in GET /api/curator when it ends.
app.post("/api/curator/run", auth, (_req, res) => {
  if (!CURATOR_ENABLED) return res.status(409).json({ error: msg("error.curator_off") });
  const already = curator.running;
  curator.run({ reason: "manual" }).catch((error) => console.error("Curator:", error.message));
  res.status(202).json({ started: !already, running: true });
});

app.get("/api/knowledge/:id", auth, async (req, res) => {
  try {
    if (!isIdOrPrefix(req.params.id)) return res.status(400).json({ error: msg("error.bad_id") });
    const row = await getKnowledge(req.params.id, { withLinks: true });
    if (!row) return res.status(404).json({ error: "not_found" });
    res.json(row);
  } catch (error) {
    res.status(error?.status || 500).json(errorBody(error));
  }
});

app.get("/api/knowledge/:id/related", auth, async (req, res) => {
  try {
    const input = z.object({
      id: z.string().refine(isIdOrPrefix, { error: () => msg("error.bad_id") }),
      project: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(20).optional()
    }).parse({ ...req.query, id: req.params.id });
    res.json({ results: await relatedKnowledge(input) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.patch("/api/knowledge/:id", auth, async (req, res) => {
  try {
    // expectedUpdatedAt: the dashboard refuses to overwrite an edit saved by someone else meanwhile.
    const { expectedUpdatedAt, ...patch } = z.object({ ...PATCH_SCHEMA, expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() }).parse(req.body);
    const row = await updateKnowledge(req.params.id, patchInput(patch), { expectedUpdatedAt });
    if (!row) return res.status(404).json({ error: "not_found" });
    res.json(row);
  } catch (error) {
    res.status(error.status || 400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/knowledge/:id/supersede", auth, async (req, res) => {
  try {
    const { id, supersededBy } = z.object({ id: z.string().uuid(), supersededBy: z.string().uuid() })
      .parse({ id: req.params.id, supersededBy: req.body?.supersededBy });
    res.json(await supersede(id, supersededBy));
  } catch (error) {
    res.status(error.status || 400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// Whole-memory vectors first, then passages; the panel calls this repeatedly until nothing remains.
app.post("/api/maintenance/embed-missing", auth, async (req, res) => {
  try {
    const { limit = 5 } = z.object({ limit: z.number().int().min(1).max(50).optional() }).parse(req.body || {});
    const vectors = await embedMissing({ limit });
    const passages = vectors.remaining ? { indexed: 0, failed: 0, remaining: await chunks.pendingCount() }
      : await chunks.indexPending({ limit });
    res.json({
      repaired: vectors.repaired + passages.indexed,
      skipped: vectors.skipped + passages.failed,
      remaining: vectors.remaining + passages.remaining,
      vectorsRemaining: vectors.remaining,
      passagesRemaining: passages.remaining
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.all("/mcp", auth, async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP error:", error);
    if (!res.headersSent) res.status(500).json({ error: "mcp_error" });
  }
});

await ensureSchema(pool, { dimensions: EMBEDDING_DIM });

const httpServer = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Hipocampo listening on 0.0.0.0:${PORT} (memories in ${MEMORY_LANGUAGE}).`);
});
// Node closes idle keep-alive sockets after 5 s; MCP clients that reuse a socket at that edge
// get ECONNRESET on a write (seen several times on 13/11/2026). Keep idle sockets longer than
// any client does, and the header timeout above it, as Node requires.
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;

// Background maintenance: build passages for existing memories (first run after upgrading,
// or after the model was unavailable), then keep the reranker warm for the first search.
let backfilling = false;
async function backfillPassages() {
  if (backfilling) return;
  backfilling = true;
  try {
    for (;;) {
      const { indexed, remaining } = await chunks.indexPending({ limit: 10 });
      if (!remaining || !indexed) break;
      console.log(`Passages indexed: ${remaining} memories left.`);
    }
    // Then the keywords and questions of each memory (one Haiku call per memory).
    while (keys) {
      const { indexed, remaining } = await keys.indexPending({ limit: 10 });
      if (!remaining || !indexed) break;
      console.log(`Keywords generated: ${remaining} memories left.`);
    }
  } catch (error) {
    console.error("Passage indexing stopped:", error instanceof Error ? error.message : error);
  } finally {
    backfilling = false;
  }
}

getExtractor()
  .then(async () => {
    console.log("BGE-M3 pronto para embeddings.");
    await backfillPassages();
    if (reranker) await reranker.load().then(() => console.log("Reranker ready."));
  })
  .catch((error) => console.error("Failed to load models:", error));
setInterval(() => { if (embedder.ready) backfillPassages(); }, 10 * 60 * 1000).unref();
if (CURATOR_ENABLED) curator.schedule({ hour: CURATOR_HOUR });
