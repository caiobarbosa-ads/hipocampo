import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

test("the app, its lockfile and the dashboard declare one version, and the MCP server reads it", () => {
  const app = JSON.parse(read("../package.json")).version;
  const lock = JSON.parse(read("../package-lock.json"));
  const dashboard = JSON.parse(read("../../dashboard/package.json")).version;
  assert.match(app, /^\d+\.\d+\.\d+$/);
  assert.deepEqual([lock.version, lock.packages[""].version, dashboard], [app, app, app]);
  assert.match(read("./index.js"), /version: PACKAGE_VERSION/);
});
