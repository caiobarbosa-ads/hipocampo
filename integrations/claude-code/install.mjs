#!/usr/bin/env node
// Installs or updates the knowledge hooks for the current user:
//   node integrations/claude-code/install.mjs [claude] [codex] [antigravity]
// With no names, installs for every client whose folder exists (~/.claude, ~/.codex, ~/.gemini).
// Copies knowledge-*.mjs (tests excluded) into the client's hooks folder and registers the hooks:
//   Claude Code  ~/.claude/settings.json      SessionStart (two), SubagentStart, UserPromptSubmit, Stop
//   Codex        ~/.codex/hooks.json          the same events (trust them once with /hooks)
//   Antigravity  ~/.gemini/config/hooks.json  SessionStart, PreInvocation (once per message), Stop
// With --setup (the Instalação tab of the dashboard, for a new PC) it also downloads the other
// files from the server, connects the MCP in the three clients, writes KNOWLEDGE_URL and appends the
// memory rules (regras-knowledge.md) to each client's global instructions.
// Running it again only refreshes: entries pointing at these scripts are replaced, everything else
// is kept, and the previous file is saved next to it. The key stays in the KNOWLEDGE_MCP_TOKEN
// environment variable; the server address comes from KNOWLEDGE_URL (env of settings.json for Claude
// Code, --url= in the command for the others). Run by hand in a terminal, --setup asks for the
// address and the key when they are missing, and saves the key in the user's environment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const here = path.dirname(fileURLToPath(import.meta.url));
// Where the hook scripts are copied from: this folder, or the download folder after --setup.
let src = here;
const home = os.homedir();
const OURS = /knowledge-(session-start|rules|prompt|stop)\.mjs/;

