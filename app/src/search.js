import { foldText } from "./chunk.js";

// Function words carry no topic; keeping them would make every memory a lexical match.
const STOPWORDS = new Set(`
a ao aos aquela aquele aquilo as ate com como da das de dela dele deles do dos e ela ele eles em entre era essa esse
esta este eu foi for ha isso isto ja la lhe mais mas me meu minha muito na nas nem no nos nossa nosso o os ou para pela
pelo por qual quais quando que quem se sem ser seu sua sao so tambem te tem tu um uma umas uns vai vou voce voces
an and are as at be by can do does for from has have how i in is it its of on or our so that the this to was we what
when where which who why will with you your
`.trim().split(/\s+/));

// Natural-language questions rarely contain every word of a memory. Match any meaningful
// term instead (ranked by how many match), without accents, and use prefixes as a light,
// language-agnostic stemmer: "decisões" → "decis:*" also finds "decisão" and "decisao".
export function lexicalQuery(query) {
  const terms = foldText(query).normalize("NFC").match(/[\p{L}\p{N}]+/gu) || [];
  const seen = new Set();
  for (const term of terms) {
    if (term.length < 2 || STOPWORDS.has(term)) continue;
    // Only letters/digits survive the match above, so the tsquery syntax cannot be injected.
    seen.add(term.length > 6 ? `${term.slice(0, Math.max(5, term.length - 3))}:*`
      : term.length >= 4 ? `${term}:*` : term);
    if (seen.size === 16) break;
  }
  return [...seen].join(" | ");
}

