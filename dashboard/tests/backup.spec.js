import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serveAsset, watchCsp } from "./assets-helper.js";
import { sampleShot } from "./sample-shot.js";

// Every screen test runs under the production CSP; none may trip it.
let csp = [];
test.beforeEach(() => { csp = []; });
test.afterEach(() => expect(csp).toEqual([]));
import { backupFileName, pgEnv, inspectDump, parseArchiveList, entryCounter, restoreList } from "../src/backup.js";

// The Backup screen against mocked endpoints; the real export/restore was tested by hand on a
// throwaway database (never production), see docs/producao.md.
const summary = {
  name: "hipocampo_20261126_074900.dump", size: 22_900_000, entries: 968, activeEntries: 807,
  createdAt: "2026-11-26 10:49:00 UTC", database: "knowledge", serverVersion: "17.6 (Debian 17.6-1.pgdg120+1)",
  dumpVersion: "17.6", tables: ["public.knowledge_entries", "public.knowledge_chunks", "public.knowledge_keys"], hasEntries: true, vector: true,
};

async function fixture(page, { validate = "ok", restore = "ok" } = {}) {
  const calls = { validate: [], restore: [], cancel: 0, exports: 0, external: [] };
  csp = await watchCsp(page);
  page.on("request", (r) => new URL(r.url()).host !== "app.test" && calls.external.push(r.url()));
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.host !== "app.test") return route.abort();
    if (await serveAsset(route)) return;
    const p = url.pathname;
    if (p.endsWith("/session")) return route.fulfill({ json: { ok: true } });
    if (p.endsWith("/filters")) return route.fulfill({ json: { projects: ["hipocampo"], types: ["fato"] } });
    if (p.endsWith("/overview")) return route.fulfill({ json: { total: 975, active: 812, projects: 9, recent: [], byProject: [] } });
    if (p.endsWith("/system")) return route.fulfill({ json: { checked: true, ok: true, latencyMs: 40, app: { modelReady: true } } });
    if (p === "/dashboard/api/knowledge") return route.fulfill({ json: { items: [], total: 0 } });
    if (p === "/dashboard/api/backup/export") {
      if (req.method() !== "POST") return route.fulfill({ status: 404, body: "" });
      calls.exports++;
      return route.fulfill({ status: 200, headers: { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="hipocampo_20261126_081500.dump"' }, body: Buffer.from("PGDMP-fake-dump") });
    }
    if (p === "/dashboard/api/backup/validate") {
      calls.validate.push({ type: req.headers()["content-type"], name: req.headers()["x-file-name"], size: req.postDataBuffer()?.length });
      if (validate === "bad") return route.fulfill({ status: 400, json: { error: "O arquivo não é um backup do PostgreSQL (pg_dump -Fc)." } });
      return route.fulfill({ json: { token: "tok-1", summary, current: { total: 975, active: 812, projects: 9 }, expiresInMinutes: 30 } });
    }
    if (p === "/dashboard/api/backup/restore") {
      calls.restore.push(JSON.parse(req.postData()));
      if (restore === "fail") return route.fulfill({ status: 500, json: { error: "A restauração falhou e nada foi alterado: lock timeout" } });
      return route.fulfill({ json: { ok: true, name: summary.name, seconds: 12, current: { total: 968, active: 807, projects: 9 } } });
    }
    if (p === "/dashboard/api/backup/cancel") return calls.cancel++, route.fulfill({ json: { ok: true } });
    return route.fulfill({ status: 404, json: { error: "not mocked" } });
  });
  return calls;
}

const dumpFile = { name: "hipocampo_20261126_074900.dump", mimeType: "application/octet-stream", buffer: Buffer.from("PGDMP-fake-dump-contents") };

test("backup: export downloads the dump; restore validates, summarises and only restores after confirmation", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const calls = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/#/backup");
  await expect(page.locator("#pageTitle")).toHaveText("Backup");
  await expect(page.locator('.rail-nav a[data-route="backup"]')).toHaveAttribute("aria-current", "page");
  await sampleShot(page, { path: "test-results/backup-empty.png", animations: "disabled", fullPage: true });

  const download = page.waitForEvent("download");
  await page.locator("#backupExport").click();
  expect((await download).suggestedFilename()).toBe("hipocampo_20261126_081500.dump");
  await expect(page.locator("#backupExportState")).toContainText("hipocampo_20261126_081500.dump");

  await page.locator("#backupFile").setInputFiles(dumpFile);
  await expect(page.locator(".backup-summary")).toContainText("Arquivo válido");
  expect(calls.validate[0]).toEqual({ type: "application/octet-stream", name: dumpFile.name, size: dumpFile.buffer.length });
  await expect(page.locator(".backup-facts")).toContainText("968 registros (807 ativas)");
  await expect(page.locator(".backup-facts")).toContainText("975 registros (812 ativas)");
  await expect(page.locator(".backup-facts")).toContainText("21,8 MB");
  await expect(page.locator(".backup-facts")).toContainText(/26 de nov\.? de 2026, \d\d:49/);
  await expect(page.locator(".backup-warn")).toContainText("troca 100% dos dados");
  await sampleShot(page, { path: "test-results/backup-summary.png", animations: "disabled", fullPage: true });

  // Dismissing the browser confirmation sends nothing.
  page.once("dialog", (d) => d.dismiss());
  await page.locator("#backupRestore").click();
  await page.waitForTimeout(200);
  expect(calls.restore).toEqual([]);

  let question = "";
  page.once("dialog", (d) => { question = d.message(); d.accept(); });
  await page.locator("#backupRestore").click();
  await expect(page.locator(".backup-done")).toContainText("968 registros (807 ativas) no banco agora");
  expect(question).toContain("975 registros (812 ativas)");
  expect(question).toContain("968 registros (807 ativas)");
  expect(calls.restore).toEqual([{ token: "tok-1", confirm: "RESTAURAR" }]);
  await sampleShot(page, { path: "test-results/backup-restored.png", animations: "disabled", fullPage: true });
  expect(errors).toEqual([]);
  expect(calls.external).toEqual([]);
});

