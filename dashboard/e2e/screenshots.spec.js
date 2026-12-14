// Screenshots for the READMEs, taken from a real installation that holds the fictional memories of
// scripts/search-quality.mjs. Runs only with SHOTS (the folder to write to); CI uploads the result.
// Each image carries the sample stamp in its own language: the data is fictional.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { sampleShot } from "../tests/sample-shot.js";

test.skip(!process.env.E2E_URL || !process.env.SHOTS, "set E2E_URL and SHOTS to take the README screenshots");

const PASSWORD = readFileSync(new URL("../../.env", import.meta.url), "utf8").match(/^DASHBOARD_PASSWORD=(.*)$/m)?.[1].trim();
// The library box filters by words, so each language filters by a word that several of its memories share.
const LANGS = {
  en: { label: "SAMPLE · fictional data", query: "Fernhill", expected: /Fernhill/i },
  "pt-BR": { code: "pt", label: "AMOSTRA · dados fictícios", query: "horta", expected: /horta/i },
  es: { label: "MUESTRA · datos ficticios", query: "panadería", expected: /panadería/i },
};

for (const [lang, { code = lang, label, query, expected }] of Object.entries(LANGS)) {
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

    const desk = await open({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    await desk.page.locator("#libQ").fill(query);
    const first = desk.page.locator("#libItems li").first();
    await expect(first).toContainText(expected);
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "search");
    // The first result stays at the top of the list, so the open memory shows highlighted in the image.
    const title = (await first.locator(".lib-item > b").textContent()).trim();
    await first.locator(".lib-item").click();
    await expect(desk.page.locator("#reader h2")).toHaveText(title);
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "memory");
    // README image: the list and the open memory, down to the end of its text, without the page title.
    // boundingBox is relative to the viewport and the clip to the whole page: add the scroll.
    const scrollY = await desk.page.evaluate(() => window.scrollY);
    const lib = await desk.page.locator("#library").boundingBox();
    const body = await desk.page.locator("#reader .reader-body").boundingBox();
    lib.y += scrollY; body.y += scrollY;
    const clip = { x: lib.x - 24, y: lib.y - 24, width: lib.width + 48, height: body.y + body.height + 32 - (lib.y - 24) };
    await sampleShot(desk.page, { path: `${process.env.SHOTS}/${lang}-readme.png`, label, discreet: true, fadeBottom: 32, clip, fullPage: true });
    await desk.page.goto("/#/saude");
    // networkidle comes before the health page has drawn what it read.
    await expect(desk.page.locator("#health .reader-empty")).toHaveCount(0, { timeout: 30000 });
    // smoke-test holds ~30 near-identical memories on purpose (simultaneous writes); show the realistic ones.
    await desk.page.locator("#healthProject").selectOption("quality-test");
    await expect(desk.page.locator("#healthProject")).toHaveValue("quality-test", { timeout: 30000 });
    await expect(desk.page.locator("#health .reader-empty")).toHaveCount(0, { timeout: 30000 });
    await desk.page.waitForLoadState("networkidle");
    await shot(desk.page, "health");
    await desk.context.close();

    const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phone.page.locator("#libQ").fill(query);
    await expect(phone.page.locator("#libItems li").first()).toContainText(expected);
    await phone.page.waitForLoadState("networkidle");
    await shot(phone.page, "phone");
    await phone.context.close();
  });
}
