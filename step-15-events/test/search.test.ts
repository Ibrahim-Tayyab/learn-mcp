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
import {
  EMBEDDING_DIMENSIONS,
  cosineSimilarity,
  testEmbed,
} from "../src/embed";
import {
  MAX_DOCUMENT_CHARS,
  SEARCH_SIMILARITY_THRESHOLD,
  listSearchQueries,
  splitPolicyDocument,
  vectorLiteral,
} from "../src/search";

// Step 08 search tests.
//
// Part 1 runs without a database: the splitter, the test embedder,
// the vector literal, and the static query check (book lesson 19.12,
// extended to the search queries).
//
// Part 2 runs against a real test database (NEON_TEST_URL, same
// pattern as sales.test.ts) AND with EMBEDDER=test passed to the
// test run, so the live worker embeds with the deterministic test
// embedder in src/embed.ts. The test embedder is lexical — it matches
// shared words, not meaning — so the real-DB questions are phrased
// to share words with the rule they should find (e.g. "Discounts are
// capped at what percent of the order total?"). That proves the
// plumbing (search runs, citations return, abstention triggers, no
// cross-tenant leak); retrieval QUALITY is measured by the real-model
// eval run (npm run eval:retrieval), never by these tests.

const ORG = "org_test_company";

const POLICY_CONTENT = [
  "1. Discounts are capped at 10% of the order total, and no order may receive a larger discount.",
  "2. Returns are accepted within 30 days of delivery, with the item in its original packaging.",
  "3. Orders over 50000 are paid on 30-day credit terms, and all other orders are paid in advance.",
].join("\n");

describe("splitPolicyDocument — one passage per numbered rule", () => {
  it("splits numbered rules and numbers them 1-based", () => {
    const passages = splitPolicyDocument(POLICY_CONTENT);
    expect(passages).toHaveLength(3);
    expect(passages[0]).toEqual({
      line: 1,
      content:
        "Discounts are capped at 10% of the order total, and no order may receive a larger discount.",
    });
    expect(passages[1].line).toBe(2);
    expect(passages[2].line).toBe(3);
  });

  it("ignores headings and blank lines, and joins continuation lines", () => {
    const passages = splitPolicyDocument(
      "# Sales Policy\n\n1. Discounts are capped at 10%.\n   The cap applies to every order.\n\n2. Returns are accepted within 30 days.",
    );
    expect(passages).toHaveLength(2);
    expect(passages[0].content).toBe(
      "Discounts are capped at 10%. The cap applies to every order.",
    );
    expect(passages[1].content).toBe(
      "Returns are accepted within 30 days.",
    );
  });

  it("accepts '2)' as well as '2.' and returns no passages for a document with no rules", () => {
    expect(splitPolicyDocument("1) First rule.\n2) Second rule.")).toHaveLength(2);
    expect(splitPolicyDocument("# Just a heading\n\nSome preamble.")).toEqual([]);
  });
});

describe("testEmbed — deterministic, 1,024-dim, lexical", () => {
  it("is deterministic and exactly 1,024 numbers", () => {
    const a = testEmbed("Discounts are capped at 10%.");
    const b = testEmbed("Discounts are capped at 10%.");
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(a).toEqual(b);
    const norm = Math.sqrt(a.reduce((s, v) => s + v * v, 0));
    expect(norm).toBeCloseTo(1, 6);
  });

  it("scores texts that share words far above unrelated texts", () => {
    const same = cosineSimilarity(
      testEmbed("Discounts are capped at 10% of the order total."),
      testEmbed("Discounts are capped at what percent of the order total?"),
    );
    const different = cosineSimilarity(
      testEmbed("Discounts are capped at 10% of the order total."),
      testEmbed("What is our warranty on electronic components?"),
    );
    expect(same).toBeGreaterThan(SEARCH_SIMILARITY_THRESHOLD);
    expect(different).toBeLessThan(0.1);
    expect(same).toBeGreaterThan(different);
  });

  it("vectorLiteral rejects a wrong-dimension vector", () => {
    expect(() => vectorLiteral([0.1, 0.2])).toThrow(
      /2 dimensions, expected 1024/,
    );
    expect(vectorLiteral(new Array(1024).fill(0))).toBe(
      `[${new Array(1024).fill(0).join(",")}]`,
    );
  });
});

