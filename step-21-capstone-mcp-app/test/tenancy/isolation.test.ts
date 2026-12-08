import { beforeAll, describe, expect, it } from "vitest";
import {
  SELF,
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
} from "cloudflare:test";
import {
  callMcp,
  callTool,
  callToolConfirmed,
  discover,
  memberRow,
  mintToken,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "../helpers";
import {
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";
import type { TenantContext } from "../../src/tenant";
import {
  ORDER_IMPORTS_QUEUE,
  type ImportMessage,
} from "../../src/imports";
import {
  normalizedQuestionQuery,
} from "../../src/neon";

// Step 07 cross-tenant suite (test/tenancy/, step README prompt 7 and
// DESIGN.md §9). Every negative case must FAIL — a pass is a leak.
//
// Part 1 runs without a database: the tenant helpers, the admin guards,
// the connect-time company pick, the gate, and removal / demotion (all
// D1-only — the gate re-reads membership on every request, so no Neon
// call is needed to prove a removed member or a demoted admin loses
// access on the next call).
//
// Part 2 runs against a real test database (NEON_TEST_URL, same pattern
// as sales.test.ts): the seed copy lands in two companies, so guessed-ID
// tests have real targets to miss. The dedicated-tier case runs only
// when NEON_ENTERPRISE_TEST_URL is set as well — a second database the
// test migrates itself (in-test, from db/migrations/*.sql), so the
// suite owns its second database end to end. The shared test database
// is migrated by the runner (`npm run db:migrate`, 000–007), as in
// sales.test.ts.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);
const hasEnterpriseDb = Boolean(
  (env as unknown as { NEON_ENTERPRISE_TEST_URL?: string })
    .NEON_ENTERPRISE_TEST_URL,
);

const testEnv = env as unknown as {
  NEON_TEST_URL?: string;
  NEON_CONNECTOR_URL?: string;
  NEON_ENTERPRISE_TEST_URL?: string;
};

let discovery: Discovery;

/** Raw /mcp call without the 200 expectation, for the 401 cases. */
async function callMcpRaw(
  method: string,
  params: Record<string, unknown>,
  id: number,
  token?: string,
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Host: "localhost",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON — keep the raw text.
  }
  return { status: response.status, body };
}

/** Test-setup D1 writes: the rows the org plugin would write. */
async function addMembership(
  userId: string,
  orgId: string,
  role: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, orgId, userId, role, Date.now())
    .run();
  return id;
}

