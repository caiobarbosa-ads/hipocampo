# Hipocampo: dashboard

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

To install the whole project on a fresh database, start with the [main README](../README.md).
It brings PostgreSQL, the embeddings API and the dashboard together in `compose.local.yaml`.

## Frontend architecture

Plain HTML, CSS and JavaScript served by Express, with no React, TypeScript or bundler.
Fonts and scripts are local, with no CDN. The REST/MCP API, BGE-M3 and PostgreSQL/pgvector
stay in separate services.

| File | Role |
|---|---|
| `src/dashboard.html` | Shell: sign-in, header with the navigation (side drawer on narrow screens), editor drawer, palette and notice |
| `src/app.js` | Hash routes, screens, editor, palette, shortcuts and API calls |
| `src/i18n.js` | Dashboard languages (pt, es, en): dictionary, language choice and install request |
| `src/app.css` | Tokens, fonts, layout and screen components |
| `src/index.js` | Express server, authentication and dashboard API |

## Screens

Search lives in MCP and the API (`/api/search`); the dashboard does not call it.

- **Memories** (`#/memorias`, the start screen, and `#/memorias/<id>`): a list with filters (text, project, type,
  status, order), export of the filtered set as JSON or Markdown, and the reader alongside: edit,
  confirm it holds (`verified: true`), archive or reactivate, **Superseded by…** (the
  palette picks the current one), related memories by vector, details and version history.
- **Global rules** (`#/regras`): how each rule of the `global` project reaches the agents when a session
  starts (full text, title only or not sent), the space used and the exact text the agent gets.
- **Health** (`#/saude`): health score; curation queue in tabs by problem and by
  project (open, keep one of two duplicates, confirm); automatic curator (model,
  schedule, last run, **Run now**); system (API, latency, vector model,
  reranker, pending passages, **Generate missing vectors**); and the recent backup notice.
- **Backup** (`#/backup`): export the whole database and restore a `.dump` file (details below).
- **Install** (`#/instalacao`): a ready-made request to paste into Claude Code, Codex or
  Antigravity, and a **Copy key** button, to connect a new computer to the memory.

The editor opens in a side drawer (fixed types with an explanation, summary, tags, importance, source and
metadata). Ctrl S saves, and Esc asks for confirmation before discarding text. The Ctrl K palette finds
screens, actions and memories by title. Shortcuts: `1`, `2` and `3` switch screens, `N` creates a memory and
`/` focuses the search; they do not fire while you type.

## Languages

The dashboard speaks Portuguese, Spanish and English. On the first visit it follows the browser language
(Portuguese if it is none of the three); the choice in the footer is kept in `localStorage`
(`hipocampo.lang`). The Portuguese texts are the dictionary keys in `src/i18n.js`;
`tests/i18n.spec.js` fails if any dashboard text is left untranslated. The dashboard language is
independent of `MEMORY_LANGUAGE`, which sets the language of the memories.

## Look and feel

The dashboard follows the Open Projects brand manual: light theme, paper page (`#f5f5f7`),
white borderless cards with the soft card shadow (`0 24px 60px rgba(0,0,0,.06)`), ink
text and dim secondary text, color only for status (`#30a46c`, `#f5a524`, `#e5484d`) and always with an icon or
a dot and a word, never color alone. Inter Tight 400/500/600 for text and IBM Plex Mono for data
(`src/assets/fonts`, OFL); spacing on a 4 px base; 1200 px content with 24 to 112 px margins;
radii of 4/12/24/28 and pill buttons.

Every screen opens with a section label, a large title (40 to 72 px) ending in a period and a dim
supporting line. The 56 px navigation bar is paper glass at 72% (the only backdrop-filter), with the Hipocampo
tile, centered links, the search (Ctrl K) and a single primary button, **New memory**;
status and Sign out sit in the footer. Up to 960 px wide, the navigation becomes a full sheet opened from the menu.
Memories: a list without a card, pill filters, a reader with the content in a card. Health: a mosaic
with the score highlighted. Editor in a white drawer. Sign-in as a cover with the tile and the title
centered. The tile (an ink square with the Lucide `brain` icon) is also the favicon
(`src/assets/icon`, ISC). 44 px buttons (56 on sign-in), 48 px fields, 2 px focus ring,
AA contrast. Gentle entrance motion; reduced motion turns it all off.

