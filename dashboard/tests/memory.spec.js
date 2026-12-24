import { test, expect } from '@playwright/test';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { ensureSchema } from '../../app/src/schema.js';
import { createChunkIndexer } from '../../app/src/chunk.js';
import { createRetriever } from '../../app/src/retrieval.js';
import { createKnowledgeUpdater, createSupersede } from '../../app/src/update.js';
import { createMemory } from '../../app/src/memory.js';

// Memory 4.0 on the production schema, with 3-dimensional "embeddings" chosen per text.
async function setup(vectors = {}) {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 3, log: () => {} });
  const embed = async (text) => {
    for (const [word, v] of Object.entries(vectors)) if (text.toLowerCase().includes(word)) return v;
    return [0, 0, 1];
  };
  const update = createKnowledgeUpdater({ pool: db, embed });
  const supersede = createSupersede({ pool: db });
  const indexer = createChunkIndexer({ pool: db, embed });
  const memory = createMemory({ pool: db, embed, updateKnowledge: update, supersede });
  return { db, embed, update, supersede, indexer, memory };
}

test('writing asks for a decision near an existing memory and applies it', async () => {
  const { db, memory } = await setup({ backup: [1, 0, 0], redis: [0, 1, 0] });
  try {
    const first = await memory.write({ project: 'app', type: 'rule', title: 'Backup antes do deploy', content: 'Regra de 20/10/2026: faça backup antes do deploy.', tags: ['Deploy', 'deploy'] });
    expect(first.action).toBe('created');
    expect(first.type).toBe('regra'); // English aliases are normalized
    expect(first.tags).toEqual(['deploy']);
    expect(first.summary).toBe('Regra de 20/10/2026: faça backup antes do deploy.');
    expect(first.verified_at).toBeTruthy();

    // Same subject: nothing is written until the agent decides.
    const again = await memory.write({ project: 'app', title: 'Backup no deploy', content: 'Em 20/10/2026: backup antes de publicar.' });
    expect(again.action).toBe('needs_decision');
    expect(again.candidates[0].id).toBe(first.id);
    expect((await db.query('SELECT count(*)::int AS n FROM knowledge_entries')).rows[0].n).toBe(1);

    expect((await memory.write({ project: 'app', title: 'x', content: 'y em 20/10/2026', decision: 'noop' })).action).toBe('noop');
    const updated = await memory.write({ project: 'app', title: 'Backup antes do deploy', content: 'Regra de 20/10/2026: backup completo e testado antes do deploy.', decision: `update:${first.id}` });
    expect(updated.action).toBe('updated');
    expect(updated.tags).toEqual(['deploy']); // fields not sent are preserved

    const replaced = await memory.write({ project: 'app', title: 'Backup: nova regra', content: 'Desde 21/10/2026 o backup roda sozinho às 03h.', decision: `supersede:${first.id}` });
    expect(replaced.action).toBe('created');
    expect(replaced.superseded.id).toBe(first.id);
    expect((await db.query('SELECT status, superseded_by FROM knowledge_entries WHERE id=$1', [first.id])).rows[0]).toEqual({ status: 'superseded', superseded_by: replaced.id });

    // A different subject goes straight in, with lint warnings for the writer.
    const other = await memory.write({ project: 'app', type: 'decision', title: 'Redis', content: 'Usamos Redis, ainda sem commit.' });
    expect(other.action).toBe('created');
    expect(other.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['ephemeral', 'no_date']));

    await expect(memory.write({ project: 'app', type: 'invento', title: 'x', content: 'y' })).rejects.toMatchObject({ status: 400 });
    await expect(memory.write({ project: 'app', title: 'Gigante', content: 'palavra '.repeat(900) })).rejects.toMatchObject({ status: 422 });
    // The panel (a person who sees similar memories) is never blocked.
    expect((await memory.write({ project: 'app', title: 'Backup de novo', content: 'Backup em 22/10/2026.' }, { requireDecision: false })).action).toBe('created');
  } finally { await db.close(); }
});

