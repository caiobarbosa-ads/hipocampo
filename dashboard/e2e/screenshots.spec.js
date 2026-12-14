// Screenshots for the READMEs, taken from a real installation that holds the fictional memories of
// scripts/search-quality.mjs. Runs only with SHOTS (the folder to write to); CI uploads the result.
// Each image carries the sample stamp in its own language: the data is fictional.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { sampleShot } from "../tests/sample-shot.js";

test.skip(!process.env.E2E_URL || !process.env.SHOTS, "set E2E_URL and SHOTS to take the README screenshots");

const PASSWORD = readFileSync(new URL("../../.env", import.meta.url), "utf8").match(/^DASHBOARD_PASSWORD=(.*)$/m)?.[1].trim();
const LANGS = {
  en: { label: "SAMPLE · fictional data", query: "customer billed twice" },
  "pt-BR": { code: "pt", label: "AMOSTRA · dados fictícios", query: "cliente cobrado duas vezes" },
  es: { label: "MUESTRA · datos ficticios", query: "cliente cobrado dos veces" },
};

for (const [lang, { code = lang, label, query }] of Object.entries(LANGS)) {
  test(`README screenshots in ${lang}`, async ({ browser }) => {
    const shot = (page, name) => sampleShot(page, { path: `${process.env.SHOTS}/${lang}-${name}.png`, label });
    const open = async (options) => {
      const context = await browser.newContext({ baseURL: process.env.E2E_URL, reducedMotion: "reduce", ...options });
      await context.addInitScript((c) => localStorage.setItem("hipocampo.lang", c), code);
      const page = await context.newPage();
      await page.goto("/");
      await page.locator("#loginKey").fill(PASSWORD);
      await page.locator("#loginBtn").click();
      await expect(page.locator("#app")).toBeVisible();
      return { context, page };
    };

    const desk = await open({ viewport: { width: 1280, height: 800 } });
    await desk.page.locator("#libQ").fill(query);
    const first = desk.page.locator("#libItems li").first();
    await expect(first).toContainText(/charged twice/i);
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "search");
    await first.click();
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "memory");
    await desk.page.goto("/#/saude");
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "health");
    await desk.context.close();

    const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phone.page.locator("#libQ").fill(query);
    await expect(phone.page.locator("#libItems li").first()).toContainText(/charged twice/i);
    await phone.page.waitForLoadState("networkidle");
    await shot(phone.page, "phone");
    await phone.context.close();
  });
}
