# Local install, MCP and maintenance

**English** · [Português](instalacao.md) · [Español](instalacao.es.md)

Details the [README](../README.md) summarizes. The local install uses `compose.local.yaml` (project `hipocampo-local`).

## Requirements

- Docker with a working Docker Compose v2. On Windows and macOS, Docker Desktop with Linux containers.
- Node.js 22 or later for the configurator; the services run in containers.
- Internet access on the first install, to download images, dependencies and the BGE-M3 model.
- Free space for images and the model. As a starting point, set aside 10 GB of disk and 8 GB of RAM for Docker; actual use depends on the machine and the database. No GPU and no OpenAI key are needed.

You can open this folder in Codex or Claude Code and send:

> Read README.md and AGENTS.md. Help me install this project locally using compose.local.yaml. Check the prerequisites, generate my own credentials, start the services and validate the dashboard and a test memory. Preserve any existing install and do not expose my passwords in the chat.

## Local addresses

| Service | Local address |
| --- | --- |
| Dashboard | http://localhost:3002 |
| Dashboard health | http://localhost:3002/health |
| API health | http://localhost:3001/health |
| MCP Streamable HTTP | http://localhost:3001/mcp |

The database publishes no port on the computer. The API and the dashboard are bound to `127.0.0.1` in the local Compose file; a remote client cannot reach that address.

## First memory

In the dashboard, use **New memory**, fill in a fictional title and content and save. The first write or search downloads and loads the BGE-M3 model and can take several minutes. If the dashboard reports a timeout, follow the logs and check whether the memory was created before trying again.

```sh
docker compose -f compose.local.yaml logs --tail=100 app
```

`modelReady: false` in `/health` before first use is expected: the model loads on demand.

## Connecting an assistant over MCP

Use a client that supports **Streamable HTTP**, URL `http://localhost:3001/mcp` and the header `Authorization: Bearer <MCP_API_KEY from your .env>`. The MCP key is not the dashboard login password. The client must run on the same machine or have network access you set up on purpose; `localhost` inside another container points to that container. Keep the key in the client's secrets mechanism; do not paste it into repositories or conversations.

`node integrations/claude-code/install.mjs` installs (or updates) five hooks in whichever of Claude Code, Codex and Antigravity exist on the machine (or only in the ones named: `claude`, `codex`, `antigravity`), keeping the previous version of each file next to it. Claude Code: `~/.claude/hooks` and `settings.json`. Codex: `~/.codex/hooks` and `hooks.json`; open Codex, run `/hooks` and trust them once. Antigravity: `~/.gemini/config/hooks` and `hooks.json` (key `knowledge`); since it has no per-message event, the search runs on `PreInvocation` only when the user's message changes.

- **SessionStart** (also after `/compact` and `/clear`): tells the agent which project it is in and puts the state and the essential memories into the context.
- **SessionStart, global rules**: in a text of its own, delivers the global rules chosen in the dashboard's **Global rules** screen. Claude Code cuts each hook at 10,000 characters, and with two texts the rules never take room from the project's state.
- **SubagentStart**: passes the project and the essentials to subagents.
- **UserPromptSubmit**: on every message, runs the quick search (`fast`, `compact`, `home` = project) and shows up to 3 memories scoring ≥ 0.6 (`KNOWLEDGE_HOOK_MIN_SCORE`), or, with the local reranker, the first result when it leads the second by a wide margin (`KNOWLEDGE_HOOK_MIN_LEAD`, 8), without repeating them in the same session; shows nothing if the server takes more than 4 s.
- **Stop**: if the session changed files or committed without saving `knowledge_state` with `content`, it asks once to save where the work stopped.

The hooks read the key from the environment variable `KNOWLEDGE_MCP_TOKEN` (never from a file), the address from `KNOWLEDGE_URL` (for Codex and Antigravity the installer writes `--url=` into the command) and the project from a `.knowledge-project` file at the repository root or, without it, from the folder name. Without a key, or with the server down, they do nothing. Tests: `node --test integrations/claude-code/hooks.test.mjs`.

