import crypto from "node:crypto";
import { publicColumns, checkDates } from "./update.js";
import {
  TYPES, TYPE_NAMES, EPISODE_DAYS, normalizeType, isLegacyType, lintMemory, deriveSummary, normalizeTags, conflictingFacts,
  citesEachOther, LENGTH_SPLIT, projectSlug, similarProjects,
} from "./quality.js";
import { buildSheet, MODE_TAGS } from "./rules.js";
import { msg } from "./messages.js";
import { MEMORY_LANGUAGE } from "./lang.js";

const DAY = 86400000;
const vectorLiteral = (values) => `[${values.join(",")}]`;
const NEIGHBOR_COLUMNS = "k.id, k.project, k.type, k.title, k.summary, k.importance, k.updated_at";

export class MemoryError extends Error {
  constructor(message, status = 400, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Writing follows the consolidation protocol of agent memories such as Mem0: before adding,
// look at the closest existing memories and decide create / update / supersede / noop.
// The server has no model, so it does not decide: when a neighbour is too close, it returns
// the candidates and the writing agent chooses explicitly.
export function createMemory({
  pool, embed, updateKnowledge, supersede, onTextChange = () => {},
  decisionSimilarity = 0.88, similarSimilarity = 0.75, slug = projectSlug,
}) {
  function prepare(input) {
    const type = normalizeType(input.type);
    if (!type) throw new MemoryError(msg("write.unknown_type", { type: input.type, types: TYPE_NAMES.join(", ") }), 400, { types: TYPES });
    const fields = {
      project: slug(input.project) || "global",
      type,
      title: input.title.trim(),
      content: input.content.trim(),
      summary: (input.summary || "").trim() || deriveSummary(input.content),
      tags: normalizeTags(input.tags),
      valid_from: input.validFrom || null,
      expires_at: input.expiresAt || (type === "episodio" ? new Date(Date.now() + EPISODE_DAYS * DAY).toISOString() : null),
    };
    checkDates(fields);
    const problems = lintMemory({ ...fields, summary: input.summary });
    const errors = problems.filter((p) => p.level === "error");
    if (errors.length) throw new MemoryError(errors.map((p) => p.message).join(" "), 422, { problems });
    return { fields, warnings: problems.filter((p) => p.level === "warning") };
  }

  async function neighbors(vector, project, { limit = 5, exclude = null } = {}) {
    const { rows } = await pool.query(
      `SELECT ${NEIGHBOR_COLUMNS}, 1 - (k.embedding <=> $1::vector) AS similarity
       FROM knowledge_entries k
       WHERE k.embedding IS NOT NULL AND k.status = 'active' AND (k.project = $2 OR k.project = 'global')
         AND ($4::uuid IS NULL OR k.id <> $4::uuid)
       ORDER BY k.embedding <=> $1::vector, k.id LIMIT $3`,
      [vectorLiteral(vector), project, limit, exclude],
    );
    return rows.map((r) => ({ ...r, similarity: Math.round(Number(r.similarity) * 1000) / 1000 }));
  }

  async function insert(fields, vector, input) {
    const { rows } = await pool.query(
      `INSERT INTO knowledge_entries
        (id, project, type, title, content, status, importance, source, metadata, embedding,
         summary, tags, valid_from, expires_at, verified_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::vector,$11,$12::text[],$13::date,$14::timestamptz, now())
       RETURNING ${publicColumns}`,
      [
        crypto.randomUUID(), fields.project, fields.type, fields.title, fields.content, input.status || "active",
        input.importance ?? 5, input.source || null, JSON.stringify(input.metadata || {}), vectorLiteral(vector),
        fields.summary, fields.tags, fields.valid_from, fields.expires_at,
      ],
    );
    onTextChange(rows[0].id);
    return rows[0];
  }

  // An update only touches what the caller actually sent (derived defaults would erase data).
  const patchFrom = (fields, input) => ({
    title: fields.title,
    content: fields.content,
    type: input.type ? fields.type : undefined,
    project: input.project ? fields.project : undefined,
    summary: input.summary ? fields.summary : undefined,
    tags: input.tags ? fields.tags : undefined,
    valid_from: input.validFrom || undefined,
    expires_at: input.expiresAt || undefined,
    status: input.status, importance: input.importance, source: input.source, metadata: input.metadata,
  });

  // One state per project: saves of the same project's state wait for each other.
  // shortcut: an in-process queue, enough for the single app container; several app replicas would need a database lock.
  const queues = new Map();
  function oneAtATime(key, fn) {
    const run = (queues.get(key) || Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
  }

  // decision: undefined (ask when needed) | "create" | "noop" | "update:<id>" | "supersede:<id>".
  async function write(input, options) {
    if (normalizeType(input.type) === "estado" && !String(input.decision || "").trim())
      return oneAtATime(slug(input.project) || "global", () => writeNow(input, options));
    return writeNow(input, options);
  }

  async function writeNow(input, { requireDecision = true } = {}) {
    const { fields, warnings } = prepare(input);
    const decision = String(input.decision || "").trim();
    const [verb, rawTarget] = decision.split(":");
    const target = rawTarget?.toLowerCase();
    if (decision && !["create", "noop", "update", "supersede"].includes(verb))
      throw new MemoryError(msg("write.bad_decision"));
    if ((verb === "update" || verb === "supersede") && !/^[0-9a-f-]{36}$/i.test(target || ""))
      throw new MemoryError(msg("write.decision_id", { verb }));

    if (verb === "noop") return { action: "noop", warnings };
    if (verb === "update") {
      const row = await updateKnowledge(target, patchFrom(fields, input));
      if (!row) throw new MemoryError(msg("error.not_found"), 404);
      return { action: "updated", ...row, warnings };
    }

    if (fields.project !== "global") {
      // A slug nobody used yet is often a guess at an existing project's name.
      const { rows: known } = await pool.query("SELECT DISTINCT project FROM knowledge_entries WHERE status = 'active'");
      const names = known.map((r) => r.project);
      if (!names.includes(fields.project)) {
        const like = similarProjects(fields.project, names);
        const params = { project: fields.project, like: like.join(", ") };
        warnings.push({ level: "warning", code: "new_project", message: msg(like.length ? "write.new_project_like" : "write.new_project", params), params });
      }
    }
    const vector = await embed(`${fields.title}\n\n${fields.content}`);
    const near = await neighbors(vector, fields.project);
    // Only one state per project: writing another one is always an update of the existing.
    if (fields.type === "estado" && !decision) {
      const { rows } = await pool.query(
        "SELECT id, title FROM knowledge_entries WHERE project = $1 AND type = 'estado' AND status = 'active' ORDER BY updated_at DESC LIMIT 1",
        [fields.project],
      );
      if (rows[0]) {
        const row = await updateKnowledge(rows[0].id, patchFrom(fields, input));
        return { action: "updated", ...row, warnings };
      }
    }
    if (verb === "supersede") {
      // Check the target before saving, so a wrong id does not leave a stray new memory behind.
      const { rows } = await pool.query("SELECT id FROM knowledge_entries WHERE id = $1", [target]);
      if (!rows[0]) throw new MemoryError(msg("error.not_found"), 404);
    }
    const closest = near[0];
    if (!decision && requireDecision && closest && closest.similarity >= decisionSimilarity) {
      return {
        action: "needs_decision",
        message: msg("write.needs_decision", { similarity: closest.similarity }),
        candidates: near.filter((n) => n.similarity >= similarSimilarity),
        warnings,
      };
    }
    const row = await insert(fields, vector, input);
    let superseded = null;
    if (verb === "supersede") superseded = await supersede(target, row.id);
    return {
      action: "created",
      ...row,
      superseded: superseded ? { id: superseded.id, title: superseded.title } : undefined,
      similar: near.filter((n) => n.similarity >= similarSimilarity),
      warnings,
    };
  }

  // The project's single "where we are" record, overwritten at the end of each session.
  async function state(input) {
    const name = slug(input.project) || "global";
    return input.content === undefined ? stateNow(input, name) : oneAtATime(name, () => stateNow(input, name));
  }

  async function stateNow({ content, title, summary }, name) {
    const { rows } = await pool.query(
      `SELECT ${publicColumns} FROM knowledge_entries WHERE project = $1 AND type = 'estado' AND status = 'active'
       ORDER BY updated_at DESC LIMIT 1`, [name],
    );
    if (content === undefined) {
      const recent = await pool.query(
        `SELECT id, type, title, summary, updated_at FROM knowledge_entries
         WHERE project = $1 AND status = 'active' AND type <> 'estado'
         ORDER BY (type IN ('regra', 'decisao', 'armadilha')) DESC, importance DESC, updated_at DESC LIMIT 12`, [name],
      );
      // Kept for hooks installed before the rules had their own sheet (rules() below). Global rules tagged "sempre" (how to work with the owner) go to every session, whatever the project.
      const always = await pool.query(
        `SELECT id, title, content FROM knowledge_entries
         WHERE project = 'global' AND status = 'active' AND type = 'regra' AND 'sempre' = ANY(tags)
         ORDER BY importance DESC, updated_at DESC LIMIT 8`,
      );
      return { project: name, state: rows[0] || null, essentials: recent.rows, always: always.rows };
    }
    const fields = { type: "estado", project: name, title: title || msg("state.title", { project: name }, MEMORY_LANGUAGE), content, summary };
    if (rows[0]) {
      const { fields: clean, warnings } = prepare({ ...fields, title: title || rows[0].title });
      const row = await updateKnowledge(rows[0].id, { content: clean.content, title: clean.title, summary: clean.summary });
      return { action: "updated", ...row, warnings };
    }
    return write({ ...fields, decision: "create" });
  }

  // The global rules sheet, with every active global rule and how it travels (rules.js).
  async function rules() {
    const { rows } = await pool.query(
      `SELECT id, title, summary, content, tags FROM knowledge_entries
       WHERE project = 'global' AND status = 'active' AND type = 'regra' ORDER BY importance DESC, created_at DESC, id`,
    );
    return buildSheet(rows);
  }

  async function setRule(id, mode) {
    const { rows } = await pool.query(
      "SELECT tags, updated_at FROM knowledge_entries WHERE id = $1 AND project = 'global' AND status = 'active' AND type = 'regra'", [id],
    );
    if (!rows[0]) throw new MemoryError(msg("error.not_found"), 404);
    const kept = (rows[0].tags || []).filter((tag) => !Object.values(MODE_TAGS).includes(tag));
    await updateKnowledge(id, { tags: [MODE_TAGS[mode], ...kept].filter(Boolean) }, { expectedUpdatedAt: rows[0].updated_at });
    return rules();
  }

  // Curation queue: everything that needs a human or agent decision, with a suggested action.
  async function review({ project, limit = 60 } = {}) {
    const params = [];
    let scope = "";
    if (project) { params.push(slug(project)); scope = `AND project = $${params.length}`; }
    const { rows } = await pool.query(
      `SELECT id, project, type, title, content, summary, metadata, importance, created_at, updated_at, verified_at, expires_at,
              retrieval_count, last_retrieved_at, embedding IS NOT NULL AS has_vector
       FROM knowledge_entries WHERE status = 'active' ${scope} ORDER BY updated_at DESC LIMIT 2000`, params,
    );
    const issues = [];
    // Lint problems bring their own message; the queue's own kinds are issue.<kind> and fix.<kind>.
    const push = (kind, severity, entries, params = {}, message = msg(`issue.${kind}`, params)) =>
      issues.push({ kind, severity, ids: entries.map((e) => e.id), titles: entries.map((e) => e.title), project: entries[0].project, message, suggestion: msg(`fix.${kind}`, params) });
    const now = Date.now();
    const states = new Map();
    for (const e of rows) {
      const lint = lintMemory(e);
      for (const p of lint) {
        if (p.code === "no_date") continue; // Too common to be useful in the queue; shown in the editor.
        // Between LENGTH_WARN and LENGTH_SPLIT a memory on one subject is fine (the writer was
        // warned already); mixed subjects show up as many_subjects.
        if (p.code === "long" && e.content.length < LENGTH_SPLIT) continue;
        const severity = ["too_long", "many_subjects", "instruction"].includes(p.code) ? "alta" : "media";
        push(p.code, severity, [e], p.params, p.message);
      }
      if (isLegacyType(e.type))
        push("legacy_type", "baixa", [e], { type: e.type, to: normalizeType(e.type) || "?", types: TYPE_NAMES.join(", ") });
      if (e.type === "episodio" && e.expires_at && new Date(e.expires_at).getTime() < now)
        push("expired_episode", "media", [e]);
      if (!["estado", "episodio"].includes(e.type) && now - new Date(e.verified_at || e.updated_at).getTime() > 90 * DAY)
        push("unverified", "baixa", [e]);
      if (!e.retrieval_count && now - new Date(e.created_at).getTime() > 60 * DAY)
        push("never_used", "baixa", [e]);
      if (!e.has_vector) push("no_vector", "media", [e]);
      if (e.type === "estado") states.set(e.project, [...(states.get(e.project) || []), e]);
    }
    for (const [, list] of states) if (list.length > 1)
      push("many_states", "alta", list);

    // Near duplicates and possible contradictions inside the same project.
    const pairParams = [...params];
    const { rows: pairs } = await pool.query(
      `SELECT a.id AS a, b.id AS b, 1 - (a.embedding <=> b.embedding) AS similarity
       FROM knowledge_entries a JOIN knowledge_entries b
         ON a.id < b.id AND a.project = b.project AND b.status = 'active' AND b.embedding IS NOT NULL
       WHERE a.status = 'active' AND a.embedding IS NOT NULL ${scope.replace("project", "a.project")}
         AND 1 - (a.embedding <=> b.embedding) >= 0.8
       ORDER BY similarity DESC LIMIT 200`, pairParams,
    );
    const byId = new Map(rows.map((e) => [e.id, e]));
    for (const pair of pairs) {
      const a = byId.get(pair.a), b = byId.get(pair.b);
      if (!a || !b || a.type === "estado" || b.type === "estado") continue;
      const similarity = Math.round(Number(pair.similarity) * 1000) / 1000;
      if (similarity >= 0.9) {
        push("duplicate", "alta", [a, b], { similarity });
        continue;
      }
      const conflict = citesEachOther(a, b) ? [] : conflictingFacts(a.content, b.content);
      if (conflict.length)
        push("conflict", "media", [a, b], { similarity, a: conflict[0].join(", "), b: conflict[1].join(", ") });
    }

    const order = { alta: 0, media: 1, baixa: 2 };
    issues.sort((x, y) => order[x.severity] - order[y.severity]);
    const counts = {};
    for (const i of issues) counts[i.kind] = (counts[i.kind] || 0) + 1;
    return { total: issues.length, memories: rows.length, counts, issues: issues.slice(0, Math.max(1, Math.min(Number(limit) || 60, 500))) };
  }

  // Which memories actually serve searches: feeds "never used" in the queue.
  async function markRetrieved(ids) {
    if (!ids.length) return;
    await pool.query(
      "UPDATE knowledge_entries SET retrieval_count = retrieval_count + 1, last_retrieved_at = now() WHERE id = ANY($1::uuid[])", [ids],
    );
  }

  return { write, state, rules, setRule, review, markRetrieved, prepare };
}