// What the installer says, in --language=pt|es|en (the dashboard fills it in) or the system's language.
const SAY = {
  pt: {
    needUrl: "Use --url=<endereço do servidor> e defina KNOWLEDGE_MCP_TOKEN antes do --setup.",
    noServer: "Não consegui falar com {url}. Confira o endereço e se o servidor está no ar.",
    noDownload: "Não consegui baixar {name} (HTTP {status}). Confira o endereço e a chave.",
    claudeMcp: "Claude Code: MCP knowledge conectado.",
    claudeMissing: "Claude Code: não achei o comando claude; conecte o MCP pelo /mcp ou rode de novo depois de instalar.",
    codexMcp: "Codex: MCP knowledge conectado e regras da memória no AGENTS.md.",
    agyMcp: "Antigravity: MCP knowledge conectado e regras da memória em rules.",
    checkOk: "Teste: o servidor respondeu; {n} regras globais chegam em toda sessão.",
    checkBad: "Teste: o servidor não respondeu certo ({status}).",
    noConnection: "sem conexão",
    askUrl: "Endereço do servidor (ex.: https://memoria.exemplo.com ou http://localhost:3001): ",
    badUrl: "Endereço inválido: comece com http:// ou https://.",
    askKey: "Chave do servidor (MCP_API_KEY do .env; não aparece ao digitar): ",
    keySaved: "Chave guardada {where}.",
    inUserEnv: "nas variáveis de ambiente do usuário",
    inFile: "em {file}",
    keyNotSaved: "Não consegui guardar a chave; defina KNOWLEDGE_MCP_TOKEN à mão.",
    claudeHooks: "Claude Code: hooks em {dir}, registrados em {file}.",
    codexHooks: "Codex: hooks em {dir}, registrados em {file}. Abra o Codex, rode /hooks e confie nos hooks do knowledge.",
    agyHooks: "Antigravity: hooks em {dir}, registrados em {file}.",
    noToken: "Aviso: KNOWLEDGE_MCP_TOKEN não está definida; sem ela os hooks não fazem nada.",
    noUrl: "Aviso: defina KNOWLEDGE_URL (ou env.KNOWLEDGE_URL no settings.json do Claude Code) com o endereço do servidor.",
    restart: "Reinicie as sessões abertas para valer.",
  },
  es: {
    needUrl: "Usa --url=<dirección del servidor> y define KNOWLEDGE_MCP_TOKEN antes de --setup.",
    noServer: "No pude comunicarme con {url}. Revisa la dirección y que el servidor esté en marcha.",
    noDownload: "No pude descargar {name} (HTTP {status}). Revisa la dirección y la clave.",
    claudeMcp: "Claude Code: MCP knowledge conectado.",
    claudeMissing: "Claude Code: no encontré el comando claude; conecta el MCP con /mcp o vuelve a ejecutarlo después de instalarlo.",
    codexMcp: "Codex: MCP knowledge conectado y reglas de la memoria en AGENTS.md.",
    agyMcp: "Antigravity: MCP knowledge conectado y reglas de la memoria en rules.",
    checkOk: "Prueba: el servidor respondió; {n} reglas globales llegan en cada sesión.",
    checkBad: "Prueba: el servidor no respondió bien ({status}).",
    noConnection: "sin conexión",
    askUrl: "Dirección del servidor (p. ej.: https://memoria.ejemplo.com o http://localhost:3001): ",
    badUrl: "Dirección no válida: empieza con http:// o https://.",
    askKey: "Clave del servidor (MCP_API_KEY del .env; no se ve al escribir): ",
    keySaved: "Clave guardada {where}.",
    inUserEnv: "en las variables de entorno del usuario",
    inFile: "en {file}",
    keyNotSaved: "No pude guardar la clave; define KNOWLEDGE_MCP_TOKEN a mano.",
    claudeHooks: "Claude Code: hooks en {dir}, registrados en {file}.",
    codexHooks: "Codex: hooks en {dir}, registrados en {file}. Abre Codex, ejecuta /hooks y confía en los hooks de knowledge.",
    agyHooks: "Antigravity: hooks en {dir}, registrados en {file}.",
    noToken: "Aviso: KNOWLEDGE_MCP_TOKEN no está definida; sin ella los hooks no hacen nada.",
    noUrl: "Aviso: define KNOWLEDGE_URL (o env.KNOWLEDGE_URL en el settings.json de Claude Code) con la dirección del servidor.",
    restart: "Reinicia las sesiones abiertas para que surta efecto.",
  },
  en: {
    needUrl: "Use --url=<server address> and set KNOWLEDGE_MCP_TOKEN before --setup.",
    noServer: "Could not reach {url}. Check the address and that the server is up.",
    noDownload: "Could not download {name} (HTTP {status}). Check the address and the key.",
    claudeMcp: "Claude Code: knowledge MCP connected.",
    claudeMissing: "Claude Code: the claude command was not found; connect the MCP with /mcp or run this again after installing it.",
    codexMcp: "Codex: knowledge MCP connected and memory rules in AGENTS.md.",
    agyMcp: "Antigravity: knowledge MCP connected and memory rules in rules.",
    checkOk: "Check: the server answered; {n} global rules reach every session.",
    checkBad: "Check: the server did not answer correctly ({status}).",
    noConnection: "no connection",
    askUrl: "Server address (e.g. https://memory.example.com or http://localhost:3001): ",
    badUrl: "Invalid address: start with http:// or https://.",
    askKey: "Server key (MCP_API_KEY from .env; hidden while you type): ",
    keySaved: "Key saved {where}.",
    inUserEnv: "in the user's environment variables",
    inFile: "in {file}",
    keyNotSaved: "Could not save the key; set KNOWLEDGE_MCP_TOKEN by hand.",
    claudeHooks: "Claude Code: hooks in {dir}, registered in {file}.",
    codexHooks: "Codex: hooks in {dir}, registered in {file}. Open Codex, run /hooks and trust the knowledge hooks.",
    agyHooks: "Antigravity: hooks in {dir}, registered in {file}.",
    noToken: "Warning: KNOWLEDGE_MCP_TOKEN is not set; without it the hooks do nothing.",
    noUrl: "Warning: set KNOWLEDGE_URL (or env.KNOWLEDGE_URL in Claude Code's settings.json) to the server address.",
    restart: "Restart open sessions for this to take effect.",
  },
};
const wanted = (process.argv.find((a) => a.startsWith("--language=")) || "").slice(11) || Intl.DateTimeFormat().resolvedOptions().locale;
const LANG = ["pt", "es", "en"].find((code) => wanted.toLowerCase().startsWith(code)) || "en";
const say = (key, params = {}) => SAY[LANG][key].replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));

