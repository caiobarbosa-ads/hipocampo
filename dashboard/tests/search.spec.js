import { test, expect } from '@playwright/test';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { buildSearchQuery } from '../../app/src/search.js';
import { ensureSchema } from '../../app/src/schema.js';
import { createChunkIndexer } from '../../app/src/chunk.js';
import { createRetriever } from '../../app/src/retrieval.js';
import { createKnowledgeUpdater, createVectorRepair, createSupersede, NEXT_REVISION } from '../../app/src/update.js';

// Every test runs on the production schema (3-dimensional vectors instead of 1024).
const ids = {};
const id = (name) => (ids[name] ??= `00000000-0000-4000-8000-${String(Object.keys(ids).length + 1).padStart(12, '0')}`);
async function database() {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 3, log: () => {} });
  return db;
}
async function insert(db, name, { project = 'app', title, content = '', status = 'active', importance = 5, embedding = null }) {
  await db.query(
    `INSERT INTO knowledge_entries (id, project, title, content, status, importance, embedding) VALUES ($1,$2,$3,$4,$5,$6,$7::vector)`,
    [id(name), project, title, content || title, status, importance, embedding],
  );
}
const named = (rows) => rows.map((r) => Object.keys(ids).find((k) => ids[k] === r.id));

test('RRF executes on Postgres, combines signals and respects isolation', async () => {
  const db = await database();
  try {
    await insert(db, 'both', { title: 'backup recovery', embedding: '[1,0,0]' });
    await insert(db, 'semantic', { title: 'restoration', embedding: '[0.9,0.1,0]' });
    await insert(db, 'lexical', { title: 'backup', embedding: null });
    await insert(db, 'global', { project: 'global', title: 'backup', embedding: '[1,0,0]' });
    await insert(db, 'other', { project: 'other', title: 'backup', embedding: '[1,0,0]' });
    await insert(db, 'archived', { title: 'backup', status: 'archived', embedding: '[1,0,0]' });
    const search = async (input) => {
      const q = buildSearchQuery({ vector: '[1,0,0]', query: 'backup', ...input });
      return (await db.query(q.text, q.values)).rows;
    };
    const rows = await search({ project: 'app', includeGlobal: false });
    expect(named(rows)[0]).toBe('both');
    expect(named(rows).sort()).toEqual(['both', 'lexical', 'semantic']);
    expect(named(await search({ includeGlobal: false }))).not.toContain('global');
    expect(named(await search({ project: 'app' }))).toContain('global');
    expect(await search({ project: 'missing', includeGlobal: false })).toEqual([]);
    // A natural question must reach memories through the lexical leg, not only through vectors.
    const question = await search({ query: 'Como fazemos os backups do app?', project: 'app', includeGlobal: false });
    expect(named(question)).toContain('lexical');
    expect(question.find((r) => r.id === id('lexical')).text_score).toBeGreaterThan(0);
    const stopwordsOnly = await search({ query: 'como é que', project: 'app', includeGlobal: false });
    expect(stopwordsOnly.every((r) => r.text_score === 0)).toBe(true);
    expect(named(stopwordsOnly).sort()).toEqual(['both', 'semantic']);
  } finally { await db.close(); }
});

