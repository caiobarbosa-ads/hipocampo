// Portuguese must not leak into the English and Spanish texts: documents, dashboard, API
// messages and MCP descriptions. Code (`inline` and fenced) is skipped: commands and outputs
// such as `PORTÃO ABERTO` are quoted as they are.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
// Letters Spanish and English never use, and common words that exist only in Portuguese.
const PORTUGUESE = /[ãõçÃÕÇ]|\b(não|você|também|memória|memórias|senha|então|configuração|desconhecido)\b/iu;

function leaks(text) {
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return prose.split("\n").filter((line) => PORTUGUESE.test(line)).map((line) => line.trim().slice(0, 120));
}

const strings = (value) => typeof value === "string" ? [value]
  : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

test("README, guides and agent rules in English and Spanish have no Portuguese", () => {
  const docs = readdirSync(new URL("docs/", root)).filter((f) => /\.(en|es)\.md$/.test(f)).map((f) => `docs/${f}`);
  const files = ["README.md", "README.es.md", ...docs,
    "integrations/claude-code/regras-knowledge.en.md", "integrations/claude-code/regras-knowledge.es.md"];
  assert.ok(docs.length >= 4);
  for (const file of files) assert.deepEqual(leaks(read(file)), [], file);
});

test("dashboard, API messages and MCP texts in English and Spanish have no Portuguese", async () => {
  const { MESSAGES } = await import("../app/src/messages.js");
  const { MCP_TEXT } = await import("../app/src/mcp-text.js");
  const { DICT } = await import("../dashboard/src/i18n.js");
  const i18n = read("dashboard/src/i18n.js");
  for (const lang of ["en", "es"]) {
    const install = i18n.match(new RegExp(`const INSTALL_${lang.toUpperCase()} = \`([\\s\\S]*?)\`;`))?.[1];
    assert.ok(install, `install prompt ${lang}`);
    const texts = [...strings(MESSAGES[lang]), ...strings(MCP_TEXT[lang]), ...Object.values(DICT[lang]), install];
    assert.ok(texts.length > 300, lang);
    assert.deepEqual(texts.flatMap(leaks), [], lang);
  }
});

// Errors and logs of the servers: the API answers in the caller's language through messages.js,
// and logs are in English. The dashboard's own errors are Portuguese keys its pages translate.
test("the servers never hardcode Portuguese in errors or logs", () => {
  const app = readdirSync(new URL("app/src/", root)).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js")
    && !["messages.js", "mcp-text.js"].includes(f)).map((f) => `app/src/${f}`);
  const found = [...app, "dashboard/src/index.js", "dashboard/src/backup.js"].flatMap((file) => read(file).split("\n")
    .map((line, i) => ({ line, where: `${file}:${i + 1}` }))
    .filter(({ line }) => (file.startsWith("app/") ? /throw new|console\.|\.json\(/ : /console\./).test(line) && PORTUGUESE.test(line))
    .map(({ where }) => where));
  assert.deepEqual(found, []);
});

test("the leak check catches Portuguese and lets English, Spanish and code through", () => {
  assert.equal(leaks("Run the configuração step").length, 1);
  assert.equal(leaks("Guarda la memoria y la contraseña.").length, 0);
  assert.equal(leaks("Only send it on `PORTÃO ABERTO` (gate open).").length, 0);
  assert.equal(leaks("```\nnão\n```").length, 0);
});
