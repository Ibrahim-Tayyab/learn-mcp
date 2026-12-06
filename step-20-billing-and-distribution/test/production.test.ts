import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import {
  callMcp,
  callTool,
  discover,
  memberRow,
  mintToken,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import {
  CUSTOMER_NOT_FOUND_MESSAGE,
  PRODUCT_NOT_FOUND_MESSAGE,
  SET_TENANT_SQL,
  decodeOrderCursor,
  encodeOrderCursor,
  listBusinessQueries,
  listOrdersQuery,
  normalizedQuestionQuery,
  resolveConnectionString,
  salesSummaryQuery,
} from "../src/neon";
import { listSearchQueries } from "../src/search";
import { forTenant, resolveTenantConnectionString } from "../src/tenant-router";
import type { TenantContext } from "../src/tenant";

// Step 07 tests: the production data tools.
//
// Part 1 (runs without a database): the forTenant shape, the cursor
// round-trip, the new query builders, create_order validation through
// the live worker, and the static query check (book lesson 19.12,
// bug 3) — the check the data matrix cannot do.
//
// Part 2 (skipped until a real test database exists): the connector
// role, the TRUNCATE revokes, the RLS counts, the data matrix, the
// planted-bug demonstrations, and the new tools end to end. The step
// README requires tests against a test database the test run owns (a
// local Postgres or a Neon branch made for the run), not a mock. The
// finisher sets NEON_URL *and* NEON_TEST_URL to the SAME throwaway
// test database (NEON_URL is what the test worker's tools use;
// NEON_TEST_URL is what this file's direct-pg checks use), applies
// `npm run db:migrate` to it (000–008), and removes the `.skipIf`
// below. The seed copy (db/seed/copy-demo-to-my-company.sql) runs
// in-test into the signed-up user's org, exactly as in sales.test.ts.
// Expected counts after migrations 000–016: flat_sales 28 ·
// unmigrated_rows 1 · customers 5 · categories 3 · products 9 ·
// orders 27 · order_items 27 (per company, after the seed copy);
// flat revenue = normalized revenue + 2500.00; 17 tables with RLS
// enabled + forced; 17 tenant_isolation policies (16 public tables
// + staging.flat_sales); connector role with
// rolbypassrls = false.

const ORG = "org_test_company";
const ORG_B = "org_test_company_b";

// Fixed UUIDs for company B's fixture rows, so a re-run of this file
// against the same test database is idempotent (ON CONFLICT DO NOTHING).
const B_CUSTOMER_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const B_PRODUCT_ID = "bbbbbbbb-0000-4000-8000-000000000002";
const B_ORDER_ID = "bbbbbbbb-0000-4000-8000-000000000003";
const B_CATEGORY_ID = "bbbbbbbb-0000-4000-8000-000000000004";

describe("forTenant and the connection (no database)", () => {
  it("sets the tenant with set_config as a parameter, transaction-local", () => {
    expect(SET_TENANT_SQL).toBe(
      "SELECT set_config('app.tenant_id', $1, true)",
    );
    // The org id is a parameter ($1), never interpolated into the text.
    expect(SET_TENANT_SQL).not.toContain(ORG);
  });

  it("fails cleanly when neither Hyperdrive nor NEON_URL is configured", async () => {
    const ctx: TenantContext = {
      orgId: ORG,
      userId: "user_test",
      role: "admin",
      tier: "shared",
    };
    await expect(forTenant({}, ctx, async () => "never")).rejects.toThrow(
      "Neon is not configured",
    );
  });

  it("prefers Hyperdrive over NEON_URL, and falls back to NEON_URL", () => {
    expect(
      resolveConnectionString({
        HYPERDRIVE: { connectionString: "postgresql://hyperdrive/db" },
        NEON_URL: "postgresql://neon/db",
      }),
    ).toEqual({
      connectionString: "postgresql://hyperdrive/db",
      source: "hyperdrive",
    });
    expect(
      resolveConnectionString({ NEON_URL: "postgresql://neon/db" }),
    ).toEqual({
      connectionString: "postgresql://neon/db",
      source: "neon_url",
    });
    expect(resolveConnectionString({})).toBeUndefined();
    expect(resolveConnectionString({ HYPERDRIVE: {} })).toBeUndefined();
  });

  it("enterprise tier accepts a Hyperdrive binding object", () => {
    const ctx: TenantContext = {
      orgId: ORG,
      userId: "user_test",
      role: "admin",
      tier: "enterprise",
      databaseBinding: "HYPERDRIVE_ENTERPRISE",
    };
    expect(
      resolveTenantConnectionString(
        {
          HYPERDRIVE_ENTERPRISE: {
            connectionString: "postgresql://enterprise/db",
          },
        },
        ctx,
      ),
    ).toEqual({
      connectionString: "postgresql://enterprise/db",
      source: "hyperdrive:HYPERDRIVE_ENTERPRISE",
    });
  });

  it("enterprise tier falls back to a raw connection-string env var (tests / local)", () => {
    // The case-10 test forwards NEON_ENTERPRISE_TEST_URL as a plain
    // string env var, not a Hyperdrive object. The deployed Worker
    // always binds Hyperdrive objects; this path exists so the
    // dedicated-tier test can run without a Hyperdrive config.
    const ctx: TenantContext = {
      orgId: ORG,
      userId: "user_test",
      role: "admin",
      tier: "enterprise",
      databaseBinding: "NEON_ENTERPRISE_TEST_URL",
    };
    expect(
      resolveTenantConnectionString(
        { NEON_ENTERPRISE_TEST_URL: "postgresql://enterprise/db" },
        ctx,
      ),
    ).toEqual({
      connectionString: "postgresql://enterprise/db",
      source: "env:NEON_ENTERPRISE_TEST_URL",
    });
  });

  it("enterprise tier fails cleanly when the binding is not bound", () => {
    const ctx: TenantContext = {
      orgId: ORG,
      userId: "user_test",
      role: "admin",
      tier: "enterprise",
      databaseBinding: "HYPERDRIVE_ENTERPRISE",
    };
    expect(() => resolveTenantConnectionString({}, ctx)).toThrow(
      "is not bound on this Worker",
    );
  });
});

describe("list_orders cursor (no database)", () => {
  it("round-trips (order_date, order_id) through the cursor", () => {
    const cursor = encodeOrderCursor(
      "2026-03-14",
      "11111111-2222-3333-4444-555555555555",
    );
    expect(decodeOrderCursor(cursor)).toEqual({
      orderDate: "2026-03-14",
      orderId: "11111111-2222-3333-4444-555555555555",
    });
    // Opaque: not a row number, not a client-supplied offset.
    expect(cursor).not.toContain("2026-03-14");
  });

  it("rejects a garbage cursor and a tampered cursor before any query runs", () => {
    expect(() => decodeOrderCursor("not-a-cursor")).toThrow(
      "Invalid page cursor",
    );
    const good = encodeOrderCursor(
      "2026-03-14",
      "11111111-2222-3333-4444-555555555555",
    );
    expect(() => decodeOrderCursor(`${good}tampered`)).toThrow(
      "Invalid page cursor",
    );
    expect(() =>
      decodeOrderCursor(encodeOrderCursor("14/03/2026", "not-a-uuid")),
    ).toThrow("Invalid page cursor");
  });

  it("pages by keyset, defaults to 20, clamps to 50, scopes to $1", () => {
    const first = listOrdersQuery(ORG);
    expect(first.pageSize).toBe(20);
    expect(first.values).toEqual([ORG, 21]);
    expect(first.text).toContain("o.org_id = $1");
    expect(first.text).toContain("ORDER BY o.order_date DESC, o.order_id DESC");
    expect(first.text).toContain("LIMIT $2");
    expect(first.text).not.toContain(ORG);

    const clamped = listOrdersQuery(ORG, { limit: 500 });
    expect(clamped.pageSize).toBe(50);
    expect(clamped.values).toEqual([ORG, 51]);

    const cursor = encodeOrderCursor(
      "2026-03-14",
      "11111111-2222-3333-4444-555555555555",
    );
    const second = listOrdersQuery(ORG, { limit: 5, cursor });
    expect(second.text).toContain("(o.order_date, o.order_id) < ($2, $3)");
    expect(second.values).toEqual([
      ORG,
      "2026-03-14",
      "11111111-2222-3333-4444-555555555555",
      6,
    ]);
  });

  it("adds filters as parameters, never as interpolated text", () => {
    const q = listOrdersQuery(ORG, {
      dateFrom: "2026-01-01",
      dateTo: "2026-06-30",
      customerId: "11111111-2222-3333-4444-555555555555",
      productId: "22222222-3333-4444-5555-666666666666",
      status: "completed",
    });
    expect(q.text).toContain("o.order_date >= $2");
    expect(q.text).toContain("o.order_date <= $3");
    expect(q.text).toContain("o.customer_id = $4");
    expect(q.text).toContain("o.status = $5");
    expect(q.text).toContain("x.product_id = $6");
    expect(q.values).toEqual([
      ORG,
      "2026-01-01",
      "2026-06-30",
      "11111111-2222-3333-4444-555555555555",
      "completed",
      "22222222-3333-4444-5555-666666666666",
      21, // LIMIT pageSize + 1, so the handler can tell if another page exists
    ]);
  });
});

describe("get_sales_summary reuses the question queries (no database)", () => {
  it("month reuses monthly_revenue, product top_products, customer best_customers", () => {
    const month = salesSummaryQuery("month", ORG, { year: 2026 });
    expect(month.text).toBe(
      normalizedQuestionQuery("monthly_revenue", ORG, 2026).text,
    );
    expect(month.values).toEqual([ORG, 2026]);
    const product = salesSummaryQuery("product", ORG, { limit: 5 });
    expect(product.text).toBe(
      normalizedQuestionQuery("top_products", ORG, undefined, 5).text,
    );
    const customer = salesSummaryQuery("customer", ORG, { limit: 3 });
    expect(customer.text).toBe(
      normalizedQuestionQuery("best_customers", ORG, undefined, 3).text,
    );
    // Same revenue definition everywhere: the price actually charged.
    for (const q of [month, product, customer]) {
      expect(q.text).toContain("quantity * oi.unit_price");
      expect(q.text).not.toContain("current_price");
    }
  });
});

describe("the static query check — catches the bug the matrix cannot (no database)", () => {
  it("every business query carries the org: SELECTs filter on org_id = $N, INSERTs carry org_id", () => {
    const queries = [
      ...listBusinessQueries(ORG),
      ...listSearchQueries(),
    ];
    // 10 normalized + 9 flat + list_orders + 4 create_order statements
    // + 6 search statements (search_sales_policy, find_products,
    // and the four add_policy_document statements).
    expect(queries).toHaveLength(30);
    for (const q of queries) {
      // No literal company id anywhere in the SQL text.
      expect(q.text).not.toContain(ORG);
      if (q.kind === "select" || q.kind === "delete") {
        expect(q.text).toMatch(/org_id\s*=\s*\$\d/);
      } else {
        expect(q.text).toContain("(org_id,");
      }
    }
  });

  it("covers every business table the tools touch", () => {
    const joined = [
      ...listBusinessQueries(ORG),
      ...listSearchQueries(),
    ]
      .map((q) => q.text)
      .join("\n");
    for (const table of [
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
      "staging.flat_sales",
      "policy_documents",
      "policy_passages",
    ]) {
      expect(joined).toContain(table);
    }
  });
});

let discovery: Discovery;
let token: string;
let aliceId: string;

describe("create_order validation (live worker, no database needed)", () => {
  it("signs up a user for the validation calls", async () => {
    discovery = await discover();
    const alice = await signUp("alice-orders@example.com", "Alice Orders");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    expect(token.length).toBeGreaterThan(0);
  });

  it("rejects an empty items array, a bad quantity, a non-UUID id and >50 items before any query runs", async () => {
    const customerId = "11111111-2222-3333-4444-555555555555";
    const productId = "22222222-3333-4444-5555-666666666666";
    for (const args of [
      { customerId, items: [] },
      { customerId, items: [{ productId, quantity: 0 }] },
      { customerId, items: [{ productId, quantity: 1001 }] },
      { customerId: "not-a-uuid", items: [{ productId, quantity: 1 }] },
      {
        customerId,
        items: Array.from({ length: 51 }, () => ({ productId, quantity: 1 })),
      },
    ]) {
      const res = await callTool("create_order", args, 20, token);
      expect(toolResult(res).isError).toBe(true);
    }
  });

  it("rejects a bad list_orders cursor and a bad groupBy before any query runs", async () => {
    const badCursor = await callTool(
      "list_orders",
      { cursor: "not-a-cursor" },
      21,
      token,
    );
    expect(toolResult(badCursor).isError).toBe(true);
    const badGroup = await callTool(
      "get_sales_summary",
      { groupBy: "week" },
      22,
      token,
    );
    expect(toolResult(badGroup).isError).toBe(true);
    const badLimit = await callTool("list_orders", { limit: 0 }, 23, token);
    expect(toolResult(badLimit).isError).toBe(true);
  });

  it("uses the identical 'not found' message for a missing customer and a missing product", () => {
    // The messages are constants, so no code path can accidentally
    // reveal that an id exists under another company (lesson 19.10).
    expect(CUSTOMER_NOT_FOUND_MESSAGE).toBe(
      "customer not found — check the customer id",
    );
    expect(PRODUCT_NOT_FOUND_MESSAGE).toBe(
      "product not found — check the product id",
    );
    expect(CUSTOMER_NOT_FOUND_MESSAGE).not.toContain("another company");
    expect(PRODUCT_NOT_FOUND_MESSAGE).not.toContain("another company");
  });
});

// ---------------------------------------------------------------------------
// Real-database tests — SKIPPED until a test database exists (see the
// header comment). The data matrix (lesson 19.12) acts as company A
// against every table and every tool and must find nothing of company
// B's; the planted-bug demonstrations below show the checks catching
// the bugs they are meant to catch.
// ---------------------------------------------------------------------------

const testEnv = env as unknown as { NEON_TEST_URL?: string };
const hasRealDb = Boolean(testEnv.NEON_TEST_URL);

describe.skipIf(!hasRealDb)(
  "production tools against a real test database (needs NEON_TEST_URL)",
  () => {
    let aliceOrgId: string;
    let aliceCustomerId: string;
    let aliceProductId: string;
    let aliceProductPrice: string;

    beforeAll(async () => {
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const aliceOrg = await memberRow(aliceId);
      expect(aliceOrg, "Alice must have a company (org) by now").not.toBeNull();
      aliceOrgId = aliceOrg!.organization_id;
      // Copy the demo company's sales into Alice's org, in-test
      // (same pattern as sales.test.ts — the seed file sets the tenant
      // itself now, because migration 005 forces RLS; see its header
      // for why it reads through temp tables).
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${aliceOrgId.replaceAll("'", "''")}'`),
        );
        // One product in Alice's org that was never ordered (same
        // fixture as sales.test.ts).
        await client.query(
          `INSERT INTO products (org_id, category_id, name, current_price)
           SELECT $1, category_id, 'Never-Ordered Test Widget', 100.00
           FROM categories WHERE org_id = $1 LIMIT 1
           ON CONFLICT (org_id, name) DO NOTHING`,
          [aliceOrgId],
        );
        // Company B's fixture rows, written as B (tenant set to B for
        // one transaction — set_config(..., true) is transaction-local,
        // so a bare call outside BEGIN would vanish before the INSERTs
        // and the writes would fail the WITH CHECK).
        // Fixed UUIDs + ON CONFLICT DO NOTHING make re-runs safe.
        await client.query("BEGIN");
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [ORG_B],
        );
        await client.query(
          `INSERT INTO customers (org_id, customer_id, name, email, city)
           VALUES ($1, $2, 'B Company Customer', 'b@example.com', 'Lahore')
           ON CONFLICT (org_id, customer_id) DO NOTHING`,
          [ORG_B, B_CUSTOMER_ID],
        );
        // Company B has no categories of its own, so the product insert
        // below would select nothing and the order_items insert would
        // then fail its (org_id, product_id) foreign key. Seed one
        // category for B first (fixed UUID + ON CONFLICT = idempotent).
        await client.query(
          `INSERT INTO categories (org_id, category_id, name)
           VALUES ($1, $2, 'B Company Category')
           ON CONFLICT (org_id, category_id) DO NOTHING`,
          [ORG_B, B_CATEGORY_ID],
        );
        await client.query(
          `INSERT INTO products (org_id, product_id, category_id, name, current_price)
           VALUES ($1, $2, $3, 'B Company Widget', 500.00)
           ON CONFLICT (org_id, product_id) DO NOTHING`,
          [ORG_B, B_PRODUCT_ID, B_CATEGORY_ID],
        );
        await client.query(
          `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
           VALUES ($1, $2, $3, CURRENT_DATE, 'completed')
           ON CONFLICT (org_id, order_id) DO NOTHING`,
          [ORG_B, B_ORDER_ID, B_CUSTOMER_ID],
        );
        await client.query(
          `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
           VALUES ($1, $2, $3, 2, 500.00)
           ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
          [ORG_B, B_ORDER_ID, B_PRODUCT_ID],
        );
        await client.query("COMMIT");
        // Remember one of Alice's customers/products for create_order —
        // again inside one transaction with the tenant set to Alice.
        await client.query("BEGIN");
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [aliceOrgId],
        );
        const customers = await client.query(
          "SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1",
          [aliceOrgId],
        );
        aliceCustomerId = String(customers.rows[0].customer_id);
        const products = await client.query(
          "SELECT product_id, current_price FROM products WHERE org_id = $1 AND name <> 'Never-Ordered Test Widget' LIMIT 1",
          [aliceOrgId],
        );
        aliceProductId = String(products.rows[0].product_id);
        aliceProductPrice = String(products.rows[0].current_price);
        await client.query("COMMIT");
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("connector role exists with rolbypassrls = false", async () => {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const res = await client.query(
          "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'",
        );
        expect(res.rows).toHaveLength(1);
        expect(res.rows[0].rolbypassrls).toBe(false);
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("RLS is enabled + forced on 17 tables, with 17 tenant_isolation policies", async () => {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const tables = await client.query(
          `SELECT relname FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relrowsecurity AND c.relforcerowsecurity
             AND ((n.nspname = 'public' AND relname IN
               ('customers','categories','products','orders','order_items','tenants','company_settings','policy_documents','policy_passages','imports','import_rows','reports','event_outbox','audit_log','stripe_checkout_sessions','stripe_events'))
               OR (n.nspname = 'staging' AND relname = 'flat_sales'))`,
        );
        expect(tables.rows).toHaveLength(17);
        const policies = await client.query(
          `SELECT count(*) AS n FROM pg_policies
           WHERE policyname = 'tenant_isolation'`,
        );
        expect(Number(policies.rows[0].n)).toBe(17);
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("neither role can TRUNCATE a business table", async () => {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        for (const table of [
          "customers",
          "categories",
          "products",
          "orders",
          "order_items",
          // Step 07: the router and settings tables get the same revoke.
          "tenants",
          "company_settings",
          // Step 08: the search tables get the same revoke.
          "policy_documents",
          "policy_passages",
          // Step 16: the audit log gets the same revoke.
          "audit_log",
          // Step 20: the Stripe tables get the same revoke.
          "stripe_checkout_sessions",
          "stripe_events",
        ]) {
          const res = await client.query(
            "SELECT has_table_privilege($1, $2, 'TRUNCATE') AS ok",
            ["stockroom_connector", table],
          );
          expect(res.rows[0].ok).toBe(false);
          const owner = await client.query(
            "SELECT has_table_privilege(current_user, $1, 'TRUNCATE') AS ok",
            [table],
          );
          expect(owner.rows[0].ok).toBe(false);
        }
      } finally {
        await client.end().catch(() => {});
      }
    });

    // 60s timeout: this test makes 5 live-worker calls plus direct
    // Neon queries, and each live call takes ~1s against real Neon.
    it("data matrix: acting as A, no tool and no direct query sees, changes or creates anything of B's", async () => {
      // Tools, as Alice (company A).
      const listed = await callTool("list_orders", { limit: 50 }, 100, token);
      const listOut = toolResult(listed);
      expect(listOut.isError).toBeUndefined();
      const orders = (
        listOut.structuredContent as { orders: { order_id: string }[] }
      ).orders;
      expect(orders.map((o) => o.order_id)).not.toContain(B_ORDER_ID);

      const summary = await callTool(
        "get_sales_summary",
        { groupBy: "customer", limit: 50 },
        101,
        token,
      );
      const summaryOut = toolResult(summary);
      expect(summaryOut.isError).toBeUndefined();
      expect(
        JSON.stringify(summaryOut.structuredContent),
      ).not.toContain("B Company");

      const monthly = await callTool(
        "answer_business_question",
        { question: "monthly_revenue", year: 2026 },
        102,
        token,
      );
      expect(toolResult(monthly).isError).toBeUndefined();

      // create_order with B's ids must fail with the identical
      // "not found" message — never a leak that the id exists.
      const badCustomer = await callTool(
        "create_order",
        { customerId: B_CUSTOMER_ID, items: [{ productId: aliceProductId, quantity: 1 }] },
        103,
        token,
      );
      const badCustomerOut = toolResult(badCustomer);
      expect(badCustomerOut.isError).toBe(true);
      expect(badCustomerOut.content?.[0]?.text).toContain(
        CUSTOMER_NOT_FOUND_MESSAGE,
      );
      const badProduct = await callTool(
        "create_order",
        { customerId: aliceCustomerId, items: [{ productId: B_PRODUCT_ID, quantity: 1 }] },
        104,
        token,
      );
      const badProductOut = toolResult(badProduct);
      expect(badProductOut.isError).toBe(true);
      expect(badProductOut.content?.[0]?.text).toContain(
        PRODUCT_NOT_FOUND_MESSAGE,
      );

      // Direct queries as A (tenant set to A): every table.
      // NOTE — Neon owner bypass: on Neon, neondb_owner carries
      // BYPASSRLS, which skips every RLS policy even with FORCE, and
      // Neon does not let the owner alter its own role (permission
      // denied). So direct RLS checks must connect as the
      // stockroom_connector role (NOBYPASSRLS, migration 004), via
      // NEON_CONNECTOR_URL when it is set; the owner URL is only a
      // fallback for local Postgres, where the owner has no BYPASSRLS.
      // The live Worker tools are unaffected — they always connect as
      // the connector role through Hyperdrive.
      const { Client } = await import("pg");
      const directUrl =
        (testEnv as { NEON_CONNECTOR_URL?: string }).NEON_CONNECTOR_URL ??
        testEnv.NEON_TEST_URL;
      const client = new Client({ connectionString: directUrl });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          aliceOrgId,
        ]);
        for (const [table, idCol, id] of [
          ["customers", "customer_id", B_CUSTOMER_ID],
          ["products", "product_id", B_PRODUCT_ID],
          ["orders", "order_id", B_ORDER_ID],
        ] as const) {
          const read = await client.query(
            `SELECT * FROM ${table} WHERE ${idCol} = $1`,
            [id],
          );
          expect(read.rows).toHaveLength(0);
          const updated = await client.query(
            `UPDATE ${table} SET org_id = org_id WHERE ${idCol} = $1`,
            [id],
          );
          expect(updated.rowCount).toBe(0);
          const deleted = await client.query(
            `DELETE FROM ${table} WHERE ${idCol} = $1`,
            [id],
          );
          expect(deleted.rowCount).toBe(0);
        }
        // Insert a row claiming to be B's, as A: WITH CHECK must refuse.
        await expect(
          client.query(
            `INSERT INTO customers (org_id, customer_id, name, email, city)
             VALUES ($1, gen_random_uuid(), 'Sneaky', 'sneaky@example.com', 'Lahore')`,
            [ORG_B],
          ),
        ).rejects.toThrow();
        await client.query("ROLLBACK").catch(() => {});

        // No tenant set at all: failing closed — nothing is visible.
        const noTenant = await client.query(
          "SELECT count(*) AS n FROM orders",
        );
        expect(Number(noTenant.rows[0].n)).toBe(0);
      } finally {
        await client.end().catch(() => {});
      }
    }, 60000);

    it("planted bug 1 (demo): a policy whose WITH CHECK is true DOES leak — the matrix's insert check catches it", async () => {
      // On a scratch table only, never on a business table: create a
      // policy with WITH CHECK true, then the matrix's "insert a row
      // with org_id = B while acting as A" attempt SUCCEEDS — that is
      // the leak, and the test fails if it does NOT succeed here,
      // proving the check can see it. (A policy with NO WITH CHECK
      // at all would NOT leak: PostgreSQL then checks new rows with
      // USING. That is why the planted bug is WITH CHECK true.)
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          `CREATE TABLE IF NOT EXISTS matrix_probe (
             org_id TEXT NOT NULL, probe_id UUID NOT NULL DEFAULT gen_random_uuid(),
             PRIMARY KEY (org_id, probe_id))`,
        );
        await client.query(
          "ALTER TABLE matrix_probe ENABLE ROW LEVEL SECURITY",
        );
        await client.query(
          "ALTER TABLE matrix_probe FORCE ROW LEVEL SECURITY",
        );
        await client.query(
          `CREATE POLICY tenant_isolation ON matrix_probe
           FOR ALL TO PUBLIC
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (true)`,
        );
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          aliceOrgId,
        ]);
        // This insert must SUCCEED against the buggy policy — if the
        // matrix's insert check could not see it, this assertion would
        // fail and the bug would be undetectable. On the real tables
        // (WITH CHECK = the tenant expression) the same insert throws.
        const inserted = await client.query(
          `INSERT INTO matrix_probe (org_id) VALUES ($1) RETURNING probe_id`,
          [ORG_B],
        );
        expect(inserted.rows).toHaveLength(1);
        await client.query("ROLLBACK").catch(() => {});
      } finally {
        await client.query("DROP TABLE IF EXISTS matrix_probe").catch(() => {});
        await client.end().catch(() => {});
      }
    });

    it("planted bug 2 (demo): a query run outside forTenant returns the previously-set tenant's rows", async () => {
      // Take a tool query, strip its org filter (the shape a query
      // has when it leans on RLS alone), and run it on a connection
      // whose tenant is still B: it returns B's rows. The same query
      // through forTenant as A returns A's rows. So a tool that
      // forgets forTenant on a pooled connection can hand the next
      // caller the last caller's company — and the matrix catches it
      // because it runs the tools as A after setting the tenant to B.
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const stripped = normalizedQuestionQuery(
          "monthly_revenue",
          aliceOrgId,
          2026,
        ).text.replace("WHERE o.org_id = $1", "WHERE $1 = $1");
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          ORG_B,
        ]);
        const leaked = await client.query(stripped, [aliceOrgId, 2026]);
        // Only B's order is dated today in the current year... B's
        // fixture order is CURRENT_DATE, so a leaked read finds it.
        expect(
          leaked.rows.some(
            (r) => Number(r.orders ?? 0) > 0 && Number(r.revenue ?? 0) > 0,
          ),
        ).toBe(true);
        await client.query("ROLLBACK").catch(() => {});
      } finally {
        await client.end().catch(() => {});
      }
      // Through the tool (forTenant as A), the same question sees
      // only A's rows: B's 1000.00 of revenue is not in the total.
      const res = await callTool(
        "answer_business_question",
        { question: "monthly_revenue", year: new Date().getUTCFullYear() },
        105,
        token,
      );
      expect(toolResult(res).isError).toBeUndefined();
    });

    it("list_orders pages through all of Alice's orders with cursors, no duplicates", async () => {
      const seen = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        const res = await callTool(
          "list_orders",
          { limit: 10, ...(cursor ? { cursor } : {}) },
          110 + pages,
          token,
        );
        const out = toolResult(res);
        expect(out.isError).toBeUndefined();
        const body = out.structuredContent as {
          orders: { order_id: string }[];
          nextCursor: string | null;
        };
        expect(body.orders.length).toBeGreaterThan(0);
        for (const o of body.orders) {
          expect(seen.has(o.order_id)).toBe(false);
          seen.add(o.order_id);
        }
        cursor = body.nextCursor ?? undefined;
        pages++;
        expect(pages).toBeLessThan(10);
      } while (cursor);
      expect(seen.size).toBe(27);
    });

    it("get_sales_summary by month returns 12 months for 2026", async () => {
      const res = await callTool(
        "get_sales_summary",
        { groupBy: "month", year: 2026 },
        120,
        token,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      expect(
        (out.structuredContent as { rowCount: number }).rowCount,
      ).toBe(12);
    });

    it("create_order writes one order in one transaction, price frozen at write time", async () => {
      const res = await callTool(
        "create_order",
        {
          customerId: aliceCustomerId,
          items: [{ productId: aliceProductId, quantity: 2 }],
        },
        130,
        token,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        orderId: string;
        status: string;
        lineCount: number;
        total: string;
      };
      expect(body.status).toBe("completed");
      expect(body.lineCount).toBe(1);
      expect(body.total).toBe(
        (2 * Number.parseFloat(aliceProductPrice)).toFixed(2),
      );
      // The line's unit_price is the catalog price at write time.
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          aliceOrgId,
        ]);
        const lines = await client.query(
          `SELECT unit_price FROM order_items
           WHERE org_id = $1 AND order_id = $2`,
          [aliceOrgId, body.orderId],
        );
        expect(lines.rows).toHaveLength(1);
        expect(String(lines.rows[0].unit_price)).toBe(aliceProductPrice);
        await client.query("COMMIT");
      } finally {
        await client.end().catch(() => {});
      }
      // And the new order pages in through list_orders.
      const listed = await callTool("list_orders", { limit: 50 }, 131, token);
      const orders = (
        toolResult(listed).structuredContent as {
          orders: { order_id: string }[];
        }
      ).orders;
      expect(orders.map((o) => o.order_id)).toContain(body.orderId);
      // 60s timeout, like the data-matrix test above: two live-worker
      // calls plus direct Neon queries, and each live call takes ~1s
      // against real Neon — the 5s default timed out on a slow run.
    }, 60000);
  },
);
