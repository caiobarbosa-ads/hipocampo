# Hipocampo: server (API and MCP)

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

Hipocampo's REST API and MCP server, with local BGE-M3 embeddings.

- no OpenAI API for embeddings
- multilingual
- 1024 dimensions
- PostgreSQL + pgvector
- hybrid vector + full-text search
- remote MCP protected by a Bearer token

## MCP tools

| Tool | Use |
| --- | --- |
| `knowledge_search` | Hybrid search (meaning, text, and each memory's keywords and questions) with project, type and global filters. Each result includes `rerank_score` and `links`. |
| `knowledge_get` | Full record by the whole id or by its first 8 characters (the way memories cite each other), with `links`. |
| `knowledge_list` | Lists without a query, by last update, importance or creation, with a 280-character excerpt. Ideal for picking up a project. |
| `knowledge_related` | Explicit links first (cites, cited by, replaces, replaced by; `relation` field), then the memories closest in meaning (`relation: "parecida"`). |
| `knowledge_write` | Writes a memory with a type, `summary` and `tags`. If a neighbor in the same project has similarity ≥ 0.88, it writes nothing and answers `action: "needs_decision"` with the candidates; the agent sends it again with `decision` (`update:<id>`, `supersede:<id>`, `create` or `noop`). Returns lint `warnings`. |
| `knowledge_update` | Updates only the fields sent (details below); `verified: true` records that the memory was checked. |
| `knowledge_state` | Reads or writes the project state (one `estado` memory per project, overwritten). Without `content`, it returns the state and the key memories. |
| `knowledge_review` | Curation queue with a reason and a suggested action (details below). |

MCP clients must reconnect to see new tools. `GET /api/state/:project`
returns the same as `knowledge_state` without `content`, for scripts and for the Claude Code hook
(see `integrations/claude-code`).

`knowledge_search` accepts `home` (the searcher's own project): every project stays in the
search, but those in `home` get a small boost (`HOME_BOOST` in `src/search.js`; it only breaks
ties) and results from another project come with `other_project: true`. `project` still
restricts the search to one project plus the global memories. By default MCP returns short results (short id,
title, summary, an excerpt of up to 600 characters, `score`); `detail: "full"` returns the whole
record with `links`. The server sends `instructions` on the MCP connection (usage rules, which
Claude Code puts in the system prompt). Project names are normalized (lowercase, no
accents, hyphens instead of spaces) on write, search and state; `PROJECT_ALIASES`
(`antigo=novo,outro=novo`, in `.env`) merges names agents made up for an existing
project, and writing to a project that does not exist yet returns a `new_project` warning with
similar names.

`/api/search` also accepts `fast: true` (1 reranker vote, 25 candidates, no rewriting and a
budget of `FAST_BUDGET_MS`, 10000 ms by default; past that, it returns the RRF order), `compact: true`
and `origin: "hook"`, which logs the search with `source = hook`, along with `home`.

## Ongoing memory organization

Agents do the day-to-day writing and organizing. On write, the server
applies fixed rules (`src/quality.js`) and returns candidates for a decision
(`src/memory.js`), in the style of agent memory systems such as Mem0, Zep and Letta. The
language model (Claude Haiku, section below) only steps in for search and for the nightly
curator.

- **Closed types:** `regra`, `decisao`, `fato`, `armadilha`, `estado` and
  `episodio`. Old types are still accepted as aliases (`decision` becomes
  `decisao`, `bug` becomes `armadilha`, and so on) and show up in the queue as "old type".
- **Quality columns:** `summary`, `tags`, `valid_from`,
  `verified_at`, `expires_at` (episodes expire in 45 days), `retrieval_count`
  and `last_retrieved_at`.
- **Lint on write:** rejects anything over 6,000 characters and warns about long
  memories, words run together, sentences that go stale outside an episode or state, missing
  absolute dates and several subjects in one memory.
- **Context in chunks:** each chunk is indexed with the header
  `projeto · tipo · título — resumo [tags]` (Contextual Retrieval without an LLM).
  Changing these fields reindexes the chunks.
- **Ranking:** a small weight is applied on top of RRF and the reranker. Rules,
  decisions and pitfalls move up a little, importance counts, episodes move down and
  expired episodes move down a lot. Results include `age_days`, `stale`
  (not confirmed for 90 days) and `expired`.
- **Curation queue** (`knowledge_review` and `GET /api/review`): memories that are
  large or cover several subjects, words run together, sentences that go stale,
  duplicates (≥ 0.9), possible contradictions (≥ 0.8 with different numbers or
  versions), old type, expired episode, not confirmed for 90 days, never
  used in 60 days, no vector, and more than one state per project. The dashboard shows the
  queue under **Memory health**.
- The dashboard (`POST /api/knowledge`) is never blocked by the decision: the person
  already sees the similar memories. The rules the installer gives agents are in
  [integrations/claude-code/regras-knowledge.en.md](../integrations/claude-code/regras-knowledge.en.md)
  (and in the `.md` and `.es.md` versions).

## Claude Haiku (optional)

Without a key, everything works with local models. With `ANTHROPIC_API_KEY` set (your
own key, in the server's `.env`, never in the code), Claude Haiku 5.5 (`src/haiku.js`,
official `@anthropic-ai/sdk` SDK) does the language work, and the calls are billed to
your Anthropic account:

- **Reranker:** rereads the top `RERANK_CANDIDATES` (25 by default) in one pass and scores each
  from 0 to 10. The
  local reranker is not loaded (this frees about 1 GB of RAM).
  `RERANKER=local` goes back to bge-reranker and `RERANKER=off` turns it off.
  Each candidate arrives whole (up to 2,600 characters) and starts with
  `projeto · tipo · título — resumo`, so the model can tell apart projects with similar names.
  The API does not accept `temperature` for these models, so the order varies a little between
  runs, and a long list favors whatever comes first. The default
  is `RERANK_VOTES=3`: three parallel calls, each reading the candidates in a
  different order, with the scores averaged (Korikov et al., EMNLP 2025). Latency stays
  almost the same and the cost triples; `RERANK_VOTES=1` goes back to a single call (the maximum is 5). `RERANK_LLM_MODEL` changes the model for the reranker only (for
  example `claude-sonnet-5-5`, about 20 times more expensive); measure before you change it.
- **Chunk context (Contextual Retrieval):** one call per memory writes a
  sentence that places each chunk within the whole memory. The sentence goes into the chunk's vector and
  text index. `CONTEXTUAL_CHUNKS=off` turns it off.
- **Keywords and questions:** one call per memory writes
  8 to 20 keywords (synonyms, spelled-out acronyms, English names) and 3 to 6
  questions the memory answers (the doc2query technique, LongMemEval's "key expansion"). The
  text goes into the derived table `knowledge_keys`, never into the memory, and joins the search
  as a third RRF signal (by meaning) and as one more unit in the text
  index. It answers questions asked in other words, such as "quality review"
  for a memory that only says "QA". It is generated in the background after the chunks and
  rebuilt when the text changes. `KEY_EXPANSION=off` turns it off; `/health` shows
  `keysPending`.
- **Search rewriting:** when the reranker's best score falls
  below `QUERY_REWRITE_BELOW` (0.9 by default), a sign that nothing found clearly answers the question, Haiku
  writes up to 3 other versions of the question (synonyms and acronyms, the concept or
  tool being sought, and a statement worded the way the memory would be), the candidates
  from each are added to the first ones, and everything is reread against the original question. The
  second pass only replaces the first if it finds something better. Each rewrite
  adds about 3 to 5 s to the search.
- **Why these defaults:** in an evaluation with 38 real questions and 3 alternating runs,
  2 votes, 15 candidates and rewriting below 0.6 gave Top1 85%, Top3 96% and MRR 0.90
  in 2.4 s; 3 votes, 25 candidates and rewriting below 0.9 together gave Top1 91%, Top3
  100% and MRR 0.95 in 3.7 s. Each change on its own made little difference; the gain came from combining them.
  The defaults favor quality over cost. To spend less, use `RERANK_VOTES=1`,
  `RERANK_CANDIDATES=15` or `QUERY_REWRITE=off`, and measure on your own data with `npm run eval`.
  `timings.rewrites` and `timings.rewriteUsed` show what happened in each search.
- **Curator:** uses Haiku with high effort instead of a local LLM (`CURATOR_LLM_URL`, optional). It splits a memory
  of about 10,000 characters in about 30 to 140 s, instead of over 8 minutes, and
  handles up to 40 memories a night. When a safeguard rejects the result, Haiku gets the list of what
  was missing and a second chance.
- **Fallback:** if the API goes down, search answers in RRF order, new chunks are
  indexed with the header only and get their context later, and the curator does only the
  maintenance that needs no model. `/health` shows `haiku` (calls, failures, tokens,
  last error).
- **Privacy:** the text of memories that are searched or curated goes through the
  Anthropic API. Embeddings stay local (BGE-M3).

## Automatic curator

Keeps the memory organized from inside the server, without relying on an external agent
(`src/curator.js`). It runs every day at `CURATOR_HOUR` (3 a.m. by default, in the time zone of the
`TZ` variable), or from the **Run now** button on the dashboard's Health screen (`POST /api/curator/run`).

1. **Maintenance without a model:** archives expired episodes, converts old types,
   writes missing summaries and merges memories with identical text (replacing the older one).
2. **Model work** (Claude Haiku 5.5 with `ANTHROPIC_API_KEY`): turns what still holds in
   expired episodes into up to 3 memories (rule, decision, fact or pitfall, with `source` pointing
   to the episode; a lesson the memory already has is skipped), separates words
   run together, moves sentences that go stale into the project state and splits memories
   that are large or cover several subjects. Without the key, the curator does only the
   maintenance that needs no model, unless `CURATOR_LLM_URL` points to your own server compatible
   with the OpenAI API (for example, llama.cpp).
3. **Deterministic safeguards:** nothing from the model is applied if it drops any number, version,
   date, path, link, variable name or identifier from the original; if a lesson brings a fact
   the episode lacks, more than 30% new words or text that looks like an order to the agent; if the parts
   shrink to less than 40%; if any part fails lint; or, when fixing words run
   together, if it changes anything besides the flagged words. Rejections are
   logged and the memory is only retried after 7 days. When fixing words run
   together, the model also flags those that are code names (`naAgencia`, `NaN`): these
   stay as they are and go into `metadata.nomes_de_codigo`, which lint then respects.
4. The curator never splits or rewrites a project's state (type `estado`):
   it is overwritten every session by `knowledge_state` and, if split, the
   project would be left without a state (`skipTask` in `src/curator.js`). For the same reason, lint does not flag "several subjects" in the state.
5. Originals are replaced, never deleted. The history is kept in
   `knowledge_curator_runs` and shows up in `GET /api/curator` and in the dashboard.

| Variable | Default | Use |
| --- | --- | --- |
| `CURATOR` | `on` | `off` turns the curator off. |
| `CURATOR_LLM_URL` | empty | Only used without `ANTHROPIC_API_KEY`: your own OpenAI-compatible endpoint. Empty: maintenance without a model only. |
| `CURATOR_HOUR` | `3` | Hour it runs, in the `TZ` time zone. |
| `TZ` | `UTC` | Time zone of the curator, the dashboard's daily activity and backup file names (IANA name, such as `America/Mexico_City`). An invalid name falls back to UTC. |
| `CURATOR_MAX_TASKS` | `40` with Haiku, `8` without | Memories the model handles per night (up to 200). |
| `CURATOR_MAX_MINUTES` | `150` | Maximum time per night. |

## Vector maintenance

`POST /api/maintenance/embed-missing` with `{ "limit": 5 }` computes vectors for
memories left without an embedding (for example, written while the model was
unavailable). It works in batches, prioritizes importance, does not change `updated_at`
and gives up on a record edited during the computation. The response reports
`repaired`, `skipped` and `remaining`. The dashboard uses this endpoint for the
**Generate missing vectors** button.

## How search works

1. **Chunks.** Each memory is also stored as chunks of a few paragraphs
   (~900 characters, cut at the end of a sentence, repeating the last sentence of the
   previous chunk), each with its own BGE-M3 vector, in the table
   `knowledge_chunks`. A fact in the middle of a long memory is no longer diluted
   by the rest of the text. Chunks depend only on the title and content: changing
   the project, status or metadata does not recompute them.
2. **Hybrid search.** The query compares meaning (the question's vector against the
   chunks and against the whole memory) and words (any relevant term, accent-insensitive,
   with prefixes: "cafe" finds "café" and "backups" finds
   "backup"). Each memory is represented by its best chunk, and the lists (together with
   Haiku's keywords, when they exist) are merged by Reciprocal Rank Fusion (k=60).
3. **Reranker.** The top candidates are reread together with the question and
   get their final order. With `ANTHROPIC_API_KEY`, Claude Haiku does the rereading
   (25 candidates, section above); without the key, a local cross-encoder
   (bge-reranker-v2-m3) rereads the top 8. If it fails, the RRF order applies.
4. **Response.** Each result includes the full memory and, in `passage`, the chunk
   that answered; `rerank_score` is the reranker's score (0 to 1) and `score` is still
   the RRF score. Memories with a status other than `active` do not appear.

Memories that have no chunks yet (right after a deploy, or if the model was down) are
searched by their full text until indexing finishes. On startup, the server
loads BGE-M3, builds pending chunks in the background, warms up the reranker
and checks for pending work every 10 minutes. `/health` shows `chunksPending`,
`rerankerReady` and `searchStrategy`.

### Search variables

| Variable | Default | Use |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | empty | Turns on Claude Haiku in the reranker, chunk context and the curator. |
| `MEMORY_LANGUAGE` | `pt` | Language of the memories: `pt`, `es` or `en`. It applies to what Haiku and the curator write, to the text checks (words run together, sentences that go stale) and to the rules the installer gives agents. It is also the language of the MCP instructions and tools (`src/mcp-text.js`) and of the API messages (`src/messages.js`); the dashboard asks for messages in its own language through the `X-Hipocampo-Lang` header. Changing it later does not translate older memories. |
| `RERANKER` | `on` | `on` uses Haiku when there is a key and the local model when there is not; `local` forces bge-reranker; `off` turns it off (RRF order). |
| `CONTEXTUAL_CHUNKS` | `on` | `off` turns off Haiku's context sentence in chunks. |
| `KEY_EXPANSION` | `on` | `off` turns off the keywords and questions Haiku generates for each memory. |
| `RERANK_VOTES` | `3` | Parallel reranker calls, each with a different candidate order (1 to 5). |
| `RERANK_EFFORT` | `medium` | How much Haiku thinks in the reranker; `low` mixes up candidates in a list of 25 (measured on December 9, 2026). |
| `QUERY_REWRITE` | `on` | `off` turns off rewriting of low-scoring searches (Haiku reranker only). |
| `QUERY_REWRITE_BELOW` | `0.9` | Score of the best candidate (0 to 1) below which the search is rewritten. |
| `RERANK_LLM_MODEL` | Haiku model | Model for the reranker only; measure before you change it. |
| `RERANK_MODEL` | `onnx-community/bge-reranker-v2-m3-ONNX` | Local cross-encoder model. |
| `RERANK_DTYPE` | `q8` | Quantization of the local model (~570 MB on disk, ~1 GB of RAM). |
| `RERANK_CANDIDATES` | `25` with Haiku, `16` local | How many candidates the reranker rereads (3 to 50). With the local model, each candidate costs ~250 ms of CPU. |
| `RERANK_MAX_LENGTH` | `256` | Tokens read per candidate (question + chunk, 128 to 1024). Higher values cost more CPU per candidate. |
| `RERANK_BUDGET_MS` | `8000` | Maximum reranker time per search. The server measures the cost per candidate and rereads only as many as fit (at least 3); past the limit, it answers in RRF order. `0` removes the limit. The `/api/search` response includes `timings` (embedMs, sqlMs, rerankMs, reranked). |

### Superseded memories

`knowledge_supersede` (or `POST /api/knowledge/:id/supersede` with
`{ "supersededBy": "<uuid>" }`) marks the old memory with status `superseded`
and `superseded_by`. It leaves search, but `knowledge_get` still shows the
link to the current one (`superseded_by_title`), and the current one lists what it replaced
(`supersedes`). Reactivating or archiving the old one removes the link.

### Links between memories

Memories cite each other by the first 8 characters of the id ("details in
decision 0cf115d0"). `knowledge_get` and `GET /api/knowledge/:id` accept this short id
(if it is ambiguous, the response lists the candidates) and return `links`: the memories
this one cites, the ones that cite it and the versions in the replacement chain. Results from
`knowledge_search` include the same `links`, and `knowledge_related` lists these
links before the neighbors by meaning. There is no similarity graph: in a
controlled evaluation (arXiv 2601.01280), linking memories by similarity alone made
search worse, while explicit links help trace a decision to the rule that
came out of it.

### Search log

Each `knowledge_search` an agent runs (over MCP) writes to `knowledge_search_log` the
question, the project, the ids returned, the top score and the time; a
`knowledge_get` of one of those ids within the next 30 minutes goes into `opened_ids`. Searches
where no result was opened, or that were repeated in other words, are the raw material for
new evaluation questions. The REST route `/api/search` (evaluation and scripts) does not
log or count usage, except with `origin: "hook"` (Claude Code hooks). `GET /api/search-log?days=30&opened=1` returns the log, and
`scripts/log-to-cases.mjs` turns searches with an opened memory into candidate cases
(the opened memory becomes the expected answer); each case carries the `project` and `home` the
agent used, and `evaluate.mjs` repeats those filters in the search (without them the evaluation
searches every project, which is harder than real use). Review each one before
adding it to the questions:

```sh
node scripts/log-to-cases.mjs --url http://your-server:3001 --existing questions.json --out candidates.json
```

### Measuring quality

`scripts/evaluate.mjs` (`npm run eval`) measures at which position the expected memory
appears for a list of real questions (Top 1, Top 3, Top 5, MRR) and how many
times an outdated version appears before the current one.

```sh
# Offline: compares settings with the real models on an in-memory PostgreSQL
npm install   # includes PGlite, for development only
node scripts/evaluate.mjs --memories memories.json --cases questions.json --supersedes pairs.json --cache vectors.json
# Online: measures the deployed server (key in MCP_API_KEY), with 3 runs
node scripts/evaluate.mjs --url http://your-server:3001 --cases questions.json --repeat 3
# Same deploy, without the keyword signal, for comparison
node scripts/evaluate.mjs --url http://your-server:3001 --cases questions.json --repeat 3 --no-keys
# Same deploy, without rewriting low-scoring searches
node scripts/evaluate.mjs --url http://your-server:3001 --cases questions.json --repeat 3 --no-rewrite
# Other reranker settings for this run only, without restarting the server
node scripts/evaluate.mjs --url http://your-server:3001 --cases questions.json --repeat 3 --votes 3 --rerank-candidates 25 --rewrite-below 0.9
```

With the LLM reranker, a single run is misleading: the same search shifts a few points from
one run to the next. Compare changes by the average of `--repeat 3` or more. Memories
about the evaluation should not copy the wording of the questions: they start being found
instead of the right answer and skew the measurement.

`memories.json` can come from the dashboard's JSON export. Keep questions,
memories and cache outside the repository: they contain your content.

### Updates without recomputing what did not change

An edit recomputes the embedding only when the title or content changes, or when
an update to those fields finds a missing vector. Changes to project,
type, importance, status, source and metadata keep the existing vector.
The dashboard sends only the changed fields. The server writes only the fields it
receives and checks the memory's revision after computing the vector; if another
client changed it during the computation, it reads it again and retries (up to three
attempts). Persistent conflicts return HTTP 409 in the REST API. Explicit changes
to the same field still follow the last successful write.

### Scores and cache

Search merges the top 100 semantic candidates and the top 100 text candidates by
Reciprocal Rank Fusion (k=60). Importance and last update break ties.
`score` is an RRF ranking score, not a probability or a percentage.
`vector_score` and `text_score` are still available. Records without an embedding
can appear through text matching; the model is still needed to
compute the query vector.

`includeGlobal=false` excludes global memories when there is no project filter.
With an explicit project, `includeGlobal=false` restricts the search to exactly that project.
Embeddings of the last 128 queries are cached in memory; search
results are not cached. If the model fails to load, it is retried on the
next query. `/health` reports `modelReady`.

Unit tests: `npm test`. The SQL query is also exercised on an isolated
PostgreSQL through PGlite + pgvector in the dashboard tests. Relevance gains
on real data should be evaluated with the project's own queries and expected results.

## Environment

```env
PORT=3000
DATABASE_URL=postgresql://hipocampo:YOUR_PASSWORD@postgres:5432/knowledge
MCP_API_KEY=YOUR_KEY
EMBEDDING_MODEL=Xenova/bge-m3
EMBEDDING_DTYPE=q8
TRANSFORMERS_CACHE=/data/models
# Optional: turns on Claude Haiku. Set it in the root .env, never in a versioned file.
ANTHROPIC_API_KEY=
# Memory language (pt, es or en) and time zone (IANA name).
MEMORY_LANGUAGE=pt
TZ=UTC
```

## Model persistence

Mount a persistent volume at:

```text
/data/models
```

That way the model does not have to be downloaded again after the container is recreated.
