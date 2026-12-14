# Hipocampo

[![CI](../../actions/workflows/ci.yml/badge.svg?branch=main)](../../actions/workflows/ci.yml?query=branch%3Amain)

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

Long-term memory for AI agents. Claude Code, Codex and Antigravity write to and search the same memory over MCP, so they can pick up work across sessions and across agents. It runs on your computer or your server, and the memories stay with you.

![The Memories screen: a search, and the memory it opened](docs/img/en-readme.png)

## What's inside

- **MCP server and API** (`app/`): stores memories in PostgreSQL with pgvector and searches by meaning and by text at the same time. Vectors are computed on your own machine (BGE-M3 model), with nothing sent out.
- **Web dashboard** (`dashboard/`): Memories, Health, Backup and Install screens, in Portuguese, Spanish and English.
- **Agent integration** (`integrations/claude-code/`): hooks that bring the right memories into the conversation, and rules that teach the agent to write good ones.
- **Automatic curator**: every night it archives what expired and tidies up large or poorly written memories, without ever deleting anything.

Every installation starts empty and generates its own passwords. This repository holds no one's memories, database or credentials.

## How well it finds memories

On every push, CI installs Hipocampo from scratch and writes 29 fictional memories in English, Portuguese and Spanish: an online shop, a bakery, a community garden and an astronomy club. Then it asks 36 questions worded differently from the memories, and checks whether the right memory shows up in the first three results. This run used the local reranker, without a Claude Haiku key:

| Kind of question | Questions | First result | Top 3 |
|---|---:|---:|---:|
| Same meaning, other words | 18 | 100% | 100% |
| A detail from the text | 3 | 100% | 100% |
| Just a few keywords | 3 | 100% | 100% |
| Current memory, not the one it replaced | 1 | 100% | 100% |
| Question in another language | 8 | 88% | 88% |
| Without accents | 3 | 100% | 100% |
| **All** | **36** | **97%** | **97%** |

The one miss: "¿cuándo se puede publicar una nueva versión?" (Spanish) for an English memory about deploy days, which came fourth. The questions and memories are in [scripts/search-quality.json](scripts/search-quality.json). To measure on your own computer, run `node scripts/search-quality.mjs` on a throwaway installation, because it writes the fictional memories into the database.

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

In the dashboard's **Install** tab, use **Copy request** and paste the text into Claude Code, Codex or Antigravity. The agent connects MCP, installs the hooks and adds the memory rules, without showing the key in the conversation. You can also do it by hand: `node integrations/claude-code/install.mjs --setup`. How each hook works: [docs/instalacao.en.md](docs/instalacao.en.md#connecting-an-assistant-over-mcp).

## Language and time zone

- `MEMORY_LANGUAGE` (`pt`, `es` or `en`): the language memories are written and curated in, and the language of the rules the agents receive. Changing it later does not translate older memories.
- The dashboard language is a separate choice: it follows the browser and can be changed in the footer.
- `TZ` (IANA name, such as `America/Mexico_City`): the curator's hour, the days in the activity chart and the backup file names. `configure.mjs` saves your computer's time zone; without the variable, UTC applies.

## Claude Haiku (optional)

With no key at all, everything works with local models: search is reranked by bge-reranker-v2-m3 and the curator does only the maintenance that needs no model.

With your own Anthropic key in `ANTHROPIC_API_KEY` in `.env`, Claude Haiku reranks searches, writes the context and keywords of each memory, rewrites weak searches and splits large memories in the curator. Search gets more precise, but:

- the calls are billed to your Anthropic account (the defaults favor quality; to spend less, see [app/README.md](app/README.md#claude-haiku-optional));
- the text of memories that are searched or curated goes through the Anthropic API. Vectors stay local.

## Backup

Backups are manual, from the dashboard's **Backup** screen: **Export backup** downloads a `.dump` file with the whole database. Keep it off the computer or server; the Health screen warns you when there is no recent backup.

To restore, pick the file under **Restore backup**, check the summary and confirm. It replaces 100% of the data in a single transaction: if it fails, nothing changes. Export the current backup before restoring an older one.

Automatic backups with cron and command-line restore: [docs/producao.en.md](docs/producao.en.md#backup).

## Running it on a server

To reach the same memory from several computers, install it on a Linux server with HTTPS: [docs/producao.en.md](docs/producao.en.md).

## Security

Each installation creates its own passwords and keys, and the repository holds none. The API and the MCP endpoint require a key; the dashboard uses a signed session cookie and a strict Content Security Policy, and loads nothing from other sites. The local and production Compose files publish the services only on `127.0.0.1`, and PostgreSQL publishes no port. Memories leave your server only if you set `ANTHROPIC_API_KEY`. Details, recommendations and how to report a vulnerability privately: [SECURITY.md](SECURITY.md).

## Development

Tests: `npm ci` and `npm test` in `app/`; `npm ci`, `npx playwright install chromium firefox` and `npm test` in `dashboard/`. How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md). Before sending a change, run `node scripts/verificar.mjs` and only send it when it ends with `GATE OPEN`. Technical details: [app/README.md](app/README.md) and [dashboard/README.md](dashboard/README.md).

## License

[MIT](LICENSE). Inter Tight and IBM Plex Mono fonts (OFL) and Lucide icons (ISC): [dashboard/src/assets/ATTRIBUTION.md](dashboard/src/assets/ATTRIBUTION.md).