test('global rules: the way each one is sent is a tag, and other memories are refused', async () => {
  const { db, memory } = await setup();
  try {
    const add = (input) => memory.write({ project: 'global', type: 'regra', content: 'Texto de 24/12/2026.', ...input }, { requireDecision: false });
    const rule = await add({ title: 'Regra A', tags: ['ui', 'sempre'] });
    await add({ title: 'Regra B' });
    const other = await add({ title: 'De um projeto', project: 'app', tags: ['sempre'] });
    const first = await memory.rules();
    expect(first.rules.map((r) => [r.title, r.sent]).sort()).toEqual([['Regra A', 'whole'], ['Regra B', 'none']]);
    const after = await memory.setRule(rule.id, 'title');
    expect(after.text).toContain(`- ${rule.id.slice(0, 8)} · Regra A`);
    expect(after.rules.find((r) => r.id === rule.id).tags).toEqual(['sempre-titulo', 'ui']);
    expect((await memory.setRule(rule.id, 'none')).text).toBe('');
    await expect(memory.setRule(other.id, 'none')).rejects.toMatchObject({ status: 404 });
  } finally { await db.close(); }
});

test('one state per project, episodes expire and the review queue explains what to fix', async () => {
  const { db, memory } = await setup({ backup: [1, 0, 0], 'cópia': [0.98, 0.05, 0], 'porta 3001': [0.45, 0.89, 0], porta: [0, 1, 0] });
  try {
    const empty = await memory.state({ project: 'app' });
    expect(empty.state).toBeNull();
    const saved = await memory.state({ project: 'app', content: 'Em 20/10/2026: memória 4.0 pronta, falta o deploy.' });
    expect(saved.type).toBe('estado');
    const overwritten = await memory.state({ project: 'app', content: 'Em 21/10/2026: deploy feito, falta a faxina.' });
    expect(overwritten.id).toBe(saved.id);
    expect((await db.query("SELECT count(*)::int AS n FROM knowledge_entries WHERE type='estado'")).rows[0].n).toBe(1);

    const episode = await memory.write({ project: 'app', type: 'episodio', title: 'Sessão de 20/10/2026', content: 'Feito hoje, sem commit.' }, { requireDecision: false });
    expect(new Date(episode.expires_at).getTime()).toBeGreaterThan(Date.now() + 40 * 86400000);
    expect(episode.warnings.map((w) => w.code)).not.toContain('ephemeral'); // episodes may talk like a log

    await memory.write({ project: 'app', type: 'fato', title: 'Backup diário', content: 'Backup diário roda às 03h desde 20/10/2026.' }, { requireDecision: false });
    await memory.write({ project: 'app', type: 'fato', title: 'Cópia diária', content: 'Cópia diária roda às 03h desde 20/10/2026.' }, { requireDecision: false });
    await memory.write({ project: 'app', type: 'fato', title: 'Porta do app', content: 'O app usa a porta 3000 e Redis 7.4.1 desde 20/10/2026.' }, { requireDecision: false });
    await memory.write({ project: 'app', type: 'fato', title: 'Porta 3001', content: 'O app usa a porta 3001 e Redis 8.0.1 desde 21/10/2026.' }, { requireDecision: false });
    await db.query("INSERT INTO knowledge_entries (id, project, type, title, content) VALUES ('00000000-0000-4000-8000-000000000099', 'app', 'learning', 'Nota antiga', 'deployEasyPanel e migraçãoConcluída')");
    await db.query("UPDATE knowledge_entries SET expires_at = now() - interval '1 day' WHERE id = $1", [episode.id]);

    const queue = await memory.review({ project: 'app' });
    const kinds = queue.issues.map((i) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(['duplicate', 'conflict', 'legacy_type', 'glued_words', 'expired_episode', 'no_vector']));
    const duplicate = queue.issues.find((i) => i.kind === 'duplicate');
    expect(duplicate.titles.sort()).toEqual(['Backup diário', 'Cópia diária']);
    expect(duplicate.suggestion).toContain('knowledge_supersede');
    expect(queue.issues[0].severity).toBe('alta');
    expect(queue.counts.duplicate).toBe(1);

    // Search counts usage, so "never used" can be found later.
    await memory.markRetrieved([saved.id]);
    expect((await db.query('SELECT retrieval_count FROM knowledge_entries WHERE id=$1', [saved.id])).rows[0].retrieval_count).toBe(1);
  } finally { await db.close(); }
});

