import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  callTool,
  discover,
  memberRow,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import type { PoDraft } from "../src/user-state";

// Step 21 (M5) tests: the purchase-order draft (Durable Object).
//
// Part 1 runs without a database: view/clear/submit on an empty draft,
// and the object-naming proof (same userId in two companies never
// shares an object — direct DO binding, step-11 pattern).
//
// Part 2 runs against a real test database (NEON_TEST_URL): the draft
// flow end to end — add over several calls, merge, one-supplier rule,
// submit saves the PO and clears the draft — plus the per-user
// isolation inside one company. The M2 seed is copied in-test into
// Alice's org (Company A) and Bob's org (Company B), inventory.test.ts
// pattern.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

let discovery: Discovery;
let rpcId = 700;
const rpc = () => rpcId++;

describe("po draft without Neon (live worker, local D1)", () => {
  let token: string;

  beforeAll(async () => {
    discovery = await discover();
    const alice = await signUp("alice-podraft@example.com", "Alice PO Draft");
    token = await mintToken(discovery, alice.id);
  });

  it("view_po_draft starts empty", async () => {
    const res = await callTool("view_po_draft", {}, rpc(), token);
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const draft = out.structuredContent as {
      draft: { supplierId: string; lines: unknown[]; lineCount: number; total: number };
      summary: string;
    };
    expect(draft.draft.lines).toEqual([]);
    expect(draft.draft.lineCount).toBe(0);
    expect(draft.draft.total).toBe(0);
    expect(draft.summary).toBe("The PO draft is empty.");
  });

  it("clear_po_draft on an empty draft is fine", async () => {
    const res = await callTool("clear_po_draft", {}, rpc(), token);
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    expect(
      (out.structuredContent as { cleared: boolean }).cleared,
    ).toBe(true);
  });

  it("submit_po_draft with an empty draft is refused", async () => {
    const res = await callTool("submit_po_draft", {}, rpc(), token);
    const out = toolResult(res);
    expect(out.isError).toBe(true);
    expect(out.content?.[0]?.text).toContain("draft is empty");
  });

  it("add_to_po_draft fails cleanly for an unknown supplier (no crash)", async () => {
    // Mode-dependent by design: vitest.config.ts hands NEON_URL to
    // the test worker when the runner sets it, so this block only
    // runs truly without Neon when the runner does not pass one.
    // Either way the add must fail cleanly, never crash, and never
    // leak a connection string.
    const res = await callTool(
      "add_to_po_draft",
      {
        supplierId: "aaaaaaaa-0000-4000-8000-000000000001",
        productId: "aaaaaaaa-0000-4000-8000-000000000101",
        quantity: 2,
        unitCost: 100,
      },
      rpc(),
      token,
    );
    const out = toolResult(res);
    expect(out.isError).toBe(true);
    expect(out.content?.[0]?.text).not.toContain("postgresql://");
    if (hasRealDb) {
      expect(out.content?.[0]?.text).toContain("Supplier not found");
    } else {
      expect(out.content?.[0]?.text).toContain("Neon");
    }
  });
});

describe("po draft object naming: same userId, different companies", () => {
  it("a PO draft stored under one company's object is invisible from the other", async () => {
    // Directly through the DO binding: put a PO draft in org A's
    // object, then read org B's object for the same userId — it must
    // be empty (step-11 pattern, same object name, separate key).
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
    const put = await stubA.fetch("https://user-state/po-draft/put", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        supplierId: "aaaaaaaa-0000-4000-8000-000000000001",
        notes: null,
        lines: [
          {
            productId: "aaaaaaaa-0000-4000-8000-000000000101",
            quantity: 2,
            unitCost: 45000,
          },
        ],
        updatedAt: Date.now(),
      }),
    });
    expect(put.status).toBe(200);
    const readB = await stubB.fetch("https://user-state/po-draft/get", {
      method: "POST",
    });
    expect(readB.status).toBe(200);
    const bodyB = (await readB.json()) as { poDraft: unknown };
    expect(bodyB.poDraft).toBeNull();
    const readA = await stubA.fetch("https://user-state/po-draft/get", {
      method: "POST",
    });
    const bodyA = (await readA.json()) as { poDraft: PoDraft | null };
    expect(bodyA.poDraft?.lines[0]?.quantity).toBe(2);
    expect(bodyA.poDraft?.supplierId).toBe(
      "aaaaaaaa-0000-4000-8000-000000000001",
    );
  });
});

