// Portão local: roda antes de cada push ou deploy.
// Uso: node scripts/verificar.mjs [--sem-painel]
// Confere a sintaxe de todo o JavaScript, os testes do app, os testes do painel
// (Playwright, Chromium e Firefox), os dos hooks e do verificador de vazamento, se os arquivos
// compose são válidos e, com a lista de termos do mantenedor, se nada pessoal ou secreto vazou.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const semPainel = process.argv.includes('--sem-painel');
const falhas = [];
const naoVerificado = [];

function rodar(nome, cmd, args, opts = {}) {
  process.stdout.write(`\n== ${nome}\n`);
  // Linha única com shell: no Windows o npm é um .cmd (os argumentos aqui são fixos).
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

// 1. Sintaxe
process.stdout.write('\n== Sintaxe do JavaScript\n');
const js = ['app', 'dashboard', 'scripts', 'deploy', 'integrations'].flatMap((d) => arquivosJs(path.join(root, d)));
const comErro = js.filter((f) => spawnSync(process.execPath, ['--check', f], { stdio: 'inherit' }).status !== 0);
if (comErro.length) falhas.push('Sintaxe do JavaScript');
else process.stdout.write(`${js.length} arquivos ok\n`);

// 2. Testes
rodar('Testes do app', 'npm', ['test'], { cwd: path.join(root, 'app') });
if (semPainel) {
  process.stdout.write('\n== Testes do painel: pulados (--sem-painel)\n');
  naoVerificado.push('testes do painel');
} else rodar('Testes do painel', 'npm', ['test'], { cwd: path.join(root, 'dashboard') });

rodar('Testes dos hooks', 'node', ['--test', 'integrations/claude-code/hooks.test.mjs']);
rodar('Testes do verificador de vazamento', 'node', ['--test', 'scripts/checar-vazamento.test.mjs']);
rodar('Testes de tradução', 'node', ['--test', 'scripts/traducoes.test.mjs']);

// 3. Vazamento: só quem tem a lista de termos proibidos (fora do git) consegue conferir.
if (process.env.HIPOCAMPO_TERMOS || existsSync(path.join(root, 'termos-proibidos.txt'))) {
  rodar('Vazamento (termos e gitleaks)', 'node', ['scripts/checar-vazamento.mjs']);
} else {
  process.stdout.write('\n== Vazamento: sem termos-proibidos.txt, NÃO verificado\n');
  naoVerificado.push('vazamento (sem lista de termos)');
}

// 4. Compose (valores fictícios só para a interpolação; nada sobe)
const docker = spawnSync('docker compose version', { stdio: 'ignore', shell: true });
if (docker.status !== 0) {
  process.stdout.write('\n== Compose: docker não encontrado, NÃO verificado\n');
  naoVerificado.push('compose (sem docker)');
} else {
  const env = { ...process.env, POSTGRES_PASSWORD: 'x', HIPOCAMPO_DB_PASSWORD: 'x', DATABASE_URL: 'x', MCP_API_KEY: 'x', DASHBOARD_PASSWORD: 'x' };
  for (const f of ['compose.yaml', 'compose.local.yaml', 'compose.prod.yaml']) {
    rodar(`Compose ${f}`, 'docker', ['compose', '-f', f, 'config', '-q'], { env });
  }
}

process.stdout.write('\n');
if (falhas.length) {
  console.error(`PORTÃO FECHADO: falhou ${falhas.join(', ')}`);
  process.exit(1);
}
console.log(naoVerificado.length
  ? `PORTÃO ABERTO, mas sem verificar: ${naoVerificado.join(', ')}.`
  : 'PORTÃO ABERTO: tudo passou.');
