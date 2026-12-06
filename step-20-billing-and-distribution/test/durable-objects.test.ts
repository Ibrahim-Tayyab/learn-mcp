import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  callTool,
  callToolConfirmed,
  discover,
  memberRow,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import { RATE_LIMIT_PER_MINUTE } from "../src/user-state";

// Step 11 tests: the UserState Durable Object (one per signed-in user,
// named org:<orgId>:user:<userId>), the draft order tools, the
// per-user rate limit, and the cross-company separation of objects.
// The draft flow runs against the real worker + real DO (the vitest
// plugin runs DOs locally); only the submit end-to-end needs Neon, so
// that block stays skipped until NEON_TEST_URL is passed (Step 07
// builder: the step-14 Neon branch, migrations applied).

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

let discovery: Discovery;
let token: string;
let aliceId: string;

const CUSTOMER_A = "11111111-1111-1111-8111-111111111111";
const PRODUCT_A = "22222222-2222-2222-8222-222222222222";
const PRODUCT_B = "33333333-3333-3333-8333-333333333333";

describe("draft order tools without Neon (live worker, local D1)", () => {
  it("view_draft starts empty", async () => {
    discovery = await discover();
    const alice = await signUp("alice-draft@example.com", "Alice Draft");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    const res = await callTool("view_draft", {}, 1, token);
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const draft = out.structuredContent as {
      customerId: string | null;
      items: unknown[];
      lineCount: number;
      summary: string;
    };
    expect(draft.customerId).toBeNull();
    expect(draft.items).toEqual([]);
    expect(draft.lineCount).toBe(0);
    expect(draft.summary).toBe("The draft is empty.");
  });

  it("add_to_draft builds the draft over several calls and merges a repeated product", async () => {
    const first = toolResult(
      await callTool(
        "add_to_draft",
        { customerId: CUSTOMER_A, productId: PRODUCT_A, quantity: 2 },
        2,
        token,
      ),
    );
    expect(first.isError).toBeUndefined();
    const second = toolResult(
      await callTool(
        "add_to_draft",
        { productId: PRODUCT_B, quantity: 1 },
        3,
        token,
      ),
    );
    expect(second.isError).toBeUndefined();
    // The same product again adds to its quantity (2 + 3 = 5).
    const third = toolResult(
      await callTool(
        "add_to_draft",
        { productId: PRODUCT_A, quantity: 3 },
        4,
        token,
      ),
    );
    expect(third.isError).toBeUndefined();
    const draft = toolResult(await callTool("view_draft", {}, 5, token))
      .structuredContent as {
      customerId: string;
      items: { productId: string; quantity: number }[];
      lineCount: number;
    };
    expect(draft.customerId).toBe(CUSTOMER_A);
    expect(draft.lineCount).toBe(2);
    expect(
      draft.items.find((i) => i.productId === PRODUCT_A)?.quantity,
    ).toBe(5);
    expect(
      draft.items.find((i) => i.productId === PRODUCT_B)?.quantity,
    ).toBe(1);
  });

  it("add_to_draft refuses a quantity that would push a line over 1000", async () => {
    const res = toolResult(
      await callTool(
        "add_to_draft",
        { productId: PRODUCT_A, quantity: 1000 },
        6,
        token,
      ),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("at most 1000");
    // The failed add left the draft unchanged (PRODUCT_A still 5).
    const draft = toolResult(await callTool("view_draft", {}, 7, token))
      .structuredContent as {
      items: { productId: string; quantity: number }[];
    };
    expect(
      draft.items.find((i) => i.productId === PRODUCT_A)?.quantity,
    ).toBe(5);
  });

  it("clear_draft empties the draft", async () => {
    const cleared = toolResult(
      // Step 16: clear_draft is gated — confirm through the two-call
      // fallback (the first call asks, the helper repeats with the
      // sealed confirmation token).
      await callToolConfirmed("clear_draft", {}, 8, token),
    );
    expect(cleared.isError).toBeUndefined();
    expect(
      (cleared.structuredContent as { cleared: boolean }).cleared,
    ).toBe(true);
    const draft = toolResult(await callTool("view_draft", {}, 9, token))
      .structuredContent as { items: unknown[]; lineCount: number };
    expect(draft.items).toEqual([]);
    expect(draft.lineCount).toBe(0);
  });

  // Premise test: only holds when Neon is NOT configured — in the full
  // run Neon is configured, so the tool proceeds to the real database
  // instead (step-10/11 precedent: skipIf(hasRealDb)).
  it.skipIf(hasRealDb)("submit_draft without Neon fails cleanly and keeps the draft", async () => {
    await callTool(
      "add_to_draft",
      { customerId: CUSTOMER_A, productId: PRODUCT_A, quantity: 2 },
      10,
      token,
    );
    await callTool(
      "add_to_draft",
      { productId: PRODUCT_B, quantity: 1 },
      11,
      token,
    );
    const submitted = toolResult(
      // Step 16: submit_draft is gated — confirm first, then the tool
      // runs and reports the missing Neon connection.
      await callToolConfirmed("submit_draft", {}, 12, token),
    );
    expect(submitted.isError).toBe(true);
    expect(submitted.content?.[0]?.text).toContain("Neon is not configured");
    // The failed submit left the draft untouched, so the user can fix
    // it — the order was never saved.
    const draft = toolResult(await callTool("view_draft", {}, 13, token))
      .structuredContent as { lineCount: number };
    expect(draft.lineCount).toBe(2);
    await callToolConfirmed("clear_draft", {}, 14, token);
  });
});

describe("per-user rate limit", () => {
  it(`allows ${RATE_LIMIT_PER_MINUTE} write calls, then refuses the next with retry-after`, async () => {
    // A fresh user, so the counter starts at 0. Twenty-one truly
    // simultaneous add_to_draft calls: the UserState object serializes
    // them, so exactly 20 succeed and 1 is denied. (If the test
    // runtime runs the calls sequentially instead, the count is the
    // same — the atomicity proof is the DO's single-call
    // check-and-increment, which the platform serializes.)
    const bob = await signUp("bob-ratelimit@example.com", "Bob Ratelimit");
    const bobToken = await mintToken(discovery, bob.id);
    const results = await Promise.all(
      Array.from({ length: RATE_LIMIT_PER_MINUTE + 1 }, (_, i) =>
        callTool(
          "add_to_draft",
          {
            customerId: CUSTOMER_A,
            // A distinct valid UUID per call (last group is 10 fixed
            // digits + the 2-digit index).
            productId: `44444444-4444-4444-8444-4444444444${String(i).padStart(2, "0")}`,
            quantity: 1,
          },
          100 + i,
          bobToken,
        ).then(toolResult),
      ),
    );
    const ok = results.filter((r) => r.isError === undefined);
    const denied = results.filter((r) => r.isError === true);
    expect(ok).toHaveLength(RATE_LIMIT_PER_MINUTE);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.content?.[0]?.text).toContain("Rate limit exceeded");
    expect(denied[0]?.content?.[0]?.text).toContain("Try again in");
    // A different user still has their full budget.
    const carol = await signUp("carol-ratelimit@example.com", "Carol Ratelimit");
    const carolToken = await mintToken(discovery, carol.id);
    const carolAdd = toolResult(
      await callTool(
        "add_to_draft",
        { customerId: CUSTOMER_A, productId: PRODUCT_A, quantity: 1 },
        200,
        carolToken,
      ),
    );
    expect(carolAdd.isError).toBeUndefined();
  });
});

