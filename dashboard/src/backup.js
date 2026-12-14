// Backup and restore of the whole database from the panel: the same pg_dump -Fc file that
// the optional deploy/backup.sh makes, so one file does both jobs.
// Export dumps into a temporary file, checks it with pg_restore --list and only then sends it.
// Restore is two steps: the upload is validated and summarised, and only an explicit
// "Restaurar agora" replaces the data. The replacement runs in one psql transaction
// (drop the public schema, recreate it, load the dump), so any error leaves the current data intact.
import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import readline from "readline";
import { pipeline } from "stream/promises";

const MAX_UPLOAD = Number(process.env.BACKUP_MAX_BYTES) || 2 * 1024 ** 3;
const UPLOAD_TTL = 30 * 60 * 1000;
const PG_TOOL_TIMEOUT = 15 * 60 * 1000;
const TMP_PREFIX = "hipocampo-backup-";

// The server's time zone from TZ (UTC when unset). Node reports an invalid name as Etc/Unknown, which Intl
// and PostgreSQL refuse, so it falls back to UTC.
// Empties the database before a restore. The hipocampo user drops what it owns and keeps
// pgvector, which only the superuser can install (deploy/postgres-init.sh); an install that
// still connects as the superuser recreates the whole schema. See restoreList.
export const CLEAR_DATABASE = `DO $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
    CREATE EXTENSION vector;
  ELSE
    EXECUTE 'DROP OWNED BY CURRENT_USER';
  END IF;
END $$;`;

export function serverTimeZone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // On Linux an invalid TZ gives no zone at all (or Etc/Unknown) instead of an error.
  if (!zone || zone === "Etc/Unknown") return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

// Same name as deploy/backup.sh (hipocampo_AAAAMMDD_HHMMSS.dump), in the server's time zone (TZ, UTC by default).
export const backupFileName = (date = new Date(), timeZone = serverTimeZone()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return `hipocampo_${parts.year}${parts.month}${parts.day}_${parts.hour}${parts.minute}${parts.second}.dump`;
};

// libpq only expands a URL given as the dbname argument, not in PGDATABASE, so it is split here.
export function pgEnv(databaseUrl) {
  const u = new URL(databaseUrl);
  const env = {
    PGHOST: decodeURIComponent(u.hostname.replace(/^\[|\]$/g, "")),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v));
}

// Runs a PostgreSQL client tool. The connection string goes through the environment, never argv,
// so the password does not show up in the process list.
function runTool(cmd, args, databaseUrl, { stdin, stdout, timeout = PG_TOOL_TIMEOUT } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PGCONNECT_TIMEOUT: "10", ...(databaseUrl ? pgEnv(databaseUrl) : {}) };
    const child = spawn(cmd, args, { env, stdio: [stdin ? "pipe" : "ignore", stdout ? "pipe" : "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeout);
    child.stderr.on("data", (d) => { if (err.length < 20000) err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(e.code === "ENOENT" ? new Error(`${cmd} não está instalado no painel.`) : e); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(err);
      else reject(new Error(signal ? `${cmd} interrompido (${signal}).` : (err.trim().split("\n").slice(-6).join("\n") || `${cmd} saiu com código ${code}.`)));
    });
    if (stdout) stdout(child.stdout);
    if (stdin) stdin(child.stdin);
  });
}

const capture = (into) => (stream) => stream.on("data", (d) => into.push(d));

// The public schema and pgvector belong to the database, not to the backup: CLEAR_DATABASE
// keeps or recreates them, so the restore skips their entries (a schema created by an old
// restore would otherwise fail with "already exists", and only pgvector's owner may comment on it).
const KEPT_IN_PLACE = /^\d+; \d+ \d+ (SCHEMA - public|EXTENSION - vector|COMMENT - (SCHEMA public|EXTENSION vector))(\s|$)/;
export const restoreList = (list) => list.split("\n").map((line) => (KEPT_IN_PLACE.test(line) ? `;${line}` : line)).join("\n");

async function listArchive(file) {
  const out = [];
  await runTool("pg_restore", ["--list", file], null, { stdout: capture(out), timeout: 120000 });
  return Buffer.concat(out).toString("utf8");
}

// Counts the rows of knowledge_entries (and how many are active) from its COPY block without
// loading the dump into memory: the status column is found in the COPY column list.
export function entryCounter() {
  let inside = false;
  let done = false; // only the first COPY block (pg_restore --table prints just one)
  let statusAt = -1;
  const counts = { total: 0, active: 0 };
  return {
    counts,
    line(line) {
      if (!inside) {
        if (done || !line.startsWith("COPY ")) return;
        inside = true;
        const cols = (line.match(/\(([^)]*)\)/)?.[1] || "").split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
        statusAt = cols.indexOf("status");
        return;
      }
      if (line === "\\.") { inside = false; done = true; return; }
      counts.total++;
      if (statusAt >= 0 && line.split("\t")[statusAt] === "active") counts.active++;
    },
  };
}

