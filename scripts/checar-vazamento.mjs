// Leak gate: blocks the commit if any file that git would publish contains a forbidden
// term (personal domains, IPs, emails, client names) or a secret found by gitleaks.
// The term list lives outside git (termos-proibidos.txt, or HIPOCAMPO_TERMOS); without it
// the gate fails, so a missing list never looks like a clean result.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('\\', '/');

// One term per line. "term | FILE, OTHER" allows the term only in those files (e.g. the
// author's name in LICENSE).
export function parseTerms(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [term, allow = ''] = l.split('|');
    return { term: fold(term.trim()), allow: allow.split(',').map((f) => f.trim()).filter(Boolean) };
  });
}

// Whole-word match: "sorvete" hits "Sorvete" and "sorvete-propostas", not "sorveteria".
export function findTerms(text, terms, file = '') {
  const res = terms.filter((t) => !t.allow.includes(file))
    .map(({ term }) => [term, new RegExp(`(?<![a-z0-9])${term.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![a-z0-9])`)]);
  const hits = [];
  fold(text).split('\n').forEach((line, i) => {
    for (const [term, re] of res) if (re.test(line)) hits.push({ line: i + 1, term });
  });
  return hits;
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const listPath = process.env.HIPOCAMPO_TERMOS || path.join(root, 'termos-proibidos.txt');
  if (!existsSync(listPath)) {
    console.error(`Failed: list of forbidden terms not found at ${listPath}.`);
    process.exit(1);
  }
  const terms = parseTerms(readFileSync(listPath, 'utf8'));
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root })
    .toString().split('\0').filter(Boolean);

  let problems = 0;
  for (const file of files) {
    for (const h of findTerms(file, terms)) { problems++; console.error(`${file}: file name contains "${h.term}"`); }
    const buf = readFileSync(path.join(root, file));
    if (buf.includes(0)) continue; // binary (fonts, images)
    for (const h of findTerms(buf.toString('utf8'), terms, file)) { problems++; console.error(`${file}:${h.line}: contains "${h.term}"`); }
  }

  // gitleaks scans a copy of exactly the files git would publish, so ignored files such
  // as acessos.md never count, and a file that stops being ignored is caught.
  const tmp = mkdtempSync(path.join(tmpdir(), 'hipocampo-gate-'));
  try {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
      copyFileSync(path.join(root, file), path.join(tmp, file));
    }
    const gl = spawnSync(process.env.GITLEAKS || 'gitleaks', ['dir', tmp, '--no-banner', '--redact', '--exit-code', '3'], { encoding: 'utf8' });
    if (gl.error) { console.error(`Failed: gitleaks not found (${gl.error.code}). Install it from https://github.com/gitleaks/gitleaks (on Windows: winget install Gitleaks.Gitleaks).`); process.exit(1); }
    if (gl.status === 3) { problems++; console.error(gl.stdout + gl.stderr); }
    else if (gl.status !== 0) { console.error(`Failed: gitleaks exited with ${gl.status}.\n${gl.stderr}`); process.exit(1); }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  if (problems) { console.error(`\nBlocked: ${problems} problem(s) in ${files.length} files.`); process.exit(1); }
  console.log(`Clean: ${files.length} files, ${terms.length} terms, and gitleaks found nothing.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
