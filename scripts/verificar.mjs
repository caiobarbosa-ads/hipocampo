// Local gate: run it before every push or deploy.
// Usage: node scripts/verificar.mjs [--no-dashboard]
// Checks the syntax of all JavaScript, the app tests, the dashboard tests (Playwright,
// Chromium and Firefox), the hook, leak checker and translation tests, whether the compose files
// are valid and, with the maintainer's list of terms, that nothing personal or secret leaked.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const semPainel = process.argv.includes('--no-dashboard') || process.argv.includes('--sem-painel');
const falhas = [];
const naoVerificado = [];

function rodar(nome, cmd, args, opts = {}) {
  process.stdout.write(`\n== ${nome}\n`);
  // One line with a shell: on Windows npm is a .cmd file (the arguments here are fixed).
  const r = spawnSync([cmd, ...args].join(' '), { stdio: 'inherit', shell: true, cwd: root, ...opts });
  if (r.status !== 0) falhas.push(nome);
  return r.status === 0;
}

function arquivosJs(dir) {
  const fora = new Set(['node_modules', 'test-results', 'playwright-report', '.git']);
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return fora.has(e.name) ? [] : arquivosJs(p);
    return /\.(m?js)$/.test(e.name) ? [p] : [];
  });
}

// 1. Syntax
process.stdout.write('\n== JavaScript syntax\n');
const js = ['app', 'dashboard', 'scripts', 'deploy', 'integrations'].flatMap((d) => arquivosJs(path.join(root, d)));
const comErro = js.filter((f) => spawnSync(process.execPath, ['--check', f], { stdio: 'inherit' }).status !== 0);
if (comErro.length) falhas.push('JavaScript syntax');
else process.stdout.write(`${js.length} files ok\n`);

// 2. Tests
rodar('App tests', 'npm', ['test'], { cwd: path.join(root, 'app') });
if (semPainel) {
  process.stdout.write('\n== Dashboard tests: skipped (--no-dashboard)\n');
  naoVerificado.push('dashboard tests');
} else rodar('Dashboard tests', 'npm', ['test'], { cwd: path.join(root, 'dashboard') });

rodar('Hook tests', 'node', ['--test', 'integrations/claude-code/hooks.test.mjs']);
rodar('Leak checker tests', 'node', ['--test', 'scripts/checar-vazamento.test.mjs']);
rodar('Translation tests', 'node', ['--test', 'scripts/traducoes.test.mjs']);

// 3. Leaks: only someone with the list of forbidden terms (kept out of git) can check this.
if (process.env.HIPOCAMPO_TERMOS || existsSync(path.join(root, 'termos-proibidos.txt'))) {
  rodar('Leaks (terms and gitleaks)', 'node', ['scripts/checar-vazamento.mjs']);
} else {
  process.stdout.write('\n== Leaks: no termos-proibidos.txt, NOT checked\n');
  naoVerificado.push('leaks (no list of terms)');
}

// 4. Compose (dummy values only for interpolation; nothing starts)
const docker = spawnSync('docker compose version', { stdio: 'ignore', shell: true });
if (docker.status !== 0) {
  process.stdout.write('\n== Compose: docker not found, NOT checked\n');
  naoVerificado.push('compose (no docker)');
} else {
  const env = { ...process.env, POSTGRES_PASSWORD: 'x', HIPOCAMPO_DB_PASSWORD: 'x', DATABASE_URL: 'x', MCP_API_KEY: 'x', DASHBOARD_PASSWORD: 'x' };
  for (const f of ['compose.yaml', 'compose.local.yaml', 'compose.prod.yaml']) {
    rodar(`Compose ${f}`, 'docker', ['compose', '-f', f, 'config', '-q'], { env });
  }
}

process.stdout.write('\n');
if (falhas.length) {
  console.error(`GATE CLOSED: failed ${falhas.join(', ')}`);
  process.exit(1);
}
console.log(naoVerificado.length
  ? `GATE OPEN, but not checked: ${naoVerificado.join(', ')}.`
  : 'GATE OPEN: everything passed.');