export const HOOKS = [
  { event: "SessionStart", script: "knowledge-session-start.mjs", timeout: 10 },
  // Its own hook: Claude Code measures the 10,000 character cap per hook, so rules never push out the project's state.
  { event: "SessionStart", script: "knowledge-rules.mjs", timeout: 10 },
  { event: "SubagentStart", script: "knowledge-session-start.mjs", timeout: 10 },
  { event: "UserPromptSubmit", script: "knowledge-prompt.mjs", timeout: 15 },
  { event: "Stop", script: "knowledge-stop.mjs", timeout: 10 },
];
const AGY_EVENTS = { SessionStart: "SessionStart", UserPromptSubmit: "PreInvocation", Stop: "Stop" };

const command = (dir, script, client, url) =>
  `node "${dir.replace(/\\/g, "/")}/${script}"${client === "claude" ? "" : ` --client=${client}`}${url ? ` --url=${url}` : ""}`;

// Pure: Claude Code settings or Codex hooks.json with each knowledge hook registered once.
export function withHooks(settings, dir, client = "claude", url = "") {
  const next = { ...settings, hooks: { ...(settings.hooks || {}) } };
  const ours = (group) => (group.hooks || []).some((h) => [h.command, ...(h.args || [])].some((part) => OURS.test(String(part))));
  for (const event of new Set(HOOKS.map((h) => h.event))) {
    next.hooks[event] = (next.hooks[event] || []).filter((group) => !ours(group));
  }
  for (const { event, script, timeout } of HOOKS) {
    next.hooks[event].push({ hooks: [{ type: "command", command: command(dir, script, client, url), timeout }] });
  }
  return next;
}

// Pure: Antigravity hooks.json (named hooks, events without matchers) with a "knowledge" hook.
export function withAgyHooks(config, dir, url = "") {
  const knowledge = {};
  for (const { event, script, timeout } of HOOKS) {
    const name = AGY_EVENTS[event];
    if (name) (knowledge[name] ??= []).push({ type: "command", command: command(dir, script, "antigravity", url), timeout });
  }
  return { ...config, knowledge };
}

// Files the server hands out at /api/install/<name> (install.mjs itself is fetched first by hand).
export const FILES = ["knowledge-lib.mjs", "knowledge-session-start.mjs", "knowledge-rules.mjs", "knowledge-prompt.mjs", "knowledge-stop.mjs", "regras-knowledge.md"];
const RULES_MARK = "MCP `knowledge`";

// Pure: Codex config.toml with [mcp_servers.knowledge] replaced by native streamable HTTP.
export function withCodexMcp(toml, url) {
  const block = `[mcp_servers.knowledge]\nurl = "${url}/mcp"\nbearer_token_env_var = "KNOWLEDGE_MCP_TOKEN"\n`;
  let skip = false;
  const kept = toml.split(/\r?\n/).filter((line) => {
    if (/^\s*\[/.test(line)) skip = /^\s*\[mcp_servers\.knowledge[.\]]/.test(line);
    return !skip;
  }).join("\n").trimEnd();
  return `${kept ? `${kept}\n\n` : ""}${block}`;
}

// Pure: Antigravity mcp_config.json with the knowledge server through mcp-remote.
export function withAgyMcp(config, url, token, windows = process.platform === "win32") {
  const knowledge = { command: windows ? "npx.cmd" : "npx", args: ["-y", "mcp-remote", `${url}/mcp`, "--header", `Authorization: Bearer ${token}`] };
  return { ...config, mcpServers: { ...(config.mcpServers || {}), knowledge } };
}

// Pure: global instructions with the memory rules appended once.
export function withRules(text, rules) {
  if (text.includes(RULES_MARK)) return text;
  return `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${rules.trim()}\n`;
}

// Pure: shell startup file with one export line for the key (replaced, never duplicated).
export function withTokenExport(text, token) {
  const line = `export KNOWLEDGE_MCP_TOKEN='${token.replace(/'/g, "'\\''")}'`;
  const kept = text.split(/\r?\n/).filter((l) => !/^\s*export\s+KNOWLEDGE_MCP_TOKEN=/.test(l)).join("\n").trimEnd();
  return `${kept ? `${kept}\n` : ""}${line}\n`;
}

// Pure: a server address the installer accepts, without the trailing slash; "" when it is not one.
export function serverUrl(text) {
  const raw = String(text || "").trim().replace(/\/+$/, "");
  try { return /^https?:$/.test(new URL(raw).protocol) ? raw : ""; } catch { return ""; }
}

// Questions on the terminal through one interface (typed-ahead lines wait in its queue); with hidden,
// what is typed is not echoed (for the key). Ending the input (Ctrl+D) answers null.
function asker() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const lines = rl[Symbol.asyncIterator]();
  const echo = rl._writeToOutput.bind(rl);
  let hidden = false;
  rl._writeToOutput = (s) => { if (!hidden) echo(s); };
  const ask = async (question, opts = {}) => {
    process.stdout.write(question);
    hidden = Boolean(opts.hidden);
    const { value, done } = await lines.next();
    if (hidden) process.stdout.write("\n");
    hidden = false;
    return done ? null : String(value).trim();
  };
  return { ask, close: () => rl.close() };
}

