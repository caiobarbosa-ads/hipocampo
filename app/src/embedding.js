import { pipeline } from "@huggingface/transformers";

// BGE-M3 dense embeddings: CLS pooling, L2-normalized, loaded on first use.
export function createEmbedder({ model, dtype = "q8", dimensions = 1024, log = console.log }) {
  let extractorPromise;
  let ready = false;

  function load() {
    if (!extractorPromise) {
      log(`Carregando modelo local: ${model} (${dtype})`);
      extractorPromise = pipeline("feature-extraction", model, { dtype })
        .then((extractor) => { ready = true; return extractor; })
        .catch((error) => {
          extractorPromise = undefined;
          ready = false;
          throw error;
        });
    }
    return extractorPromise;
  }

  async function embed(text) {
    const extractor = await load();
    const output = await extractor(text, { pooling: "cls", normalize: true });
    const values = Array.from(output.data);
    if (values.length !== dimensions) {
      throw new Error(`Unexpected embedding: expected ${dimensions} dimensions, got ${values.length}.`);
    }
    return values;
  }

  return { load, embed, get ready() { return ready; } };
}
