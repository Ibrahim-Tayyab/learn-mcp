// Step 08 — embed loader.
//
// Loads the policy documents from data/policies (which document goes
// to which company is the `documents` map in evals/retrieval.json —
// one source of truth for the loader and the eval) and the product
// descriptions (set by migration 008) into the Neon branch, as
// 1,024-dim bge-m3 embeddings through Workers AI.
//
// Step 21 (M5) adds the supplier terms: every
// supplier_document_passages row whose embedding is still NULL (the
// M2 seed leaves them NULL) is embedded the same way, so
// search_supplier_terms can find them. A policy file that does not
// exist in this step folder is skipped with a warning instead of
// failing the run — step 21 has no sales-policy documents (the sales
// tools are gone); the supplier terms below are this step's
// documents.
//
// Usage (from the step folder):
//   CF_ACCOUNT_ID=... WORKERS_AI_API_TOKEN=... NEON_URL=postgresql://... npm run embed
//   # or put the three values in .dev.vars / .cf-account-id /
//   # .workers-ai-token (all git-ignored) and run:
//   npm run embed
//   # no network, deterministic test embedder (proves the plumbing,
//   # NOT retrieval quality — never present its numbers as the eval):
//   npm run embed -- --test
//
// The loader replaces each document wholesale (delete the old
// passages, insert the new ones, version = old + 1) in one
// transaction per company, exactly as add_policy_document does —
// a failed embed leaves the old document untouched, because the
// embedding happens BEFORE the transaction opens. The tenant is set
// per company with set_config, the same way the tools do (RLS is
// forced on both tables, so no set_config means no rows written).
//
// Product descriptions are embedded once per distinct description
// and written to every company holding a product of that name.
// Companies with no products are skipped silently (0 rows updated).

import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import {
  embedTexts,
  readDevVars,
  splitPolicyDocument,
  stepDir,
  vectorLiteral,
} from "./ai-embed.mjs";

const { Client } = pg;
const useTest = process.argv.includes("--test");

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
  const documentsByOrg = evalSet.documents ?? {};
  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const [orgId, docs] of Object.entries(documentsByOrg)) {
      for (const doc of docs) {
        const filePath = path.join(stepDir, doc.file);
        let content;
        try {
          content = await readFile(filePath, "utf8");
        } catch {
          // Step 21: this step folder has no sales-policy files (the
          // sales tools are gone). Skip the document with a warning
          // instead of failing the run — the supplier terms below are
          // this step's documents.
          console.log(`skipping ${doc.file} (not in this step folder)`);
          continue;
        }
        const passages = splitPolicyDocument(content);
        if (passages.length === 0) {
          console.error(`No numbered rules in ${doc.file} — skipping.`);
          continue;
        }
        const title = content
          .split("\n")
          .find((l) => l.trim().startsWith("#"))
          ?.replace(/^#+\s*/, "")
          .trim() ?? doc.document_id;
        // Embed BEFORE the transaction: a failed embed must not
        // touch the existing document.
        const embeddings = await embedTexts(
          passages.map((p) => p.content),
          { test: useTest },
        );
        await client.query("BEGIN");
        try {
          await client.query(
            "SELECT set_config('app.tenant_id', $1, true)",
            [orgId],
          );
          const existing = await client.query(
            "SELECT version FROM policy_documents WHERE org_id = $1 AND document_id = $2",
            [orgId, doc.document_id],
          );
          const version =
            existing.rows.length > 0 ? Number(existing.rows[0].version) + 1 : 1;
          await client.query(
            "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2",
            [orgId, doc.document_id],
          );
          await client.query(
            "INSERT INTO policy_documents (org_id, document_id, title, version) VALUES ($1, $2, $3, $4) " +
              "ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, version = EXCLUDED.version, updated_at = now()",
            [orgId, doc.document_id, title, version],
          );
          for (let i = 0; i < passages.length; i++) {
            await client.query(
              "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)",
              [
                orgId,
                doc.document_id,
                passages[i].line,
                passages[i].content,
                vectorLiteral(embeddings[i]),
              ],
            );
          }
          await client.query("COMMIT");
          console.log(
            `org ${orgId}: document ${doc.document_id} version ${version}, ${passages.length} passages`,
          );
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      }
    }

    // Product descriptions: one embedding per distinct description,
    // written to every company holding a product of that name. RLS is
    // forced on products, so the tenant is set per company first —
    // without it the UPDATE would match no rows, and an unscoped
    // SELECT DISTINCT org_id would return no orgs at all (RLS fails
    // closed). The orgs come from the eval documents map, plus
    // EMBED_ORGS (comma-separated) for any extra company.
    const orgList = [
      ...new Set([
        ...Object.keys(documentsByOrg),
        ...(process.env.EMBED_ORGS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ]),
    ];
    const embeddingByDescription = new Map();
    for (const orgId of orgList) {
      await client.query("BEGIN");
      try {
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [orgId],
        );
        const products = await client.query(
          "SELECT name, description FROM products WHERE org_id = $1 AND description IS NOT NULL AND description_embedding IS NULL",
          [orgId],
        );
        for (const row of products.rows) {
          let embedding = embeddingByDescription.get(row.description);
          if (!embedding) {
            [embedding] = await embedTexts([row.description], {
              test: useTest,
            });
            embeddingByDescription.set(row.description, embedding);
          }
          const updated = await client.query(
            "UPDATE products SET description_embedding = $1::vector WHERE org_id = $2 AND name = $3",
            [vectorLiteral(embedding), orgId, row.name],
          );
          console.log(
            `org ${orgId}: product ${row.name} description embedded (${updated.rowCount} row(s) updated)`,
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    // Step 21 (M5) — supplier terms: embed every
    // supplier_document_passages row whose embedding is still NULL
    // (the M2 seed leaves them NULL for both demo companies).
    // Embeddings are computed BEFORE any transaction opens, then
    // written one transaction per org with the tenant set — a failed
    // embed leaves every existing embedding untouched.
    const pending = await client.query(
      "SELECT id, org_id, text FROM supplier_document_passages " +
        "WHERE embedding IS NULL ORDER BY org_id, line",
    );
    if (pending.rows.length === 0) {
      console.log("supplier terms: no unembedded passages");
    } else {
      const supplierEmbeddings = await embedTexts(
        pending.rows.map((r) => r.text),
        { test: useTest },
      );
      const byOrg = new Map();
      pending.rows.forEach((row, i) => {
        if (!byOrg.has(row.org_id)) byOrg.set(row.org_id, []);
        byOrg.get(row.org_id).push({ row, embedding: supplierEmbeddings[i] });
      });
      for (const [orgId, items] of byOrg) {
        await client.query("BEGIN");
        try {
          await client.query(
            "SELECT set_config('app.tenant_id', $1, true)",
            [orgId],
          );
          for (const { row, embedding } of items) {
            await client.query(
              "UPDATE supplier_document_passages SET embedding = $1::vector " +
                "WHERE org_id = $2 AND id = $3",
              [vectorLiteral(embedding), orgId, row.id],
            );
          }
          await client.query("COMMIT");
          console.log(
            `org ${orgId}: ${items.length} supplier passage(s) embedded`,
          );
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      }
    }
    console.log(`done (embedder: ${useTest ? "test (deterministic)" : "bge-m3 via Workers AI"})`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(String(error.message ?? error).replace(/postgresql:\/\/\S+/g, "postgresql://[redacted]"));
  process.exitCode = 1;
});
