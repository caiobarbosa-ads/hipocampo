import { test, expect } from "@playwright/test";
import { serveAsset, watchCsp } from "./assets-helper.js";
import { sampleShot } from "./sample-shot.js";
import { buildSheet, MODE_TAGS } from "../../app/src/rules.js";

// Every screen test runs under the production CSP; none may trip it.
let csp = [];
test.beforeEach(() => { csp = []; });
test.afterEach(() => expect(csp).toEqual([]));

// A small fictional memory base served by mocked endpoints; no test touches a real database.
const projects = ["hipocampo", "padaria"];
const memories = Array.from({ length: 12 }, (_, i) => ({
  id: `0000000${i}-aaaa-4bbb-8ccc-${String(i).padStart(12, "0")}`,
  project: projects[i % 2],
  type: ["regra", "decisao", "fato", "armadilha"][i % 4],
  title: `Backup do PostgreSQL ${i + 1}`,
  summary: i === 0 ? "Backup diário às 3h, guardado por 14 dias." : "",
  content: `O backup diário do PostgreSQL roda às 3h e fica guardado por 14 dias (registro ${i + 1}).`,
  status: "active",
  importance: 8 - (i % 5),
  source: "",
  metadata: {},
  tags: i === 0 ? ["backup", "postgres"] : [],
  created_at: "2026-10-01T12:00:00Z",
  updated_at: "2026-10-20T12:00:00Z",
  verified_at: i === 1 ? "2026-05-01T12:00:00Z" : "2026-10-20T12:00:00Z",
}));
const overview = {
  total: 12, active: 12, projects: 2, types: 4, indexed: 12, archived: 0, superseded: 0, updated_week: 3, passages_pending: 0,
  recent: memories.slice(0, 5), byProject: [{ project: "hipocampo", count: 6 }, { project: "padaria", count: 6 }],
};
const review = {
  memories: 12, total: 2, counts: { duplicate: 1, unverified: 1 },
  issues: [
    { kind: "duplicate", severity: "alta", project: "hipocampo", ids: [memories[0].id, memories[2].id], titles: [memories[0].title, memories[2].title], message: "Quase iguais (similaridade 0.93).", suggestion: "Juntar numa só." },
    { kind: "unverified", severity: "baixa", project: "padaria", ids: [memories[1].id], titles: [memories[1].title], message: "Sem confirmação há mais de 90 dias.", suggestion: "Conferir no código atual." },
  ],
};

