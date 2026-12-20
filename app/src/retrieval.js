import { buildSearchQuery, createQueryCache, passageFor, rerankDocument, RERANK_BOOST } from "./search.js";

const DAY = 86400000;
// Memories nobody confirmed for this long are shown as "check before trusting".
export const STALE_DAYS = 90;
const logit = (p) => { const q = Math.min(Math.max(p, 1e-6), 1 - 1e-6); return Math.log(q / (1 - q)); };

// Two stages: hybrid retrieval (passages + whole memories, fused by RRF) proposes candidates,
// then the cross-encoder reranker reorders them by reading question and passage together.
// The service and the offline benchmark (scripts/evaluate.mjs) share this exact code path.
// rerankBudgetMs: a slow CPU must not hold every search hostage. Past the budget the search
// answers in RRF order (the reranker run finishes in the background and is discarded).
// rewriter + rewriteBelow: when the reranker's best score is below rewriteBelow, nothing found
// clearly answers. The rewriter writes other phrasings, their candidates join the first ones and
// everything is reread against the original question; the second reading is kept only when it
// finds something better. input.rewrite === false skips this step (benchmarks compare both ways).
// Benchmarks may also override, per search, input.candidates, input.votes and input.rewriteBelow;
// input.budgetMs gives one search (the hooks' fast mode) its own time limit, without teaching the cost model.
// lead: the reranker scores are probabilities (sigmoid of a logit), so the first result gets
// lead = its logit minus the second's. The local model often puts a paraphrase first with a low
// score but far ahead of the rest; the hooks use the lead to show it. Haiku's votes are not logits.
export function createRetriever({ pool, embed, reranker = null, candidates = 8, waitForReranker = false, rerankBudgetMs = 0, rewriter = null, rewriteBelow = 0, rewriteExtra = 8, lead = false, log = console.error }) {
  const cachedQuery = createQueryCache();
  // Moving average of reranker milliseconds per candidate on this machine.
  let costPerCandidate = null;
  const learnCost = (ms) => { costPerCandidate = costPerCandidate === null ? ms : costPerCandidate * 0.7 + ms * 0.3; };

  async function retrieve(input, query, limit, count) {
    const vector = await cachedQuery(query, () => embed(query));
    const sql = buildSearchQuery({ ...input, query, limit, candidates: count, vector: `[${vector.join(",")}]` });
    return (await pool.query(sql.text, sql.values)).rows;
  }

  // Scores the rows against the question and returns scored copies, best first.
  // Throws when the reranker fails or passes the budget.
  async function rerankRows(query, rows, options, budget = rerankBudgetMs) {
    const learn = budget === rerankBudgetMs;
    const started = performance.now();
    let timedOut = false;
    try {
      const scoring = reranker.score(query, rows.map(rerankDocument), options);
      scoring.catch(() => {}); // A run abandoned after the budget must not surface as unhandled.
      let timer;
      const scores = budget > 0
        ? await Promise.race([
            scoring,
            new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(new Error(`reranker took over ${budget} ms`)); }, budget); }),
          ]).finally(() => clearTimeout(timer))
        : await scoring;
      if (learn) learnCost((performance.now() - started) / rows.length);
      const adjusted = (row) => row.rerank_score + (Number(row.boost) || 0) * RERANK_BOOST;
      return rows.map((row, i) => ({ ...row, rerank_score: scores[i] }))
        .sort((a, b) => adjusted(b) - adjusted(a) || b.score - a.score);
    } catch (error) {
      // Over budget: assume it costs at least that much per candidate, so the next search rereads fewer.
      // The flag, not the clock: a timer can fire a fraction of a millisecond before performance.now() agrees.
      if (learn && timedOut) learnCost((rerankBudgetMs * 1.25) / rows.length);
      throw error;
    }
  }

  return async function search(input, { rerank = true } = {}) {
    const query = input.query.trim();
    const limit = Math.max(1, Math.min(Math.floor(Number(input.limit) || 8), 20));
    // A search never waits for the first download/load of the reranker: it answers in RRF
    // order and warms the model in the background. Benchmarks opt into waiting.
    const rerankerUsable = Boolean(reranker && (waitForReranker || reranker.ready !== false));
    if (reranker && rerank && !rerankerUsable) reranker.load?.().catch(() => {});
    const useReranker = Boolean(reranker && rerank && rerankerUsable);
    const want = Math.max(3, Math.min(Math.floor(Number(input.candidates)) || candidates, 50));
    const below = input.rewriteBelow ?? rewriteBelow;
    // home tells the reranker which project an unqualified question is about.
    const picked = Object.entries({ votes: input.votes, home: input.home, effort: input.effort }).filter(([, v]) => v);
    const rerankOptions = picked.length ? Object.fromEntries(picked) : undefined;
    const budget = input.budgetMs ?? rerankBudgetMs;
    // Time per stage, returned to callers: the only way to tune a server we cannot profile.
    const timings = {};
    let mark = performance.now();
    const lap = (name) => {
      const now = performance.now();
      timings[name] = Math.round(now - mark);
      mark = now;
    };
    const vector = await cachedQuery(query, () => embed(query));
    lap("embedMs");
    const sql = buildSearchQuery({
      ...input,
      query,
      limit,
      candidates: useReranker ? Math.max(limit, want) : limit,
      vector: `[${vector.join(",")}]`,
    });
    const { rows } = await pool.query(sql.text, sql.values);
    lap("sqlMs");
    let ranking = "rrf";
    let ordered = rows;
    if (useReranker && rows.length > 1) {
      // Only the top candidates are reread (cost grows per candidate); the rest keep RRF order below them.
      // With a budget, the count adapts to the measured cost on this machine (never below 3).
      const affordable = rerankBudgetMs > 0 && costPerCandidate
        ? Math.max(3, Math.min(want, Math.floor((rerankBudgetMs * 0.8) / costPerCandidate)))
        : want;
      let head = rows.slice(0, affordable);
      const tail = rows.slice(affordable);
      timings.reranked = head.length;
      try {
        head = await rerankRows(query, head, rerankOptions, budget);
        ordered = [...head, ...tail];
        ranking = "rrf+rerank";
      } catch (error) {
        log("Reranker unavailable; keeping the RRF order:", error instanceof Error ? error.message : error);
      }
      lap("rerankMs");
      if (ranking === "rrf+rerank" && rewriter && input.rewrite !== false && (head[0]?.rerank_score ?? 1) < below) {
        try {
          const alternatives = await rewriter(query, { project: input.project });
          timings.rewrites = alternatives.length;
          // Candidates of each phrasing, taken in turns so every phrasing contributes its best first.
          const lists = await Promise.all(alternatives.map((alt) => retrieve(input, alt, limit, Math.max(limit, want))));
          const taken = new Set(head.map((row) => row.id));
          const inTail = new Map(tail.map((row) => [row.id, row]));
          const fresh = [];
          for (let rank = 0; fresh.length < rewriteExtra && lists.some((list) => rank < list.length); rank++) {
            for (const list of lists) {
              const row = list[rank];
              if (!row || taken.has(row.id) || fresh.length >= rewriteExtra) continue;
              taken.add(row.id);
              // A memory the question itself found keeps the passage that matched the question.
              fresh.push(inTail.get(row.id) || row);
            }
          }
          lap("rewriteMs");
          if (fresh.length) {
            const merged = await rerankRows(query, [...head, ...fresh], rerankOptions, budget);
            timings.reranked += fresh.length;
            if ((merged[0]?.rerank_score ?? 0) > head[0].rerank_score) {
              ordered = [...merged, ...tail.filter((row) => !taken.has(row.id))];
              timings.rewriteUsed = true;
            }
            lap("rerank2Ms");
          }
        } catch (error) {
          log("Query rewrite failed; keeping the first pass:", error instanceof Error ? error.message : error);
        }
      }
    }
    const now = Date.now();
    const results = ordered.slice(0, limit).map(({ semantic_passage, lexical_passage, boost, ...row }) => ({
      ...row,
      // How old the information is, and whether someone confirmed it recently.
      age_days: Math.floor((now - new Date(row.updated_at).getTime()) / DAY),
      stale: now - new Date(row.verified_at || row.updated_at).getTime() > STALE_DAYS * DAY && row.type !== "estado",
      expired: Boolean(row.expires_at && new Date(row.expires_at).getTime() < now),
      // The passage that matched, so callers see why a long memory was returned.
      passage: semantic_passage || lexical_passage ? passageFor({ semantic_passage, lexical_passage }) : null,
    }));
    if (lead && ranking === "rrf+rerank" && results.length > 1 && results[1].rerank_score != null) {
      results[0].lead = Math.round((logit(results[0].rerank_score) - logit(results[1].rerank_score)) * 10) / 10;
    }
    return { results, ranking, timings };
  };
}
