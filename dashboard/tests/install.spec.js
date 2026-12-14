import { test, expect } from "@playwright/test";
import { serveAsset, watchCsp } from "./assets-helper.js";
import { sampleShot } from "./sample-shot.js";

// The Instalação screen against mocked endpoints. The clipboard is stubbed so both browsers can read it.
let csp = [];
test.afterEach(() => expect(csp).toEqual([]));

async function fixture(page, { url = "https://rag.example.test", clipboard = true } = {}) {
  const calls = { key: 0 };
  csp = await watchCsp(page);
  // Over plain HTTP from another machine the browser has no navigator.clipboard at all.
  await page.addInitScript((clipboard) => {
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { value: clipboard ? { writeText: async (t) => { window.__copied.push(t); } } : undefined });
  }, clipboard);
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.host !== "app.test") return route.abort();
    if (await serveAsset(route)) return;
    const p = u.pathname;
    if (p.endsWith("/session")) return route.fulfill({ json: { ok: true } });
    if (p.endsWith("/filters")) return route.fulfill({ json: { projects: [], types: [] } });
    if (p.endsWith("/overview")) return route.fulfill({ json: { total: 0, active: 0, projects: 0, recent: [], byProject: [] } });
    if (p.endsWith("/system")) return route.fulfill({ json: { checked: true, ok: true, latencyMs: 40, app: { modelReady: true } } });
    if (p === "/dashboard/api/knowledge") return route.fulfill({ json: { items: [], total: 0 } });
    if (p === "/dashboard/api/install") return route.fulfill({ json: { url } });
    if (p === "/dashboard/api/install/key") return calls.key++, route.fulfill({ json: { key: "chave-ficticia-123" } });
    return route.fulfill({ status: 404, json: { error: "not mocked" } });
  });
  return calls;
}

test("instalação: the prompt names the server and is copied; the key goes only to the clipboard", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const calls = await fixture(page);
  await page.goto("http://app.test/#/instalacao");
  await expect(page.locator("#pageTitle")).toHaveText("Instalação");
  await expect(page.locator('.rail-nav a[data-route="instalacao"]')).toHaveAttribute("aria-current", "page");
  const prompt = page.locator("#installPrompt");
  await expect(prompt).toContainText('Invoke-WebRequest "https://rag.example.test/api/install/install.mjs"');
  await expect(prompt).toContainText("--setup --language=pt --url=https://rag.example.test");
  expect(calls.key).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await sampleShot(page, { path: "test-results/install.png", animations: "disabled", fullPage: true });

  await page.locator("#installCopy").click();
  await expect(page.locator("#installCopyState")).toHaveText("Pedido copiado. Cole no agente do PC novo.");
  await page.locator("#installKey").click();
  await expect(page.locator("#installKeyState")).toContainText("Chave copiada");
  const copied = await page.evaluate(() => window.__copied);
  expect(copied[0]).toBe(await prompt.textContent());
  expect(copied[1]).toBe("chave-ficticia-123");
  await expect(page.locator("body")).not.toContainText("chave-ficticia-123");
  expect(errors).toEqual([]);
});

test("instalação: without a public address the prompt points at port 3001 of this host", async ({ page }) => {
  await fixture(page, { url: null });
  await page.goto("http://app.test/#/instalacao");
  await expect(page.locator("#installPrompt")).toContainText("--url=http://app.test:3001");
});

test("instalação: without clipboard access (plain HTTP) both buttons say copying was not allowed", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await fixture(page, { clipboard: false });
  await page.goto("http://app.test/#/instalacao");
  await page.locator("#installCopy").click();
  await expect(page.locator("#installCopyState")).toHaveText("O navegador não permitiu copiar.");
  await page.locator("#installKey").click();
  await expect(page.locator("#installKeyState")).toHaveText("O navegador não permitiu copiar.");
  expect(errors).toEqual([]);
});
