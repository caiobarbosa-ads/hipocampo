import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

// The real dashboard server (no database: only the routes that do not need one).
async function startDashboard() {
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const server = spawn(process.execPath, ["src/index.js"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, PORT: String(port), DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test", KNOWLEDGE_SERVER_URL: "http://127.0.0.1:1", MCP_API_KEY: "local-test-only", DASHBOARD_PASSWORD: "local-test-only" },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server did not start")), 10000);
    server.stdout.on("data", (data) => String(data).includes("ouvindo") && (clearTimeout(timer), resolve()));
    server.on("exit", (code) => (clearTimeout(timer), reject(new Error(`Server exited: ${code}`))));
  });
  const base = `http://127.0.0.1:${port}`;
  const login = async () => (await fetch(`${base}/dashboard/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "local-test-only" }) }))
    .headers.get("set-cookie").split(";")[0];
  return { base, login, stop: () => server.kill() };
}

test("a malformed cookie from another app on the same host does not break the panel", async () => {
  const { base, login, stop } = await startDashboard();
  try {
    const cookie = `outro=50%; ${await login()}`;
    expect((await fetch(`${base}/`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base}/dashboard/api/session`, { headers: { cookie } })).status).toBe(200);
  } finally {
    stop();
  }
});

test("after logout the old session cookie no longer works", async () => {
  const { base, login, stop } = await startDashboard();
  try {
    const cookie = await login();
    expect((await fetch(`${base}/dashboard/api/session`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base}/dashboard/logout`, { method: "POST", headers: { cookie, Origin: base } })).status).toBe(200);
    expect((await fetch(`${base}/dashboard/api/session`, { headers: { cookie } })).status).toBe(401);
    // A new login works again.
    expect((await fetch(`${base}/dashboard/api/session`, { headers: { cookie: await login() } })).status).toBe(200);
  } finally {
    stop();
  }
});
