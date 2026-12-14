// Explicit links between memories. Agents cite each other by the first 8 characters of the id
// ("detalhes na decisão 0cf115d0"); supersede chains link old and new versions. These links
// are stronger evidence than embedding similarity, so they come first wherever relations show.

import { msg } from "./messages.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 8 or more characters of an id, with or without the dashes of the full form.
const PREFIX = /^[0-9a-f]{8}(?:-[0-9a-f]{0,4}){0,4}[0-9a-f-]*$/i;
const CITED = /(?<![0-9a-z-])[0-9a-f]{8}(?![0-9a-z])/gi;

export class AmbiguousIdError extends Error {
  constructor(prefix, matches) {
    super(msg("error.ambiguous_prefix", { prefix }));
    this.status = 409;
    this.details = { matches };
  }
}

export const isIdOrPrefix = (value) => UUID.test(String(value)) || PREFIX.test(String(value));

// The 8-character prefixes a text cites, except the memory's own.
export function citedPrefixes(content, selfId = "") {
  const own = String(selfId).slice(0, 8).toLowerCase();
  const found = new Set();
  for (const match of String(content || "").matchAll(CITED)) {
    const prefix = match[0].toLowerCase();
    // A date written as 20261113 is not an id worth looking up.
    if (prefix !== own && !/^\d{8}$/.test(prefix)) found.add(prefix);
  }
  return [...found];
}

export function createLinks({ pool }) {
  // Full id from a full id or a unique prefix of at least 8 characters; null when nothing matches.
  async function resolveId(value) {
    const text = String(value || "").trim().toLowerCase();
    if (UUID.test(text)) return text;
    if (!PREFIX.test(text)) return null;
    const { rows } = await pool.query(
      `SELECT id, title, status FROM knowledge_entries WHERE replace(id::text, '-', '') LIKE replace($1, '-', '') || '%' ORDER BY status = 'active' DESC, updated_at DESC LIMIT 5`,
      [text]
    );
    if (rows.length > 1) throw new AmbiguousIdError(text, rows);
    return rows[0]?.id ?? null;
  }

  // Links of several memories in two queries: what each one cites and who cites it, plus supersede chains.
  async function linksOf(rows) {
    const out = new Map(rows.map((r) => [r.id, []]));
    if (!rows.length) return out;
    const cites = new Map(rows.map((r) => [r.id, citedPrefixes(r.content, r.id)]));
    const allPrefixes = [...new Set([...cites.values()].flat())];
    const ids = rows.map((r) => r.id);
    const [cited, citing] = await Promise.all([
      allPrefixes.length
        ? pool.query(
            `SELECT id, left(id::text, 8) AS prefix, project, type, title, status, superseded_by
             FROM knowledge_entries WHERE left(id::text, 8) = ANY($1::text[])`,
            [allPrefixes])
        : { rows: [] },
      pool.query(
        `SELECT s.id AS source, o.id, o.project, o.type, o.title, o.status, o.superseded_by,
                CASE WHEN o.superseded_by = s.id THEN 'substituída por esta'
                     WHEN s.superseded_by = o.id THEN 'versão vigente'
                     ELSE 'cita esta' END AS relation
         FROM knowledge_entries s
         JOIN knowledge_entries o ON o.id <> s.id AND (
           o.superseded_by = s.id OR s.superseded_by = o.id
           OR position(left(s.id::text, 8) in o.content) > 0)
         WHERE s.id = ANY($1::uuid[])
         ORDER BY o.status = 'active' DESC, o.updated_at DESC`,
        [ids]),
    ]);
    const byPrefix = new Map(cited.rows.map((r) => [r.prefix, r]));
    for (const row of rows) {
      const list = out.get(row.id);
      const seen = new Set([row.id]);
      const add = (link, relation) => {
        if (seen.has(link.id)) return;
        seen.add(link.id);
        list.push({ id: link.id, relation, project: link.project, type: link.type, title: link.title, status: link.status,
          ...(link.superseded_by ? { superseded_by: link.superseded_by } : {}) });
      };
      for (const prefix of cites.get(row.id)) if (byPrefix.has(prefix)) add(byPrefix.get(prefix), "citada por esta");
      for (const link of citing.rows) if (link.source === row.id) add(link, link.relation);
    }
    return out;
  }

  return { resolveId, linksOf };
}
