// The dashboard of a real installation, in real browsers: accessibility of every screen,
// two people editing at once and the connection dropping while saving.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";

test.skip(!process.env.E2E_URL, "E2E_URL is not set: these tests need a running installation");

// Read from the installation's .env (repository root), never printed.
const PASSWORD = (() => {
  try { return readFileSync(new URL("../../.env", import.meta.url), "utf8").match(/^DASHBOARD_PASSWORD=(.*)$/m)?.[1].trim(); }
  catch { return process.env.E2E_PASSWORD; }
})();

async function signIn(page) {
  await page.goto("/");
  await page.locator("#loginKey").fill(PASSWORD);
  await page.locator("#loginBtn").click();
  await expect(page.locator("#app")).toBeVisible();
}

// A second person: a new browser context with the same device as the test's project.
async function secondPerson(browser) {
  const { defaultBrowserType, ...options } = test.info().project.use;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await signIn(page);
  return { context, page };
}

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function createMemory(page) {
  const tag = unique();
  const r = await page.request.post("/dashboard/api/knowledge", {
    data: { project: "e2e-test", type: "fato", decision: "create", title: `E2E test memory ${tag}`,
      content: `Fictional memory ${tag} written by the browser tests on 14/12/2026.` },
  });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()).id;
}
const contentOf = async (page, id) => (await (await page.request.get(`/dashboard/api/knowledge/${id}`)).json()).content;

async function openEditor(page, id) {
  await page.goto(`/#/memorias/${id}`);
  await page.locator("#rEdit").click();
  await expect(page.locator("#fContent")).toBeVisible();
}

async function axeViolations(page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("every screen passes the WCAG 2.1 AA checks and fits the screen", async ({ page }) => {
  // Screens fade in and Health redraws when its data arrives, restarting the fade: with reduced
  // motion (the dashboard's own setting) axe measures the final colours, not a half-transparent frame.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.locator("#loginKey")).toBeVisible();
  expect(await axeViolations(page), "login").toEqual([]);
  expect(await overflow(page), "login is wider than the screen").toBeLessThanOrEqual(1);

  await signIn(page);
  const id = await createMemory(page);
  for (const route of ["memorias", `memorias/${id}`, "saude", "backup", "instalacao"]) {
    await page.goto(`/#/${route}`);
    await expect(page.locator("#app")).toHaveAttribute("data-route", route.split("/")[0]);
    await page.waitForLoadState("networkidle");
    expect(await axeViolations(page), route).toEqual([]);
    expect(await overflow(page), `${route} is wider than the screen`).toBeLessThanOrEqual(1);
  }
  await openEditor(page, id);
  expect(await axeViolations(page), "editor").toEqual([]);
  expect(errors).toEqual([]);
});

test("behind HTTPS the session cookie is Secure and HttpOnly", async ({ page, context }) => {
  await signIn(page);
  const cookie = (await context.cookies()).find((c) => c.name === "knowledge_dashboard");
  expect(cookie?.secure).toBe(true);
  expect(cookie?.httpOnly).toBe(true);
});

test("two people edit the same memory: the later save is refused and nothing is lost", async ({ page, browser }) => {
  await signIn(page);
  const id = await createMemory(page);
  const other = await secondPerson(browser);
  try {
    await openEditor(page, id);
    await openEditor(other.page, id);
    const first = `First person's text, saved at ${unique()} on 14/12/2026.`;
    const second = `Second person's text, written at ${unique()} on 14/12/2026.`;
    await page.locator("#fContent").fill(first);
    await page.locator("#editorSave").click();
    await expect.poll(() => contentOf(page, id)).toBe(first);

    await other.page.locator("#fContent").fill(second);
    const answer = other.page.waitForResponse((r) => r.request().method() === "PATCH");
    await other.page.locator("#editorSave").click();
    const refused = await answer;
    expect(refused.status(), `sent ${refused.request().postData()}, got ${await refused.text()}`).toBe(409);
    await expect(other.page.locator("#editorError")).not.toBeEmpty();
    await expect(other.page.locator("#fContent")).toHaveValue(second);
    expect(await contentOf(page, id)).toBe(first);
  } finally {
    await other.context.close();
  }
});

test("the connection drops while saving: the text stays in the editor and saves once it is back", async ({ page, context }) => {
  await signIn(page);
  const id = await createMemory(page);
  await openEditor(page, id);
  const text = `Text written while offline at ${unique()} on 14/12/2026.`;
  await page.locator("#fContent").fill(text);
  await context.setOffline(true);
  await page.locator("#editorSave").click();
  await expect(page.locator("#editorError")).not.toBeEmpty();
  await expect(page.locator("#fContent")).toHaveValue(text);
  await context.setOffline(false);
  await page.locator("#editorSave").click();
  await expect.poll(() => contentOf(page, id)).toBe(text);
});
