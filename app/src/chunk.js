// Long memories mix many subjects. One vector per memory blurs them, so each memory is also
// indexed as overlapping passages of a few paragraphs. Search matches passages and returns
// the parent memory; the memory itself (and its whole-text vector) is unchanged.

export const CHUNK_TARGET = 900;
export const CHUNK_MAX = 1300;

// Same folding as the SQL function knowledge_fold(): lowercase, no accents or cedilla.
export function foldText(text) {
  return String(text || "").toLocaleLowerCase("pt-BR").normalize("NFD").replace(/\p{M}/gu, "");
}

function sentences(paragraph) {
  // Split after sentence punctuation or semicolons; dense notes often chain clauses with ";".
  const parts = paragraph.split(/(?<=[.!?;])\s+(?=\S)/u).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (part.length <= CHUNK_MAX) { out.push(part); continue; }
    // A run-on "sentence" longer than a passage is cut at word boundaries.
    let rest = part;
    while (rest.length > CHUNK_MAX) {
      let cut = rest.lastIndexOf(" ", CHUNK_TARGET);
      if (cut < CHUNK_TARGET / 2) cut = CHUNK_TARGET;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

// Greedy packing of whole sentences up to the target size. Paragraph breaks are preferred
// boundaries, and each passage repeats the previous passage's last sentence for continuity.
export function chunkText(text, { target = CHUNK_TARGET, max = CHUNK_MAX } = {}) {
  const clean = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];
  const units = [];
  for (const paragraph of clean.split(/\n\s*\n/)) {
    const lines = sentences(paragraph.replace(/\s*\n\s*/g, "\n").trim());
    lines.forEach((sentence, i) => units.push({ sentence, paragraphStart: i === 0 }));
  }
  const chunks = [];
  let current = [];
  let size = 0;
  const flush = () => {
    if (!current.length) return;
    chunks.push(current.join(" ").replace(/ \n/g, "\n"));
    const last = current.at(-1);
    current = last.length < target / 3 ? [last] : [];
    size = current.reduce((s, x) => s + x.length + 1, 0);
  };
  for (const { sentence, paragraphStart } of units) {
    const wouldBe = size + sentence.length + 1;
    if (current.length && (wouldBe > max || (paragraphStart && size >= target * 0.6) || size >= target)) flush();
    current.push(sentence);
    size += sentence.length + 1;
  }
  if (current.length) {
    const tail = current.join(" ");
    // Avoid a final passage that only repeats the overlap sentence.
    if (!chunks.length || !chunks.at(-1).endsWith(tail)) chunks.push(tail);
  }
  return chunks;
}

async function withTransaction(pool, fn) {
  if (typeof pool.transaction === "function") return pool.transaction(fn); // PGlite
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Passages are tied to the exact text they came from, including their context header (project,
// type, title, summary, tags). Edits to importance or metadata keep them; a change to any of
// those fields makes them stale until they are rebuilt.
export const SOURCE_HASH = "md5(e.project || '|' || e.type || '|' || e.title || '|' || coalesce(e.summary, '') || '|' || array_to_string(e.tags, ',') || E'\\n\\n' || e.content)";

// Contextual retrieval without a language model: each passage is embedded and indexed under a
// short header saying where it comes from, so a question about "the backup rule" also reaches
// a passage of a long memory that never repeats those words.
export function passageHeader({ project, type, title, summary, tags }) {
  const where = [project, type].filter(Boolean).join(" · ");
  const tagText = Array.isArray(tags) && tags.length ? ` [${tags.join(", ")}]` : "";
  return `${where ? `${where} · ` : ""}${title}${summary ? ` — ${summary}` : ""}${tagText}`;
}
// contextualize(entry, pieces) -> one sentence per passage (Contextual Retrieval, Haiku). Passages
// indexed with it carry ":ctx1" in their hash; without it (or while the API is unreachable) they
// are indexed with the header only (":ctx0") and upgraded on a later pass.
export function createChunkIndexer({ pool, embed, contextualize = null, log = console.error }) {
  const target = contextualize ? ":ctx1" : "";
  const HASH = `${SOURCE_HASH} || '${target}'`;
  async function indexEntry(id, { onlyIfStale = false } = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { rows } = await pool.query(
        `SELECT e.id, e.project, e.type, e.title, e.summary, e.tags, e.content, ${SOURCE_HASH} AS hash,
                EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id AND c.source_hash = ${HASH}) AS fresh,
                EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id AND c.source_hash LIKE ${SOURCE_HASH} || '%') AS usable
         FROM knowledge_entries e WHERE e.id = $1`, [id],
      );
      const entry = rows[0];
      if (!entry) return { indexed: false, chunks: 0 };
      if (onlyIfStale && entry.fresh) return { indexed: false, chunks: null };
      const pieces = chunkText(entry.content);
      let contexts = null, suffix = "";
      if (contextualize) {
        try {
          contexts = await contextualize(entry, pieces);
          suffix = ":ctx1";
        } catch (error) {
          // Current passages (same text, header only) keep serving; try again on the next pass
          // instead of embedding everything twice.
          if (entry.usable) throw error;
          log(`Passage context unavailable for ${id}; indexing with the header only:`, error instanceof Error ? error.message : error);
          suffix = ":ctx0";
        }
      }
      const header = passageHeader(entry);
      const headings = pieces.map((_, i) => (contexts?.[i] ? `${header}\n${contexts[i]}` : header));
      const vectors = [];
      for (let i = 0; i < pieces.length; i++) vectors.push(await embed(`${headings[i]}\n\n${pieces[i]}`));
      const written = await withTransaction(pool, async (tx) => {
        const check = await tx.query(`SELECT ${SOURCE_HASH} AS hash FROM knowledge_entries e WHERE e.id = $1 FOR UPDATE`, [id]);
        if (!check.rows[0]) return 0;
        if (check.rows[0].hash !== entry.hash) return -1; // Text changed while embedding: rebuild.
        await tx.query("DELETE FROM knowledge_chunks WHERE entry_id = $1", [id]);
        for (let i = 0; i < pieces.length; i++) {
          await tx.query(
            `INSERT INTO knowledge_chunks (entry_id, chunk_index, heading, content, source_hash, embedding)
             VALUES ($1, $2, $3, $4, $5, $6::vector)`,
            [id, i, headings[i], pieces[i], entry.hash + suffix, `[${vectors[i].join(",")}]`],
          );
        }
        return pieces.length;
      });
      if (written >= 0) return { indexed: written > 0, chunks: written };
    }
    return { indexed: false, chunks: 0, conflict: true };
  }

  async function pendingIds(limit) {
    const { rows } = await pool.query(
      `SELECT e.id FROM knowledge_entries e
       WHERE NOT EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id AND c.source_hash = ${HASH})
       ORDER BY (e.status = 'active') DESC, e.importance DESC, e.updated_at DESC, e.id LIMIT $1`, [limit],
    );
    return rows.map((r) => r.id);
  }

  async function pendingCount() {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS pending FROM knowledge_entries e
       WHERE NOT EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.entry_id = e.id AND c.source_hash = ${HASH})`,
    );
    return rows[0].pending;
  }

  async function indexPending({ limit = 10 } = {}) {
    let indexed = 0, failed = 0;
    for (const id of await pendingIds(Math.max(1, Math.min(Math.floor(Number(limit) || 10), 200)))) {
      try {
        if ((await indexEntry(id)).indexed) indexed++;
      } catch (error) {
        failed++;
        console.error(`Could not index the passages of ${id}:`, error instanceof Error ? error.message : error);
      }
    }
    return { indexed, failed, remaining: await pendingCount() };
  }

  return { indexEntry, indexPending, pendingCount };
}
