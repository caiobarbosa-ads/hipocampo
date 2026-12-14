// Claude Haiku 5.5 does the language work of the knowledge server: rereading search candidates,
// writing the context of each passage and curating memories. Every caller has a deterministic
// fallback, so an API outage only makes the server behave as it did before the model existed.
import { LANGUAGES, MEMORY_LANGUAGE } from "./lang.js";
export const HAIKU_MODEL = "claude-haiku-5-5";

export function createHaiku({ apiKey, model = HAIKU_MODEL, client = null, log = console.error } = {}) {
  if (!apiKey && !client) return null;
  // The SDK loads on first use, so tests and installs without a key never need the package.
  let anthropic = client;
  const sdk = async () => {
    if (!anthropic) {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      anthropic = new Anthropic({ apiKey, maxRetries: 2, timeout: 120000 });
    }
    return anthropic;
  };
  const stats = { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, lastError: null };

  // One request that must come back as JSON matching `schema` (structured outputs).
  // `use` picks another model for one call (the reranker can be tried on Sonnet, for example).
  async function json(system, user, schema, { effort = "low", maxTokens = 8000, timeoutMs, use = model } = {}) {
    stats.calls++;
    try {
      const params = {
        model: use,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
        output_config: { effort, format: { type: "json_schema", schema } },
      };
      const options = timeoutMs ? { timeout: timeoutMs } : undefined;
      // Long outputs (curation) stream so a large max_tokens never hits an HTTP timeout.
      const response = maxTokens > 8000
        ? await (await sdk()).messages.stream(params, options).finalMessage()
        : await (await sdk()).messages.create(params, options);
      stats.inputTokens += response.usage?.input_tokens || 0;
      stats.outputTokens += response.usage?.output_tokens || 0;
      if (response.stop_reason === "refusal") throw new Error(`Haiku recusou (${response.stop_details?.category || "sem categoria"})`);
      if (response.stop_reason === "max_tokens") throw new Error("Haiku hit the token limit before finishing");
      // Thinking blocks may come first: read the text blocks only.
      const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      return JSON.parse(text);
    } catch (error) {
      stats.failures++;
      stats.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  return {
    model,
    json,
    // Same shape as the local llama.cpp client used before (curator.js): ask(system, user, schema, maxTokens).
    // Curation rewrites whole memories (and thinks first): give the answer plenty of room.
    ask: (system, user, schema) => json(system, user, schema, { effort: "high", maxTokens: 32000 }),
    ready: async () => true,
    url: `anthropic:${model}`,
    stats,
  };
}

const RERANK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["scores"],
  properties: {
    scores: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "score"],
        properties: { id: { type: "integer" }, score: { type: "integer" } },
      },
    },
  },
};

const rerankSystem = (L) => `Você avalia resultados de busca numa base de memórias de agentes de programação (decisões, regras, fatos, armadilhas e estado de projetos, em ${L.prompt}).
Cada candidato começa com "projeto · tipo · título — resumo" e traz depois o trecho que casou com a busca.
Para cada candidato, dê uma nota inteira de 0 a 10 dizendo o quanto ele responde à pergunta:
10 = responde diretamente; 7 = contém a resposta junto com outras coisas; 4 = mesmo assunto, mas não responde; 0 = irrelevante.
Se a pergunta nomeia um projeto, candidatos de outro projeto não respondem a ela, mesmo com nome parecido (acme não é acme-propostas).
Uma memória que só descreve uma avaliação da busca ou cita perguntas de teste não responde à pergunta.
Avalie todos os candidatos, pelo número de cada um.`;

// Searches by an agent at work (home): a question that names no project is about that project.
export const homeNote = (home) => `A pergunta foi feita por um agente que trabalha no projeto ${home}. Se ela não nomeia outro projeto, refere-se a ${home} ou a algo geral (project global): candidatos de outro projeto não respondem a ela, salvo quando tratam de algo que vale para todos. Uma palavra comum que lembra o nome de outro projeto (rag, painel, sistema) não nomeia esse projeto.\n`;

// Drop-in replacement for the local cross-encoder (rerank.js): same { load, score, ready } surface,
// scores in [0, 1] in the order of the documents. The API has no temperature for these models,
// so repeated runs differ a little, and a long list carries position bias. `votes` > 1 asks in
// parallel, each vote reading the candidates in a different order, and averages the scores
// (Korikov et al., EMNLP 2025); failed votes are ignored while at least one answers.
export function voteOrder(count, vote) {
  const order = Array.from({ length: count }, (_, i) => i);
  if (vote % 3 === 1) return order.reverse();
  // Interleave from both ends: the middle of the list moves to the edges.
  if (vote % 3 === 2) return order.map((_, i) => (i % 2 ? count - 1 - (i >> 1) : i >> 1));
  return order;
}