test('passages carry their context header and the ranking prior favours rules over expired logs', async () => {
  const { db, memory, indexer, embed } = await setup({ backup: [1, 0, 0] });
  try {
    const embedded = [];
    const spy = async (text) => { embedded.push(text); return embed(text); };
    const rule = await memory.write({ project: 'app', type: 'regra', title: 'Backup antes do deploy', summary: 'Sempre fazer backup antes de publicar', tags: ['deploy'], content: 'Backup completo antes de cada deploy, desde 20/10/2026.' }, { requireDecision: false });
    const log = await memory.write({ project: 'app', type: 'episodio', title: 'Backup feito', content: 'Backup feito antes do deploy em 20/10/2026.' }, { requireDecision: false });
    await db.query("UPDATE knowledge_entries SET expires_at = now() - interval '1 day' WHERE id = $1", [log.id]);
    await createChunkIndexer({ pool: db, embed: spy }).indexEntry(rule.id);
    expect(embedded[0]).toBe('app · regra · Backup antes do deploy — Sempre fazer backup antes de publicar [deploy]\n\nBackup completo antes de cada deploy, desde 20/10/2026.');
    const heading = (await db.query('SELECT heading FROM knowledge_chunks WHERE entry_id=$1', [rule.id])).rows[0].heading;
    expect(heading).toContain('Sempre fazer backup');
    // Changing the summary changes the header, so the passages are rebuilt.
    await db.query("UPDATE knowledge_entries SET summary = 'Outro resumo' WHERE id = $1", [rule.id]);
    expect(await indexer.pendingCount()).toBeGreaterThan(0);
    await indexer.indexPending();

    const { results } = await createRetriever({ pool: db, embed })({ query: 'backup deploy', limit: 2 });
    expect(results.map((r) => r.id)).toEqual([rule.id, log.id]);
    expect(results[0]).toMatchObject({ stale: false, expired: false, summary: 'Outro resumo' });
    expect(results[1].expired).toBe(true);
    expect(results[0]).not.toHaveProperty('boost');
  } finally { await db.close(); }
});

test('a slow reranker stays within the time budget by rereading fewer candidates', async () => {
  const { db, memory, indexer, embed } = await setup({ backup: [1, 0, 0] });
  try {
    for (let i = 1; i <= 6; i++)
      await memory.write({ project: 'app', type: 'fato', title: `Backup ${i}`, content: `Backup número ${i} em 20/10/2026.` }, { requireDecision: false });
    await indexer.indexPending();
    const seen = [];
    // No race against the clock: six candidates never finish (always over budget), three answer at once,
    // so a slow CI runner cannot flip the result.
    const slow = { ready: true, load: async () => {}, score: async (_q, docs) => {
      seen.push(docs.length);
      if (docs.length > 3) await new Promise(() => {});
      return docs.map((_, i) => 1 - i / 10);
    } };
    const search = createRetriever({ pool: db, embed, reranker: slow, candidates: 6, rerankBudgetMs: 600, log: () => {} });
    const first = await search({ query: 'backup', limit: 6 });
    expect(first.ranking).toBe('rrf'); // over budget: answer in RRF order
    expect(first.timings).toMatchObject({ reranked: 6 });
    expect(first.timings.embedMs).toBeGreaterThanOrEqual(0);
    const second = await search({ query: 'backup de novo', limit: 6 });
    expect(second.ranking).toBe('rrf+rerank');
    expect(second.timings.reranked).toBe(3);
    expect(seen).toEqual([6, 3]);
    expect(second.results).toHaveLength(6); // the rest keep RRF order below
  } finally { await db.close(); }
});

