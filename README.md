# Hipocampo

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

Long-term memory for AI agents. Claude Code, Codex and Antigravity write to and search the same memory over MCP, so they can pick up work across sessions and across agents. It runs on your computer or your server, and the memories stay with you.

## What's inside

- **MCP server and API** (`app/`): stores memories in PostgreSQL with pgvector and searches by meaning and by text at the same time. Vectors are computed on your own machine (BGE-M3 model), with nothing sent out.
- **Web dashboard** (`dashboard/`): Memories, Health, Backup and Install screens, in Portuguese, Spanish and English.
- **Agent integration** (`integrations/claude-code/`): hooks that bring the right memories into the conversation, and rules that teach the agent to write good ones.
- **Automatic curator**: every night it archives what expired and tidies up large or poorly written memories, without ever deleting anything.

Every installation starts empty and generates its own passwords. This repository holds no one's memories, database or credentials.

## Install on your computer

Requirements: Docker with Docker Compose v2, Node.js 22 or later and about 10 GB of free disk.

```sh
node scripts/configure.mjs
docker compose -f compose.local.yaml up -d --build
```

`configure.mjs` creates `.env` with random passwords (it never overwrites an existing one). It uses your computer's language and time zone; to pick another language, run `node scripts/configure.mjs --language=en` (or `es`, or `pt`).

Then open http://localhost:3002 and sign in with the `DASHBOARD_PASSWORD` from `.env`. The API and MCP live at http://localhost:3001. The first write or search downloads the BGE-M3 model (about 600 MB), so the first answer can take a few minutes.

If you prefer, open this folder in Claude Code or Codex and ask: "Read README.md and AGENTS.md and help me install this project locally." Details, addresses and common problems: [docs/instalacao.en.md](docs/instalacao.en.md).

## Connect your agents

In the dashboard's **Install** tab, copy the request and paste it into Claude Code, Codex or Antigravity. The agent connects MCP, installs the hooks and adds the memory rules, without showing the key in the conversation. You can also do it by hand: `node integrations/claude-code/install.mjs --setup`. How each hook works: [docs/instalacao.en.md](docs/instalacao.en.md#connecting-an-assistant-over-mcp).

## Language and time zone

- `MEMORY_LANGUAGE` (`pt`, `es` or `en`): the language memories are written and curated in, and of the rules the agents receive. Changing it later does not translate older memories.
- The dashboard language is a separate choice: it follows the browser and can be changed in the footer.
- `TZ` (IANA name, such as `America/Mexico_City`): the curator's hour, the days in the activity chart and the backup file names. `configure.mjs` saves your computer's time zone; without the variable, UTC applies.

## Claude Haiku (optional)

With no key at all, everything works with local models: search is reranked by bge-reranker-v2-m3 and the curator does only the maintenance that needs no model.

With your own Anthropic key in `ANTHROPIC_API_KEY` in `.env`, Claude Haiku reranks searches, writes the context and keywords of each memory, rewrites weak searches and splits large memories in the curator. Search gets more precise, but:

- the calls are billed to your Anthropic account (the defaults favor quality; to spend less, see [app/README.md](app/README.md#claude-haiku-opcional), in Portuguese);
- the text of memories that are searched or curated goes through the Anthropic API. Vectors stay local.

## Backup

Backups are manual, from the dashboard's **Backup** screen: **Export backup** downloads a `.dump` file with the whole database. Keep it off the computer or server; the Health screen warns you when there is no recent backup.

To restore, pick the file under **Restore backup**, check the summary and confirm. It replaces 100% of the data in a single transaction: if it fails, nothing changes. Export the current backup before restoring an older one.

Automatic backups with cron and command-line restore: [docs/producao.en.md](docs/producao.en.md#backup).

## Running it on a server

To reach the same memory from several computers, install it on a Linux server with HTTPS: [docs/producao.en.md](docs/producao.en.md).

## Development

Tests: `npm ci` and `npm test` in `app/`; `npm ci`, `npx playwright install chromium firefox` and `npm test` in `dashboard/`. Before sending a change, run `node scripts/verificar.mjs` and only send it on `PORTÃO ABERTO` (gate open). Technical details (in Portuguese): [app/README.md](app/README.md) and [dashboard/README.md](dashboard/README.md).

## License

[MIT](LICENSE). Inter Tight and IBM Plex Mono fonts (OFL) and Lucide icons (ISC): [dashboard/src/assets/ATTRIBUTION.md](dashboard/src/assets/ATTRIBUTION.md).
