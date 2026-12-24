# Instructions for AI agents (Claude Code, Codex, Antigravity and others)

Talk to the user in their own language. Read README.md and the current code and configuration before acting.

## Installing for a new owner

- This repository holds code only: no memories, database or credentials. Every installation creates its own secrets and starts empty. Never ask for access to anyone else's server.
- Local install uses `compose.local.yaml`. Check Node.js >= 22, Docker and Docker Compose v2 first. If something is missing, explain how to install it on the user's system.
- Run `node scripts/configure.mjs --language=<pt|es|en>` only to create a missing `.env`, with the language the user wants memories written in (`MEMORY_LANGUAGE`; it defaults to the system language). Never print its content or any secret in logs or chat, and never commit it.
- Before starting, check for port conflicts and for existing installs and volumes. Never delete or reuse unknown data. The local Compose project is called `hipocampo-local`; another install with that name shares its volumes.
- Start with `docker compose -f compose.local.yaml up -d --build`, then validate: services healthy, both `/health` endpoints, dashboard login, writing and searching a fictional memory. BGE-M3 loads on demand, so `modelReady=false` at first is normal.
- If you cannot use Docker or download the model, say exactly what was not validated. Tests with mocks passing does not mean the install works.
- Configure MCP only when asked, following the client's current docs: endpoint `/mcp`, Streamable HTTP, Bearer with the install's own key. Never display the key.
- Server install with HTTPS: `docs/producao.md`.

## Keeping data safe

- PostgreSQL with pgvector keeps the memories in the `postgres-data` volume; `models-data` is a cache that can be rebuilt. Never run `docker compose down -v`, delete volumes or reset tables as a fix.
- Never point tests at a database in use. Export a backup (dashboard, Backup > Export) before migrations or restores, and test restores only on a throwaway database.
- Schema changes in `app/src/schema.js` are additive only (new tables and columns, never drops), so an older version keeps working with a newer database.
- Never store passwords, tokens or API keys in memories, versioned files or chat.

## Architecture

- `app/`: REST API and MCP endpoint (Express, Streamable HTTP). Embeddings are local (BGE-M3, 1024 dimensions; `onnxruntime-node` is pinned in `app/package.json` because other versions change the vectors: compare vectors of real chunks before changing it or the model, and regenerate `knowledge_chunks` if they differ).
- Search is hybrid: vector and text (`tsvector 'simple'` with `knowledge_fold`, accent-insensitive) over the derived table `knowledge_chunks`, plus keywords in `knowledge_keys`, merged by RRF and reordered by a reranker. Derived tables are rebuilt from `knowledge_entries` in the background.
- Claude Haiku is optional: with `ANTHROPIC_API_KEY` in `.env` it reranks, writes chunk context and keywords, rewrites weak queries and runs the daily curator. Memories are written, curated and checked in `MEMORY_LANGUAGE` (`pt`, `es` or `en`, `app/src/lang.js`); the Portuguese model prompts only change the language they ask for, and the agent rules ship as `regras-knowledge.md`, `.es.md` and `.en.md`. MCP instructions and tool descriptions live in `app/src/mcp-text.js`; API messages (lint, review queue, curator, errors) live in `app/src/messages.js`, in the request's `X-Hipocampo-Lang` or else `MEMORY_LANGUAGE`, with the same keys and `{x}` placeholders in all three languages. Logs and code comments are in English. Without the key everything falls back to the local reranker (bge-reranker-v2-m3) or to the RRF order.
- Memory types are closed: `regra`, `decisao`, `fato`, `armadilha`, `estado` (one per project, via `knowledge_state`) and `episodio` (expires in 45 days). Writes go through lint and duplicate detection (`app/src/quality.js`, `app/src/memory.js`); superseded memories leave search but stay readable. Rules for agents writing memories: `integrations/claude-code/regras-knowledge.md` (and `.es.md`, `.en.md`).
- `dashboard/`: web panel (Memories, Global rules, Health, Backup, Install). It reads the same database directly, but creates and edits through the API so embeddings stay right. Keep the list and search response contracts. Assets are local (no CDN); keep font and icon licenses (`dashboard/src/assets/ATTRIBUTION.md`), accessibility (AA contrast, 44 px targets) and reduced motion. The look follows the Open Projects brand manual.
- `integrations/claude-code/`: hooks and installer for Claude Code, Codex and Antigravity (`node integrations/claude-code/install.mjs`; `--setup` also connects MCP and the memory rules).
- `deploy/`: `deploy.sh` (production with `compose.prod.yaml`, optional built-in Caddy for HTTPS) and the optional `backup.sh`.

## Tests

- `app/`: `npm ci` and `npm test` (no database needed).
- `dashboard/`: `npm ci`, `npx playwright install chromium firefox` and `npm test`. Avoid running suites at the same time.
- Hooks: `node --test integrations/claude-code/hooks.test.mjs`.
- Search quality: measure before and after changing search with `npm run eval` in `app/` (see app/README.md), using your own questions and memories.
- Before any push: `node scripts/verificar.mjs`.

## Contributing

- Small, focused changes; add a test for new logic.
- Do not publish, send messages or configure external services without the owner's instruction.