async function countEntries(file) {
  const counter = entryCounter();
  await runTool("pg_restore", ["--data-only", "--table", "knowledge_entries", "--file", "-", file], null, {
    timeout: 300000,
    stdout: (stream) => readline.createInterface({ input: stream, crlfDelay: Infinity }).on("line", counter.line),
  });
  return counter.counts;
}

// Reads the header and table of contents of a custom-format dump and says whether it is a
// Hipocampo backup. Throws with a readable message when it is not a pg_dump file at all.
export async function inspectDump(file) {
  const fd = await fs.promises.open(file, "r");
  const magic = Buffer.alloc(5);
  await fd.read(magic, 0, 5, 0);
  await fd.close();
  if (magic.toString("latin1") !== "PGDMP") throw new Error("O arquivo não é um backup do PostgreSQL (pg_dump -Fc).");
  return parseArchiveList(await listArchive(file));
}

// Parses `pg_restore --list`. Its header mixes "; dbname: knowledge" with "; Archive created at 2026-…" (no colon).
export function parseArchiveList(list) {
  const header = (label) => (list.match(new RegExp(`^;\\s+${label}:?\\s+(.+)$`, "m")) || [])[1]?.trim() || "";
  const tables = [...list.matchAll(/^\d+;\s+\d+\s+\d+\s+TABLE DATA\s+(\S+)\s+(\S+)\s/gm)].map((m) => `${m[1]}.${m[2]}`);
  const hasEntries = /\sTABLE\s+public\s+knowledge_entries\s/.test(list);
  return {
    createdAt: header("Archive created at"),
    database: header("dbname"),
    serverVersion: header("Dumped from database version"),
    dumpVersion: header("Dumped by pg_dump version"),
    tables,
    hasEntries,
    vector: /\sEXTENSION\s+-\s+vector\s/.test(list),
  };
}