async function createOrg(name: string, slug: string): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO organization (id, name, slug, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(id, name, slug, Date.now())
    .run();
  return id;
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

const CTX_A: TenantContext = {
  orgId: "org_a",
  userId: "user_a",
  role: "admin",
  tier: "shared",
};
const CTX_B: TenantContext = {
  orgId: "org_b",
  userId: "user_b",
  role: "member",
  tier: "shared",
};

describe("tenant helpers (no database)", () => {
  it("tenantKey scopes every key to the company, and rejects ':' in parts", () => {
    expect(tenantKey(CTX_A, "settings")).toBe("org:org_a:settings");
    expect(tenantKey(CTX_A, "user", "user_a", "note", "note_1")).toBe(
      "org:org_a:user:user_a:note:note_1",
    );
    expect(tenantKey(CTX_B, "settings")).toBe("org:org_b:settings");
    // Two companies never share a key.
    expect(tenantKey(CTX_A, "settings")).not.toBe(
      tenantKey(CTX_B, "settings"),
    );
    // A part smuggled from untrusted input cannot forge another
    // company's key: ':' inside a part throws instead of joining.
    expect(() => tenantKey(CTX_A, "settings", "org:org_b")).toThrow(
      "must not contain ':'",
    );
  });

  it("tenantObjectName names per-user state from the verified ids", () => {
    expect(tenantObjectName(CTX_A)).toBe("org:org_a:user:user_a");
    expect(tenantObjectName(CTX_B)).toBe("org:org_b:user:user_b");
    // Company-wide state is the bare org key.
    expect(tenantKey(CTX_A)).toBe("org:org_a");
  });

  it("TenantEnvelope round-trips through JSON with org and user intact", () => {
    const envelope = tenantEnvelope(CTX_A, "req-1");
    const back = JSON.parse(JSON.stringify(envelope)) as typeof envelope;
    expect(back).toEqual({
      orgId: "org_a",
      userId: "user_a",
      requestId: "req-1",
    });
  });
});

describe("company tools and the gate (no Neon)", () => {
  let aliceToken: string;
  let aliceOrgId: string;
  let carolToken: string;
  let umaToken: string;
  let umaPersonalOrgId: string;
  let umaSecondOrgId: string;

  beforeAll(async () => {
    discovery = await discover();
    // Alice: admin of her personal company.
    const alice = await signUp("alice-tenancy@example.com", "Alice Tenancy");
    aliceToken = await mintToken(discovery, alice.id);
    aliceOrgId = (await memberRow(alice.id))!.organization_id;

    // Carol: a member of Alice's company. She has her own personal
    // company too, so her token is pinned to Alice's company with a
    // session row — the connect-time pick, exercised without a browser.
    const carol = await signUp("carol-tenancy@example.com", "Carol Tenancy");
    await addMembership(carol.id, aliceOrgId, "member");
    const carolSession = await pinSession(carol.id, aliceOrgId);
    carolToken = await mintToken(discovery, carol.id, {
      sid: carolSession,
    });

    // Uma: a member of two companies, to exercise the pick.
    const uma = await signUp("uma-tenancy@example.com", "Uma Tenancy");
    const umaPersonal = (await memberRow(uma.id))!.organization_id;
    const umaSecond = await createOrg("Uma Second Co", "uma-second-co");
    await addMembership(uma.id, umaSecond, "admin");
    const umaSession = await pinSession(uma.id, umaSecond);
    umaToken = await mintToken(discovery, uma.id, { sid: umaSession });
    umaPersonalOrgId = umaPersonal;
    umaSecondOrgId = umaSecond;
  });

  it("list_my_companies shows every company, marking the active one", async () => {
    const res = await callTool("list_my_companies", {}, 20, umaToken);
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const companies = (
      out.structuredContent as {
        companies: { orgId: string; role: string; isActive: boolean }[];
      }
    ).companies;
    expect(companies).toHaveLength(2);
    const active = companies.filter((c) => c.isActive);
    expect(active).toHaveLength(1);
    expect(active[0].orgId).toBe(umaSecondOrgId);
    // The picked company is the second one, not the first membership.
    expect(active[0].orgId).not.toBe(umaPersonalOrgId);
  });

  it("a member cannot invite, remove, or change settings (403-style, no Neon call)", async () => {
    for (const [name, args] of [
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { memberIdOrEmail: "nobody@example.com" }],
      ["update_company_settings", { currency: "EUR" }],
    ] as const) {
      const res = await callTool(name, args, 21, carolToken);
      const out = toolResult(res);
      expect(out.isError).toBe(true);
      expect(out.content?.[0]?.text).toContain("only company admins can");
    }
  });

  // This test is mode-dependent by design: without Neon the read must
  // fail cleanly with "Neon is not configured" (and never leak a
  // connection string); with Neon configured the same call must return
  // this company's settings (defaults for a fresh company). Either way
  // the tool answers through the gate, never with a raw error.
  it("get_company_settings fails cleanly without Neon, returns settings with Neon", async () => {
    const res = await callTool("get_company_settings", {}, 22, aliceToken);
    const out = toolResult(res);
    if (hasRealDb) {
      expect(out.isError).toBeUndefined();
      const settings = out.structuredContent as {
        currency: string;
        fiscalYearStart: string;
        salesThreshold: number;
      };
      expect(settings.currency).toBe("USD");
      expect(settings.fiscalYearStart).toBe("01-01");
      expect(settings.salesThreshold).toBe(0);
    } else {
      expect(out.isError).toBe(true);
      expect(out.content?.[0]?.text).toContain("Neon is not configured");
      expect(out.content?.[0]?.text).not.toContain("postgresql://");
    }
  });

  it("the gate refuses a token bound to a company the user does not belong to (case 5)", async () => {
    // Alice's token, but bound (via sid) to Carol's personal company —
    // a company Alice is not a member of. Must fail at the gate (401),
    // not inside a tool.
    const carol = await signUp(
      "carol2-tenancy@example.com",
      "Carol Two Tenancy",
    );
    const carolOrg = (await memberRow(carol.id))!.organization_id;
    const alice = await signUp(
      "alice2-tenancy@example.com",
      "Alice Two Tenancy",
    );
    const foreignSession = await pinSession(alice.id, carolOrg);
    const foreignToken = await mintToken(discovery, alice.id, {
      sid: foreignSession,
    });
    const raw = await callMcpRaw("tools/list", {}, 23, foreignToken);
    expect(raw.status).toBe(401);
    expect(JSON.stringify(raw.body)).toContain(
      "No user or company found for this token",
    );
  });

  it("removal takes effect on the next call with the pre-removal token (case 6)", async () => {
    // Dave: member of Alice's company, token pinned to it.
    const dave = await signUp("dave-tenancy@example.com", "Dave Tenancy");
    await addMembership(dave.id, aliceOrgId, "member");
    const daveSession = await pinSession(dave.id, aliceOrgId);
    const daveToken = await mintToken(discovery, dave.id, {
      sid: daveSession,
    });
    const before = await callTool("list_my_companies", {}, 24, daveToken);
    expect(toolResult(before).isError).toBeUndefined();
    // Alice (admin) removes Dave through the tool.
    // Step 16: remove_member is gated — confirm through the
    // two-call fallback.
    const removed = await callToolConfirmed(
      "remove_member",
      { memberIdOrEmail: "dave-tenancy@example.com" },
      25,
      aliceToken,
    );
    expect(toolResult(removed).isError).toBeUndefined();
    // Dave's next call with the same token fails at the gate.
    const raw = await callMcpRaw("tools/list", {}, 26, daveToken);
    expect(raw.status).toBe(401);
  });

  it("a demoted admin loses the admin tools on the next call (case 7)", async () => {
    // Eve: admin of Alice's company, token pinned to it.
    const eve = await signUp("eve-tenancy@example.com", "Eve Tenancy");
    await addMembership(eve.id, aliceOrgId, "admin");
    const eveSession = await pinSession(eve.id, aliceOrgId);
    const eveToken = await mintToken(discovery, eve.id, { sid: eveSession });
    const ok = await callToolConfirmed(
      "update_company_settings",
      { currency: "EUR" },
      27,
      eveToken,
    );
    // Without Neon the write fails — but it must fail AFTER the admin
    // check, with the Neon error, not the admin error. With Neon
    // configured the same call succeeds, which proves the same ordering
    // (a non-admin would get the 403-style error instead).
    if (hasRealDb) {
      expect(toolResult(ok).isError).toBeUndefined();
    } else {
      expect(toolResult(ok).content?.[0]?.text).toContain(
        "Neon is not configured",
      );
    }
    // Demote Eve to member, directly in D1.
    await env.DB.prepare(
      "UPDATE member SET role = 'member' WHERE user_id = ? AND organization_id = ?",
    )
      .bind(eve.id, aliceOrgId)
      .run();
    const denied = await callTool(
      "update_company_settings",
      { currency: "USD" },
      28,
      eveToken,
    );
    expect(toolResult(denied).isError).toBe(true);
    expect(toolResult(denied).content?.[0]?.text).toContain(
      "only company admins can",
    );
    const deniedInvite = await callTool(
      "invite_member",
      { email: "y@example.com" },
      29,
      eveToken,
    );
    expect(toolResult(deniedInvite).content?.[0]?.text).toContain(
      "only company admins can",
    );
  });

  it("update_company_settings with no field is rejected by the schema", async () => {
    const res = await callTool("update_company_settings", {}, 31, aliceToken);
    const out = toolResult(res);
    expect(out.isError).toBe(true);
    expect(out.content?.[0]?.text).toContain("at least one setting");
  });

  it("the resource surface is only the five static widgets and the two skills (case 2)", async () => {
    // Steps 09/10 add resources — but only the five static ui:// widget
    // resources and the two skill files, shared by every company: the
    // shared weekly-reorder-review skill (step 21 M5) and the
    // company-playbook skill. There is no per-company resource to read
    // across tenants: no resource URI carries a company id, and the
    // widget HTML is static build output with no company data in it
    // (asserted in test/widgets.test.ts and test/skills.test.ts; the
    // per-company playbook skill is generated per request from the
    // caller's own settings, never another company's).
    const messages = await callMcp("resources/list", {}, 30, aliceToken);
    const resources = resultOf(messages).resources as { uri: string }[];
    expect(resources.map((r) => r.uri).sort()).toEqual([
      "skill://stockroom/company-playbook/SKILL.md",
      "skill://stockroom/weekly-reorder-review/SKILL.md",
      "ui://stockroom/kpi-card",
      "ui://stockroom/kpi-dashboard",
      "ui://stockroom/purchase-order-card",
      "ui://stockroom/reorder-form",
      "ui://stockroom/stock-table",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Part 2 — real-database cases (needs NEON_TEST_URL).
// ---------------------------------------------------------------------------
describe.skipIf(!hasRealDb)(
  "cross-tenant isolation against a real test database",
  () => {
    let aliceToken: string;
    let bobToken: string;
    let aliceId: string;
    let bobId: string;
    let aliceOrgId: string;
    let bobOrgId: string;
    let bobCustomerId: string;
    let bobProductId: string;
    let bobOrderId: string;
    let aliceTotal: number;
    let bobTotal: number;

    async function directClient(url: string) {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      return client;
    }

    async function seedOrg(orgId: string): Promise<void> {
      const { default: seedSql } = await import(
        "../../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const client = await directClient(testEnv.NEON_TEST_URL!);
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${orgId.replaceAll("'", "''")}'`),
        );
      } finally {
        await client.end().catch(() => {});
      }
    }

    /** A company's total order revenue, by direct SQL (the same number
     * get_sales_summary used to report as the sum of best_customers'
     * total_spent: every order item's revenue, summed). */
    async function summaryTotal(orgId: string): Promise<number> {
      const client = await directClient(testEnv.NEON_TEST_URL!);
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          orgId,
        ]);
        const rows = await client.query(
          "SELECT COALESCE(SUM(quantity * unit_price), 0) AS total FROM order_items WHERE org_id = $1",
          [orgId],
        );
        await client.query("ROLLBACK").catch(() => {});
        return Number(rows.rows[0].total);
      } finally {
        await client.end().catch(() => {});
      }
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp(
        "alice-db-tenancy@example.com",
        "Alice DB Tenancy",
      );
      const bob = await signUp("bob-db-tenancy@example.com", "Bob DB Tenancy");
      aliceId = alice.id;
      bobId = bob.id;
      aliceToken = await mintToken(discovery, alice.id);
      bobToken = await mintToken(discovery, bob.id);
      aliceOrgId = (await memberRow(alice.id))!.organization_id;
      bobOrgId = (await memberRow(bob.id))!.organization_id;
      await seedOrg(aliceOrgId);
      await seedOrg(bobOrgId);

      // Distinguishing data: Bob gets one extra order in his company,
      // written directly as Bob's tenant (create_order is removed with
      // the sales tools), so the two companies' totals differ and a
      // forged-company test can tell them apart.
      const client = await directClient(testEnv.NEON_TEST_URL!);
      try {
        const customer = await client.query(
          "SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1",
          [bobOrgId],
        );
        const product = await client.query(
          "SELECT product_id FROM products WHERE org_id = $1 LIMIT 1",
          [bobOrgId],
        );
        const order = await client.query(
          "SELECT order_id FROM orders WHERE org_id = $1 LIMIT 1",
          [bobOrgId],
        );
        bobCustomerId = customer.rows[0].customer_id;
        bobProductId = product.rows[0].product_id;
        bobOrderId = order.rows[0].order_id;
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          bobOrgId,
        ]);
        await client.query(
          `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
           VALUES ($1, gen_random_uuid(), $2, CURRENT_DATE, 'completed')`,
          [bobOrgId, bobCustomerId],
        );
        await client.query(
          `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
           SELECT $1, o.order_id, $2, 1, 500.00 FROM orders o
           WHERE o.org_id = $1 AND o.customer_id = $3 AND o.order_date = CURRENT_DATE
           ORDER BY o.order_id DESC LIMIT 1`,
          [bobOrgId, bobProductId, bobCustomerId],
        );
        // A customer that exists ONLY in Bob's company, so case 1 can
        // name a customer Alice does not have. (The demo seed copies
        // the same customer names into both orgs, so the first-by-name
        // customer is identical in both — naming it would succeed in
        // Alice's org and the row would not fail.)
        await client.query(
          `INSERT INTO customers (org_id, customer_id, name, email, city)
           VALUES ($1, 'bbbbbbbb-0000-4000-8000-000000000099', 'Bob Only Customer', 'bob-only@example.com', 'Rawalpindi')
           ON CONFLICT (org_id, customer_id) DO NOTHING`,
          [bobOrgId],
        );
        await client.query("COMMIT");
      } finally {
        await client.end().catch(() => {});
      }
      // First sight: a tool call for each company triggers resolveTier,
      // which records the company as 'shared' in the tenants table.
      // (The tenants test below asserts the row exists, so the first
      // sight must happen here, in the setup — direct SQL alone does
      // not route through the tenant module.)
      const firstSightA = toolResult(
        await callTool("get_company_settings", {}, 90, aliceToken),
      );
      expect(firstSightA.isError).toBeUndefined();
      const firstSightB = toolResult(
        await callTool("get_company_settings", {}, 91, bobToken),
      );
      expect(firstSightB.isError).toBeUndefined();
      aliceTotal = await summaryTotal(aliceOrgId);
      bobTotal = await summaryTotal(bobOrgId);
      expect(bobTotal).not.toBe(aliceTotal);
    }, 120000);

    it("the tenants table records each company as shared on first sight", async () => {
      const client = await directClient(testEnv.NEON_TEST_URL!);
      try {
        const rows = await client.query(
          "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
          [aliceOrgId],
        );
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0].tier).toBe("shared");
        expect(rows.rows[0].database_binding).toBeNull();
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("guessed IDs: A's tools never see, change or create B's rows (case 1)", async () => {
      // A bulk import as Alice naming Bob's customer: the row must fail
      // (that customer does not exist in Alice's company) and no order
      // may appear in Bob's company. The queue delivery is driven the
      // same way test/imports.test.ts drives it: the Worker's own
      // queue() handler, called in this isolate with a
      // createMessageBatch batch.
      const names = async (orgId: string) => {
        const client = await directClient(testEnv.NEON_TEST_URL!);
        try {
          const customers = await client.query(
            "SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
            [orgId],
          );
          const products = await client.query(
            "SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1",
            [orgId],
          );
          return {
            customer: customers.rows[0].name as string,
            product: products.rows[0].name as string,
          };
        } finally {
          await client.end().catch(() => {});
        }
      };
      const aliceNames = await names(aliceOrgId);
      const orderCount = async (orgId: string): Promise<number> => {
        const client = await directClient(testEnv.NEON_TEST_URL!);
        try {
          const res = await client.query<{ n: string }>(
            "SELECT COUNT(*) AS n FROM orders WHERE org_id = $1",
            [orgId],
          );
          return Number(res.rows[0].n);
        } finally {
          await client.end().catch(() => {});
        }
      };
      const aliceBefore = await orderCount(aliceOrgId);
      const bobBefore = await orderCount(bobOrgId);
      // Row 2 names the Bob-only customer (inserted in beforeAll): a
      // name that exists in Bob's company and nowhere in Alice's, so
      // the import must fail it. (Using bobNames.customer here would
      // NOT fail — the demo seed gives both orgs the same customer
      // names, so the first-by-name customer is Alice's too.)
      const BOB_ONLY_CUSTOMER = "Bob Only Customer";
      const csv =
        "customer_name,product_name,quantity\n" +
        `${aliceNames.customer},${aliceNames.product},1\n` +
        `${BOB_ONLY_CUSTOMER},${aliceNames.product},1\n`;
      const started = toolResult(
        await callToolConfirmed(
          "bulk_import_orders",
          { csv, name: "case 1 tenancy import" },
          50,
          aliceToken,
        ),
      );
      expect(started.isError).toBeUndefined();
      const out = started.structuredContent as {
        importId: string;
        totalRows: number;
        validRows: number;
      };
      expect(out.totalRows).toBe(2);
      expect(out.validRows).toBe(2);
      const message: ImportMessage = {
        orgId: aliceOrgId,
        userId: aliceId,
        requestId: `case1-${out.importId}`,
        importId: out.importId,
        batchIndex: 0,
        rows: [
          { rowNumber: 1, customerName: aliceNames.customer, productName: aliceNames.product, quantity: 1 },
          { rowNumber: 2, customerName: BOB_ONLY_CUSTOMER, productName: aliceNames.product, quantity: 1 },
        ],
      };
      const batch = createMessageBatch(
        ORDER_IMPORTS_QUEUE,
        [{ id: `case1-${out.importId}`, timestamp: new Date(), attempts: 1, body: message }],
      );
      const ctx = createExecutionContext();
      const worker = (await import("../../src/index")).default;
      await worker.queue(batch, env);
      const result = await getQueueResult(batch, ctx);
      expect(
        result.retryBatch.retry || result.retryMessages.length > 0,
      ).toBe(false);
      const status = toolResult(
        await callTool("get_import_status", { importId: out.importId }, 51, aliceToken),
      );
      expect(status.isError).toBeUndefined();
      const s = status.structuredContent as {
        doneRows: number;
        failedRows: number;
        finished: boolean;
        failures: { rowNumber: number; reason: string }[];
      };
      expect(s.finished).toBe(true);
      expect(s.doneRows).toBe(1);
      expect(s.failedRows).toBe(1);
      expect(s.failures.map((f) => f.rowNumber)).toEqual([2]);
      // Alice gained exactly her own row; Bob gained nothing.
      expect(await orderCount(aliceOrgId)).toBe(aliceBefore + 1);
      expect(await orderCount(bobOrgId)).toBe(bobBefore);
    }, 120000);

    it("a query with its WHERE org_id removed still cannot see the other company (case 4)", async () => {
      // Recompute the totals first: case 1 (which runs before this
      // test) adds an order to Alice, so the beforeAll totals are
      // stale by now. The assertion is about RLS — the stripped query
      // returns only Alice's revenue — not about a fixed number.
      aliceTotal = await summaryTotal(aliceOrgId);
      bobTotal = await summaryTotal(bobOrgId);
      // The connector role (NOBYPASSRLS): the owner would skip every
      // policy even with FORCE, so the owner URL is only a fallback
      // for local Postgres.
      const directUrl =
        testEnv.NEON_CONNECTOR_URL ?? testEnv.NEON_TEST_URL!;
      const client = await directClient(directUrl);
      try {
        // The monthly_revenue query with its org filter stripped to a
        // tautology — the shape a query has when it leans on RLS alone.
        const stripped = normalizedQuestionQuery(
          "monthly_revenue",
          aliceOrgId,
          2026,
        ).text.replace("WHERE o.org_id = $1", "WHERE $1 = $1");
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          aliceOrgId,
        ]);
        const rows = await client.query(stripped, [aliceOrgId, 2026]);
        const revenue = rows.rows.reduce(
          (sum: number, r: { revenue?: string }) =>
            sum + Number(r.revenue ?? 0),
          0,
        );
        // Only Alice's revenue — Bob's extra order must not leak in
        // through the missing WHERE clause.
        expect(revenue).toBeCloseTo(aliceTotal, 2);
        expect(revenue).not.toBeCloseTo(bobTotal, 2);
        await client.query("ROLLBACK").catch(() => {});
        // No tenant set at all: failing closed — nothing is visible.
        const none = await client.query("SELECT count(*) AS n FROM orders");
        expect(Number(none.rows[0].n)).toBe(0);
      } finally {
        await client.end().catch(() => {});
      }
    }, 60000);

    it("a tool argument naming another company is ignored — the caller's own data comes back (case 8)", async () => {
      // Zod strips the unknown orgId field; the tool answers for the
      // caller (Alice), never for the named company (Bob). The member
      // list is a read of the caller's own company only.
      const res = await callTool(
        "list_company_members",
        { orgId: bobOrgId },
        53,
        aliceToken,
      );
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const members = (
        out.structuredContent as { members: { userId: string }[] }
      ).members;
      const ids = members.map((m) => m.userId);
      expect(ids).toContain(aliceId);
      expect(ids).not.toContain(bobId);
    });

    it("settings are isolated per company, through the KV cache (cases 3 and 9)", async () => {
      // Bob's settings before Alice changes anything: the defaults.
      const bobBefore = await callTool(
        "get_company_settings",
        {},
        54,
        bobToken,
      );
      expect(toolResult(bobBefore).structuredContent).toEqual({
        currency: "USD",
        fiscalYearStart: "01-01",
        salesThreshold: 0,
      });
      // Alice changes her company's settings.
      // Step 16: update_company_settings is gated — confirm through
      // the two-call fallback.
      const updated = await callToolConfirmed(
        "update_company_settings",
        { currency: "EUR", fiscalYearStart: "07-01", salesThreshold: 1000 },
        55,
        aliceToken,
      );
      expect(toolResult(updated).structuredContent).toEqual({
        currency: "EUR",
        fiscalYearStart: "07-01",
        salesThreshold: 1000,
      });
      // Direct KV proof: the write INVALIDATED Alice's cache key
      // (DELETE, not a write-through PUT) instead of updating it.
      expect(
        await env.SETTINGS.get(`org:${aliceOrgId}:settings`),
      ).toBeNull();
      // Alice reads them back (through the cache): changed.
      const aliceAfter = await callTool(
        "get_company_settings",
        {},
        56,
        aliceToken,
      );
      expect(toolResult(aliceAfter).structuredContent).toEqual({
        currency: "EUR",
        fiscalYearStart: "07-01",
        salesThreshold: 1000,
      });
      // Her read re-populated the cache with the new values.
      expect(
        JSON.parse(
          (await env.SETTINGS.get(`org:${aliceOrgId}:settings`)) ?? "null",
        ),
      ).toEqual({
        currency: "EUR",
        fiscalYearStart: "07-01",
        salesThreshold: 1000,
      });
      // Bob's settings are unchanged, and his KV key was never touched:
      // it still holds the defaults his own earlier read cached.
      const bobAfter = await callTool(
        "get_company_settings",
        {},
        57,
        bobToken,
      );
      expect(toolResult(bobAfter).structuredContent).toEqual({
        currency: "USD",
        fiscalYearStart: "01-01",
        salesThreshold: 0,
      });
      expect(
        JSON.parse(
          (await env.SETTINGS.get(`org:${bobOrgId}:settings`)) ?? "null",
        ),
      ).toEqual({
        currency: "USD",
        fiscalYearStart: "01-01",
        salesThreshold: 0,
      });
    }, 60000);
  },
);