async function fixture(page, { session = true, lastBackup = null } = {}) {
  const calls = { patch: [], post: [], supersede: [], curatorRun: 0, external: [] };
  csp = await watchCsp(page);
  let loggedIn = session;
  const rules = Array.from({ length: 4 }, (_, i) => ({ id: `1000000${i}-aaaa-4bbb-8ccc-000000000000`, title: `Regra ${i + 1} <b>`, summary: `Resumo ${i + 1}`, content: "x".repeat(6000), tags: i ? [] : ["sempre"] }));
  page.on("request", (r) => {
    const host = new URL(r.url()).host;
    if (host !== "app.test") calls.external.push(r.url());
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.host !== "app.test") return route.abort();
    if (await serveAsset(route)) return;
    const p = url.pathname;
    if (p === "/dashboard/login") {
      const ok = JSON.parse(req.postData() || "{}").key === "segredo-de-teste";
      if (ok) loggedIn = true;
      return route.fulfill(ok ? { json: { ok: true } } : { status: 401, json: { error: "Senha inválida" } });
    }
    if (p === "/dashboard/logout") return (loggedIn = false), route.fulfill({ json: { ok: true } });
    if (!loggedIn) return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    if (p.startsWith("/dashboard/api/rules")) {
      const rule = rules.find((r) => p.endsWith(r.id));
      if (rule) rule.tags = [MODE_TAGS[JSON.parse(req.postData()).mode]].filter(Boolean);
      return route.fulfill({ json: buildSheet(rules) });
    }
    if (p.endsWith("/session")) return route.fulfill({ json: { ok: true } });
    if (p.endsWith("/filters")) return route.fulfill({ json: { projects, types: ["armadilha", "decisao", "fato", "regra"] } });
    if (p.endsWith("/overview")) return route.fulfill({ json: overview });
    if (p === "/dashboard/api/backup") return route.fulfill({ json: { busy: "", current: {}, maxBytes: 1, lastBackup } });
    if (p.endsWith("/system")) return route.fulfill({ json: { checked: true, ok: true, latencyMs: 42, app: { reranker: "haiku", modelReady: true } } });
    if (p.endsWith("/related")) return route.fulfill({ json: { results: memories.slice(3, 6).map((m, i) => ({ ...m, similarity: 0.82 - i * 0.1 })) } });
    if (p.endsWith("/supersede")) return calls.supersede.push({ id: p.split("/")[4], ...JSON.parse(req.postData()) }), route.fulfill({ json: { ok: true } });
    if (p === "/dashboard/api/knowledge" && req.method() === "POST") {
      calls.post.push(JSON.parse(req.postData()));
      return route.fulfill({ status: 201, json: { id: "new-memory", similar: [], warnings: [{ code: "no_date", message: "Inclua uma data absoluta." }] } });
    }
    if (p === "/dashboard/api/knowledge") {
      const project = url.searchParams.get("project"), q = url.searchParams.get("q");
      const items = memories.filter((m) => (!project || m.project === project) && (!q || m.title.toLowerCase().includes(q.toLowerCase())));
      const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit") || 30);
      return route.fulfill({ json: { items: items.slice(offset, offset + limit), total: items.length } });
    }
    if (p.startsWith("/dashboard/api/knowledge/")) {
      const id = decodeURIComponent(p.split("/")[4]);
      if (req.method() === "PATCH") return calls.patch.push({ id, ...JSON.parse(req.postData()) }), route.fulfill({ json: { id, warnings: [] } });
      const m = memories.find((x) => x.id === id);
      return m ? route.fulfill({ json: { ...m, supersedes: [], superseded_by: null } }) : route.fulfill({ status: 404, json: { error: "not_found" } });
    }
    if (p.endsWith("/review")) return route.fulfill({ json: review });
    if (p.endsWith("/curator/run")) return calls.curatorRun++, route.fulfill({ status: 202, json: { started: true } });
    if (p.endsWith("/searches")) return route.fulfill({ json: { results: [
      { id: 1, at: "2026-12-09T12:40:00Z", source: "hook", query: "como faço o deploy?", home: "padaria", top_score: 0.9, opened_ids: [memories[0].id],
        memories: [{ id: memories[0].id, title: memories[0].title, project: "padaria" }, { id: memories[2].id, title: "Outra coisa", project: "acme" }] },
      { id: 2, at: "2026-12-09T12:41:00Z", source: "api", query: "avaliação", memories: [] },
    ] } });
    if (p.endsWith("/curator")) return route.fulfill({ json: { enabled: true, hour: 3, maxTasks: 40, running: false, llm: { url: "anthropic:claude-haiku-5-5", ready: true }, runs: [{ startedAt: "2026-10-21T06:00:00Z", finishedAt: "2026-10-21T06:03:00Z", reason: "agendado", actions: [{ action: "dividiu em 3", title: memories[4].title }], refused: [{ title: memories[5].title, problems: ["informações perdidas: 7.4.11"] }], errors: [], notes: [] }] } });
    return route.fulfill({ status: 404, json: { error: "not mocked" } });
  });
  return calls;
}

test("login lands on the library; Memórias, Saúde, Backup and Instalação are the screens", async ({ page, browserName }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const calls = await fixture(page, { session: false });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/");
  await expect(page.locator("#login")).toBeVisible();
  await page.locator("#loginBtn").click();
  await expect(page.locator("#loginError")).toHaveText("Digite a senha do painel.");
  await page.locator("#loginKey").fill("errada");
  await page.locator("#loginKey").press("Enter");
  await expect(page.locator("#loginError")).toHaveText("Senha inválida");
  await sampleShot(page, { path: `test-results/app-login-${browserName}.png`, animations: "disabled" });
  await page.locator("#loginKey").fill("segredo-de-teste");
  await page.locator("#loginKey").press("Enter");
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  await expect(page.locator(".rail-nav a")).toHaveText([/Memórias/, /Regras globais/, /Saúde/, /Backup/, /Instalação/]);
  await expect(page.locator("#navCount")).toHaveText("12");
  await expect(page.locator("#railStatus")).toContainText("42 ms");
  // Old links to the removed screens fall back to the library.
  for (const hash of ["#/consultar", "#/mapa"]) {
    await page.goto(`http://app.test/${hash}`);
    await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  }
  expect(errors).toEqual([]);
  expect(calls.external).toEqual([]);
});