// Hybrid retrieval over passages (knowledge_chunks) plus each memory's whole-text vector.
// Each memory is represented by its best passage per signal; reciprocal rank fusion keeps
// lexical and cosine evidence on comparable footing. Memories whose passages are still
// pending fall back to the whole-memory lexical index, so nothing disappears meanwhile.
// keys: the words and questions written for each memory (keys.js) join as a third signal,
// by meaning (their own ranking) and by words (one more lexical unit per memory).
// home: the caller's own project. Every project stays searchable, but home memories win near-ties
// (HOME_BOOST), so an agent sees its project first and still finds a better answer elsewhere.
// asOf (YYYY-MM-DD): what was valid on that day. A superseded memory was valid until its successor
// started (the successor's valid_from, or the day it was written), so no end date is stored.
export function buildSearchQuery({ vector, query, project, home, type, limit = 8, includeGlobal = true, candidates, keys = true, asOf }) {
  const params = [vector, lexicalQuery(query)];
  let boost = BOOST_SQL;
  if (home) { params.push(home); boost = `(${BOOST_SQL} + CASE WHEN e.project = $${params.length} THEN ${HOME_BOOST} ELSE 0 END)`; }
  const where = ["status = 'active'"];
  if (asOf) {
    params.push(asOf);
    const day = `$${params.length}::date`;
    where[0] = `coalesce(valid_from, created_at::date) <= ${day} AND (status = 'active' OR (status = 'superseded'
      AND (SELECT coalesce(n.valid_from, n.created_at::date) FROM knowledge_entries n WHERE n.id = knowledge_entries.superseded_by) > ${day}))`;
  }
  if (project) {
    params.push(project);
    where.push(includeGlobal ? `(project = $${params.length} OR project = 'global')` : `project = $${params.length}`);
  } else if (!includeGlobal) {
    where.push("project <> 'global'");
  }
  if (type) { params.push(type); where.push(`type = $${params.length}`); }
  // Callers ask for at most 20 results; the reranker may look at up to 50 candidates.
  const size = candidates
    ? Math.max(1, Math.min(Math.floor(Number(candidates)) || 20, 50))
    : Math.max(1, Math.min(Math.floor(Number(limit) || 8), 20));
  params.push(size);
  return {
    values: params,
    text: `WITH eligible AS MATERIALIZED (
      SELECT id, embedding, search_vector FROM knowledge_entries WHERE ${where.join(" AND ")}
    ), terms AS MATERIALIZED (
      SELECT CASE WHEN $2 = '' THEN NULL ELSE to_tsquery('simple', $2) END AS q
    ), semantic_units AS (
      SELECT c.entry_id AS id, c.chunk_index, c.embedding <=> $1::vector AS dist
      FROM knowledge_chunks c JOIN eligible e ON e.id = c.entry_id WHERE c.embedding IS NOT NULL
      UNION ALL
      SELECT id, -1, embedding <=> $1::vector FROM eligible WHERE embedding IS NOT NULL
    ), semantic AS (
      SELECT id, chunk_index, dist, row_number() OVER (ORDER BY dist, id) AS rank FROM (
        SELECT DISTINCT ON (id) id, chunk_index, dist FROM semantic_units ORDER BY id, dist, chunk_index
      ) best ORDER BY dist, id LIMIT 100
    ), lexical_units AS (
      SELECT c.entry_id AS id, c.chunk_index, ts_rank_cd(c.search_vector, t.q) AS weight
      FROM knowledge_chunks c JOIN eligible e ON e.id = c.entry_id CROSS JOIN terms t
      WHERE t.q IS NOT NULL AND c.search_vector @@ t.q
      UNION ALL
      SELECT e.id, -1, ts_rank_cd(e.search_vector, t.q)
      FROM eligible e CROSS JOIN terms t
      WHERE t.q IS NOT NULL AND e.search_vector @@ t.q
        AND NOT EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id)
      ${keys ? `UNION ALL
      SELECT k.entry_id, -2, ts_rank_cd(k.search_vector, t.q)
      FROM knowledge_keys k JOIN eligible e ON e.id = k.entry_id CROSS JOIN terms t
      WHERE t.q IS NOT NULL AND k.search_vector @@ t.q` : ""}
    ), lexical AS (
      SELECT id, chunk_index, weight, row_number() OVER (ORDER BY weight DESC, id) AS rank FROM (
        SELECT DISTINCT ON (id) id, chunk_index, weight FROM lexical_units ORDER BY id, weight DESC, chunk_index
      ) best ORDER BY weight DESC, id LIMIT 100
    ), expanded AS (
      ${keys ? `SELECT k.entry_id AS id, row_number() OVER (ORDER BY k.embedding <=> $1::vector, k.entry_id) AS rank
      FROM knowledge_keys k JOIN eligible e ON e.id = k.entry_id WHERE k.embedding IS NOT NULL
      ORDER BY k.embedding <=> $1::vector, k.entry_id LIMIT 100` : "SELECT NULL::uuid AS id, NULL::bigint AS rank WHERE false"}
    ), found AS (
      SELECT id FROM semantic UNION SELECT id FROM lexical UNION SELECT id FROM expanded
    ), fused AS (
      SELECT f.id,
        coalesce(1.0 / (60 + s.rank), 0) + coalesce(1.0 / (60 + l.rank), 0) + coalesce(1.0 / (60 + x.rank), 0) AS score,
        s.chunk_index AS semantic_chunk, CASE WHEN l.chunk_index >= -1 THEN l.chunk_index END AS lexical_chunk,
        1 - s.dist AS semantic_score, l.weight AS lexical_weight
      FROM found f
      LEFT JOIN semantic s ON s.id = f.id
      LEFT JOIN lexical l ON l.id = f.id
      LEFT JOIN expanded x ON x.id = f.id
    )
    SELECT e.id, e.project, e.type, e.title, e.content, e.status, e.importance,
      e.source, e.metadata, e.summary, e.tags, e.verified_at, e.expires_at, e.created_at, e.updated_at,
      coalesce(f.semantic_score, 1 - (e.embedding <=> $1::vector)) AS vector_score,
      coalesce(f.lexical_weight, 0) AS text_score,
      f.score::float AS score,
      ${boost}::float AS boost,
      CASE WHEN coalesce(f.semantic_chunk, -1) >= 0 THEN f.semantic_chunk ELSE f.lexical_chunk END AS chunk_index,
      sc.content AS semantic_passage, lc.content AS lexical_passage
    FROM fused f
    JOIN knowledge_entries e ON e.id = f.id
    LEFT JOIN knowledge_chunks sc ON sc.entry_id = f.id AND sc.chunk_index = f.semantic_chunk
    LEFT JOIN knowledge_chunks lc ON lc.entry_id = f.id AND lc.chunk_index = f.lexical_chunk
    ORDER BY f.score + ${boost} * ${RRF_BOOST} DESC, e.importance DESC, e.updated_at DESC, e.id
    LIMIT $${params.length}`
  };
}

