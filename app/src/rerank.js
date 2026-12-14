import { AutoTokenizer, AutoModelForSequenceClassification } from "@huggingface/transformers";

// A cross-encoder reads the question and each candidate passage together, which ranks far
// more precisely than comparing two independent vectors. It only reorders the candidates
// that hybrid retrieval already found, so a failure here falls back to the RRF order.
export function createReranker({ model, dtype = "q8", maxLength = 512, batchSize = 4, log = console.log }) {
  let loading;
  let ready = false;

  function load() {
    if (!loading) {
      log(`Carregando reranker local: ${model} (${dtype})`);
      loading = Promise.all([
        AutoTokenizer.from_pretrained(model),
        AutoModelForSequenceClassification.from_pretrained(model, { dtype }),
      ]).then((parts) => { ready = true; return parts; }).catch((error) => {
        loading = undefined;
        ready = false;
        throw error;
      });
    }
    return loading;
  }

  // Relevance in [0, 1] for each document, in the given order.
  async function score(query, documents) {
    if (!documents.length) return [];
    const [tokenizer, network] = await load();
    const scores = [];
    for (let i = 0; i < documents.length; i += batchSize) {
      const batch = documents.slice(i, i + batchSize);
      const inputs = tokenizer(new Array(batch.length).fill(query), {
        text_pair: batch,
        padding: true,
        truncation: true,
        max_length: maxLength,
      });
      const { logits } = await network(inputs);
      for (const value of logits.data) scores.push(1 / (1 + Math.exp(-Number(value))));
    }
    return scores;
  }

  return { load, score, get ready() { return ready; } };
}