test('the curator keeps memory organized inside the server and refuses unsafe model output', async () => {
  const { db, memory, update, supersede } = await setup({ backup: [1, 0, 0], redis: [0, 1, 0], grafana: [1, 1, 0] });
  const { createCurator, readable } = await import('../../app/src/curator.js');
  try {
    // Deterministic upkeep: expired episode, old type, missing summary and an identical copy.
    const episode = await memory.write({ project: 'app', type: 'episodio', title: 'Sessão de 20/10/2026', content: 'Sessão de trabalho de 20/10/2026. O deploy falhou porque a porta 3001 estava ocupada pelo Grafana; a solução foi mudar o Grafana para a porta 3002.' }, { requireDecision: false });
    await db.query("UPDATE knowledge_entries SET expires_at = now() - interval '1 day' WHERE id = $1", [episode.id]);
    await db.query("INSERT INTO knowledge_entries (id, project, type, title, content, embedding) VALUES ('00000000-0000-4000-8000-0000000000a1', 'app', 'decision', 'Decisão antiga', 'Usar Postgres desde 01/10/2026.', '[0,0,1]')");
    await db.query("INSERT INTO knowledge_entries (id, project, type, title, content, embedding, updated_at) VALUES ('00000000-0000-4000-8000-0000000000a2', 'app', 'fato', 'Cópia', 'Usar Postgres desde 01/10/2026!', '[0,0,1]', now() + interval '1 minute')");
    // Work for the model: a long memory to split and one with glued words.
    const long = await memory.write({ project: 'app', type: 'fato', title: 'Backup e Redis', content: `${'Backup diário às 03h desde 20/10/2026 em /backups/full.backup. '.repeat(45)}\n\n${'Redis 7.4.11 com appendonly desde 20/10/2026. '.repeat(45)}` }, { requireDecision: false });
    const glued = await memory.write({ project: 'app', type: 'fato', title: 'Nota de 20/10/2026', content: 'O deploy semCommit usa getCachedNotifications e naAgencia no servidor.' }, { requireDecision: false });
    const asked = [];
    const llm = {
      url: 'http://curator.test', ready: async () => true,
      ask: async (system, user) => {
        asked.push(system);
        if (system.includes('Tire dele')) return { lessons: [
          { type: 'armadilha', title: 'Porta 3001 ocupada pelo Grafana', summary: 'Conflito de porta no deploy', tags: ['deploy'], content: 'Em 20/10/2026 o deploy falhou porque a porta 3001 estava ocupada pelo Grafana; a solução foi mudar o Grafana para a porta 3002.' },
        ] };
        if (system.includes('separe palavras')) return { content: 'O deploy sem Commit usa getCachedNotifications e naAgencia no servidor.', codigo: ['naAgencia'] };
        if (system.includes('divida')) return { parts: [
          { type: 'regra', title: 'Backup diário', summary: 'Backup às 03h', tags: ['backup'], content: 'Backup diário às 03h desde 20/10/2026 em /backups/full.backup. '.repeat(20) },
          { type: 'fato', title: 'Redis com AOF', summary: 'Redis 7.4.11', tags: ['redis'], content: 'Redis 7.4.11 com appendonly desde 20/10/2026. '.repeat(20) },
        ] };
        return { content: '', andamento: [] };
      },
    };
    const curator = createCurator({ pool: db, memory, updateKnowledge: update, supersede, llm, log: () => {} });
    const ids = async () => (await db.query('SELECT id FROM knowledge_entries')).rows.map((r) => r.id);
    const before = await ids();
    const run = await curator.run({ reason: 'teste' });
    const actions = readable(run).actions.map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['arquivou episódio vencido', 'tipo decision → decisao', 'juntou duplicata idêntica', 'dividiu em 2', 'separou palavras grudadas']));
    const status = async (id) => (await db.query('SELECT status, superseded_by, content FROM knowledge_entries WHERE id = $1', [id])).rows[0];
    expect((await status(episode.id)).status).toBe('archived');
    // The lasting lesson of the expired episode became a memory that points back to it, once.
    expect(actions).toContain('tirou 1 lição(ões) do episódio vencido');
    const lesson = (await db.query("SELECT type, source, status FROM knowledge_entries WHERE title = 'Porta 3001 ocupada pelo Grafana'")).rows;
    expect(lesson).toEqual([{ type: 'armadilha', source: `episodio ${episode.id.slice(0, 8)}`, status: 'active' }]);
    expect((await db.query('SELECT metadata FROM knowledge_entries WHERE id = $1', [episode.id])).rows[0].metadata.curador.licoes).toHaveLength(1);
    expect((await status('00000000-0000-4000-8000-0000000000a1')).status).toBe('superseded');
    expect((await status(long.id)).status).toBe('superseded');
    expect((await status(glued.id)).content).toBe('O deploy sem Commit usa getCachedNotifications e naAgencia no servidor.');
    // The code name stays glued and is remembered, so the review queue stops flagging it.
    expect((await db.query('SELECT metadata FROM knowledge_entries WHERE id = $1', [glued.id])).rows[0].metadata.nomes_de_codigo).toEqual(['naAgencia']);
    expect((await memory.review({ project: 'app' })).issues.filter((i) => i.ids.includes(glued.id) && i.kind === 'glued_words')).toEqual([]);
    expect(run.errors).toEqual([]);

    // A model that drops facts is refused and the memory stays as it was.
    const lossy = await memory.write({ project: 'app', type: 'fato', title: 'Porta e versões', content: `${'Porta 3001 e Redis 7.4.11 desde 20/10/2026. '.repeat(60)}\n\n${'Bucket padaria-backups. '.repeat(60)}` }, { requireDecision: false });
    llm.ask = async () => ({ parts: [
      { type: 'fato', title: 'Porta do app', summary: 'Porta', tags: ['porta'], content: 'O app usa uma porta própria desde 20/10/2026. '.repeat(30) },
      { type: 'fato', title: 'Armazenamento', summary: 'Bucket', tags: ['bucket'], content: 'Os arquivos ficam num bucket desde 20/10/2026. '.repeat(30) },
    ] });
    const second = await curator.run({ reason: 'teste' });
    expect(second.refused.map((r) => r.id)).toContain(lossy.id);
    expect((await status(lossy.id)).status).toBe('active');
    const history = await curator.status();
    expect(history.runs).toHaveLength(2);
    // The README promise: the curator archives and supersedes, it never deletes a memory.
    expect(await ids()).toEqual(expect.arrayContaining(before));
    expect(history.llm.ready).toBe(true);
  } finally { await db.close(); }
});

