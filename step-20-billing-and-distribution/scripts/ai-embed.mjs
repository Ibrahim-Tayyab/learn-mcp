// Step 08 — shared embedding helpers for the local scripts.
//
// Used by scripts/embed.mjs (load policy documents + product
// descriptions) and scripts/eval-retrieval.mjs (embed the eval
// questions). The Worker itself never uses this file: its embedder
// is src/embed.ts through the Workers AI binding. Keep the two in
// sync — the test embedder and the splitter here MUST match
// src/embed.ts testEmbed and src/search.ts splitPolicyDocument,
// because the loader, the eval and the tools must split a document
// and embed a text identically, or the eval measures a different
// system than the one deployed.
//
// Credentials: CF_ACCOUNT_ID and WORKERS_AI_API_TOKEN come only from
// the environment or from the git-ignored files .cf-account-id and
// .workers-ai-token in the step folder — never from code, never
// committed, never printed. With --test, no network and no token:
// the deterministic bag-of-words test embedder runs instead (same
// algorithm as src/embed.ts testEmbed).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const stepDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

/** Minimal KEY=VALUE reader for a local git-ignored file. */
export async function readKeyValueFile(filePath) {
  try {
    const text = await readFile(filePath, "utf8");
    const out = {};
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
  } catch {
    return {};
  }
}

export async function readDevVars() {
  return readKeyValueFile(path.join(stepDir, ".dev.vars"));
}

async function readSingleValueFile(name) {
  try {
    return (await readFile(path.join(stepDir, name), "utf8")).trim();
  } catch {
    return undefined;
  }
}

/** Resolve the Workers AI credentials (or throw with a clear message). */
export async function getEmbeddingConfig() {
  const devVars = await readDevVars();
  const accountId =
    process.env.CF_ACCOUNT_ID ??
    devVars.CF_ACCOUNT_ID ??
    (await readSingleValueFile(".cf-account-id"));
  const token =
    process.env.WORKERS_AI_API_TOKEN ??
    devVars.WORKERS_AI_API_TOKEN ??
    (await readSingleValueFile(".workers-ai-token"));
  if (!accountId || !token) {
    throw new Error(
      "Workers AI credentials are not set. Set CF_ACCOUNT_ID and " +
        "WORKERS_AI_API_TOKEN in the environment, in .dev.vars, or in " +
        "the git-ignored files .cf-account-id / .workers-ai-token. " +
        "Or run with --test to use the deterministic test embedder.",
    );
  }
  return { accountId, token };
}

// ---- Test embedder (must match src/embed.ts testEmbed) ---------------

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function testEmbed(text) {
  const vector = new Array(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const word of words) {
    vector[fnv1a(word) % EMBEDDING_DIMENSIONS] += 1;
    vector[fnv1a(`${word}#2`) % EMBEDDING_DIMENSIONS] += 0.5;
  }
  let norm = 0;
  for (const v of vector) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return vector;
  return vector.map((v) => v / norm);
}

// ---- Splitter (must match src/search.ts splitPolicyDocument) --------

export function splitPolicyDocument(content) {
  const passages = [];
  let current = null;
  const flush = () => {
    if (current) {
      const text = current.join(" ").replace(/\s+/g, " ").trim();
      if (text.length > 0) {
        passages.push({ line: passages.length + 1, content: text });
      }
      current = null;
    }
  };
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const numbered = line.match(/^(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      flush();
      current = [numbered[2].trim()];
    } else if (/^#{1,6}\s/.test(line)) {
      continue;
    } else if (current) {
      current.push(line);
    }
  }
  flush();
  return passages;
}

// ---- Real model through the Workers AI REST API ----------------------

/**
 * Embed texts with bge-m3. With opts.test, the deterministic test
 * embedder runs instead (no network). Fails loudly unless every
 * vector has exactly 1,024 numbers.
 */
export async function embedTexts(texts, opts = {}) {
  if (texts.length === 0) return [];
  for (const text of texts) {
    if (text.trim().length === 0) {
      throw new Error("Cannot embed an empty string.");
    }
  }
  if (opts.test) return texts.map((t) => testEmbed(t));
  const { accountId, token } = await getEmbeddingConfig();
  // NOTE: do NOT encodeURIComponent the model — Cloudflare routes on
  // the literal @cf/baai/bge-m3 path; encoding the slashes returns
  // 400 "No route for that URI" (verified live Dec 4). The model string
  // holds only safe path characters (@, /, alphanumerics, -, .).
  const url =
    `https://api.cloudflare.com/client/v4/accounts/${accountId}` +
    `/ai/run/${EMBEDDING_MODEL}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });
  const body = await response.json();
  if (!response.ok || !body.success) {
    const message =
      body.errors?.map((e) => e.message).join("; ") ??
      `Workers AI request failed with HTTP ${response.status}`;
    throw new Error(`Embedding failed: ${message}`);
  }
  let vectors = body.result?.data;
  if (Array.isArray(vectors) && vectors.length > 0 && !Array.isArray(vectors[0])) {
    vectors = [vectors];
  }
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(
      `Embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${texts.length} texts.`,
    );
  }
  for (const vector of vectors) {
    if (
      !Array.isArray(vector) ||
      vector.length !== EMBEDDING_DIMENSIONS ||
      vector.some((n) => typeof n !== "number" || !Number.isFinite(n))
    ) {
      throw new Error(
        `Embedding model returned a vector with ${Array.isArray(vector) ? vector.length : "unknown"} dimensions, expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
  }
  return vectors;
}

/** Format a pgvector literal from a 1,024-dim embedding. */
export function vectorLiteral(embedding) {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Cannot store an embedding with ${embedding.length} dimensions, expected ${EMBEDDING_DIMENSIONS}.`,
    );
  }
  return `[${embedding.map((n) => String(n)).join(",")}]`;
}
