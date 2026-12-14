import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchQuery, createQueryCache, lexicalQuery, rerankDocument } from './search.js';

test('project and type filters are parameterized; global exclusion works without a project', () => {
  const q = buildSearchQuery({ vector: '[1]', query: 'backup', project: "a' OR true", type: 'decision', includeGlobal: false, limit: 500 });
  assert.deepEqual(q.values, ['[1]', 'backup:*', "a' OR true", 'decision', 20]);
  assert.ok(!q.text.includes("a' OR true"));
  assert.match(q.text, /project = \$3/);
  assert.match(q.text, /type = \$4/);
  assert.match(buildSearchQuery({ includeGlobal: false }).text, /project <> 'global'/);
  assert.match(buildSearchQuery({ project: 'app' }).text, /OR project = 'global'/);
});

test('cache shares concurrent computations, evicts least recently used, retries failures', async () => {
  const cache = createQueryCache(2);
  let calls = 0;
  const compute = async () => ++calls;
  assert.deepEqual(await Promise.all([cache('a', compute), cache('a', compute)]), [1, 1]);
  await cache('b', compute);
  await cache('a', compute);
  await cache('c', compute);
  await cache('b', compute);
  assert.equal(calls, 4);
  await assert.rejects(cache('bad', async () => { throw new Error('offline'); }));
  assert.equal(await cache('bad', async () => 'recovered'), 'recovered');
});

test('lexical query matches any meaningful term and resists tsquery syntax', () => {
  assert.equal(lexicalQuery('Como configuramos os backups do projeto?'), 'configura:* | backu:* | proje:*');
  assert.equal(lexicalQuery('decisões de API'), 'decis:* | api');
  assert.equal(lexicalQuery("x' & !(y) | backup:* <-> z"), 'backup:*');
  assert.equal(lexicalQuery('o que é?'), '');
  assert.equal(lexicalQuery(Array.from({ length: 30 }, (_, i) => 'x' + i).join(' ')).split(' | ').length, 16);
});

test('lexical terms ignore accents so "decisao" and "decisão" match the same passages', () => {
  assert.equal(lexicalQuery('decisao'), lexicalQuery('decisão'));
  assert.equal(lexicalQuery('Configuração'), 'configura:*');
  assert.equal(lexicalQuery('o que é?'), '');
});

test('candidate pool for the reranker can exceed the result limit, capped at 50', () => {
  assert.equal(buildSearchQuery({ vector: '[1]', query: 'x', limit: 5, candidates: 30 }).values.at(-1), 30);
  assert.equal(buildSearchQuery({ vector: '[1]', query: 'x', limit: 5, candidates: 500 }).values.at(-1), 50);
});

test('the reranker reads project, type, title, summary and the whole matching passage', () => {
  const passage = 'x'.repeat(1700) + ' 1 ponto a cada R$ 1.000';
  const doc = rerankDocument({ project: 'acme', type: 'fato', title: 'Regras', summary: 'Pontos por venda.', semantic_passage: passage });
  assert.ok(doc.startsWith('acme · fato · Regras — Pontos por venda.\n'));
  assert.ok(doc.includes('1 ponto a cada R$ 1.000'));
});

test('home boosts the caller project without filtering the others out', () => {
  const q = buildSearchQuery({ vector: '[1]', query: 'deploy', home: "x' OR true", limit: 5 });
  assert.deepEqual(q.values, ['[1]', 'deploy:*', "x' OR true", 5]);
  assert.ok(!q.text.includes("x' OR true"));
  assert.match(q.text, /CASE WHEN e\.project = \$3 THEN 2 ELSE 0 END/);
  assert.doesNotMatch(q.text, /WHERE status = 'active' AND/);
  assert.doesNotMatch(buildSearchQuery({ query: 'deploy' }).text, /e\.project = \$/);
});

test('compact results carry the short id, the origin and a capped passage', async () => {
  const { compactResult } = await import('./search.js');
  const row = { id: '0123456789abcdef', project: 'outro', type: 'fato', title: 'T', summary: 'S', passage: 'x'.repeat(700), rerank_score: 0.8333, age_days: 3, stale: false, content: 'grande' };
  const c = compactResult(row, 'meu');
  assert.equal(c.id, '01234567');
  assert.equal(c.other_project, true);
  assert.equal(c.score, 0.83);
  assert.equal(c.passage.length, 601);
  assert.equal(c.content, undefined);
  assert.equal(c.stale, undefined);
  assert.equal(compactResult({ ...row, project: 'global' }, 'meu').other_project, undefined);
  assert.equal(compactResult(row).other_project, undefined);
});