test('a fact buried in a long memory is found through its passage, without accents, and superseded memories leave search', async () => {
  const db = await database();
  try {
    const sentences = [
      'Instalação feita no EasyPanel com PostgreSQL 17 e volumes dedicados.',
      'Os usuários administradores aprovam cadastros e campanhas.',
      'O cron 8426773 executa a cópia de segurança diária às 02h no fuso de São Paulo.',
    ];
    const long = sentences.map((s) => `${s} ${'Detalhe operacional complementar sobre a instalação. '.repeat(14)}`).join('\n\n');
    await insert(db, 'acme', { title: 'Acme Office: instalação', content: long, embedding: '[1,0,0]', importance: 9 });
    await insert(db, 'focused', { title: 'Política de publicação', content: 'Publicação manual pelo usuário.', embedding: '[0.6,0.8,0]' });
    // Fake embedder: passages about the backup schedule point to [0,0,1], everything else to [1,0,0].
    const embed = async (text) => (/cron|agenda|horário/i.test(text) ? [0, 0, 1] : [1, 0, 0]);
    const indexer = createChunkIndexer({ pool: db, embed });
    expect(await indexer.pendingCount()).toBe(2);
    expect(await indexer.indexPending({ limit: 10 })).toEqual({ indexed: 2, failed: 0, remaining: 0 });
    const chunks = (await db.query('SELECT chunk_index, content FROM knowledge_chunks WHERE entry_id = $1 ORDER BY chunk_index', [id('acme')])).rows;
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const cronChunk = chunks.find((c) => c.content.includes('8426773'));

    const search = createRetriever({ pool: db, embed });
    const { results } = await search({ query: 'qual o horário da agenda de backup?' });
    expect(named(results)[0]).toBe('acme');
    expect(results[0].chunk_index).toBe(cronChunk.chunk_index);
    expect(results[0].passage).toContain('8426773');
    expect(results[0].content).toBe(long); // The whole memory is still returned.

    // Accent-insensitive lexical match on passages: "seguranca" and "sao paulo" without accents.
    const { results: plain } = await search({ query: 'copia de seguranca sao paulo' });
    expect(named(plain)[0]).toBe('acme');
    expect(plain[0].text_score).toBeGreaterThan(0);

    // Superseding removes the old memory from search but keeps the link.
    await insert(db, 'newer', { title: 'Acme Office: backup vigente', content: 'Cron de backup diário às 03h.', embedding: '[0,0,1]' });
    await indexer.indexPending();
    const supersede = createSupersede({ pool: db });
    const old = await supersede(id('acme'), id('newer'));
    expect(old).toMatchObject({ status: 'superseded', superseded_by: id('newer') });
    expect(named((await search({ query: 'horário do cron de backup' })).results)).not.toContain('acme');
    await expect(supersede(id('focused'), id('acme'))).rejects.toMatchObject({ status: 409 });
    await expect(supersede(id('focused'), id('focused'))).rejects.toMatchObject({ status: 400 });
    // Reactivating clears the stale link.
    const reactivated = await createKnowledgeUpdater({ pool: db, embed })(id('acme'), { status: 'active' });
    expect(reactivated).toMatchObject({ status: 'active', superseded_by: null });
  } finally { await db.close(); }
});

test('passages follow the text: metadata edits keep them, text edits rebuild them, concurrent edits win', async () => {
  const db = await database();
  try {
    await insert(db, 'note', { title: 'Nota', content: 'Primeira versão do texto.', embedding: '[1,0,0]' });
    let calls = 0, interfere = false;
    const indexer = createChunkIndexer({ pool: db, embed: async () => {
      calls++;
      if (interfere) {
        interfere = false;
        await db.query("UPDATE knowledge_entries SET content = 'Texto editado durante a indexação.' WHERE id = $1", [id('note')]);
      }
      return [1, 0, 0];
    } });
    expect(await indexer.indexEntry(id('note'))).toEqual({ indexed: true, chunks: 1 });
    expect(await indexer.indexEntry(id('note'), { onlyIfStale: true })).toMatchObject({ indexed: false });
    expect(calls).toBe(1);
    await db.query('UPDATE knowledge_entries SET importance = 9, metadata = $2 WHERE id = $1', [id('note'), { owner: 'x' }]);
    expect(await indexer.pendingCount()).toBe(0);
    await db.query("UPDATE knowledge_entries SET content = 'Segunda versão.' WHERE id = $1", [id('note')]);
    expect(await indexer.pendingCount()).toBe(1);
    interfere = true;
    await indexer.indexEntry(id('note'));
    const stored = (await db.query('SELECT content FROM knowledge_chunks WHERE entry_id = $1', [id('note')])).rows;
    expect(stored).toEqual([{ content: 'Texto editado durante a indexação.' }]);
    expect(await indexer.pendingCount()).toBe(0);
    await db.query('DELETE FROM knowledge_entries WHERE id = $1', [id('note')]);
    expect((await db.query('SELECT count(*)::int AS n FROM knowledge_chunks')).rows[0].n).toBe(0);
  } finally { await db.close(); }
});