describe.skipIf(!hasRealDb)(
  "po draft tools against a real test database (needs NEON_TEST_URL)",
  () => {
    // Fixed UUIDs from db/seed/inventory-seed.sql (Company A).
    const SUPPLIER_A1 = "aaaaaaaa-0000-4000-8000-000000000001";
    const SUPPLIER_A2 = "aaaaaaaa-0000-4000-8000-000000000002";
    const SOFA = "aaaaaaaa-0000-4000-8000-000000000101";
    const BED = "aaaaaaaa-0000-4000-8000-000000000102";

    let aliceToken: string;
    let carolToken: string;
    let aliceOrg: string;

    async function call(
      name: string,
      args: Record<string, unknown>,
      token: string,
    ) {
      return toolResult(await callTool(name, args, rpc(), token));
    }

    beforeAll(async () => {
      if (!discovery) discovery = await discover();
      const alice = await signUp("alice-podraft-db@example.com", "Alice PO Draft DB");
      aliceToken = await mintToken(discovery, alice.id);
      const carol = await signUp("carol-podraft-db@example.com", "Carol PO Draft DB");
      // Make Carol a *member* of Alice's company (inventory.test.ts
      // pattern): drop Carol's personal membership + company, add her
      // to Alice's company as member.
      const aliceMembership = await memberRow(alice.id);
      expect(aliceMembership?.role).toBe("admin");
      const carolMembership = await memberRow(carol.id);
      expect(carolMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(carol.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(carolMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
      )
        .bind(
          crypto.randomUUID(),
          aliceMembership!.organization_id,
          carol.id,
          Date.now(),
        )
        .run();
      carolToken = await mintToken(discovery, carol.id);
      aliceOrg = aliceMembership!.organization_id;

      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const { default: seedSql } = await import(
        "../db/seed/inventory-seed.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        const seeded = seedSql
          .replaceAll("org_inventory_demo_a", aliceOrg)
          .replaceAll("org_inventory_demo_b", "org_inventory_demo_b_unused");
        await client.query("BEGIN");
        await client.query(seeded);
        await client.query("COMMIT");
        const counts = await client.query<{ n: string }>(
          "SELECT COUNT(*) AS n FROM inventory_products WHERE org_id = $1",
          [aliceOrg],
        );
        expect(Number(counts.rows[0].n)).toBe(12);
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("add_to_po_draft builds the draft over several calls and merges a repeated product", async () => {
      const first = await call(
        "add_to_po_draft",
        { supplierId: SUPPLIER_A1, productId: SOFA, quantity: 2, unitCost: 45000 },
        aliceToken,
      );
      expect(first.isError).toBeUndefined();
      const second = await call(
        "add_to_po_draft",
        { supplierId: SUPPLIER_A1, productId: BED, quantity: 1, unitCost: 28000 },
        aliceToken,
      );
      expect(second.isError).toBeUndefined();
      const third = await call(
        "add_to_po_draft",
        { supplierId: SUPPLIER_A1, productId: SOFA, quantity: 3, unitCost: 46000 },
        aliceToken,
      );
      expect(third.isError).toBeUndefined();
      const draft = (
        third.structuredContent as {
          draft: {
            lines: { productId: string; quantity: number; unitCost: number }[];
            lineCount: number;
            total: number;
          };
        }
      ).draft;
      expect(draft.lineCount).toBe(2);
      const sofa = draft.lines.find((l) => l.productId === SOFA);
      expect(sofa?.quantity).toBe(5);
      // The repeated add takes the latest unit cost.
      expect(sofa?.unitCost).toBe(46000);
      expect(draft.total).toBe(5 * 46000 + 1 * 28000);
    });

    it("add_to_po_draft refuses a line for a different supplier", async () => {
      const res = await call(
        "add_to_po_draft",
        { supplierId: SUPPLIER_A2, productId: SOFA, quantity: 1, unitCost: 100 },
        aliceToken,
      );
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toContain("one supplier");
    });

    it("add_to_po_draft refuses an unknown product", async () => {
      const res = await call(
        "add_to_po_draft",
        {
          supplierId: SUPPLIER_A1,
          productId: "99999999-9999-4999-8999-999999999999",
          quantity: 1,
          unitCost: 100,
        },
        aliceToken,
      );
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toContain("Product not found");
    });

    it("view_po_draft shows the draft with product names and totals", async () => {
      const res = await call("view_po_draft", {}, aliceToken);
      expect(res.isError).toBeUndefined();
      const draft = (
        res.structuredContent as {
          draft: {
            supplierId: string;
            supplierName: string | null;
            lines: { productSku: string; productName: string }[];
            lineCount: number;
          };
        }
      ).draft;
      expect(draft.supplierId).toBe(SUPPLIER_A1);
      expect(draft.supplierName).toBe("Karachi Timber & Hardware");
      expect(draft.lineCount).toBe(2);
      expect(draft.lines.map((l) => l.productSku).sort()).toEqual([
        "BED-DBL-002",
        "SOFA-3S-001",
      ]);
    });

    it("a second user in the same company has their own empty draft", async () => {
      const res = await call("view_po_draft", {}, carolToken);
      expect(res.isError).toBeUndefined();
      const draft = (
        res.structuredContent as { draft: { lineCount: number } }
      ).draft;
      expect(draft.lineCount).toBe(0);
    });

    it("submit_po_draft saves the PO and clears the draft", async () => {
      const res = await call("submit_po_draft", {}, aliceToken);
      expect(res.isError).toBeUndefined();
      const po = (
        res.structuredContent as {
          purchaseOrder: {
            poNumber: string;
            status: string;
            supplierId: string;
            lines: { productId: string; quantity: number }[];
          };
        }
      ).purchaseOrder;
      expect(po.status).toBe("draft");
      expect(po.supplierId).toBe(SUPPLIER_A1);
      expect(po.lines).toHaveLength(2);
      expect(
        po.lines.find((l) => l.productId === SOFA)?.quantity,
      ).toBe(5);
      // The draft is gone after a successful submit.
      const view = await call("view_po_draft", {}, aliceToken);
      expect(
        (view.structuredContent as { draft: { lineCount: number } }).draft
          .lineCount,
      ).toBe(0);
      // And the PO is a real one: list_purchase_orders finds it.
      const listed = await call(
        "list_purchase_orders",
        { status: "draft" },
        aliceToken,
      );
      expect(listed.isError).toBeUndefined();
      const pos = (
        listed.structuredContent as {
          purchaseOrders: { poNumber: string }[];
        }
      ).purchaseOrders;
      expect(pos.map((p) => p.poNumber)).toContain(po.poNumber);
    });

    it("submit_po_draft with an empty draft is refused", async () => {
      const res = await call("submit_po_draft", {}, aliceToken);
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toContain("draft is empty");
    });

    it("clear_po_draft empties the draft", async () => {
      const added = await call(
        "add_to_po_draft",
        { supplierId: SUPPLIER_A1, productId: SOFA, quantity: 1, unitCost: 100 },
        aliceToken,
      );
      expect(added.isError).toBeUndefined();
      const cleared = await call("clear_po_draft", {}, aliceToken);
      expect(cleared.isError).toBeUndefined();
      expect(
        (cleared.structuredContent as { cleared: boolean }).cleared,
      ).toBe(true);
      const view = await call("view_po_draft", {}, aliceToken);
      expect(
        (view.structuredContent as { draft: { lineCount: number } }).draft
          .lineCount,
      ).toBe(0);
    });
  },
);