export function createBackup({ pool, databaseUrl, log = console }) {
  const uploads = new Map(); // token -> { file, name, size, summary, at }
  let busy = "";

  const tmpFile = () => path.join(os.tmpdir(), `${TMP_PREFIX}${crypto.randomUUID()}.dump`);
  const drop = (token) => {
    const u = uploads.get(token);
    if (!u) return;
    uploads.delete(token);
    fs.promises.rm(u.file, { force: true }).catch(() => {});
  };
  // Leftovers from a crash or a restart are never kept: nothing stays on the server.
  for (const f of fs.readdirSync(os.tmpdir())) if (f.startsWith(TMP_PREFIX)) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
  setInterval(() => {
    for (const [token, u] of uploads) if (Date.now() - u.at > UPLOAD_TTL) drop(token);
  }, 60000).unref();

  async function currentCounts() {
    const r = await pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'active')::int AS active, count(DISTINCT project)::int AS projects FROM knowledge_entries`).catch(() => ({ rows: [{}] }));
    return r.rows[0];
  }

  async function exportDump(res) {
    if (busy) return res.status(409).json({ error: `Aguarde: ${busy} em andamento.` });
    busy = "exportação";
    const file = tmpFile();
    try {
      const out = fs.createWriteStream(file, { mode: 0o600 });
      const done = new Promise((resolve, reject) => { out.on("finish", resolve); out.on("error", reject); });
      // Awaited together: a full disk rejects `done` while pg_dump still runs.
      await Promise.all([runTool("pg_dump", ["-Fc"], databaseUrl, { stdout: (s) => s.pipe(out) }), done]);
      await listArchive(file);
      const { size } = await fs.promises.stat(file);
      const name = backupFileName();
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
      res.setHeader("Content-Length", String(size));
      res.setHeader("Cache-Control", "no-store");
      await pipeline(fs.createReadStream(file), res);
      log.info?.(`Backup exportado pelo painel: ${name} (${size} bytes)`);
      // Older servers lack the table: the export still counts, only the Health warning misses it.
      await pool.query("INSERT INTO knowledge_backups (source, bytes) VALUES ('painel', $1)", [size]).catch(() => {});
    } catch (e) {
      log.error?.("Exportação do backup falhou:", e.message);
      if (!res.headersSent) res.status(500).json({ error: `Não foi possível gerar o backup: ${e.message}` });
      else res.destroy();
    } finally {
      busy = "";
      fs.promises.rm(file, { force: true }).catch(() => {});
    }
  }

  async function validateUpload(req, res) {
    if (busy) return res.status(409).json({ error: `Aguarde: ${busy} em andamento.` });
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > MAX_UPLOAD) return res.status(413).json({ error: "Arquivo grande demais." });
    busy = "validação";
    // Only one pending upload at a time: a new one replaces the previous.
    for (const token of [...uploads.keys()]) drop(token);
    const file = tmpFile();
    const name = path.basename(String(req.headers["x-file-name"] || "backup.dump")).slice(0, 200);
    try {
      let size = 0;
      const out = fs.createWriteStream(file, { mode: 0o600 });
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_UPLOAD) req.destroy(new Error("Arquivo grande demais."));
      });
      await pipeline(req, out);
      if (!size) throw new Error("Arquivo vazio.");
      const info = await inspectDump(file);
      if (!info.hasEntries) throw new Error("O arquivo é um backup do PostgreSQL, mas não tem a tabela knowledge_entries: não é um backup do Hipocampo.");
      const counts = await countEntries(file);
      const token = crypto.randomUUID();
      const summary = { name, size, entries: counts.total, activeEntries: counts.active, ...info };
      uploads.set(token, { file, name, size, summary, at: Date.now() });
      res.json({ token, summary, current: await currentCounts(), expiresInMinutes: UPLOAD_TTL / 60000 });
    } catch (e) {
      fs.promises.rm(file, { force: true }).catch(() => {});
      res.status(e.message === "Arquivo grande demais." ? 413 : 400).json({ error: e.message });
    } finally {
      busy = "";
    }
  }

  async function restore(req, res) {
    const token = String(req.body?.token || "");
    const u = uploads.get(token);
    if (req.body?.confirm !== "RESTAURAR") return res.status(400).json({ error: "Confirmação ausente." });
    if (!u) return res.status(404).json({ error: "Envie e valide o arquivo de novo: a validação expirou ou já foi usada." });
    if (busy) return res.status(409).json({ error: `Aguarde: ${busy} em andamento.` });
    busy = "restauração";
    uploads.delete(token);
    const started = Date.now();
    const listFile = `${u.file}.list`;
    let dump;
    try {
      await fs.promises.writeFile(listFile, restoreList(await listArchive(u.file)), { mode: 0o600 });
      // One transaction: the old schema is dropped and the dump loaded, or nothing changes.
      // lock_timeout keeps a long query of the app from holding the panel forever.
      await runTool("psql", ["--no-psqlrc", "--quiet", "--set", "ON_ERROR_STOP=1", "--single-transaction", "--file", "-"], databaseUrl, {
        stdin: (sink) => {
          sink.on("error", () => {});
          sink.write(`SET lock_timeout = '60s';\n${CLEAR_DATABASE}\n`);
          dump = spawn("pg_restore", ["--no-owner", "--no-privileges", "--use-list", listFile, "--file", "-", u.file], { stdio: ["ignore", "pipe", "pipe"] });
          let err = "";
          dump.stderr.on("data", (d) => { err += d; });
          dump.stdout.pipe(sink, { end: false });
          dump.on("close", (code) => {
            // A failed conversion must not commit a half script: abort the transaction instead
            // (mid-COPY the line is bad data, which aborts it just the same).
            if (code !== 0) sink.end(`\nSELECT 1/0; -- pg_restore falhou: ${err.replace(/\s+/g, " ").slice(0, 200)}\n`);
            else sink.end();
          });
        },
      });
      const current = await currentCounts();
      log.info?.(`Backup restaurado pelo painel: ${u.name} (${current.total} memórias, ${Date.now() - started} ms)`);
      res.json({ ok: true, name: u.name, seconds: Math.round((Date.now() - started) / 1000), current });
    } catch (e) {
      log.error?.("Restauração falhou (nada foi alterado):", e.message);
      res.status(500).json({ error: `A restauração falhou e nada foi alterado: ${e.message}` });
    } finally {
      // When psql stops early, nobody reads pg_restore's output any more and it would hang forever.
      dump?.kill();
      busy = "";
      for (const f of [u.file, listFile]) fs.promises.rm(f, { force: true }).catch((e) => log.error?.("Could not delete a temporary backup file:", e.message));
    }
  }

  async function status(_req, res) {
    const last = await pool.query("SELECT max(made_at) AS at FROM knowledge_backups").catch(() => ({ rows: [{}] }));
    res.json({ busy, current: await currentCounts(), maxBytes: MAX_UPLOAD, lastBackup: last.rows[0]?.at ?? null });
  }

  function cancel(req, res) {
    drop(String(req.body?.token || ""));
    res.json({ ok: true });
  }

  return { exportDump, validateUpload, restore, status, cancel };
}
