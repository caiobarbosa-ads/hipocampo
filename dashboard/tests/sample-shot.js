// Every screenshot in these tests uses fake data, so it carries a visible "AMOSTRA" stamp
// (rule of 26/11/2026: prints made with mocks must say so). The page is captured untouched and
// the stamp is composed as a band ABOVE the image, in a scratch page, so it never covers
// anything (not even fixed drawers or toasts) and no assertion ever sees it.
export async function sampleShot(page, { path, label = "AMOSTRA · dados fictícios", ...options }) {
  const shot = await page.screenshot(options);
  const sheet = await page.context().newPage();
  try {
    await sheet.setContent(`<!doctype html><body style="margin:0;display:inline-block">
      <div style="padding:6px 12px;border-bottom:3px solid #b91c1c;background:#fef2f2;color:#b91c1c;
        font:700 15px/1.2 system-ui,sans-serif;letter-spacing:.08em;text-align:center">${label}</div>
      <img style="display:block" src="data:image/png;base64,${shot.toString("base64")}"></body>`);
    await sheet.locator("img").evaluate((img) => img.decode());
    await sheet.locator("body").screenshot({ path });
  } finally {
    await sheet.close();
  }
}