test('the reranker reorders candidates and a reranker failure falls back to RRF order', async () => {
  const db = await database();
  try {
    await insert(db, 'close', { title: 'Backup geral', content: 'Política de backup.', embedding: '[1,0,0]' });
    await insert(db, 'answer', { title: 'Detalhe', content: 'O alvo exato da pergunta sobre backup.', embedding: '[0.7,0.7,0]' });
    const embed = async () => [1, 0, 0];
    await createChunkIndexer({ pool: db, embed }).indexPending();
    const reranker = { score: async (_q, docs) => docs.map((d) => (d.includes('alvo') ? 0.95 : 0.2)) };
    const reranked = await createRetriever({ pool: db, embed, reranker })({ query: 'backup', limit: 2 });
    expect(reranked.ranking).toBe('rrf+rerank');
    expect(named(reranked.results)).toEqual(['answer', 'close']);
    expect(reranked.results[0].rerank_score).toBe(0.95);
    const broken = { score: async () => { throw new Error('modelo indisponível'); } };
    const fallback = await createRetriever({ pool: db, embed, reranker: broken, log: () => {} })({ query: 'backup', limit: 2 });
    expect(fallback.ranking).toBe('rrf');
    expect(named(fallback.results)[0]).toBe('close');
    // A cold reranker (first download after deploy) never blocks a search: RRF now, warm-up in background.
    let loads = 0;
    const cold = { ready: false, load: async () => { loads++; }, score: async () => { throw new Error('não deveria pontuar'); } };
    const coldResult = await createRetriever({ pool: db, embed, reranker: cold })({ query: 'backup', limit: 2 });
    expect(coldResult.ranking).toBe('rrf');
    expect(loads).toBe(1);
  } finally { await db.close(); }
});

test('updates preserve embeddings, repair missing vectors and retry concurrent text changes', async () => {
  const db = await database();
  try {
    await insert(db, 'one', { title: 'Original', content: 'First context', embedding: '[1,0,0]' });
    await insert(db, 'missing-vector', { title: 'Legacy', content: 'Preserved text', embedding: null });
    let computations = [];
    let conflict = false;
    const update = createKnowledgeUpdater({ pool: db, embed: async (text) => {
      computations.push(text);
      if (conflict) {
        conflict = false;
        await db.query(`UPDATE knowledge_entries SET content='Concurrent context', source='External edit', updated_at=${NEXT_REVISION} WHERE id=$1`, [id('one')]);
      }
      return text.includes('Concurrent context') ? [0, 1, 0] : [0, 0, 1];
    } });
    const vectorOf = async () => (await db.query('SELECT embedding::text AS vector FROM knowledge_entries WHERE id=$1', [id('one')])).rows[0].vector;
    const metadataOnly = await update(id('one'), { importance: 9, metadata: { owner: 'test' } });
    expect(metadataOnly.importance).toBe(9);
    expect(metadataOnly.metadata).toEqual({ owner: 'test' });
    expect(computations).toEqual([]);
    // A full form submit with unchanged text must not load the model either.
    await update(id('one'), { title: 'Original', content: 'First context', status: 'archived' });
    expect(computations).toEqual([]);
    expect(await vectorOf()).toBe('[1,0,0]');
    await update(id('missing-vector'), { title: 'Legacy' });
    expect(computations).toEqual(['Legacy\n\nPreserved text']);
    conflict = true;
    const merged = await update(id('one'), { title: 'New title' });
    expect(computations.slice(-2)).toEqual(['New title\n\nFirst context', 'New title\n\nConcurrent context']);
    expect(merged.content).toBe('Concurrent context');
    expect(merged.source).toBe('External edit');
    expect(merged.importance).toBe(9);
    expect(merged).not.toHaveProperty('revision');
    expect(merged).not.toHaveProperty('has_embedding');
    expect(await vectorOf()).toBe('[0,1,0]');
    await update(id('one'), { source: '' });
    expect((await update(id('one'), {})).source).toBeNull();
    expect(await update('00000000-0000-4000-8000-999999999999', { title: 'Never inserted' })).toBeNull();
    const unavailable = createKnowledgeUpdater({ pool: db, embed: async () => { throw new Error('Model unavailable'); } });
    await expect(unavailable(id('one'), { title: 'Must not persist' })).rejects.toThrow('Model unavailable');
    expect((await update(id('one'), {})).title).toBe('New title');
    const crowded = createKnowledgeUpdater({ pool: db, embed: async () => {
      await db.query(`UPDATE knowledge_entries SET importance=7, updated_at=${NEXT_REVISION} WHERE id=$1`, [id('one')]);
      return [1, 0, 0];
    } });
    await expect(crowded(id('one'), { title: 'Repeated conflicts' })).rejects.toMatchObject({ status: 409 });
    expect((await update(id('one'), {})).title).toBe('New title');
  } finally { await db.close(); }
});

