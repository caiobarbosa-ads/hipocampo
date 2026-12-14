import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

test("production server serves the panel, its local fonts and safe headers", async () => {
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const server = spawn(process.execPath, ["src/index.js"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      KNOWLEDGE_SERVER_URL: "http://127.0.0.1:1",
      MCP_API_KEY: "local-test-only",
      DASHBOARD_PASSWORD: "local-test-only",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Server did not start")),
        10000,
      );
      server.stdout.on("data", (data) => {
        if (String(data).includes("ouvindo")) {
          clearTimeout(timer);
          resolve();
        }
      });
      server.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      server.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited: ${code}`));
      });
    });
    // The public health check says nothing about addresses, errors or configuration.
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ ok: false, database: "unavailable" });
    const js = await fetch(`http://127.0.0.1:${port}/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/javascript/);
    // The map and the query console were removed on 13/11/2026: their files and three.js are gone.
    for (const path of ["/brain-map.js", "/brain-scene.js", "/brain-map.css", "/motion.js", "/vendor/three/three.module.js"])
      expect((await fetch(`http://127.0.0.1:${port}${path}`)).status).not.toBe(200);
    // The network has no brain model any more: no GLB is served.
    expect((await fetch(`http://127.0.0.1:${port}/assets/brain.glb`)).status).toBe(404);
    for (const sheet of ["/app.css"]) {
      const css = await fetch(`http://127.0.0.1:${port}${sheet}`);
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toMatch(/css/);
      // No stylesheet reaches for a font CDN.
      expect(await css.text()).not.toMatch(/fonts.googleapis|@import/);
    }
    // The Inter Tight and IBM Plex Mono faces are served locally too, never from a font CDN.
    for (const face of ["inter-tight-latin-wght-normal", "ibm-plex-mono-latin-400-normal"]) {
      const woff = await fetch(`http://127.0.0.1:${port}/assets/fonts/${face}.woff2`);
      expect(woff.status).toBe(200);
      expect(Buffer.from(await woff.arrayBuffer()).subarray(0, 4).toString()).toBe("wOF2");
    }
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(page.headers.get("content-security-policy")).toMatch(/default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/);
    expect(page.headers.get("x-powered-by")).toBeNull();
    const html = await page.text();
    expect(html).toContain('src="/app.js"');
    expect(html).not.toContain('type="importmap"');
    expect(html).not.toContain("brain-map");
    const base = `http://127.0.0.1:${port}`;
    const login = (key, headers = {}) => fetch(`${base}/dashboard/login`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ key }),
    });
    // Writes from another site are refused before authentication is even attempted.
    expect((await login("local-test-only", { Origin: "https://evil.example" })).status).toBe(403);
    expect((await fetch(`${base}/dashboard/api/export`)).status).toBe(401);
    const accepted = await login("local-test-only", { Origin: base });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("set-cookie")).toMatch(/HttpOnly/);
    for (let i = 0; i < 8; i++) expect((await login("wrong")).status).toBe(401);
    const blocked = await login("local-test-only");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // Changing X-Forwarded-For on every try only buys a few more guesses: a ceiling covers all addresses.
    let spoofed = 0;
    for (let i = 0; i < 80; i++) if ((await login("wrong", { "X-Forwarded-For": `10.0.${i}.1` })).status === 401) spoofed++;
    expect(spoofed).toBeLessThan(60);
    expect((await login("local-test-only", { "X-Forwarded-For": "10.9.9.9" })).status).toBe(429);
  } finally {
    server.kill();
  }
});
