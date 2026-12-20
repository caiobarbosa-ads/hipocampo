import { msg } from './messages.js';

const columns = ['project', 'type', 'title', 'content', 'status', 'importance', 'source', 'metadata', 'summary', 'tags', 'valid_from', 'expires_at'];
const casts = { metadata: '::jsonb', tags: '::text[]', valid_from: '::date', expires_at: '::timestamptz' };
// The next updated_at, which is also the edit revision: always later than the last one, even when two
// writes land in the same millisecond (PGlite keeps milliseconds) or the server clock steps back.
export const NEXT_REVISION = "GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')";
export const publicColumns = 'id, project, type, title, content, status, importance, source, metadata, summary, tags, valid_from, verified_at, expires_at, superseded_by, created_at, updated_at';

// Only YYYY-MM-DD (and full ISO times for expiry): a local format like 01/12/2026 is read
// month-first or day-first depending on the database's DateStyle.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (value) => { const d = new Date(`${value}T00:00:00Z`); return DAY_RE.test(value) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value); };
const isMoment = (value) => isDay(String(value).slice(0, 10))
  && /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)
  && !Number.isNaN(Date.parse(value));
export function checkDates({ valid_from, expires_at }) {
  const bad = (valid_from && !isDay(valid_from)) ? valid_from : (expires_at && !isMoment(expires_at)) ? expires_at : null;
  if (bad === null) return;
  const error = new Error(msg('error.bad_date', { value: bad }));
  error.status = 400;
  throw error;
}

// Keep the public REST/MCP result stable; revision/embedding state stay internal.
// expectedUpdatedAt (the updated_at the caller read, Date or ISO text): refuse when the memory changed since.
// Compared in milliseconds, the precision JSON and JavaScript dates keep.
export function createKnowledgeUpdater({ pool, embed }) {
  return async function updateKnowledge(id, patch, { expectedUpdatedAt } = {}) {
    checkDates(patch);
    const changed = columns.filter(key => patch[key] !== undefined && patch[key] !== null);
    for (let attempt = 0; attempt < 3; attempt++) {
      const { rows } = await pool.query(
        `SELECT ${publicColumns}, embedding IS NOT NULL AS has_embedding,
                updated_at::text AS revision
         FROM knowledge_entries WHERE id=$1`, [id],
      );
      const current = rows[0];
      if (!current) return null;
      if (expectedUpdatedAt && new Date(current.updated_at).getTime() !== new Date(expectedUpdatedAt).getTime()) break;
      if (!changed.length && !patch.verified) {
        const { has_embedding, revision, ...record } = current;
        return record;
      }
      const title = patch.title ?? current.title;
      const content = patch.content ?? current.content;
      const touchesText = changed.includes('title') || changed.includes('content');
      const needsEmbedding = touchesText && (
        !current.has_embedding || title !== current.title || content !== current.content
      );
      const embedding = needsEmbedding ? await embed(`${title}\n\n${content}`) : null;
      const values = [id];
      // Write only fields explicitly sent by the caller. Concurrent edits to other fields survive.
      const assignments = changed.map(key => {
        const value = key === 'metadata' ? JSON.stringify(patch[key])
          : ['source', 'summary', 'valid_from', 'expires_at'].includes(key) ? patch[key] || null : patch[key];
        values.push(value);
        return `${key}=$${values.length}${casts[key] || ''}`;
      });
      // Editing the text, or confirming it explicitly, means someone checked that it still holds.
      if (patch.verified || touchesText) assignments.push('verified_at=clock_timestamp()');
      // Reactivating or archiving a superseded memory drops its stale successor link.
      if (changed.includes('status') && patch.status !== 'superseded') assignments.push('superseded_by=NULL');
      if (embedding) {
        values.push(`[${embedding.join(',')}]`);
        assignments.push(`embedding=$${values.length}::vector`);
      }
      // Compare the exact server timestamp, not a JS Date rounded to milliseconds.
      // If text changed while the model ran, read it again before publishing its vector.
      values.push(current.revision);
      const result = await pool.query(
        `UPDATE knowledge_entries SET ${assignments.join(', ')}, updated_at=${NEXT_REVISION}
         WHERE id=$1 AND updated_at=$${values.length}::timestamptz
         RETURNING ${publicColumns}`, values,
      );
      if (result.rows[0]) return result.rows[0];
    }
    const error = new Error(msg('error.edit_conflict'));
    error.status = 409;
    throw error;
  };
}

// Memories saved while the model was unavailable (or imported without vectors) are invisible
// to semantic search and the atlas. Fill them in small batches without touching updated_at:
// this is maintenance, not an edit. A concurrent edit wins because its revision changes.
export function createVectorRepair({ pool, embed }) {
  return async function embedMissing({ limit = 10 } = {}) {
    const size = Math.max(1, Math.min(Math.floor(Number(limit) || 10), 50));
    const { rows } = await pool.query(
      `SELECT id, title, content, updated_at::text AS revision FROM knowledge_entries
       WHERE embedding IS NULL ORDER BY importance DESC, updated_at DESC, id LIMIT $1`, [size],
    );
    let repaired = 0, skipped = 0;
    for (const row of rows) {
      const embedding = await embed(`${row.title}\n\n${row.content}`);
      const result = await pool.query(
        `UPDATE knowledge_entries SET embedding=$2::vector
         WHERE id=$1 AND embedding IS NULL AND updated_at=$3::timestamptz RETURNING id`,
        [row.id, `[${embedding.join(',')}]`, row.revision],
      );
      if (result.rows[0]) repaired++; else skipped++;
    }
    const { rows: [left] } = await pool.query('SELECT count(*)::int AS remaining FROM knowledge_entries WHERE embedding IS NULL');
    return { repaired, skipped, remaining: left.remaining };
  };
}

// Marks an older memory as overtaken by a newer one. It leaves search (status 'superseded')
// but stays readable, and readers of either record can follow the link.
export function createSupersede({ pool }) {
  return async function supersede(id, supersededBy) {
    // Postgres prints ids in lower case; an id typed in capitals must still match.
    id = String(id).toLowerCase();
    supersededBy = String(supersededBy).toLowerCase();
    if (id === supersededBy) {
      const error = new Error(msg('error.self_supersede'));
      error.status = 400;
      throw error;
    }
    const { rows } = await pool.query(
      'SELECT id, status, superseded_by FROM knowledge_entries WHERE id = ANY($1::uuid[])', [[id, supersededBy]],
    );
    const old = rows.find(r => r.id === id), next = rows.find(r => r.id === supersededBy);
    if (!old || !next) {
      const error = new Error(msg(!old ? 'error.not_found' : 'error.replacement_missing'));
      error.status = 404;
      throw error;
    }
    if (next.status === 'superseded') {
      const error = new Error(msg('error.replacement_superseded'));
      error.status = 409;
      throw error;
    }
    const result = await pool.query(
      `UPDATE knowledge_entries SET status='superseded', superseded_by=$2, updated_at=${NEXT_REVISION}
       WHERE id=$1 RETURNING ${publicColumns}`, [id, supersededBy],
    );
    return result.rows[0];
  };
}