// Keeps the key in the user's environment, never in argv or on screen: Windows user variables, else the shell startup file.
function saveToken(token) {
  if (process.platform === "win32") {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", "[Environment]::SetEnvironmentVariable('KNOWLEDGE_MCP_TOKEN', $env:HIPOCAMPO_TOKEN, 'User')"],
      { env: { ...process.env, HIPOCAMPO_TOKEN: token }, stdio: "ignore" });
    return r.status === 0 ? say("inUserEnv") : "";
  }
  const file = path.join(home, (process.env.SHELL || "").endsWith("zsh") ? ".zshrc" : ".bashrc");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  writePrivate(file, withTokenExport(text, token));
  return say("inFile", { file });
}

function windowsUserEnv(name) {
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Environment", "/v", name], { encoding: "utf8" });
    return out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.+)`))?.[1].trim() || "";
  } catch { return ""; }
}

// The first copy is the user's original: later runs never replace it.
function backupOnce(file, raw) {
  try { fs.writeFileSync(`${file}.antes-hooks-knowledge`, raw, { flag: "wx", mode: 0o600 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, "utf8");
  const data = JSON.parse(raw); // A broken file stops here, untouched.
  backupOnce(file, raw);
  return data;
}

// For files that hold the key: readable only by the user (mode applies only on creation, hence chmod).
function writePrivate(file, text) {
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function copyScripts(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = fs.readdirSync(src).filter((f) => /^knowledge-.*\.mjs$/.test(f) && !f.endsWith(".test.mjs"));
  for (const file of files) fs.copyFileSync(path.join(src, file), path.join(dir, file));
}

async function setup({ url, token, claudeDir, codexDir, agyDir, want }) {
  if (!url || !token) throw new Error(say("needUrl"));
  // A temporary folder, so a run from a cloned repository never overwrites its own files.
  src = fs.mkdtempSync(path.join(os.tmpdir(), "hipocampo-install-"));
  for (const name of FILES) {
    const res = await fetch(`${url}/api/install/${name}`, { headers: { authorization: `Bearer ${token}` } })
      .catch(() => { throw new Error(say("noServer", { url })); });
    if (!res.ok) throw new Error(say("noDownload", { name, status: res.status }));
    fs.writeFileSync(path.join(src, name), await res.text());
  }
  const rules = fs.readFileSync(path.join(src, "regras-knowledge.md"), "utf8");
  const writeRules = (file) => {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, withRules(text, rules));
  };

  if (want("claude", claudeDir)) {
    // The CLI, not ~/.claude.json: a running Claude Code rewrites that file. The key goes as an argument, never to the screen.
    spawnSync("claude", ["mcp", "remove", "knowledge", "--scope", "user"], { stdio: "ignore" });
    const add = spawnSync("claude", ["mcp", "add", "--transport", "http", "--scope", "user", "knowledge", `${url}/mcp`, "--header", `Authorization: Bearer ${token}`], { stdio: "ignore" });
    console.log(say(add.status === 0 ? "claudeMcp" : "claudeMissing"));
    const file = path.join(claudeDir, "settings.json");
    const settings = readJson(file);
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...settings, env: { ...(settings.env || {}), KNOWLEDGE_URL: url } }, null, 2)}\n`);
    writeRules(path.join(claudeDir, "CLAUDE.md"));
  }
  if (want("codex", codexDir)) {
    const file = path.join(codexDir, "config.toml");
    const toml = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (toml) backupOnce(file, toml);
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(file, withCodexMcp(toml, url));
    writeRules(path.join(codexDir, "AGENTS.md"));
    console.log(say("codexMcp"));
  }
  if (want("antigravity", path.dirname(agyDir))) {
    const file = path.join(agyDir, "mcp_config.json");
    fs.mkdirSync(agyDir, { recursive: true });
    writePrivate(file, `${JSON.stringify(withAgyMcp(readJson(file), url, token), null, 2)}\n`);
    writeRules(path.join(agyDir, "rules", "knowledge-memory.md"));
    console.log(say("agyMcp"));
  }
}

