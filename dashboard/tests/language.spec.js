import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import http from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const freePort = async () => {
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  return port;
};

test("the dashboard passes the reader's language on to the Hipocampo server", async () => {
  // A stand-in for the app: it records the language header of each call and answers with an error.
  const seen = [];
  const api = http.createServer((req, res) => {
    seen.push(req.headers["x-hipocampo-lang"]);
    res.writeHead(409, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "from the app" }));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const port = await freePort();
  const server = spawn(process.execPath, ["src/index.js"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      KNOWLEDGE_SERVER_URL: `http://127.0.0.1:${api.address().port}`,
      MCP_API_KEY: "local-test-only",
      DASHBOARD_PASSWORD: "local-test-only",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server did not start")), 10000);
      server.stdout.on("data", (data) => String(data).includes("ouvindo") && (clearTimeout(timer), resolve()));
      server.on("exit", (code) => (clearTimeout(timer), reject(new Error(`Server exited: ${code}`))));
    });
    const base = `http://127.0.0.1:${port}`;
    const login = await fetch(`${base}/dashboard/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "local-test-only" }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const call = (lang) => fetch(`${base}/dashboard/api/maintenance/embed-missing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie, ...(lang ? { "X-Hipocampo-Lang": lang } : {}) },
      body: "{}",
    });
    const answer = await call("es");
    expect(answer.status).toBe(409);
    expect((await answer.json()).error).toBe("from the app");
    await call("en");
    await call();
    expect(seen).toEqual(["es", "en", undefined]);
  } finally {
    server.kill();
    api.close();
  }
});
