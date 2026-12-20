import test from "node:test";
import assert from "node:assert/strict";
import { citedPrefixes, isIdOrPrefix, createLinks, AmbiguousIdError } from "./links.js";
import { keysText, createKeyIndexer } from "./keys.js";
import { buildSearchQuery } from "./search.js";
import { ensureSchema } from "./schema.js";

const A = "0cf115d0-6d43-4c7e-a556-51740989af64";
const B = "744a5917-051b-492a-b681-2f0e74f728a2";
const C = "744a0000-0000-4000-8000-000000000001";
const D = "9a23fd43-0000-4000-8000-000000000002";

test("ids and prefixes: memories cite each other by the first 8 characters", () => {
  assert.ok(isIdOrPrefix(A));
  assert.ok(isIdOrPrefix("0cf115d0"));
  assert.ok(isIdOrPrefix("0cf115d0-6d43"));
  assert.ok(!isIdOrPrefix("0cf115"));
  assert.ok(!isIdOrPrefix("0cf115d0'; DROP TABLE x"));
  assert.deepEqual(citedPrefixes(`Detalhes na decisão 0cf115d0 e em ${B}. Commit 3e24c19, data 20261113.`, B), ["0cf115d0"]);
  // Parts of longer hashes or words are not citations.
  assert.deepEqual(citedPrefixes("sha 3e24c19aa0b1c2d3e4f5 e cafebabe1"), []);
});

test("keyword text keeps the header and drops repeats and blanks", () => {
  const text = keysText({ project: "p", type: "regra", title: "Revisão", summary: "QA antes do deploy." },
    { keywords: ["QA", "qa ", "QA", "revisão de qualidade", ""], questions: ["Quando revisar?", "Quando revisar?"] });
  assert.equal(text, "p · regra · Revisão — QA antes do deploy.\nPalavras-chave: QA, qa, revisão de qualidade\nPerguntas:\n- Quando revisar?");
  assert.equal(keysText({ title: "x" }, { keywords: [], questions: [] }), "");
});

// The SQL runs against a real PostgreSQL with pgvector (PGlite, a dev dependency).
let PGlite = null, vector = null;
try {
  ({ PGlite } = await import("@electric-sql/pglite"));
  ({ vector } = await import("@electric-sql/pglite-pgvector"));
} catch { /* not installed: the database tests are skipped */ }

const vec = (hot) => `[${Array.from({ length: 1024 }, (_, i) => (i === hot ? 1 : 0)).join(",")}]`;

test("search, links and short ids on a real database", { skip: !PGlite && "PGlite não instalado" }, async () => {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 1024, log: () => {} });
  const insert = (id, title, content, hot, extra = "") => db.query(
    `INSERT INTO knowledge_entries (id, project, type, title, content, status, importance, embedding${extra ? ", superseded_by" : ""})
     VALUES ($1, 'p', 'decisao', $2, $3, $4, 5, $5::vector${extra ? ", $6" : ""})`,
    [id, title, content, extra ? "superseded" : "active", vec(hot), ...(extra ? [extra] : [])]);
  await insert(A, "Cache do prompt", "O cache read era 80% do custo.", 1);
  await insert(B, "Regra de sufixos", "Detalhes na decisão 0cf115d0.", 2);
  await insert(C, "Outra com prefixo parecido", "Sem relação.", 3);
  await insert(D, "Versão antiga do cache", "Texto antigo.", 1, A);

  const links = createLinks({ pool: db });
  assert.equal(await links.resolveId("0cf115d0"), A);
  assert.equal(await links.resolveId(A.toUpperCase()), A);
  assert.equal(await links.resolveId("ffffffff"), null);
  // Shorter than 8 characters is not looked up at all.
  assert.equal(await links.resolveId("744a"), null);

  const rows = (await db.query("SELECT id, content FROM knowledge_entries WHERE id = ANY($1::uuid[])", [[A, B]])).rows;
  const linked = await links.linksOf(rows);
  assert.deepEqual(linked.get(B).map((l) => [l.id, l.relation]), [[A, "citada por esta"]]);
  const ofA = linked.get(A).map((l) => [l.id, l.relation]);
  assert.ok(ofA.some(([id, rel]) => id === B && rel === "cita esta"));
  assert.ok(ofA.some(([id, rel]) => id === D && rel === "substituída por esta"));

  // A keyword/question row lets a synonym find a memory whose text never uses that word.
  await db.query(`INSERT INTO knowledge_keys (entry_id, content, source_hash, embedding) VALUES ($1, $2, 'h', $3::vector)`,
    [C, "Palavras-chave: revisão de qualidade, QA", vec(9)]);
  const run = async (opts) => {
    const sql = buildSearchQuery({ vector: vec(9), query: "revisão de qualidade", limit: 5, ...opts });
    return (await db.query(sql.text, sql.values)).rows;
  };
  const withKeys = await run({});
  assert.equal(withKeys[0].id, C);
  const withoutKeys = await run({ keys: false });
  assert.ok(!withoutKeys.some((r) => r.id === C && r.text_score > 0));
  assert.ok(withKeys.every((r) => r.status === "active"));
  await db.close();
});

