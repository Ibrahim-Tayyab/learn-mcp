import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import {
  callTool,
  discover,
  memberRow,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { testEmbed } from "../src/embed";
import { vectorLiteral } from "../src/search";
import { SEARCH_SIMILARITY_THRESHOLD } from "../src/search";
import evalSet from "../evals/retrieval-supplier-terms.json";

// Step 21 (M5) tests: the supplier-terms retrieval question set.
//
// Part 1 (no database): the eval JSON is well-formed — 12 questions,
// 6 per company, 5 answered + 1 abstain each, threshold 0.55.
//
// Part 2 (real test database, EMBEDDER=test): the same question set
// run through the search_supplier_terms tool, seeded in-test — the
// supplier documents from the M2 seed, embedded here with the same
// testEmbed the worker uses under EMBEDDER=test. Each answered
// question must return its expected (document_id, line) in the top 3
// above the threshold, each abstain question must come back with no
// passage, and no passage from the other company may ever appear.
// (Retrieval QUALITY is measured by the real-model eval run —
// `npm run eval:supplier-terms` — never by these tests; the test
// embedder is lexical, so the questions are phrased to share words
// with the rule they should find.)

// The passage texts (db/seed/inventory-seed.sql), keyed by
// (document_id, line). The eval JSON carries the questions and the
// expected citations; the texts live here so the test can seed and
// embed them without depending on the seed file.
const PASSAGES: Record<string, Record<number, string>> = {
  "aaaaaaaa-0000-4000-8000-000000000501": {
    1: "Payment is due within 30 days of the invoice date (Net 30).",
    2: "Orders over PKR 500,000 are paid on 30-day credit terms; all other orders are paid in advance.",
    3: "Late payments incur a 2% monthly surcharge.",
  },
  "aaaaaaaa-0000-4000-8000-000000000502": {
    1: "Damaged goods may be returned within 14 days of delivery for a full refund or replacement.",
    2: "Custom-cut timber cannot be returned.",
  },
  "bbbbbbbb-0000-4000-8000-000000000501": {
    1: "All orders are paid in advance (COD).",
    2: "No credit terms are offered.",
    3: "Orders over PKR 100,000 get a 5% discount if paid in advance.",
  },
  "bbbbbbbb-0000-4000-8000-000000000502": {
    1: "Unused stationery may be returned within 7 days of delivery for a full refund.",
    2: "Opened ink cartridges cannot be returned.",
  },
};

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

describe("supplier-terms eval set (no database)", () => {
  it("has 12 questions, 6 per company, 5 answered + 1 abstain each", () => {
    expect(evalSet.threshold).toBe(SEARCH_SIMILARITY_THRESHOLD);
    expect(evalSet.questions).toHaveLength(12);
    for (const org of ["org_inventory_demo_a", "org_inventory_demo_b"]) {
      const qs = evalSet.questions.filter((q) => q.org === org);
      expect(qs).toHaveLength(6);
      expect(qs.filter((q) => q.expected !== null)).toHaveLength(5);
      expect(qs.filter((q) => q.expected === null)).toHaveLength(1);
    }
  });

  it("every expected citation names a passage that exists in the seed", () => {
    for (const q of evalSet.questions) {
      if (q.expected === null) continue;
      const lines = PASSAGES[q.expected.document_id];
      expect(
        lines,
        `question ${q.id} cites an unknown document`,
      ).toBeDefined();
      expect(
        lines[q.expected.line],
        `question ${q.id} cites a missing line`,
      ).toBeDefined();
    }
  });
});

describe.skipIf(!hasRealDb)(
  "supplier-terms questions through search_supplier_terms (needs NEON_TEST_URL + EMBEDDER=test)",
  () => {
    let discovery: Discovery;
    let aliceToken: string;
    let bobToken: string;
    let rpcId = 800;
    const rpc = () => rpcId++;

    // Demo org -> test org, and the document ids that belong to each
    // test org (the JSON's ids, seeded under the test org).
    const orgMap = new Map<string, string>();
    const docsByOrg = new Map<string, Set<string>>();

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp(
        "alice-supplier-terms@example.com",
        "Alice Supplier Terms",
      );
      const bob = await signUp(
        "bob-supplier-terms@example.com",
        "Bob Supplier Terms",
      );
      aliceToken = await mintToken(discovery, alice.id);
      bobToken = await mintToken(discovery, bob.id);

      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        for (const [userId, demoOrg] of [
          [alice.id, "org_inventory_demo_a"],
          [bob.id, "org_inventory_demo_b"],
        ] as const) {
          const org = await memberRow(userId);
          expect(org, "user must have a company (org)").not.toBeNull();
          const orgId = org!.organization_id;
          orgMap.set(demoOrg, orgId);
          const docs = (
            evalSet.documents as Record<
              string,
              { document_id: string; title: string }[]
            >
          )[demoOrg];
          docsByOrg.set(orgId, new Set(docs.map((d) => d.document_id)));
          await client.query("BEGIN");
          try {
            await client.query(
              "SELECT set_config('app.tenant_id', $1, true)",
              [orgId],
            );
            for (const doc of docs) {
              await client.query(
                "INSERT INTO supplier_documents (org_id, id, supplier_id, title, body) " +
                  "VALUES ($1, $2, NULL, $3, $4) " +
                  "ON CONFLICT (org_id, id) DO NOTHING",
                [orgId, doc.document_id, doc.title, ""],
              );
              for (const [line, text] of Object.entries(
                PASSAGES[doc.document_id],
              )) {
                await client.query(
                  "INSERT INTO supplier_document_passages (org_id, id, document_id, line, text, embedding) " +
                    "VALUES ($1, $2, $3, $4, $5, $6::vector) " +
                    "ON CONFLICT (org_id, document_id, line) DO UPDATE SET embedding = EXCLUDED.embedding",
                  [
                    orgId,
                    crypto.randomUUID(),
                    doc.document_id,
                    Number(line),
                    text,
                    vectorLiteral(testEmbed(text)),
                  ],
                );
              }
            }
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK");
            throw error;
          }
        }
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("each answered question returns its expected passage in the top 3, above the threshold", async () => {
      for (const q of evalSet.questions.filter((x) => x.expected !== null)) {
        const token =
          q.org === "org_inventory_demo_a" ? aliceToken : bobToken;
        const orgId = orgMap.get(q.org)!;
        const res = await callTool(
          "search_supplier_terms",
          { query: q.question, limit: 3 },
          rpc(),
          token,
        );
        const out = toolResult(res);
        expect(out.isError, `question ${q.id} errored`).toBeUndefined();
        const body = out.structuredContent as {
          passages: {
            documentId: string;
            line: number;
            similarity: number;
          }[];
          abstained: boolean;
        };
        expect(body.abstained, `question ${q.id} abstained`).toBe(false);
        expect(body.passages.length).toBeGreaterThan(0);
        // Every returned passage belongs to this company — a passage
        // from the other company is a failure, not a near miss.
        for (const p of body.passages) {
          expect(docsByOrg.get(orgId)!.has(p.documentId)).toBe(true);
          expect(p.similarity).toBeGreaterThanOrEqual(
            SEARCH_SIMILARITY_THRESHOLD,
          );
        }
        const found = body.passages.some(
          (p) =>
            p.documentId === q.expected!.document_id &&
            p.line === q.expected!.line,
        );
        expect(found, `question ${q.id} did not return its rule`).toBe(true);
      }
    });

    it("each abstain question comes back with no passage", async () => {
      for (const q of evalSet.questions.filter((x) => x.expected === null)) {
        const token =
          q.org === "org_inventory_demo_a" ? aliceToken : bobToken;
        const res = await callTool(
          "search_supplier_terms",
          { query: q.question, limit: 3 },
          rpc(),
          token,
        );
        const out = toolResult(res);
        expect(out.isError, `question ${q.id} errored`).toBeUndefined();
        const body = out.structuredContent as {
          passages: unknown[];
          abstained: boolean;
        };
        expect(body.abstained, `question ${q.id} did not abstain`).toBe(true);
        expect(body.passages).toEqual([]);
      }
    });
  },
);