A pitfall already solved: an arrow-function `onclick` that returns `false` (for example
`(e) => e.target === fundo && fechar()`) cancels the click's default action; inside the drawer
this kept radio buttons from being checked. Use braces and `if`.

## API and security

Update app and dashboard together: the list returns `{ items, total }`, and search returns
`{ results, strategy, durationMs, timings }`.

- Reads and lists straight from the same PostgreSQL/pgvector.
- Creating and editing go through the Hipocampo server API, so the BGE-M3 embeddings are recomputed.
- The curation queue, the curator and recent searches (Health screen) use the Hipocampo server API.
- Deleting happens directly in PostgreSQL.
- Backup: `POST /dashboard/api/backup/export` runs `pg_dump -Fc` of the whole database
  into a temporary file, checks it with `pg_restore --list` and downloads it as `hipocampo_AAAAMMDD_HHMMSS.dump`,
  the same file the optional `deploy/backup.sh` creates. `POST /dashboard/api/backup/validate`
  receives the file (binary body), checks the `PGDMP` header, requires the
  `knowledge_entries` table and returns the summary and a token valid for 30 minutes.
  `POST /dashboard/api/backup/restore` with `{ token, confirm: "RESTAURAR" }` replaces 100% of the
  data in a single `psql` transaction (it drops and recreates the `public` schema and loads the dump);
  any error rolls everything back. The image installs `postgresql17-client`; the temporary file is deleted at the
  end, on cancel, after 30 minutes and when the process starts. The summary counts records and
  active memories in the file and in the database ("120 records (95 active)"): the Memories screen opens filtered to active ones, while the
  backup also carries the superseded and archived ones. Test restores only on a throwaway
  database, never on the one in use: every agent's MCP uses this database.

Writes to `/dashboard` with an `Origin` header from another host get a 403; sign-in locks out
for 10 minutes after 8 wrong passwords from the same IP; responses carry `nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy`, a `Permissions-Policy` that blocks camera, microphone and
location, and a `Content-Security-Policy` (`src/security.js`: only
scripts, fonts and requests from the same origin, inline styles allowed, `frame-ancestors
'none'`); Express's `X-Powered-By` is turned off in both the dashboard and the app. The screen tests serve
the page with the same CSP and fail if it blocks anything. Behind a proxy, keep the original `Host` or send
`X-Forwarded-Host`; otherwise the origin check rejects writes.

## Tests

`npm ci`, `npx playwright install chromium firefox`, `npm test`. `tests/app.spec.js` covers
sign-in, Memories, editor, health, backup, install, languages, palette, shortcuts and mobile (also on Firefox) with a mocked
API; `search.spec.js` and `memory.spec.js` test ranking and memory
4.0 on PGlite with pgvector; `assets.spec.js` starts the production server. No test touches
production data or loads BGE-M3. Sign-in uses `DASHBOARD_PASSWORD`, not the MCP key.
Test screenshots use fictional data and carry an `AMOSTRA · dados fictícios` ("sample · fictional data") banner above the image, without covering the screen
(`tests/sample-shot.js`, which adds the banner after the screenshot).

## Variables

- PORT=3000
- DATABASE_URL=the same connection as the Hipocampo server
- KNOWLEDGE_SERVER_URL=http://app:3000 (if the existing service is called `app` in the same project)
- MCP_API_KEY=the same key the Hipocampo server already uses
- DASHBOARD_PASSWORD=a password just for the dashboard
- TZ=UTC (optional; time zone for the daily activity and the backup file names, as an IANA name such as America/Mexico_City; UTC if invalid)

## Separate deploy

If you host the dashboard on its own, use this folder as the build context.
Point it at the same database and MCP key as your own Hipocampo server, and give the dashboard its own
password. On HTTPS, set `DASHBOARD_COOKIE_SECURE=true`.
For a local install, follow the main README instead of publishing separate services.