test("an ambiguous prefix asks for more characters", { skip: !PGlite && "PGlite não instalado" }, async () => {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 1024, log: () => {} });
  for (const id of [B, C.replace("744a0000", "744a5917")]) {
    await db.query(`INSERT INTO knowledge_entries (id, project, type, title, content) VALUES ($1, 'p', 'fato', 't', 'c')`, [id]);
  }
  await assert.rejects(createLinks({ pool: db }).resolveId("744a5917"), AmbiguousIdError);
  await db.close();
});

test("keywords are generated once per text and redone when the memory changes", { skip: !PGlite && "PGlite não instalado" }, async () => {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 1024, log: () => {} });
  await db.query(`INSERT INTO knowledge_entries (id, project, type, title, content) VALUES ($1, 'p', 'regra', 'QA', 'Revisar antes do deploy.')`, [A]);
  let calls = 0;
  const keys = createKeyIndexer({ pool: db, embed: async () => Array(1024).fill(0.01), expand: async () => { calls++; return { keywords: ["revisão de qualidade"], questions: ["Quando revisar?"] }; }, log: () => {} });
  assert.equal(await keys.pendingCount(), 1);
  assert.deepEqual(await keys.indexPending(), { indexed: 1, failed: 0, remaining: 0 });
  assert.deepEqual(await keys.indexPending(), { indexed: 0, failed: 0, remaining: 0 });
  await db.query("UPDATE knowledge_entries SET content = 'Revisar antes de cada deploy.' WHERE id = $1", [A]);
  assert.equal(await keys.pendingCount(), 1);
  await keys.indexEntry(A, { onlyIfStale: true });
  assert.equal(calls, 2);
  const { rows } = await db.query("SELECT content FROM knowledge_keys WHERE entry_id = $1 AND search_vector @@ to_tsquery('simple', 'qualidade')", [A]);
  assert.equal(rows.length, 1);
  await db.close();
});

test("asOf finds what was valid on a past day, including memories superseded later", { skip: !PGlite && "PGlite não instalado" }, async () => {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 1024, log: () => {} });
  const insert = (id, validFrom, status, supersededBy = null) => db.query(
    `INSERT INTO knowledge_entries (id, project, type, title, content, status, importance, embedding, valid_from, superseded_by)
     VALUES ($1, 'p', 'decisao', 'Backup noturno', 'Horário do backup.', $2, 5, $3::vector, $4, $5)`,
    [id, status, vec(1), validFrom, supersededBy]);
  await insert(A, "2026-03-01", "active");
  await insert(D, "2026-01-10", "superseded", A);
  await insert(B, "2026-06-01", "active");
  const ids = async (asOf) => {
    const sql = buildSearchQuery({ vector: vec(1), query: "backup", limit: 5, asOf });
    return (await db.query(sql.text, sql.values)).rows.map((r) => r.id).sort();
  };
  assert.deepEqual(await ids(undefined), [A, B].sort());
  // On 2026-02-01 the old memory still held; the newer ones did not exist yet.
  assert.deepEqual(await ids("2026-02-01"), [D]);
  assert.deepEqual(await ids("2026-04-01"), [A]);
  assert.deepEqual(await ids("2025-12-31"), []);
  await db.close();
});
