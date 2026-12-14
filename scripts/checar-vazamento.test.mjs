import assert from 'node:assert/strict';
import test from 'node:test';
import { findTerms, parseTerms } from './checar-vazamento.mjs';

const terms = parseTerms('# comment\nPadaria Ágata\nsorvete\nexample.com.br\nusers/maria\n');

test('ignores case and accents', () => {
  assert.deepEqual(findTerms('ok\nCliente PADARIA AGATA', terms), [{ line: 2, term: 'padaria agata' }]);
});

test('matches whole words only', () => {
  assert.equal(findTerms('sorvete-propostas', terms).length, 1);
  assert.equal(findTerms('sorveteria nova', terms).length, 0);
});

test('allows a term only in the listed files', () => {
  const t = parseTerms('Maria Souza | LICENSE, README.md');
  assert.equal(findTerms('Copyright Maria Souza', t, 'LICENSE').length, 0);
  assert.equal(findTerms('by Maria Souza', t, 'app/x.js').length, 1);
});

test('matches domains and Windows paths', () => {
  assert.equal(findTerms('https://rag.example.com.br/mcp', terms).length, 1);
  assert.equal(findTerms('C:\\Users\\Maria\\Documents', terms).length, 1);
});
