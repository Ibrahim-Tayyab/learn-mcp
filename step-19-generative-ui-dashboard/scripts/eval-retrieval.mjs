// Step 08 — retrieval eval.
//
// Runs the 12 questions in evals/retrieval.json against the Neon
// branch (same SQL as src/search.ts SEARCH_POLICY_SQL — keep in sync)
// and checks the answer: for an answered question the expected rule
// (document_id, line) must be among the top 3 passages returned for
// THAT company (a passage from the other company is a failure, not
// a near miss); for an abstain question no passage may come back
// above the threshold. Reports per-question similarity and the
// aggregate: answered 10/10, abstained 2/2, mean top-1 similarity.
//
// Usage (from the step folder):
//   CF_ACCOUNT_ID=... WORKERS_AI_API_TOKEN=... NEON_URL=postgresql://... npm run eval:retrieval
//   # no network, deterministic test embedder (proves the plumbing,
//   # NOT retrieval quality — never present its numbers as the eval):
//   npm run eval:retrieval -- --test
//
// Exit code 1 when any question fails, so CI can run it. The numbers
// recorded in NOTES.md always come from the real-model run.

import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { embedTexts, readDevVars, stepDir, vectorLiteral } from "./ai-embed.mjs";

const { Client } = pg;
const useTest = process.argv.includes("--test");

// Same SQL as src/search.ts SEARCH_POLICY_SQL — keep in sync.
const SEARCH_POLICY_SQL =
  "SELECT document_id, line, content, " +
  "1 - (embedding <=> $2::vector) AS similarity " +
  "FROM policy_passages " +
  "WHERE org_id = $1 AND 1 - (embedding <=> $2::vector) >= $3 " +
  "ORDER BY embedding <=> $2::vector ASC LIMIT $4";

async function main() {
  const devVars = await readDevVars();
  const connectionString = process.env.NEON_URL ?? devVars.NEON_URL;
  if (!connectionString) {
    console.error(
      "NEON_URL is not set. Set it in the environment or in .dev.vars (git-ignored).",
    );
    process.exitCode = 1;
    return;
  }
  const evalSet = JSON.parse(
    await readFile(path.join(stepDir, "evals", "retrieval.json"), "utf8"),
  );
  const threshold = evalSet.threshold;
  const questions = evalSet.questions;
  const embeddings = await embedTexts(
    questions.map((q) => q.question),
    { test: useTest },
  );
  const client = new Client({ connectionString });
  await client.connect();
  let answeredPass = 0;
  let answeredTotal = 0;
  let abstainPass = 0;
  let abstainTotal = 0;
  let top1Sum = 0;
  let top1Count = 0;
  try {
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const rows = await client.query(SEARCH_POLICY_SQL, [
        q.org,
        vectorLiteral(embeddings[i]),
        threshold,
        3,
      ]);
      const hits = rows.rows.map((r) => ({
        document_id: r.document_id,
        line: Number(r.line),
        similarity: Number(r.similarity),
      }));
      if (hits.length > 0) {
        top1Sum += hits[0].similarity;
        top1Count += 1;
      }
      if (q.expected) {
        answeredTotal += 1;
        const found = hits.some(
          (h) =>
            h.document_id === q.expected.document_id &&
            h.line === q.expected.line,
        );
        const status = found ? "PASS" : "FAIL";
        if (found) answeredPass += 1;
        console.log(
          `[${status}] ${q.id} (${q.org}): expected ${q.expected.document_id} rule ${q.expected.line} — ` +
            (hits.length === 0
              ? "no passages above threshold"
              : hits
                  .map(
                    (h) =>
                      `${h.document_id} rule ${h.line} (${h.similarity.toFixed(2)})`,
                  )
                  .join(", ")),
        );
      } else {
        abstainTotal += 1;
        const ok = hits.length === 0;
        if (ok) abstainPass += 1;
        console.log(
          `[${ok ? "PASS" : "FAIL"}] ${q.id} (${q.org}): expected abstention — ` +
            (hits.length === 0
              ? "no passages above threshold"
              : `returned ${hits.map((h) => `${h.document_id} rule ${h.line} (${h.similarity.toFixed(2)})`).join(", ")}`),
        );
      }
    }
  } finally {
    await client.end();
  }
  const meanTop1 = top1Count > 0 ? (top1Sum / top1Count).toFixed(2) : "n/a";
  console.log(
    `\nanswered ${answeredPass}/${answeredTotal} · abstained ${abstainPass}/${abstainTotal} · mean top-1 similarity ${meanTop1} · threshold ${threshold} · embedder ${useTest ? "test (deterministic)" : "bge-m3 via Workers AI"}`,
  );
  if (answeredPass !== answeredTotal || abstainPass !== abstainTotal) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(String(error.message ?? error).replace(/postgresql:\/\/\S+/g, "postgresql://[redacted]"));
  process.exitCode = 1;
});