test("backup: a refused file and a failed restore say that nothing changed; cancel discards the upload", async ({ page }) => {
  const calls = await fixture(page, { validate: "bad" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://app.test/#/backup");
  await page.locator("#backupFile").setInputFiles({ ...dumpFile, name: "foto.png" });
  await expect(page.locator(".backup-warn.is-error")).toContainText("não é um backup do PostgreSQL");
  await expect(page.locator("#backupRestore")).toHaveCount(0);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  const again = await fixture(page, { restore: "fail" });
  await page.goto("http://app.test/#/backup");
  await page.locator("#backupFile").setInputFiles(dumpFile);
  await sampleShot(page, { path: "test-results/backup-summary-phone.png", animations: "disabled", fullPage: true });
  await page.locator("#backupCancel").click();
  await expect.poll(() => again.cancel).toBe(1);
  await expect(page.locator(".backup-summary")).toHaveCount(0);

  await page.locator("#backupFile").setInputFiles(dumpFile);
  page.once("dialog", (d) => d.accept());
  await page.locator("#backupRestore").click();
  await expect(page.locator(".backup-warn.is-error")).toContainText("nada foi alterado");
  expect(calls.restore).toEqual([]);
});

test("backup helpers: file name like deploy/backup.sh, libpq env from the URL, non-dumps refused", async () => {
  expect(backupFileName(new Date("2026-11-26T10:49:05Z"), "America/Sao_Paulo")).toBe("hipocampo_20261126_074905.dump");
  expect(pgEnv("postgresql://postgres:s%40nha@postgres:5432/knowledge?sslmode=disable")).toEqual({
    PGHOST: "postgres", PGPORT: "5432", PGUSER: "postgres", PGPASSWORD: "s@nha", PGDATABASE: "knowledge", PGSSLMODE: "disable",
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kb-test-"));
  const file = path.join(dir, "x.dump");
  await fs.writeFile(file, "not a dump");
  await expect(inspectDump(file)).rejects.toThrow("não é um backup do PostgreSQL");
  await fs.rm(dir, { recursive: true, force: true });
});

// The restore keeps the public schema and pgvector in place: a non-superuser owner cannot
// recreate the extension or comment on it, so their entries are commented out of the list.
test("backup helpers: the restore list skips the public schema and pgvector, nothing else", () => {
  const list = [
    "; Archive created at 2026-12-14 10:00:00 UTC",
    "6; 2615 2200 SCHEMA - public pg_database_owner",
    "4200; 0 0 COMMENT - SCHEMA public pg_database_owner",
    "2; 3079 16385 EXTENSION - vector ",
    "4201; 0 0 COMMENT - EXTENSION vector ",
    "220; 1259 16400 TABLE public knowledge_entries hipocampo",
    "221; 1259 16401 TABLE public vector_notes hipocampo",
    "3500; 0 16400 TABLE DATA public knowledge_entries hipocampo",
  ].join("\n");
  expect(restoreList(list).split("\n").filter((l) => !l.startsWith(";"))).toEqual([
    "220; 1259 16400 TABLE public knowledge_entries hipocampo",
    "221; 1259 16401 TABLE public vector_notes hipocampo",
    "3500; 0 16400 TABLE DATA public knowledge_entries hipocampo",
  ]);
});

// Header and COPY lines in the shape pg_restore 17 printed for the real dump on 26/11/2026.
test("backup helpers: pg_restore header (date without colon) and active count from the COPY block", async () => {
  const info = parseArchiveList([
    ";",
    "; Archive created at 2026-11-26 10:49:28 UTC",
    ";     dbname: knowledge",
    ";     TOC Entries: 120",
    ";     Dumped from database version: 17.12 (Debian 17.12-1.pgdg12+1)",
    ";     Dumped by pg_dump version: 17.12 (Debian 17.12-1.pgdg12+1)",
    ";",
    "2; 3079 16385 EXTENSION - vector ",
    "220; 1259 16400 TABLE public knowledge_entries postgres",
    "3500; 0 16400 TABLE DATA public knowledge_entries postgres",
  ].join("\n"));
  expect(info).toMatchObject({
    createdAt: "2026-11-26 10:49:28 UTC", database: "knowledge", serverVersion: "17.12 (Debian 17.12-1.pgdg12+1)",
    hasEntries: true, vector: true, tables: ["public.knowledge_entries"],
  });

  const c = entryCounter();
  ["SET x = 1;", "COPY public.knowledge_entries (id, project, status, content) FROM stdin;",
    "a\tp\tactive\ttexto", "b\tp\tsuperseded\toutro", "c\tp\tarchived\tactive", "d\tp\tactive\t\\N", "\\.",
    "COPY outra (status) FROM stdin;", "e\tactive"].forEach(c.line);
  expect(c.counts).toEqual({ total: 4, active: 2 });
});