describe("object naming: same userId, different companies", () => {
  it("names differ, so two companies never share an object", () => {
    const ctxA: TenantContext = {
      orgId: "org-company-a",
      userId: "user-shared-id",
      role: "admin",
      tier: "shared",
    };
    const ctxB: TenantContext = { ...ctxA, orgId: "org-company-b" };
    expect(tenantObjectName(ctxA)).toBe("org:org-company-a:user:user-shared-id");
    expect(tenantObjectName(ctxB)).toBe("org:org-company-b:user:user-shared-id");
    expect(tenantObjectName(ctxA)).not.toBe(tenantObjectName(ctxB));
  });

  it("a draft stored under one company's object is invisible from the other", async () => {
    // Directly through the DO binding: put a draft in org A's object,
    // then read org B's object for the same userId — it must be empty.
    const testEnv = env as unknown as {
      USER_STATE?: {
        idFromName: (name: string) => unknown;
        get: (id: unknown) => {
          fetch: (url: string, init?: RequestInit) => Promise<Response>;
        };
      };
    };
    const ns = testEnv.USER_STATE;
    expect(ns, "USER_STATE binding must exist in the test worker").toBeDefined();
    const ctxA: TenantContext = {
      orgId: "org-company-a",
      userId: "user-shared-id",
      role: "admin",
      tier: "shared",
    };
    const ctxB: TenantContext = { ...ctxA, orgId: "org-company-b" };
    const stubA = ns!.get(ns!.idFromName(tenantObjectName(ctxA)));
    const stubB = ns!.get(ns!.idFromName(tenantObjectName(ctxB)));
    const put = await stubA.fetch("https://user-state/draft/put", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: CUSTOMER_A,
        items: [{ productId: PRODUCT_A, quantity: 2 }],
        updatedAt: Date.now(),
      }),
    });
    expect(put.status).toBe(200);
    const readB = await stubB.fetch("https://user-state/draft/get", {
      method: "POST",
    });
    expect(readB.status).toBe(200);
    const bodyB = (await readB.json()) as { draft: unknown };
    expect(bodyB.draft).toBeNull();
    const readA = await stubA.fetch("https://user-state/draft/get", {
      method: "POST",
    });
    const bodyA = (await readA.json()) as {
      draft: { items: { quantity: number }[] } | null;
    };
    expect(bodyA.draft?.items[0]?.quantity).toBe(2);
  });
});