test('every write moves updated_at forward, even within the same millisecond', async () => {
  const db = await database();
  try {
    // A revision ahead of the clock stands for two writes in one millisecond, or a clock that stepped back.
    await insert(db, 'one', { title: 'Original', content: 'Text', embedding: '[1,0,0]' });
    await insert(db, 'two', { title: 'Replacement', content: 'Text', embedding: '[1,0,0]' });
    await db.query("UPDATE knowledge_entries SET updated_at='2999-01-01T00:00:00Z' WHERE id=$1", [id('one')]);
    const update = createKnowledgeUpdater({ pool: db, embed: async () => [1, 0, 0] });
    const edited = await update(id('one'), { importance: 8 });
    expect(edited.updated_at.toISOString()).toBe('2999-01-01T00:00:00.001Z');
    const superseded = await createSupersede({ pool: db })(id('one'), id('two'));
    expect(superseded.updated_at.toISOString()).toBe('2999-01-01T00:00:00.002Z');
  } finally { await db.close(); }
});

test('vector repair fills missing embeddings without editing records and yields to concurrent edits', async () => {
  const db = await database();
  try {
    await insert(db, 'ok', { title: 'Indexed', content: 'Already has a vector', embedding: '[1,0,0]' });
    await insert(db, 'a', { title: 'Missing A', content: 'Needs a vector', importance: 9 });
    await insert(db, 'b', { title: 'Missing B', content: 'Edited while embedding' });
    await insert(db, 'c', { title: 'Missing C', content: 'Second batch', importance: 1 });
    const before = (await db.query('SELECT updated_at::text AS t FROM knowledge_entries WHERE id=$1', [id('a')])).rows[0].t;
    const embedded = [];
    const repair = createVectorRepair({ pool: db, embed: async (text) => {
      embedded.push(text);
      if (text.endsWith('Edited while embedding')) await db.query(`UPDATE knowledge_entries SET content='Changed', updated_at=${NEXT_REVISION} WHERE id=$1`, [id('b')]);
      return [0, 1, 0];
    } });
    expect(await repair({ limit: 2 })).toEqual({ repaired: 1, skipped: 1, remaining: 2 });
    expect(embedded).toEqual(['Missing A\n\nNeeds a vector', 'Missing B\n\nEdited while embedding']);
    const a = (await db.query('SELECT updated_at::text AS t, embedding::text AS v FROM knowledge_entries WHERE id=$1', [id('a')])).rows[0];
    expect(a).toEqual({ t: before, v: '[0,1,0]' });
    expect((await db.query('SELECT embedding FROM knowledge_entries WHERE id=$1', [id('b')])).rows[0].embedding).toBeNull();
    expect(await repair({ limit: 10 })).toEqual({ repaired: 2, skipped: 0, remaining: 0 });
    expect((await db.query('SELECT embedding::text AS v FROM knowledge_entries WHERE id=$1', [id('ok')])).rows[0].v).toBe('[1,0,0]');
  } finally { await db.close(); }
});