test('Haiku writes passage context, reranks candidates and the server survives an API outage', async () => {
  const { db, memory, embed } = await setup({ backup: [1, 0, 0] });
  const { createHaiku, createHaikuReranker, createContextualizer } = await import('../../app/src/haiku.js');
  try {
    const rule = await memory.write({ project: 'app', type: 'regra', title: 'Backup antes do deploy', content: `${'Backup completo antes de cada deploy, desde 20/10/2026. '.repeat(30)}\n\n${'Depois de restaurar, retome as filas. '.repeat(30)}` }, { requireDecision: false });
    let down = false;
    const requests = [];
    // A fake Anthropic client: the real SDK is only loaded when no client is injected.
    const client = { messages: { create: async (params) => {
      requests.push(params);
      if (down) throw new Error('API fora do ar');
      const text = params.system.includes('Contextual Retrieval')
        ? JSON.stringify({ contexts: ['Contexto A sobre backup.', 'Contexto B sobre filas.', 'Contexto C.'] })
        : JSON.stringify({ scores: [{ id: 0, score: 2 }, { id: 1, score: 9 }] });
      return { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
    } } };
    const haiku = createHaiku({ client });
    expect(requests).toHaveLength(0);
    const embedded = [];
    const indexer = createChunkIndexer({ pool: db, embed: async (t) => { embedded.push(t); return embed(t); }, contextualize: createContextualizer({ haiku }), log: () => {} });
    await indexer.indexPending();
    const headings = (await db.query('SELECT heading, source_hash FROM knowledge_chunks WHERE entry_id = $1 ORDER BY chunk_index', [rule.id])).rows;
    expect(headings[0].heading).toContain('Contexto A sobre backup.');
    expect(headings[0].source_hash.endsWith(':ctx1')).toBe(true);
    expect(requests[0].output_config.format.type).toBe('json_schema');
    expect(requests[0].model).toBe('claude-haiku-5-5');
    expect(requests[0]).not.toHaveProperty('temperature'); // Haiku 5.5 rejects sampling parameters

    // Reranker: scores come back in document order, in [0, 1].
    expect(await createHaikuReranker({ haiku }).score('filas', ['a', 'b'])).toEqual([0.2, 0.9]);

    // Outage: a new memory is still indexed (header only) and upgraded later; old passages are not re-embedded.
    down = true;
    const fresh = await memory.write({ project: 'app', type: 'fato', title: 'Porta do app', content: 'O app usa a porta 3001 desde 20/10/2026.' }, { requireDecision: false });
    const before = embedded.length;
    await indexer.indexPending();
    const freshHash = (await db.query('SELECT source_hash FROM knowledge_chunks WHERE entry_id = $1', [fresh.id])).rows[0].source_hash;
    expect(freshHash.endsWith(':ctx0')).toBe(true);
    expect(embedded.length).toBe(before + 1); // only the new memory
    await indexer.indexPending(); // still down: nothing re-embedded
    expect(embedded.length).toBe(before + 1);
    down = false;
    await indexer.indexPending();
    expect((await db.query('SELECT source_hash FROM knowledge_chunks WHERE entry_id = $1', [fresh.id])).rows[0].source_hash.endsWith(':ctx1')).toBe(true);
    expect(haiku.stats.failures).toBeGreaterThan(0);
  } finally { await db.close(); }
});