// ---------------------------------------------------------------------------
// Dedicated-tier routing (case 10) — needs a second database.
// ---------------------------------------------------------------------------
describe.skipIf(!hasRealDb || !hasEnterpriseDb)(
  "dedicated-tier routing reaches the enterprise database",
  () => {
    let bobToken: string;
    let bobOrgId: string;
    let bobId: string;
    let aliceToken: string;
    let aliceOrgId: string;
    let aliceId: string;

    async function directClient(url: string) {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      return client;
    }

    /** Apply db/migrations/000–007 to one database, in-test. */
    async function migrateDatabase(url: string): Promise<void> {
      const modules = await Promise.all([
        import("../../db/migrations/000_schema_migrations.sql?raw"),
        import("../../db/migrations/001_create_staging_flat_sales.sql?raw"),
        import("../../db/migrations/002_create_normalized_tables.sql?raw"),
        import("../../db/migrations/003_migrate_flat_to_normalized.sql?raw"),
        import("../../db/migrations/004_create_connector_role.sql?raw"),
        import("../../db/migrations/005_enable_row_level_security.sql?raw"),
        import("../../db/migrations/006_create_tenants_table.sql?raw"),
        import("../../db/migrations/007_create_company_settings.sql?raw"),
      ]);
      const files = [
        "000_schema_migrations",
        "001_create_staging_flat_sales",
        "002_create_normalized_tables",
        "003_migrate_flat_to_normalized",
        "004_create_connector_role",
        "005_enable_row_level_security",
        "006_create_tenants_table",
        "007_create_company_settings",
      ].map((version, i) => ({ version, sql: modules[i].default }));
      const client = await directClient(url);
      try {
        await client.query(files[0].sql);
        const applied = await client.query(
          "SELECT version FROM public.schema_migrations",
        );
        const done = new Set(
          applied.rows.map((r: { version: string }) => r.version),
        );
        for (const { version, sql } of files.slice(1)) {
          if (done.has(version)) continue;
          await client.query("BEGIN");
          try {
            await client.query(sql);
            await client.query(
              "INSERT INTO public.schema_migrations (version) VALUES ($1)",
              [version],
            );
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            // Roles are per Neon project, not per branch: when the
            // shared database already created stockroom_connector,
            // migration 004 fails here with "already exists". That is
            // the state the migration wants, so record it and go on.
            if (
              version === "004_create_connector_role" &&
              error instanceof Error &&
              error.message.includes("already exists")
            ) {
              await client.query(
                "INSERT INTO public.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING",
                [version],
              );
              continue;
            }
            throw error;
          }
        }
      } finally {
        await client.end().catch(() => {});
      }
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp(
        "alice-ent-tenancy@example.com",
        "Alice Ent Tenancy",
      );
      const bob = await signUp("bob-ent-tenancy@example.com", "Bob Ent Tenancy");
      aliceId = alice.id;
      bobId = bob.id;
      aliceToken = await mintToken(discovery, alice.id);
      bobToken = await mintToken(discovery, bob.id);
      bobOrgId = (await memberRow(bob.id))!.organization_id;
      aliceOrgId = (await memberRow(alice.id))!.organization_id;

      // The enterprise database, migrated and seeded with one marker
      // customer + order under Bob's company — data that exists nowhere
      // in the shared database.
      await migrateDatabase(testEnv.NEON_ENTERPRISE_TEST_URL!);
      const enterprise = await directClient(testEnv.NEON_ENTERPRISE_TEST_URL!);
      try {
        const category = await enterprise.query(
          `INSERT INTO categories (org_id, name) VALUES ($1, 'Enterprise Marker Category')
           ON CONFLICT (org_id, name) DO NOTHING RETURNING category_id`,
          [bobOrgId],
        );
        const categoryId =
          category.rows[0]?.category_id ??
          (
            await enterprise.query(
              "SELECT category_id FROM categories WHERE org_id = $1 AND name = 'Enterprise Marker Category'",
              [bobOrgId],
            )
          ).rows[0].category_id;
        const product = await enterprise.query(
          `INSERT INTO products (org_id, category_id, name, current_price)
           VALUES ($1, $2, 'Enterprise Marker Widget', 500.00)
           ON CONFLICT (org_id, name) DO NOTHING RETURNING product_id`,
          [bobOrgId, categoryId],
        );
        const productId =
          product.rows[0]?.product_id ??
          (
            await enterprise.query(
              "SELECT product_id FROM products WHERE org_id = $1 AND name = 'Enterprise Marker Widget'",
              [bobOrgId],
            )
          ).rows[0].product_id;
        const customer = await enterprise.query(
          `INSERT INTO customers (org_id, name, email, city)
           VALUES ($1, 'Enterprise Marker Co', 'marker@example.com', 'Karachi')
           ON CONFLICT (org_id, lower(email)) DO NOTHING RETURNING customer_id`,
          [bobOrgId],
        );
        const customerId =
          customer.rows[0]?.customer_id ??
          (
            await enterprise.query(
              "SELECT customer_id FROM customers WHERE org_id = $1 AND lower(email) = 'marker@example.com'",
              [bobOrgId],
            )
          ).rows[0].customer_id;
        const existingOrder = await enterprise.query(
          "SELECT order_id FROM orders WHERE org_id = $1 AND customer_id = $2 LIMIT 1",
          [bobOrgId, customerId],
        );
        if (existingOrder.rows.length === 0) {
          const order = await enterprise.query(
            `INSERT INTO orders (org_id, customer_id, order_date, status)
             VALUES ($1, $2, CURRENT_DATE, 'completed') RETURNING order_id`,
            [bobOrgId, customerId],
          );
          await enterprise.query(
            `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
             VALUES ($1, $2, $3, 2, 500.00)`,
            [bobOrgId, order.rows[0].order_id, productId],
          );
        }
      } finally {
        await enterprise.end().catch(() => {});
      }

      // Flip Bob's company to the enterprise tier in the shared DB's
      // tenants table. The test worker's env carries the enterprise
      // connection string under this binding name, so the router can
      // reach it.
      const shared = await directClient(testEnv.NEON_TEST_URL!);
      try {
        await shared.query(
          `INSERT INTO tenants (org_id, tier, database_binding)
           VALUES ($1, 'enterprise', 'NEON_ENTERPRISE_TEST_URL')
           ON CONFLICT (org_id) DO UPDATE SET
             tier = 'enterprise',
             database_binding = 'NEON_ENTERPRISE_TEST_URL',
             updated_at = now()`,
          [bobOrgId],
        );
      } finally {
        await shared.end().catch(() => {});
      }
    }, 120000);

    it("Bob's tools read the enterprise database; Alice's never see its rows", async () => {
      // A bulk import as Bob names the marker customer + product that
      // exist ONLY in the enterprise database. The order must land in
      // the enterprise database and nowhere in the shared database;
      // the same import as Alice must fail (that customer is not in
      // her company) and write nothing anywhere. The queue delivery
      // is driven the same way test/imports.test.ts drives it: the
      // Worker's own queue() handler, called in this isolate.
      const csv =
        "customer_name,product_name,quantity\n" +
        "Enterprise Marker Co,Enterprise Marker Widget,2\n";
      const orderCountFor = async (url: string, orgId: string): Promise<number> => {
        const client = await directClient(url);
        try {
          const res = await client.query<{ n: string }>(
            `SELECT COUNT(*) AS n FROM orders o JOIN customers c ON c.customer_id = o.customer_id
             WHERE o.org_id = $1 AND c.name = 'Enterprise Marker Co'`,
            [orgId],
          );
          return Number(res.rows[0].n);
        } finally {
          await client.end().catch(() => {});
        }
      };
      const deliverImport = async (importId: string, orgId: string, userId: string): Promise<void> => {
        const message: ImportMessage = {
          orgId,
          userId,
          requestId: `ent-${importId}`,
          importId,
          batchIndex: 0,
          rows: [
            { rowNumber: 1, customerName: "Enterprise Marker Co", productName: "Enterprise Marker Widget", quantity: 2 },
          ],
        };
        const batch = createMessageBatch(
          ORDER_IMPORTS_QUEUE,
          [{ id: `ent-${importId}`, timestamp: new Date(), attempts: 1, body: message }],
        );
        const ctx = createExecutionContext();
        const worker = (await import("../../src/index")).default;
        await worker.queue(batch, env);
        const result = await getQueueResult(batch, ctx);
        expect(result.retryBatch.retry || result.retryMessages.length > 0).toBe(false);
      };
      const bobStarted = toolResult(
        await callToolConfirmed("bulk_import_orders", { csv, name: "enterprise marker import" }, 60, bobToken),
      );
      expect(bobStarted.isError).toBeUndefined();
      const bobImportId = (bobStarted.structuredContent as { importId: string }).importId;
      await deliverImport(bobImportId, bobOrgId, bobId);
      const bobStatus = toolResult(
        await callTool("get_import_status", { importId: bobImportId }, 61, bobToken),
      );
      expect(bobStatus.isError).toBeUndefined();
      expect((bobStatus.structuredContent as { doneRows: number }).doneRows).toBe(1);
      // The order is in the enterprise database, not the shared one.
      expect(await orderCountFor(testEnv.NEON_ENTERPRISE_TEST_URL!, bobOrgId)).toBeGreaterThan(0);
      expect(await orderCountFor(testEnv.NEON_TEST_URL!, bobOrgId)).toBe(0);
      // Alice's identical import fails: the marker customer is not
      // in her company, and nothing is written anywhere.
      const aliceStarted = toolResult(
        await callToolConfirmed("bulk_import_orders", { csv, name: "enterprise marker import as Alice" }, 62, aliceToken),
      );
      expect(aliceStarted.isError).toBeUndefined();
      const aliceImportId = (aliceStarted.structuredContent as { importId: string }).importId;
      await deliverImport(aliceImportId, aliceOrgId, aliceId);
      const aliceStatus = toolResult(
        await callTool("get_import_status", { importId: aliceImportId }, 63, aliceToken),
      );
      expect(aliceStatus.isError).toBeUndefined();
      const a = aliceStatus.structuredContent as { doneRows: number; failedRows: number };
      expect(a.doneRows).toBe(0);
      expect(a.failedRows).toBe(1);
    }, 120000);
  },
);
