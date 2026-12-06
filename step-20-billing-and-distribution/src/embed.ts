// Step 08 — embeddings: one helper, one model, one dimension.
//
// The question and the passages MUST be embedded with the same model
// (bge-m3 on Workers AI, 1,024 dimensions): embeddings from different
// models live in different vector spaces, and cosine distance between
// them is meaningless. That is why there is exactly one embed()
// helper, used by the loader, the search tools and
// add_policy_document — never a second embedder in production code.
//
// The test embedder is the only exception, and it is selected by
// environment (EMBEDDER=test), never by tool input. It is a
// deterministic bag-of-words hash into 1,024 dimensions: the same
// words hash to the same dimensions, so texts that share words score
// high and unrelated texts score near zero — enough to prove the
// plumbing (search runs, citations return, abstention triggers, no
// cross-tenant leak) in unit tests and CI with no network and no
// Cloudflare login. It does NOT prove retrieval quality: the measured
// retrieval numbers in NOTES.md always come from the real model.
// A retrieval score measured with the test embedder must never be
// presented as the retrieval result.

export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

/** The Worker's environment as the embedder needs it. */
export interface EmbedEnv {
  AI?: {
    run: (model: string, input: unknown) => Promise<unknown>;
  };
  EMBEDDER?: string;
}

/** FNV-1a hash of a string, as an unsigned 32-bit integer. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic test embedding: a bag-of-words hash into 1,024
 * dimensions, unit-normalized. Same words -> same dimensions ->
 * high cosine similarity; unrelated texts -> near zero. Deterministic
 * across runs and machines (no Math.random, no Date).
 */
export function testEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const word of words) {
    // Two hashed dimensions per word: fewer collisions than one, and
    // a word still contributes a fixed, deterministic shape.
    const h1 = fnv1a(word);
    const h2 = fnv1a(`${word}#2`);
    vector[h1 % EMBEDDING_DIMENSIONS] += 1;
    vector[h2 % EMBEDDING_DIMENSIONS] += 0.5;
  }
  let norm = 0;
  for (const v of vector) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return vector;
  return vector.map((v) => v / norm);
}

/**
 * Embed texts with the real model through the Worker's AI binding.
 * Fails loudly unless every returned vector has exactly 1,024
 * numbers: a wrong-dimension vector must never be stored, because
 * the vector(1024) column would reject it (or worse, silently
 * truncate it). Empty strings are rejected before the call.
 */
export async function embed(
  env: EmbedEnv,
  texts: string[],
): Promise<number[][]> {
  if (texts.length === 0) return [];
  for (const text of texts) {
    if (text.trim().length === 0) {
      throw new Error("Cannot embed an empty string.");
    }
  }
  if (env.EMBEDDER === "test") {
    return texts.map((text) => testEmbed(text));
  }
  if (!env.AI) {
    throw new Error(
      "Workers AI is not bound on this Worker: the AI binding is " +
        "missing from wrangler.jsonc.",
    );
  }
  const response = (await env.AI.run(EMBEDDING_MODEL, {
    text: texts,
  })) as { data?: unknown };
  const data = response.data;
  let vectors: unknown[];
  if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0])) {
    vectors = data as unknown[];
  } else if (Array.isArray(data)) {
    vectors = [data];
  } else {
    throw new Error(
      `Embedding model ${EMBEDDING_MODEL} returned an unexpected ` +
        `response shape (no data array).`,
    );
  }
  if (vectors.length !== texts.length) {
    throw new Error(
      `Embedding model returned ${vectors.length} vectors for ` +
        `${texts.length} texts — refusing to store a partial result.`,
    );
  }
  for (const vector of vectors) {
    if (
      !Array.isArray(vector) ||
      vector.length !== EMBEDDING_DIMENSIONS ||
      vector.some((n) => typeof n !== "number" || !Number.isFinite(n))
    ) {
      throw new Error(
        `Embedding model returned a vector with ` +
          `${Array.isArray(vector) ? vector.length : "unknown"} ` +
          `dimensions, expected ${EMBEDDING_DIMENSIONS} — refusing ` +
          `to store it.`,
      );
    }
  }
  return vectors as number[][];
}

/** Cosine similarity between two unit-or-not vectors (1 = identical). */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