test("library: filters, reader, verify, archive, supersede through the palette, editor create and edit", async ({ page, browserName }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const calls = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/#/memorias");
  await expect(page.locator("#libCount")).toHaveText("12 memórias");
  await expect(page.locator(".reader-empty")).toContainText("Escolha uma memória");
  await page.locator("#libProject").selectOption("padaria");
  await expect(page.locator("#libCount")).toHaveText("6 memórias");
  await expect(page.locator("#exportJson")).toHaveAttribute("href", /project=padaria/);
  await page.locator(".lib-item").first().click();
  await expect(page.locator(".reader-head h2")).toHaveText(memories[1].title);
  await expect(page.locator(".lib-item").first()).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".reader-notice.is-info")).toContainText("Ninguém confirma");
  await expect(page.locator(".links-list button")).toHaveCount(3);
  await sampleShot(page, { path: `test-results/app-library-${browserName}.png`, animations: "disabled" });
  await page.locator("#rVerify").click();
  await expect.poll(() => calls.patch.at(-1)).toEqual({ id: memories[1].id, verified: true });
  await page.locator("#rArchive").click();
  await expect.poll(() => calls.patch.at(-1)).toEqual({ id: memories[1].id, status: "archived" });
  // Supersede: pick the current version by title.
  await page.locator("#rSupersede").click();
  await page.locator("#paletteInput").fill("Backup do PostgreSQL 4");
  await expect(page.locator("#paletteList [role=option]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect.poll(() => calls.supersede.at(-1)).toEqual({ id: memories[1].id, supersededBy: memories[3].id });
  // Edit: only changed fields are sent, with the version that was opened (a newer save by someone else wins).
  await page.locator("#rEdit").click();
  await expect(page.locator("#drawerTitle")).toHaveText("Editar memória");
  await page.locator("#fTitle").fill("Backup do PostgreSQL revisado");
  await page.locator('label:has(input[value="regra"])').click();
  await page.keyboard.press("Control+s");
  await expect.poll(() => calls.patch.at(-1)).toEqual({ id: memories[1].id, title: "Backup do PostgreSQL revisado", type: "regra", expectedUpdatedAt: memories[1].updated_at });
  await expect(page.locator("#drawerBack")).toBeHidden();
  // New memory with N: validation keeps the text, then it saves.
  await page.locator("body").press("n");
  await expect(page.locator("#drawerTitle")).toHaveText("Nova memória");
  await expect(page.locator("#fProject")).toHaveValue("padaria");
  await page.locator("#fTitle").fill("Deploy pelo Coolify");
  await page.locator("#editorSave").click();
  await expect(page.locator("#editorError")).toContainText("conteúdo");
  await expect(page.locator("#fContent")).toHaveAttribute("aria-invalid", "true");
  await page.locator("#fContent").fill("O deploy é feito pelo Coolify depois do push, desde 21/10/2026.");
  await page.locator("#fSummary").fill("Deploy pelo Coolify.");
  await sampleShot(page, { path: `test-results/app-editor-${browserName}.png`, animations: "disabled" });
  await page.locator("#editorSave").click();
  await expect.poll(() => calls.post.length).toBe(1);
  expect(calls.post[0]).toMatchObject({ title: "Deploy pelo Coolify", project: "padaria", type: "fato", summary: "Deploy pelo Coolify.", importance: 5, status: "active" });
  await expect(page.locator("#toast")).toContainText("Inclua uma data absoluta");
  // Unsaved work is protected.
  await page.locator("#newMemory").click();
  await page.locator("#fTitle").fill("rascunho");
  page.once("dialog", (d) => d.dismiss());
  await page.keyboard.press("Escape");
  await expect(page.locator("#drawerBack")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.locator("#editorCancel").click();
  await expect(page.locator("#drawerBack")).toBeHidden();
  expect(errors).toEqual([]);
});

test("health: queue by kind, keep one duplicate, confirm, curator and system", async ({ page, browserName }) => {
  const calls = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("http://app.test/#/saude");
  await expect(page.locator(".issue")).toHaveCount(2);
  await expect(page.locator(".health-metrics")).toContainText("Com problema relevante");
  await expect(page.locator(".health-metrics .as-metric").first()).toContainText("83");
  await expect(page.locator("#navHealth")).toHaveText("2");
  await expect(page.locator(".health-side")).toContainText("Claude Haiku pronto");
  // No backup recorded yet: the warning says so, with an icon and a way to fix it.
  await expect(page.locator("#backupState .as-badge-warning")).toContainText("Sem backup recente");
  await expect(page.locator("#backupState")).toContainText("nenhum registrado");
  await expect(page.locator('#backupState a[href="#/backup"]')).toBeVisible();
  await expect(page.locator(".log .is-bad")).toContainText("informações perdidas");
  await expect(page.locator(".health-side")).toContainText("haiku");
  // What the memory answered to each message; evaluation calls (api) are not shown.
  await expect(page.locator(".search")).toHaveCount(1);
  await expect(page.locator(".search")).toContainText("automática");
  await expect(page.locator(".search")).toContainText("como faço o deploy?");
  await expect(page.locator(`.search [data-open="${memories[0].id}"]`)).toContainText("aberta");
  await expect(page.locator(`.search [data-open="${memories[2].id}"]`)).toContainText("acme");
  await sampleShot(page, { path: `test-results/app-health-${browserName}.png`, fullPage: true, animations: "disabled" });
  await page.locator('[data-kind="unverified"]').click();
  await expect(page.locator(".issue")).toHaveCount(1);
  await page.locator("[data-verify]").click();
  await expect.poll(() => calls.patch.at(-1)).toEqual({ id: memories[1].id, verified: true });
  await page.locator('[data-kind=""]').click();
  await page.locator(`[data-keep="${memories[0].id}"]`).click();
  await expect.poll(() => calls.supersede.at(-1)).toEqual({ id: memories[2].id, supersededBy: memories[0].id });
  await page.locator("#curatorRun").click();
  await expect.poll(() => calls.curatorRun).toBe(1);
});

test("health: backup warning follows the age of the last backup", async ({ page }) => {
  await fixture(page, { lastBackup: new Date(Date.now() - 2 * 86400000).toISOString() });
  await page.goto("http://app.test/#/saude");
  await expect(page.locator("#backupState .as-badge-success")).toContainText("Backup em dia");
  await expect(page.locator("#backupState")).toContainText("há 2 dias");
  await expect(page.locator('#backupState a[href="#/backup"]')).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await fixture(page, { lastBackup: new Date(Date.now() - 10 * 86400000).toISOString() });
  await page.reload();
  await expect(page.locator("#backupState .as-badge-warning")).toContainText("Sem backup recente");
  await expect(page.locator("#backupState")).toContainText("há 10 dias");
});

test("global rules: change how a rule is sent, undo, over the limit, search, sheet and phone", async ({ page, browserName }) => {
  await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/#/regras");
  const group = (mode) => page.locator(`section[aria-labelledby="rg-${mode}"]`);
  const pick = (title, option) => page.getByRole("group", { name: `Como enviar: ${title}` }).getByRole("radio", { name: option }).check({ force: true });
  await expect(page.locator("#navRules")).toHaveText("4");
  await expect(group("whole").locator(".rg-row")).toHaveCount(1);
  await expect(page.locator("#rgSpace")).toContainText("Cabe com folga");
  await pick("Regra 2 <b>", "Só o título");
  await expect(group("title")).toContainText("Regra 2 <b>");
  await expect(page.locator("#toast")).toContainText("Agora: Só o título");
  await expect(group("title").getByRole("radio", { name: "Só o título" })).toBeFocused();
  await page.locator("#toastAction").click();
  await expect(group("title").locator(".rg-row")).toHaveCount(0);
  // The second 6,000 character rule does not fit whole: the screen says so and names it.
  await pick("Regra 3 <b>", "Inteira");
  await expect(page.locator("#rgSpace")).toContainText("Não cabe tudo");
  await expect(page.locator(".rg-warn")).toContainText("Regra 3 <b>");
  await page.locator("#rgSheetBtn").click();
  await expect(page.locator("#rgSheet")).toContainText("10000002 · Regra 3 <b>");
  await page.locator("#rgDlgClose").click();
  await page.locator("#rgQ").fill("resumo 4");
  await expect(page.locator(".rg-row")).toHaveCount(1);
  await page.locator(".rg-open").click();
  await expect(page.locator(".rg-text p")).toHaveText("x".repeat(6000));
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await sampleShot(page, { path: `test-results/app-rules-${browserName}.png`, animations: "disabled" });
  await page.locator(".rg-text a").click();
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
});

test("palette, keyboard routes, light layout and phone layout", async ({ page, browserName }) => {
  await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/");
  // Dark first (Open Projects design system): void page, paper text, no theme switch.
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  await expect(page.locator("#themeToggle")).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(245, 245, 247)");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("saúde");
  await page.keyboard.press("Enter");
  await expect(page.locator("#pageTitle")).toHaveText("Saúde da memória");
  await page.locator("body").press("1");
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  await page.locator("body").press("2");
  await expect(page.locator("#pageTitle")).toHaveText("Saúde da memória");
  await page.locator("body").press("1");
  await expect(page.locator("#libCount")).toHaveText("12 memórias");
  await page.locator("body").press("/");
  await expect(page.locator("#libQ")).toBeFocused();
  await page.reload();
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  // Phone: the rail becomes a drawer and the library stays usable.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#menuBtn")).toBeVisible();
  await expect(page.locator("#rail")).not.toBeInViewport();
  await page.locator("#menuBtn").click();
  await expect(page.locator("#rail")).toBeInViewport();
  await page.locator('.rail-nav a[data-route="memorias"]').click();
  await expect(page.locator("#rail")).not.toBeInViewport();
  await page.locator(".lib-item").first().click();
  await expect(page.locator(".lib-list")).toBeHidden();
  await expect(page.locator("#readerBack")).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await sampleShot(page, { path: `test-results/app-phone-${browserName}.png`, fullPage: true, animations: "disabled" });
});


test("language: the browser language picks Spanish, the footer switches to English and the choice is kept", async ({ browser, browserName }) => {
  const context = await browser.newContext({ locale: "es-ES" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await fixture(page, { session: false });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("http://app.test/");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.locator("#loginBtn")).toHaveText("Entrar");
  await expect(page.locator("#loginFoot")).toHaveText("Definida en DASHBOARD_PASSWORD en el servidor.");
  await sampleShot(page, { path: `test-results/app-es-login-${browserName}.png`, animations: "disabled" });
  await page.locator("#loginKey").fill("errada");
  await page.locator("#loginKey").press("Enter");
  await expect(page.locator("#loginError")).toHaveText("Contraseña incorrecta");
  await page.locator("#loginKey").fill("segredo-de-teste");
  await page.locator("#loginKey").press("Enter");
  await expect(page.locator("#pageTitle")).toHaveText("Memorias");
  await expect(page.locator(".rail-nav a")).toHaveText([/Memorias/, /Reglas globales/, /Salud/, /Backup/, /Instalación/]);
  await expect(page.locator('.page-foot [data-lang="es"]')).toHaveAttribute("aria-pressed", "true");
  await sampleShot(page, { path: `test-results/app-es-${browserName}.png`, animations: "disabled", fullPage: true });
  await page.locator('.page-foot [data-lang="en"]').click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("#pageTitle")).toHaveText("Memories");
  expect(await page.evaluate(() => localStorage.getItem("hipocampo.lang"))).toBe("en");
  await page.goto("http://app.test/#/saude");
  await expect(page.locator("#pageTitle")).toHaveText("Memory health");
  await page.goto("http://app.test/#/instalacao");
  await expect(page.locator("#installPrompt")).toContainText("Explain each step in plain English.");
  await page.setViewportSize({ width: 390, height: 844 });
  await sampleShot(page, { path: `test-results/app-en-phone-${browserName}.png`, animations: "disabled", fullPage: true });
  expect(errors).toEqual([]);
  await context.close();
});

test("a malformed memory link still opens the library", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await fixture(page);
  await page.goto("http://app.test/#/memorias/%E0");
  await expect(page.locator("#pageTitle")).toHaveText("Memórias");
  await expect(page.locator("#libItems li").first()).toBeVisible();
  expect(errors).toEqual([]);
});