### New computer: the dashboard's Install tab

On a new computer you only need Claude Code, Codex, Antigravity and Node.js 22+. In the dashboard's **Install** tab, use **Copy request** and paste the text into any of the three. The agent asks you to click **Copy key**; the key goes only to the clipboard, and the agent saves it in the user variable `KNOWLEDGE_MCP_TOKEN` without showing it. Then it downloads `install.mjs` from `/api/install/install.mjs` (with the Bearer) and runs `node install.mjs --setup --url=<server>`, which:

- downloads the hooks and the memory rules from the same server, in the `MEMORY_LANGUAGE` language, into a temporary folder (the API image carries `integrations/claude-code` through the extra `integrations` Compose context);
- connects MCP: Claude Code through `claude mcp add` at user scope, Codex with `url` and `bearer_token_env_var` in `config.toml`, Antigravity with `mcp-remote` in `mcp_config.json`;
- saves `KNOWLEDGE_URL` in Claude Code's `settings.json`, installs the hooks and appends the memory rules to `CLAUDE.md`, to Codex's `AGENTS.md` and to Antigravity's `rules/knowledge-memory.md`, only if there is no MCP `knowledge` section yet;
- tests the server. Running it again only updates, keeping a copy of whatever changes.

Run by hand in a terminal, `node integrations/claude-code/install.mjs --setup` asks for any missing address and key. The key is not shown as you type and is stored in the user's environment variables (Windows) or in an `export` line in `~/.zshrc` or `~/.bashrc`.

The address in the request comes from `KNOWLEDGE_PUBLIC_URL` in `.env` (empty: port 3001 on the dashboard's host). At the end, restart the three programs and, in Codex, trust the hooks with `/hooks`.

## Data and how it works

```text
dashboard → Node API (BGE-M3 embeddings) → PostgreSQL + pgvector
   └──────────────────────────────────────→ reads and backup
```

- `app/`: REST API and MCP, local BGE-M3, 1024-dimension vectors, text and vector search merged by RRF, reranker (Claude Haiku with a key, otherwise local) and the daily curator. Details in [app/README.md](../app/README.md).
- `dashboard/`: dashboard with the **Memories**, **Health**, **Backup** and **Install** screens. Details in [dashboard/README.md](../dashboard/README.md).
- `postgres-data`: Docker volume with your memories. It is the essential persistent state.
- `models-data`: Docker cache of the models; it can be downloaded again.
- The schema is created automatically on startup, only by adding. A new install starts empty.

## Stopping and updating

```sh
# Stop without deleting your memories
docker compose -f compose.local.yaml down

# Start again, or rebuild after an update
docker compose -f compose.local.yaml up -d --build
```

Do not use `down -v` for maintenance: it removes the volumes and deletes your memories. Export a backup from the Backup screen before important changes. Do not change the PostgreSQL password in `.env` expecting an already initialized volume to pick it up.

## Common problems

| Symptom | What to check |
| --- | --- |
| Docker does not connect | Open Docker Desktop and wait for the engine to start. |
| Port 3001/3002 in use | Change only the left-hand port of the mapping in `compose.local.yaml`. |
| Invalid login | Use `DASHBOARD_PASSWORD`, not `MCP_API_KEY`. |
| Model is slow or fails | Check internet access, disk space, available memory and the `app` service logs. |
| Database does not authenticate | Check whether the volume already existed and whether the credentials match the ones used when it was created. Preserve the data. |

```sh
docker compose -f compose.local.yaml logs --tail=100 postgres app dashboard
```

## Development and validation

```sh
cd app
npm ci
npm test
cd ../dashboard
npm ci
npx playwright install chromium firefox
npm test
```

Browser tests use fictional data; ranking uses an isolated PostgreSQL/PGlite. They do not validate the real BGE-M3 download or a production deployment. On Linux, Playwright may ask for extra system libraries.