// effort "low" barely thinks and mixes up candidate ids in a list of 25 (09/12/2026: the memory with
// the literal answer scored 0 and its neighbour 10); "medium" reads them right.
export function createHaikuReranker({ haiku, model = haiku?.model, votes = 1, maxChars = 2600, effort = "medium", language = MEMORY_LANGUAGE }) {
  const system = rerankSystem(LANGUAGES[language]);
  const ask = async (query, docs, vote, home, effort) => {
    // The id the model sees is the position in this vote's order; scores map back to documents.
    const order = voteOrder(docs.length, vote);
    const list = order.map((doc, i) => `<candidato id="${i}">\n${docs[doc]}\n</candidato>`).join("\n");
    const out = await haiku.json(system, `${home ? homeNote(home) : ""}Pergunta: ${query}\n\n${list}`, RERANK_SCHEMA, { effort, maxTokens: 8000, timeoutMs: 20000, use: model });
    const byId = new Map((out.scores || []).map((s) => [Number(s.id), Number(s.score)]));
    const scores = new Array(docs.length).fill(0);
    order.forEach((doc, i) => { scores[doc] = Math.max(0, Math.min(10, byId.get(i) ?? 0)) / 10; });
    return scores;
  };
  return {
    ready: true,
    model,
    load: async () => {},
    // options.votes overrides the vote count for one search (benchmarks compare settings this way).
    async score(query, documents, { votes: wanted, home, effort: wantedEffort } = {}) {
      if (!documents.length) return [];
      const docs = documents.map((doc) => String(doc).slice(0, maxChars));
      const runs = await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(wanted ?? votes, 5)) }, (_, vote) => ask(query, docs, vote, home, wantedEffort || effort)));
      const ok = runs.filter((r) => r.status === "fulfilled").map((r) => r.value);
      if (!ok.length) throw runs[0].reason;
      return documents.map((_, i) => ok.reduce((sum, scores) => sum + scores[i], 0) / ok.length);
    },
  };
}

const REWRITE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["queries"],
  properties: { queries: { type: "array", items: { type: "string" } } },
};

const rewriteSystem = (L) => `Você ajuda a buscar numa base de memórias de agentes de programação (decisões, regras, fatos, armadilhas e estado de projetos de software, em ${L.prompt}).
A busca com a pergunta recebida não trouxe nenhuma memória que claramente responda. Escreva de 2 a 3 buscas alternativas, curtas e diferentes entre si:
- uma com outras palavras: sinônimos, termos técnicos, siglas com o nome por extenso (QA e revisão de qualidade), ${L.synonyms};
- uma que nomeie o conceito, a ferramenta, o arquivo ou o erro que a pergunta provavelmente procura;
- uma escrita como afirmação, do jeito que a memória que responde estaria escrita.
Mantenha o nome do projeto se a pergunta citar um. Não responda à pergunta e não invente nomes próprios, números nem datas.`;

// Query rewriting for searches that found nothing convincing (the reranker's best score is low):
// the agent's words may not be the words of the memory. Returns up to 3 alternative queries,
// repeats of the question removed. Cached, so a repeated question costs one call.
export function createQueryRewriter({ haiku, cacheSize = 256, language = MEMORY_LANGUAGE }) {
  const system = rewriteSystem(LANGUAGES[language]);
  const cache = new Map();
  const fold = (s) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
  return async function rewrite(query, { project } = {}) {
    const key = `${project || ""}\n${fold(query)}`;
    if (cache.has(key)) return cache.get(key);
    const out = await haiku.json(system, `${project ? `Projeto filtrado na busca: ${project}\n` : ""}Pergunta: ${query}`, REWRITE_SCHEMA,
      { effort: "low", maxTokens: 1000, timeoutMs: 8000 });
    const seen = new Set([fold(query)]);
    const queries = (Array.isArray(out.queries) ? out.queries : [])
      .map((q) => String(q).replace(/\s+/gu, " ").trim().slice(0, 300))
      .filter((q) => q.length >= 2 && !seen.has(fold(q)) && seen.add(fold(q)))
      .slice(0, 3);
    cache.set(key, queries);
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return queries;
  };
}

const CONTEXT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["contexts"],
  properties: { contexts: { type: "array", items: { type: "string" } } },
};

const contextSystem = (L) => `Você prepara trechos de memórias para busca (técnica Contextual Retrieval).
Para cada trecho, escreva uma ou duas frases curtas, em ${L.prompt}, que situem o trecho dentro da memória inteira: de que projeto e assunto ele trata e o que ele resolve.
Não repita o trecho e não invente nada. Devolva uma frase por trecho, na mesma ordem.`;

// One call per memory writes the context of all of its passages.
export function createContextualizer({ haiku, language = MEMORY_LANGUAGE }) {
  const system = contextSystem(LANGUAGES[language]);
  return async function contextualize(entry, pieces) {
    if (!pieces.length) return [];
    const document = `Projeto: ${entry.project}\nTipo: ${entry.type}\nTítulo: ${entry.title}\n\n${String(entry.content).slice(0, 24000)}`;
    const list = pieces.map((p, i) => `<trecho id="${i}">\n${p}\n</trecho>`).join("\n");
    const out = await haiku.json(system, `<memoria>\n${document}\n</memoria>\n\n${list}`, CONTEXT_SCHEMA, { effort: "low", maxTokens: 6000, timeoutMs: 60000 });
    const contexts = Array.isArray(out.contexts) ? out.contexts : [];
    return pieces.map((_, i) => String(contexts[i] || "").replace(/\s+/gu, " ").trim().slice(0, 400));
  };
}