describe("the static query check — search queries (no database)", () => {
  it("every search query carries the org: SELECTs/DELETEs filter on org_id = $N, INSERTs carry org_id", () => {
    const queries = listSearchQueries();
    expect(queries).toHaveLength(6);
    for (const q of queries) {
      expect(q.text).not.toContain(ORG);
      if (q.kind === "select" || q.kind === "delete") {
        expect(q.text).toMatch(/org_id\s*=\s*\$\d/);
      } else {
        expect(q.text).toContain("(org_id,");
      }
    }
  });

  it("covers both search tables", () => {
    const joined = listSearchQueries()
      .map((q) => q.text)
      .join("\n");
    expect(joined).toContain("policy_documents");
    expect(joined).toContain("policy_passages");
    expect(joined).toContain("products");
  });

  it("the document size limits are sane", () => {
    expect(MAX_DOCUMENT_CHARS).toBeGreaterThan(1000);
    expect(SEARCH_SIMILARITY_THRESHOLD).toBeGreaterThan(0);
    expect(SEARCH_SIMILARITY_THRESHOLD).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// Real-database tests — run when NEON_TEST_URL is passed to the test
// worker (Step 08 builder: the step-15 Neon branch, migrations applied
// with `npm run db:migrate`, 000–008) and EMBEDDER=test is set, so the
// live worker uses the deterministic test embedder. Seeding happens
// in-test (beforeAll): the seed copy lands in Alice's and Bob's orgs,
// product descriptions are embedded in-test with the same testEmbed
// the worker uses, and Alice's admin adds a policy document through
// the tool. Expected counts after migrations 000–008: flat_sales 28 ·
// unmigrated_rows 1 · customers 5 · categories 3 · products 9 ·
// orders 27 · order_items 27 (per company, after the seed copy);
// policy_documents 1 and policy_passages 3 in Alice's org only.
// ---------------------------------------------------------------------------
const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

describe.skipIf(!hasRealDb)(
  "search tools against a real test database (needs NEON_TEST_URL + EMBEDDER=test)",
  () => {
    let discovery: Discovery;
    let aliceToken: string;
    let bobToken: string;
    let carolToken: string;
    let aliceId: string;
    let bobId: string;

    /** Test-setup D1 writes: the rows the org plugin would write. */
    async function addMembership(
      userId: string,
      orgId: string,
      role: string,
    ): Promise<void> {
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), orgId, userId, role, Date.now())
        .run();
    }

    /** A session row pinned to one company; returns its id (the `sid`). */
    async function pinSession(userId: string, orgId: string): Promise<string> {
      const id = crypto.randomUUID();
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO session (id, user_id, token, expires_at, created_at, updated_at, active_organization_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(id, userId, `test-session-${id}`, now + 3_600_000, now, now, orgId)
        .run();
      return id;
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp("alice-search@example.com", "Alice Search");
      const bob = await signUp("bob-search@example.com", "Bob Search");
      aliceId = alice.id;
      bobId = bob.id;
      aliceToken = await mintToken(discovery, alice.id);
      bobToken = await mintToken(discovery, bob.id);

      // Carol: a member (not admin) of Alice's company, for the
      // admin-guard test below.
      const carol = await signUp("carol-search@example.com", "Carol Search");
      const aliceOrg = await memberRow(aliceId);
      expect(aliceOrg, "Alice must have a company (org)").not.toBeNull();
      const aliceOrgId = aliceOrg!.organization_id;
      await addMembership(carol.id, aliceOrgId, "member");
      const carolSession = await pinSession(carol.id, aliceOrgId);
      carolToken = await mintToken(discovery, carol.id, {
        sid: carolSession,
      });

      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL!;
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        for (const userId of [aliceId, bobId]) {
          const org = await memberRow(userId);
          expect(org, "user must have a company (org)").not.toBeNull();
          const orgId = org!.organization_id;
          await client.query(
            seedSql.replaceAll(
              ":'my_org_id'",
              `'${orgId.replaceAll("'", "''")}'`,
            ),
          );
          // Embed the product descriptions in-test with the same
          // testEmbed the worker uses under EMBEDDER=test (migration
          // 008 set the descriptions; the embeddings come from
          // `npm run embed` on a real branch).
          await client.query(
            "SELECT set_config('app.tenant_id', $1, true)",
            [orgId],
          );
          const products = await client.query(
            "SELECT name, description FROM products WHERE org_id = $1 AND description IS NOT NULL",
            [orgId],
          );
          for (const row of products.rows) {
            await client.query(
              "UPDATE products SET description_embedding = $1::vector WHERE org_id = $2 AND name = $3",
              [vectorLiteral(testEmbed(row.description)), orgId, row.name],
            );
          }
        }
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("an admin adds a policy document; search cites its rule", async () => {
      const added = await callTool(
        "add_policy_document",
        {
          documentId: "sales-policy",
          title: "Sales Policy",
          content: POLICY_CONTENT,
        },
        200,
        aliceToken,
      );
      const addedOut = toolResult(added);
      expect(addedOut.isError).toBeUndefined();
      expect(addedOut.structuredContent).toMatchObject({
        documentId: "sales-policy",
        version: 1,
        passageCount: 3,
      });

      const res = await callTool(
        "search_sales_policy",
        { question: "Discounts are capped at what percent of the order total?" },
        201,
        aliceToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        abstained: boolean;
        passages: { document_id: string; line: number; content: string }[];
      };
      expect(body.abstained).toBe(false);
      expect(body.passages.length).toBeGreaterThan(0);
      expect(body.passages[0]).toMatchObject({
        document_id: "sales-policy",
        line: 1,
      });
      expect(body.passages[0].content).toContain("10%");
    });

    it("search abstains when nothing is close enough", async () => {
      const res = await callTool(
        "search_sales_policy",
        { question: "What is our warranty on electronic components?" },
        202,
        aliceToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        abstained: boolean;
        passages: unknown[];
      };
      expect(body.abstained).toBe(true);
      expect(body.passages).toEqual([]);
    });

    it("another company cannot see Alice's policy — it abstains, it does not leak", async () => {
      const res = await callTool(
        "search_sales_policy",
        { question: "Discounts are capped at what percent of the order total?" },
        203,
        bobToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        abstained: boolean;
        passages: unknown[];
      };
      // Bob has no policy document: the search must abstain, never
      // return Alice's rule. A passage here would be a leak.
      expect(body.abstained).toBe(true);
      expect(body.passages).toEqual([]);
    });

    it("find_products matches by meaning, not keyword", async () => {
      const res = await callTool(
        "find_products",
        { description: "a chair for sitting all day" },
        204,
        aliceToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        products: { name: string; similarity: number }[];
      };
      expect(body.products.length).toBeGreaterThan(0);
      expect(body.products[0].name).toBe("Ergonomic Chair");
    });

    it("a member cannot add a policy document", async () => {
      const res = await callTool(
        "add_policy_document",
        {
          documentId: "member-policy",
          title: "Member Policy",
          content: POLICY_CONTENT,
        },
        205,
        carolToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBe(true);
      expect(out.content?.[0]?.text).toContain("Forbidden");
      expect(out.content?.[0]?.text).toContain("only company admins");
    });

    it("a document with no numbered rules is refused before any write", async () => {
      const res = await callTool(
        "add_policy_document",
        {
          documentId: "empty-policy",
          title: "Empty",
          content: "# Just a heading\n\nNo rules here.",
        },
        206,
        aliceToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBe(true);
      expect(out.content?.[0]?.text).toContain("no numbered rules");
    });
  },
);