describe.skipIf(!hasRealDb)(
  "submit_draft against a real test database (needs NEON_TEST_URL)",
  () => {
    it("submit_draft saves the order and clears the draft", async () => {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const aliceOrg = await memberRow(aliceId);
      expect(aliceOrg, "Alice must have a company (org) by now").not.toBeNull();
      const orgId = aliceOrg!.organization_id;
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${orgId.replaceAll("'", "''")}'`),
        );
        const customers = await client.query<{ id: string }>(
          "SELECT customer_id AS id FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
          [orgId],
        );
        const products = await client.query<{ id: string; current_price: string }>(
          "SELECT product_id AS id, current_price FROM products WHERE org_id = $1 ORDER BY name LIMIT 2",
          [orgId],
        );
        expect(customers.rows.length).toBe(1);
        expect(products.rows.length).toBe(2);
        const customerId = customers.rows[0].id;
        const [prod1, prod2] = products.rows;
        await callTool(
          "add_to_draft",
          { customerId, productId: prod1.id, quantity: 2 },
          300,
          token,
        );
        await callTool(
          "add_to_draft",
          { productId: prod2.id, quantity: 1 },
          301,
          token,
        );
        const submitted = toolResult(
          // Step 16: submit_draft is gated — confirm through the
          // two-call fallback.
          await callToolConfirmed("submit_draft", {}, 302, token),
        );
        expect(submitted.isError).toBeUndefined();
        const order = submitted.structuredContent as {
          orderId: string;
          customerId: string;
          lineCount: number;
          total: string;
        };
        expect(order.customerId).toBe(customerId);
        expect(order.lineCount).toBe(2);
        const expectedTotal =
          Number(prod1.current_price) * 2 + Number(prod2.current_price);
        expect(Number(order.total)).toBeCloseTo(expectedTotal, 2);
        // The draft is cleared only after the order was saved.
        const draft = toolResult(await callTool("view_draft", {}, 303, token))
          .structuredContent as { items: unknown[]; lineCount: number };
        expect(draft.items).toEqual([]);
        expect(draft.lineCount).toBe(0);
        // The order is visible through list_orders.
        const listed = toolResult(
          await callTool("list_orders", { limit: 50 }, 304, token),
        );
        const orders = (
          listed.structuredContent as { orders: { order_id: string }[] }
        ).orders;
        expect(orders.map((o) => o.order_id)).toContain(order.orderId);
      } finally {
        await client.end().catch(() => {});
      }
    });
  },
);
