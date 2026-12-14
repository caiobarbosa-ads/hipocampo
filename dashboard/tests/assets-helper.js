import { SECURITY_HEADERS } from "../src/security.js";
import fs from "node:fs/promises";
export async function serveAsset(route) {
  const pathname = new URL(route.request().url()).pathname;
  const files = {
    "/": "dashboard.html",
    "/app.css": "app.css",
    "/app.js": "app.js",
    "/i18n.js": "i18n.js",
  };
  let file = files[pathname]
    ? new URL("../src/" + files[pathname], import.meta.url)
    : null;
  if (/^\/assets\/(fonts|icon)\/[a-z0-9-]+\.(woff2|svg)$/.test(pathname))
    file = new URL("../src" + pathname, import.meta.url);
  if (!file) return false;
  await route.fulfill({
    contentType: pathname.endsWith(".css")
      ? "text/css"
      : pathname.endsWith(".js")
        ? "text/javascript"
        : pathname.endsWith(".svg")
          ? "image/svg+xml"
          : pathname.endsWith(".woff2")
          ? "font/woff2"
          : "text/html",
    // The page is served under the production CSP, so a blocked script, style or request
    // shows up in the tests (see watchCsp).
    headers: SECURITY_HEADERS,
    body: await fs.readFile(file),
  });
  return true;
}

// Collects CSP violations reported by the page; the tests expect none.
const watched = new WeakMap();
export async function watchCsp(page) {
  if (watched.has(page)) return watched.get(page);
  const violations = [];
  watched.set(page, violations);
  await page.exposeFunction("__cspViolation", (v) => violations.push(v));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation",
    (e) => window.__cspViolation(`${e.violatedDirective} ${e.blockedURI}`)));
  return violations;
}