async function check(url, token) {
  const res = await fetch(`${url}/api/rules`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
  const body = res?.ok ? await res.json() : null;
  console.log(body ? say("checkOk", { n: body.rules.filter((r) => r.sent !== "none").length }) : say("checkBad", { status: res?.status ?? say("noConnection") }));
}

async function main() {
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  const codexDir = process.env.CODEX_HOME || path.join(home, ".codex");
  const agyDir = path.join(home, ".gemini", "config");
  const claudeSettings = path.join(claudeDir, "settings.json");
  const argUrl = (process.argv.find((a) => a.startsWith("--url=")) || "").slice(6).replace(/\/$/, "");
  let url = argUrl || process.env.KNOWLEDGE_URL
    || (fs.existsSync(claudeSettings) ? JSON.parse(fs.readFileSync(claudeSettings, "utf8")).env?.KNOWLEDGE_URL : "")
    || "";

  let token = process.env.KNOWLEDGE_MCP_TOKEN || (process.platform === "win32" ? windowsUserEnv("KNOWLEDGE_MCP_TOKEN") : "");
  // By hand in a terminal, --setup asks for what is missing; run by an agent (no terminal) it keeps failing with the hint.
  if (process.argv.includes("--setup") && process.stdin.isTTY && (!url || !token)) {
    const { ask, close } = asker();
    for (let tries = 0, answer = ""; !url && tries < 3 && answer !== null; tries++) {
      answer = await ask(say("askUrl"));
      url = serverUrl(answer);
      if (!url && answer !== null) console.log(say("badUrl"));
    }
    if (url && !token) {
      token = (await ask(say("askKey"), { hidden: true })) || "";
      if (token) {
        const where = saveToken(token);
        console.log(where ? say("keySaved", { where }) : say("keyNotSaved"));
      }
    }
    close();
  }
  if (token) process.env.KNOWLEDGE_MCP_TOKEN = token;

  const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const want = (name, dir) => (asked.length ? asked.includes(name) : fs.existsSync(dir));
  if (process.argv.includes("--setup")) await setup({ url, token, claudeDir, codexDir, agyDir, want });

  if (want("claude", claudeDir)) {
    const dir = path.join(claudeDir, "hooks");
    copyScripts(dir);
    fs.writeFileSync(claudeSettings, `${JSON.stringify(withHooks(readJson(claudeSettings), dir), null, 2)}\n`);
    console.log(say("claudeHooks", { dir, file: claudeSettings }));
  }
  if (want("codex", codexDir)) {
    const dir = path.join(codexDir, "hooks");
    const file = path.join(codexDir, "hooks.json");
    copyScripts(dir);
    fs.writeFileSync(file, `${JSON.stringify(withHooks(readJson(file), dir, "codex", url), null, 2)}\n`);
    console.log(say("codexHooks", { dir, file }));
  }
  if (want("antigravity", path.dirname(agyDir))) {
    const dir = path.join(agyDir, "hooks");
    const file = path.join(agyDir, "hooks.json");
    copyScripts(dir);
    fs.writeFileSync(file, `${JSON.stringify(withAgyHooks(readJson(file), dir, url), null, 2)}\n`);
    console.log(say("agyHooks", { dir, file }));
  }

  if (!process.env.KNOWLEDGE_MCP_TOKEN && !process.env.MCP_API_KEY) console.log(say("noToken"));
  if (!url) console.log(say("noUrl"));
  if (url && token) await check(url, token);
  console.log(say("restart"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
