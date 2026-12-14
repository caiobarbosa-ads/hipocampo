// Every screenshot in these tests uses fake data, so it carries a visible "AMOSTRA" stamp
// (rule of 26/11/2026: prints made with mocks must say so). The page is captured untouched and
// the stamp is composed OUTSIDE the image, in a scratch page, so it never covers anything
// (not even fixed drawers or toasts) and no assertion ever sees it.
// Default: a red band above the image. discreet (README images): a small tag below it, on the
// page's own background, and fadeBottom softens a crop that cuts through a list.
export async function sampleShot(page, { path, label = "AMOSTRA · dados fictícios", discreet = false, fadeBottom = 0, ...options }) {
  const shot = await page.screenshot(options);
  const width = options.clip?.width;
  const bg = discreet
    ? await page.evaluate(() => [document.body, document.documentElement].map((el) => getComputedStyle(el).backgroundColor)
        .find((c) => c !== "rgba(0, 0, 0, 0)") || "#fff")
    : "";
  const img = `<img style="display:block${width ? `;width:${width}px` : ""}" src="data:image/png;base64,${shot.toString("base64")}">`;
  const sheet = await page.context().newPage();
  try {
    await sheet.setContent(discreet
      ? `<!doctype html><body style="margin:0;display:inline-block;background:${bg}">
        <div style="position:relative">${img}${fadeBottom ? `<div style="position:absolute;left:0;right:0;bottom:0;height:${fadeBottom}px;background:linear-gradient(rgba(0,0,0,0),${bg})"></div>` : ""}</div>
        <div style="padding:2px 24px 14px;text-align:right"><span style="display:inline-block;padding:3px 10px;border:1px solid #fecaca;
          border-radius:999px;background:#fef2f2;color:#b91c1c;font:600 12px/1.3 system-ui,sans-serif;letter-spacing:.06em">${label}</span></div></body>`
      : `<!doctype html><body style="margin:0;display:inline-block">
        <div style="padding:6px 12px;border-bottom:3px solid #b91c1c;background:#fef2f2;color:#b91c1c;
          font:700 15px/1.2 system-ui,sans-serif;letter-spacing:.08em;text-align:center">${label}</div>${img}</body>`);
    await sheet.locator("img").evaluate((el) => el.decode());
    await sheet.locator("body").screenshot({ path });
  } finally {
    await sheet.close();
  }
}
