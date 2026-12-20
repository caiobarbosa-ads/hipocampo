// Bugs found in the audit of December 2026, each reproduced on a real (in-memory) database.
import test from "node:test";
import assert from "node:assert/strict";
import { ensureSchema } from "./schema.js";
import { createMemory } from "./memory.js";
import { createKnowledgeUpdater, createSupersede, isDay } from "./update.js";
import { createLinks } from "./links.js";
import { createCurator } from "./curator.js";

let PGlite = null, vector = null;
try {
  ({ PGlite } = await import("@electric-sql/pglite"));
  ({ vector } = await import("@electric-sql/pglite-pgvector"));
} catch {}
const skip = !PGlite && "PGlite is not installed";

// Random 1024-dimension vectors are nearly orthogonal, so no two memories look like duplicates.
const embed = async () => Array.from({ length: 1024 }, () => Math.random() - 0.5);

async function setup() {
  const db = new PGlite({ extensions: { vector } });
  await ensureSchema(db, { dimensions: 1024, log: () => {} });
  const updateKnowledge = createKnowledgeUpdater({ pool: db, embed });
  const supersede = createSupersede({ pool: db });
  const memory = createMemory({ pool: db, embed, updateKnowledge, supersede });
  const fact = (title, extra = {}) => memory.write({
    project: "demo", type: "fato", title, content: `${title}: o servidor usa a porta 3001 desde 14/12/2026.`, decision: "create", ...extra,
  });
  const count = async (sql, params = []) => (await db.query(sql, params)).rows.length;
  return { db, memory, updateKnowledge, supersede, fact, count };
}

test("supersede accepts the id in capital letters", { skip }, async () => {
  const { db, fact } = await setup();
  const old = await fact("Porta antiga");
  const next = await fact("Porta nova", { decision: `supersede:${old.id.toUpperCase()}` });
  const { rows: [row] } = await db.query("SELECT status, superseded_by FROM knowledge_entries WHERE id = $1", [old.id]);
  assert.equal(row.status, "superseded");
  assert.equal(row.superseded_by, next.id);
});

test("supersede of a memory that does not exist saves nothing", { skip }, async () => {
  const { fact, count } = await setup();
  await assert.rejects(fact("Porta nova", { decision: "supersede:00000000-0000-4000-8000-000000000000" }), { status: 404 });
  assert.equal(await count("SELECT id FROM knowledge_entries"), 0);
});

test("dates must be written as YYYY-MM-DD, never in a format the database could read backwards", { skip }, async () => {
  const { db, fact, updateKnowledge } = await setup();
  // With DateStyle MDY, 01/12/2026 would be stored as January 12 instead of December 1.
  await db.query("SET DateStyle = 'ISO, MDY'");
  await assert.rejects(fact("Data local", { validFrom: "01/12/2026" }), { status: 400 });
  await assert.rejects(fact("Validade local", { expiresAt: "01/12/2026" }), { status: 400 });
  await assert.rejects(fact("Dia que não existe", { validFrom: "2026-02-31" }), { status: 400 });
  const ok = await fact("Data certa", { validFrom: "2026-12-01", expiresAt: "2027-01-31T12:00:00Z" });
  assert.equal(new Date(ok.valid_from).toISOString().slice(0, 10), "2026-12-01");
  await assert.rejects(updateKnowledge(ok.id, { valid_from: "12/01/2026" }), { status: 400 });
  await assert.rejects(updateKnowledge(ok.id, { expires_at: "amanhã" }), { status: 400 });
});

test("an id copied without dashes is still found", { skip }, async () => {
  const { db, fact } = await setup();
  const row = await fact("Porta do painel");
  const links = createLinks({ pool: db });
  assert.equal(await links.resolveId(row.id.replace(/-/g, "")), row.id);
  assert.equal(await links.resolveId(row.id.replace(/-/g, "").slice(0, 12)), row.id);
});

test("two sessions saving the state at the same time leave a single state", { skip }, async () => {
  const { memory, count } = await setup();
  await Promise.all([
    memory.state({ project: "demo", content: "Parou na etapa 3 da auditoria, em 14/12/2026." }),
    memory.state({ project: "demo", content: "Parou na etapa 4 da auditoria, em 14/12/2026." }),
    memory.write({ project: "demo", type: "estado", title: "Estado do demo", content: "Parou na etapa 5 da auditoria, em 14/12/2026." }),
  ]);
  assert.equal(await count("SELECT id FROM knowledge_entries WHERE project = 'demo' AND type = 'estado' AND status = 'active'"), 1);
});

test("the curator never overwrites an edit made while the model was thinking", { skip }, async () => {
  const { db, memory, updateKnowledge, supersede, fact } = await setup();
  const row = await fact("Deploy do painel", { content: "O deploy do painel usa a porta 3001, sem commit, desde 14/12/2026." });
  const edited = "O deploy do painel usa a porta 4000 desde 14/12/2026. Editado pelo dono durante a curadoria.";
  const llm = {
    url: "fake", ready: async () => true,
    async ask() {
      // Someone edits the memory while the model is answering.
      await updateKnowledge(row.id, { content: edited });
      return { content: "O deploy do painel usa a porta 3001, desde 14/12/2026.", andamento: ["sem commit"] };
    },
  };
  const curator = createCurator({ pool: db, memory, updateKnowledge, supersede, llm, log: () => {} });
  const result = await curator.run({ reason: "test" });
  const { rows: [after] } = await db.query("SELECT content, metadata FROM knowledge_entries WHERE id = $1", [row.id]);
  assert.equal(after.content, edited);
  assert.equal(result.actions.filter((a) => a.id === row.id && a.code === "curator.moved_progress").length, 0);
});

test("a save based on an old copy of the memory is refused instead of erasing the newer text", { skip }, async () => {
  const { db, updateKnowledge, fact } = await setup();
  const row = await fact("Porta do painel");
  // The dashboard sends updated_at as JSON gives it: an ISO text in milliseconds.
  const seen = new Date(row.updated_at).toISOString();
  await updateKnowledge(row.id, { content: "Primeira pessoa: o painel usa a porta 4000 desde 14/12/2026." }, { expectedUpdatedAt: seen });
  await assert.rejects(
    updateKnowledge(row.id, { content: "Segunda pessoa: o painel usa a porta 5000 desde 14/12/2026." }, { expectedUpdatedAt: seen }),
    (error) => error.status === 409,
  );
  const { rows: [after] } = await db.query("SELECT content FROM knowledge_entries WHERE id = $1", [row.id]);
  assert.match(after.content, /Primeira pessoa/);
});

test("an impossible day is rejected, not thrown", () => {
  assert.ok(isDay("2026-02-28"));
  for (const bad of ["2026-02-30", "2026-13-45", "28/02/2026", ""]) assert.equal(isDay(bad), false, bad);
});
