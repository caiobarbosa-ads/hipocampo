import { SOURCE_HASH, passageHeader } from "./chunk.js";
import { LANGUAGES, MEMORY_LANGUAGE } from "./lang.js";

// Write-time expansion (doc2query, "key expansion" in LongMemEval): for each memory the model
// writes the words and questions people would use to look for it, including synonyms and
// spelled-out acronyms ("QA" = "revisão de qualidade"). The expansion lives in its own table
// and enters the search as a separate signal; it is never mixed into the memory text, which
// keeps the passage vectors clean (gluing generated text onto documents hurts dense search).

const KEYS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["keywords", "questions"],
  properties: {
    keywords: { type: "array", items: { type: "string" } },
    questions: { type: "array", items: { type: "string" } },
  },
};

const keysSystem = (L) => `Você prepara memórias de agentes de programação para serem encontradas por quem pergunta com outras palavras.
Para a memória recebida, devolva:
- keywords: de 8 a 20 termos curtos: os conceitos centrais, sinônimos ${L.synonymsIn}, siglas com o nome por extenso (QA e revisão de qualidade), nomes de ferramentas, serviços, arquivos e erros citados;
- questions: de 3 a 6 perguntas curtas e diferentes entre si que esta memória responde, como um agente as faria no meio de uma tarefa, com palavras diferentes das do texto quando possível.
Use só o que está na memória; não invente fatos, números nem nomes.`;

export function keysText(entry, { keywords = [], questions = [] }) {
  const clean = (list, max) => [...new Set(list.map((s) => String(s).replace(/\s+/gu, " ").trim()).filter(Boolean))].slice(0, max);
  const words = clean(keywords, 24), asks = clean(questions, 8);
  if (!words.length && !asks.length) return "";
  return `${passageHeader(entry)}\nPalavras-chave: ${words.join(", ")}\nPerguntas:\n${asks.map((q) => `- ${q}`).join("\n")}`;
}

export function createKeyExpander({ haiku, language = MEMORY_LANGUAGE }) {
  const system = keysSystem(LANGUAGES[language]);
  return async function expand(entry) {
    const document = `Projeto: ${entry.project}\nTipo: ${entry.type}\nTítulo: ${entry.title}\n${entry.summary ? `Resumo: ${entry.summary}\n` : ""}\n${String(entry.content).slice(0, 24000)}`;
    return haiku.json(system, `<memoria>\n${document}\n</memoria>`, KEYS_SCHEMA, { effort: "low", maxTokens: 3000, timeoutMs: 60000 });
  };
}

// Same life cycle as the passages (chunk.js): tied to the memory's text by hash, rebuilt in the
// background when it changes, safe to drop and regenerate.
export function createKeyIndexer({ pool, embed, expand, log = console.error }) {
  async function indexEntry(id, { onlyIfStale = false } = {}) {
    const { rows } = await pool.query(
      `SELECT e.id, e.project, e.type, e.title, e.summary, e.tags, e.content, ${SOURCE_HASH} AS hash,
              EXISTS (SELECT 1 FROM knowledge_keys k WHERE k.entry_id = e.id AND k.source_hash = ${SOURCE_HASH}) AS fresh
       FROM knowledge_entries e WHERE e.id = $1`, [id],
    );
    const entry = rows[0];
    if (!entry) return { indexed: false };
    if (onlyIfStale && entry.fresh) return { indexed: false };
    const text = keysText(entry, await expand(entry));
    if (!text) return { indexed: false };
    const vector = await embed(text);
    // Written only if the memory did not change meanwhile (the next pass picks the new text up).
    const { rowCount } = await pool.query(
      `INSERT INTO knowledge_keys (entry_id, content, source_hash, embedding, updated_at)
       SELECT e.id, $2, $3, $4::vector, now() FROM knowledge_entries e WHERE e.id = $1 AND ${SOURCE_HASH} = $3
       ON CONFLICT (entry_id) DO UPDATE SET content = EXCLUDED.content, source_hash = EXCLUDED.source_hash,
         embedding = EXCLUDED.embedding, updated_at = now()`,
      [id, text, entry.hash, `[${vector.join(",")}]`],
    );
    return { indexed: rowCount > 0 };
  }

  const STALE = `NOT EXISTS (SELECT 1 FROM knowledge_keys k WHERE k.entry_id = e.id AND k.source_hash = ${SOURCE_HASH})`;
  async function pendingCount() {
    const { rows } = await pool.query(`SELECT count(*)::int AS pending FROM knowledge_entries e WHERE e.status = 'active' AND ${STALE}`);
    return rows[0].pending;
  }

  // Active memories only: superseded ones never appear in search.
  async function indexPending({ limit = 10 } = {}) {
    const { rows } = await pool.query(
      `SELECT e.id FROM knowledge_entries e WHERE e.status = 'active' AND ${STALE}
       ORDER BY e.importance DESC, e.updated_at DESC, e.id LIMIT $1`, [Math.max(1, Math.min(Math.floor(Number(limit) || 10), 200))],
    );
    let indexed = 0, failed = 0;
    for (const { id } of rows) {
      try {
        if ((await indexEntry(id)).indexed) indexed++;
      } catch (error) {
        failed++;
        log(`Palavras-chave de ${id} ficaram pendentes:`, error instanceof Error ? error.message : error);
      }
    }
    return { indexed, failed, remaining: await pendingCount() };
  }

  return { indexEntry, indexPending, pendingCount };
}