// A small prior on top of relevance (as in Generative Agents: relevance + importance + recency):
// rules, decisions and pitfalls a little up, session logs a little down and expired logs far
// down. Expressed in "boost units"; each ranking stage scales it to its own score range.
const BOOST_SQL = `(CASE WHEN e.type IN ('regra', 'decisao', 'armadilha') THEN 0.5 ELSE 0 END
  + (e.importance - 5) / 10.0
  + CASE WHEN e.type = 'episodio' THEN CASE WHEN e.expires_at < now() THEN -3 ELSE -0.5 END ELSE 0 END)`;
// Home project: worth 0.06 of reranker score (a near-tie), a few RRF places among the candidates.
export const HOME_BOOST = 2;
// One RRF rank near the top is worth about 0.00027, so a boost of 1 moves a memory a few places.
export const RRF_BOOST = 0.001;
// Reranker scores spread between 0 and 1; a boost of 1 decides only near-ties.
export const RERANK_BOOST = 0.03;

// Text shown to the reranker and returned as the matching excerpt: the passage that matched
// by meaning, plus the passage that matched by words when it is a different one.
export function passageFor(row, maxChars = 1800) {
  const parts = [row.semantic_passage, row.lexical_passage].filter(Boolean);
  const unique = parts.filter((p, i) => parts.indexOf(p) === i);
  const body = unique.length ? unique.join("\n…\n") : String(row.content || "");
  return body.length > maxChars ? `${body.slice(0, maxChars)}…` : body;
}

// What the reranker reads for each candidate: where it comes from (project, type, title and
// summary) and the matching passage, whole. Without the project a question about "acme"
// cannot be told apart from one about "acme-propostas".
export function rerankDocument(row) {
  const where = [row.project, row.type].filter(Boolean).join(" · ");
  const head = `${where ? `${where} · ` : ""}${row.title}${row.summary ? ` — ${row.summary}` : ""}`;
  return `${head}\n${passageFor(row)}`;
}

export function createQueryCache(maxSize = 128) {
  const entries = new Map();
  return async (key, compute) => {
    if (entries.has(key)) {
      const value = entries.get(key);
      entries.delete(key); entries.set(key, value);
      return value;
    }
    const value = Promise.resolve().then(compute);
    entries.set(key, value);
    if (entries.size > maxSize) entries.delete(entries.keys().next().value);
    try { return await value; }
    catch (error) { if (entries.get(key) === value) entries.delete(key); throw error; }
  };
}

// What an agent needs to decide whether to open a memory, at a fraction of the tokens of the
// whole record: short id (knowledge_get accepts it), where it comes from, why it matched.
export function compactResult(row, home, passageChars = 600) {
  const passage = String(row.passage || row.summary || "");
  return {
    id: String(row.id).slice(0, 8),
    project: row.project,
    ...(home && row.project !== home && row.project !== "global" ? { other_project: true } : {}),
    type: row.type,
    title: row.title,
    summary: row.summary || undefined,
    passage: passage.length > passageChars ? `${passage.slice(0, passageChars)}…` : passage,
    score: row.rerank_score == null ? undefined : Math.round(row.rerank_score * 100) / 100,
    ...(row.lead != null ? { lead: row.lead } : {}),
    age_days: row.age_days,
    ...(row.stale ? { stale: true } : {}),
  };
}
