import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  callTool,
  callToolConfirmed,
  callToolModern,
  discover,
  memberRow,
  mintToken,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import {
  MAX_CSV_CHARS,
  MAX_CSV_ROWS,
  parsePriceListCsv,
  splitIntoBatches,
  type PriceListRow,
} from "../src/csv";
import {
  decodePoCursor,
  decodeProductCursor,
  encodePoCursor,
  encodeProductCursor,
  suggestedOrderQty,
} from "../src/inventory";
import {
  ORDER_IMPORTS_QUEUE,
  type PriceImportMessage,
} from "../src/imports";

// Step 21 (M3) tests: the inventory tools end to end.
//
// Part 1 (no database): the price-list CSV parser, the keyset
// cursors, and the suggested-order-quantity rule.
//
// Part 2 (live worker, local D1, no Neon — premise tests, skipped in
// the full run): the tools fail cleanly when Neon is not configured.
//
// Part 3 (real test database — skipped until NEON_TEST_URL is passed):
// the tools against the M2 seed, copied in-test into Alice's org
// (Company A) and Bob's org (Company B): reads against the seeded
// stock, staff-vs-manager enforcement on every write, cross-tenant
// isolation, the PO lifecycle, the purchase_receipt bump, and the
// price-list import through the queue consumer.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

let discovery: Discovery;
let rpcId = 100;
const rpc = () => rpcId++;

const PRICE_HEADER =
  "sku,name,category,supplier_name,unit_cost,sale_price,reorder_point";

describe("parsePriceListCsv — pure, no database", () => {
  it("parses a small CSV with quoted fields and \\r\\n endings", () => {
    const parsed = parsePriceListCsv(
      PRICE_HEADER +
        "\r\n" +
        '"SOFA-001","Three-Seater, Grey",Furniture,Karachi Timber,45000,65000,3\r\n' +
        "LAMP-009,Desk Lamp,Lighting,,2200,3600,4\r\n",
    );
    expect(parsed.failed).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({
      rowNumber: 1,
      sku: "SOFA-001",
      name: "Three-Seater, Grey",
      category: "Furniture",
      supplierName: "Karachi Timber",
      unitCost: 45000,
      salePrice: 65000,
      reorderPoint: 3,
    });
    expect(parsed.rows[1].supplierName).toBeNull();
    expect(parsed.rows[1].rowNumber).toBe(2);
  });

  it("treats empty optional cells as null (no change on upsert)", () => {
    const parsed = parsePriceListCsv(
      PRICE_HEADER + "\nSKU-1,Widget,,,,,\n",
    );
    expect(parsed.failed).toEqual([]);
    expect(parsed.rows[0]).toEqual({
      rowNumber: 1,
      sku: "SKU-1",
      name: "Widget",
      category: null,
      supplierName: null,
      unitCost: null,
      salePrice: null,
      reorderPoint: null,
    });
  });

  it("refuses a wrong header", () => {
    expect(() =>
      parsePriceListCsv("sku,name,price\nSKU-1,Widget,100\n"),
    ).toThrow("Wrong CSV header");
  });

  it("refuses an empty CSV and a header with no rows", () => {
    expect(() => parsePriceListCsv("")).toThrow("empty");
    expect(() => parsePriceListCsv(PRICE_HEADER + "\n")).toThrow(
      "no product rows",
    );
  });

  it("records shape-invalid rows as failures instead of throwing", () => {
    const parsed = parsePriceListCsv(
      PRICE_HEADER +
        "\n" +
        ",Widget,Hardware,,,100,5\n" +
        "SKU-2,,Hardware,,,100,5\n" +
        "SKU-3,Widget,Hardware,,abc,100,5\n" +
        "SKU-4,Widget,Hardware,,-5,100,5\n" +
        "SKU-5,Widget,Hardware,,,100,2.5\n" +
        "SKU-6,Widget\n" +
        "SKU-7,Widget,Hardware,,100,150,5\n",
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].sku).toBe("SKU-7");
    expect(parsed.failed.map((f) => f.rowNumber)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parsed.failed[0].reason).toContain("sku is empty");
    expect(parsed.failed[1].reason).toContain("name is empty");
    expect(parsed.failed[2].reason).toContain('unit_cost "abc"');
    expect(parsed.failed[3].reason).toContain('unit_cost "-5"');
    expect(parsed.failed[4].reason).toContain('reorder_point "2.5"');
    expect(parsed.failed[5].reason).toContain("expected 7");
  });

  it("refuses more than 500 rows and more than 100k characters", () => {
    const many =
      PRICE_HEADER +
      "\n" +
      Array.from({ length: MAX_CSV_ROWS + 1 }, () => "A,B,,,,,").join("\n");
    expect(() => parsePriceListCsv(many)).toThrow("Too many rows");
    const big = PRICE_HEADER + "\n" + "A".repeat(MAX_CSV_CHARS);
    expect(() => parsePriceListCsv(big)).toThrow("too long");
  });

  it("splits price rows into batches of 50", () => {
    const rows: PriceListRow[] = Array.from({ length: 120 }, (_, i) => ({
      rowNumber: i + 1,
      sku: `SKU-${i}`,
      name: "Widget",
      category: null,
      supplierName: null,
      unitCost: null,
      salePrice: null,
      reorderPoint: null,
    }));
    const batches = splitIntoBatches(rows);
    expect(batches).toHaveLength(3);
    expect(batches[0]).toHaveLength(50);
    expect(batches[2]).toHaveLength(20);
  });
});

describe("inventory cursors and reorder math — pure, no database", () => {
  it("round-trips (name, id) through the product cursor", () => {
    const id = "aaaaaaaa-0000-4000-8000-000000000101";
    const cursor = encodeProductCursor("Three-Seater Sofa", id);
    expect(decodeProductCursor(cursor)).toEqual({
      name: "Three-Seater Sofa",
      id,
    });
  });

  it("rejects a garbage product cursor and a tampered one", () => {
    expect(() => decodeProductCursor("not-a-cursor")).toThrow(
      "Invalid page cursor",
    );
    const tampered = Buffer.from(
      JSON.stringify({ n: "", id: "nope" }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeProductCursor(tampered)).toThrow(
      "Invalid page cursor",
    );
  });

  it("round-trips (created_at, id) through the PO cursor", () => {
    const id = "aaaaaaaa-0000-4000-8000-000000000301";
    const cursor = encodePoCursor("2026-12-07T00:00:00.000Z", id);
    expect(decodePoCursor(cursor)).toEqual({
      createdAt: "2026-12-07T00:00:00.000Z",
      id,
    });
    expect(() => decodePoCursor("garbage")).toThrow("Invalid page cursor");
  });

  it("suggests an order quantity that clears the reorder point", () => {
    expect(suggestedOrderQty(1, 3)).toBe(4);
    expect(suggestedOrderQty(0, 2)).toBe(3);
    expect(suggestedOrderQty(5, 5)).toBe(3);
    expect(suggestedOrderQty(10, 20)).toBe(20);
    expect(suggestedOrderQty(0, 0)).toBe(1);
  });
});

describe("inventory tools without Neon (live worker, local D1)", () => {
  beforeAll(async () => {
    if (!discovery) discovery = await discover();
  });

  it.skipIf(hasRealDb)("list_products fails cleanly — not a crash — when Neon is not configured", async () => {
    const alice = await signUp(
      "alice-inventory-no-neon@example.com",
      "Alice Inventory No Neon",
    );
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callTool("list_products", {}, rpc(), token),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("get_inventory_summary fails cleanly without Neon", async () => {
    const alice = await signUp(
      "alice-summary-no-neon@example.com",
      "Alice Summary No Neon",
    );
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callTool("get_inventory_summary", {}, rpc(), token),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Neon is not configured");
  });
});

// ---------------------------------------------------------------------------
// Real-database tests — SKIPPED until a test database exists (see the
// header comment). The M2 seed is copied in-test into Alice's org
// (Company A) and Bob's org (Company B): the seed file sets the tenant
// itself, so it runs inside one explicit transaction here.
// ---------------------------------------------------------------------------

describe.skipIf(!hasRealDb)(
  "inventory tools against a real test database (needs NEON_TEST_URL)",
  () => {
    // Fixed UUIDs from db/seed/inventory-seed.sql (Company A).
    const SUPPLIER_A1 = "aaaaaaaa-0000-4000-8000-000000000001";
    const SOFA = "aaaaaaaa-0000-4000-8000-000000000101";
    const BED = "aaaaaaaa-0000-4000-8000-000000000102";
    const DIN = "aaaaaaaa-0000-4000-8000-000000000103";
    const CHAIR = "aaaaaaaa-0000-4000-8000-000000000105";
    const HINGE = "aaaaaaaa-0000-4000-8000-000000000106";
    const HANDLE = "aaaaaaaa-0000-4000-8000-000000000107";
    const SCREW = "aaaaaaaa-0000-4000-8000-000000000108";
    const BULB = "aaaaaaaa-0000-4000-8000-000000000111";
    const MATTRESS = "aaaaaaaa-0000-4000-8000-000000000112";
    const PO_DRAFT = "aaaaaaaa-0000-4000-8000-000000000301";
    const PO_SENT = "aaaaaaaa-0000-4000-8000-000000000302";
    const PO_RECEIVED = "aaaaaaaa-0000-4000-8000-000000000303";
    const LINE_DRAFT_SOFA = "aaaaaaaa-0000-4000-8000-000000000401";
    const LINE_SENT_HANDLE = "aaaaaaaa-0000-4000-8000-000000000403";
    // Fixed UUIDs from the seed (Company B).
    const SUPPLIER_B1 = "bbbbbbbb-0000-4000-8000-000000000001";

    let aliceToken: string;
    let bobToken: string;
    let carolToken: string;
    let aliceId: string;
    let bobId: string;
    let aliceOrg: string;
    let bobOrg: string;

    async function call(
      name: string,
      args: Record<string, unknown>,
      token: string,
    ) {
      return toolResult(await callTool(name, args, rpc(), token));
    }

    async function callConfirmed(
      name: string,
      args: Record<string, unknown>,
      token: string,
    ) {
      return toolResult(await callToolConfirmed(name, args, rpc(), token));
    }

    async function deliver(
      queueName: string,
      messages: PriceImportMessage[],
    ): Promise<{ retry: boolean; ackAll: boolean }> {
      const batch = createMessageBatch(
        queueName,
        messages.map((body, i) => ({
          id: `test-${queueName}-${i}`,
          timestamp: new Date(),
          attempts: 1,
          body,
        })),
      );
      const ctx = createExecutionContext();
      const worker = (await import("../src/index")).default;
      await worker.queue(batch, env);
      const result = await getQueueResult(batch, ctx);
      return {
        retry: result.retryBatch.retry || result.retryMessages.length > 0,
        ackAll: result.ackAll,
      };
    }

    beforeAll(async () => {
      if (!discovery) discovery = await discover();
      const alice = await signUp("alice-inventory@example.com", "Alice Inventory");
      aliceId = alice.id;
      aliceToken = await mintToken(discovery, alice.id);
      const bob = await signUp("bob-inventory@example.com", "Bob Inventory");
      bobId = bob.id;
      bobToken = await mintToken(discovery, bob.id);
      const carol = await signUp("carol-inventory@example.com", "Carol Inventory");
      // Make Carol a *member* of Alice's company (auth.test.ts pattern):
      // drop Carol's personal membership + company, add her to Alice's
      // company as member.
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
      const bobMembership = await memberRow(bob.id);
      expect(bobMembership?.role).toBe("admin");
      bobOrg = bobMembership!.organization_id;

      // Copy the M2 seed into Alice's org (Company A) and Bob's org
      // (Company B) in one transaction, so the seed's set_config calls
      // — transaction-local — survive across its statements.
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
          .replaceAll("org_inventory_demo_b", bobOrg);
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

    // ---- Reads against the seeded stock (run before any write) ----

    it("list_products returns the 12 seeded products with derived stock", async () => {
      const res = await call("list_products", {}, aliceToken);
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        products: {
          id: string;
          sku: string;
          onHand: number;
          status: string;
          stockValue: number;
        }[];
        nextCursor: string | null;
      };
      expect(out.products).toHaveLength(12);
      expect(out.nextCursor).toBeNull();
      const bySku = new Map(out.products.map((p) => [p.sku, p]));
      expect(bySku.get("SOFA-3S-001")).toMatchObject({
        onHand: 4,
        status: "ok",
      });
      expect(bySku.get("MATTRESS-012")).toMatchObject({
        onHand: 0,
        status: "out",
      });
      expect(bySku.get("BED-DBL-002")).toMatchObject({
        onHand: 1,
        status: "low",
      });
      expect(bySku.get("HINGE-SS-006")).toMatchObject({
        onHand: 53,
        status: "ok",
      });
    });

    it("list_products filters by category, supplier and lowStockOnly, and pages by keyset", async () => {
      const furniture = await call(
        "list_products",
        { category: "Furniture" },
        aliceToken,
      );
      expect(
        (furniture.structuredContent as { products: unknown[] }).products,
      ).toHaveLength(6);
      const low = await call(
        "list_products",
        { lowStockOnly: true },
        aliceToken,
      );
      expect(
        (low.structuredContent as { products: unknown[] }).products,
      ).toHaveLength(7);
      const bySupplier = await call(
        "list_products",
        { supplierId: SUPPLIER_A1 },
        aliceToken,
      );
      expect(
        (bySupplier.structuredContent as { products: unknown[] }).products,
      ).toHaveLength(4);

      const first = await call("list_products", { limit: 5 }, aliceToken);
      const firstOut = first.structuredContent as {
        products: { sku: string }[];
        nextCursor: string | null;
      };
      expect(firstOut.products).toHaveLength(5);
      expect(firstOut.nextCursor).not.toBeNull();
      const second = await call(
        "list_products",
        { limit: 5, cursor: firstOut.nextCursor },
        aliceToken,
      );
      const secondOut = second.structuredContent as {
        products: { sku: string }[];
        nextCursor: string | null;
      };
      expect(secondOut.products).toHaveLength(5);
      expect(secondOut.nextCursor).not.toBeNull();
      const third = await call(
        "list_products",
        { limit: 5, cursor: secondOut.nextCursor },
        aliceToken,
      );
      const thirdOut = third.structuredContent as {
        products: { sku: string }[];
        nextCursor: string | null;
      };
      expect(thirdOut.products).toHaveLength(2);
      expect(thirdOut.nextCursor).toBeNull();
      const seen = new Set([
        ...firstOut.products.map((p) => p.sku),
        ...secondOut.products.map((p) => p.sku),
        ...thirdOut.products.map((p) => p.sku),
      ]);
      expect(seen.size).toBe(12);
    });

    it("get_product returns the product, its stock and recent movements", async () => {
      const res = await call("get_product", { productId: MATTRESS }, aliceToken);
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        product: { sku: string; onHand: number; status: string };
        movements: { type: string; quantity: number }[];
      };
      expect(out.product.sku).toBe("MATTRESS-012");
      expect(out.product.onHand).toBe(0);
      expect(out.product.status).toBe("out");
      expect(out.movements.length).toBeGreaterThan(0);
      // Most recent first: the two sales, then the receipt that filled it.
      expect(out.movements[0].type).toBe("sale");
      const receipt = out.movements.find((m) => m.type === "purchase_receipt");
      expect(receipt).toBeDefined();
      expect(receipt!.quantity).toBe(3);
    });

    it("get_stock_level reports on hand, reorder point, status and value", async () => {
      const res = await call(
        "get_stock_level",
        { productId: BED },
        aliceToken,
      );
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        stock: {
          sku: string;
          onHand: number;
          reorderPoint: number;
          status: string;
          stockValue: number;
        };
      };
      expect(out.stock).toMatchObject({
        sku: "BED-DBL-002",
        onHand: 1,
        reorderPoint: 2,
        status: "low",
        stockValue: 32000,
      });
    });

    it("list_low_stock matches the seeded data: 6 low, 1 out", async () => {
      const res = await call("list_low_stock", {}, aliceToken);
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        items: {
          sku: string;
          onHand: number;
          reorderPoint: number;
          status: string;
          suggestedQty: number;
        }[];
        count: number;
      };
      expect(out.count).toBe(7);
      const bySku = new Map(out.items.map((i) => [i.sku, i]));
      expect(bySku.get("MATTRESS-012")).toMatchObject({
        onHand: 0,
        status: "out",
        suggestedQty: 3,
      });
      expect(bySku.get("BED-DBL-002")).toMatchObject({
        onHand: 1,
        status: "low",
        // Suggested: max(1, 2 - 1 + ceil(2 / 2)) = 2.
        suggestedQty: 2,
      });
      expect(bySku.get("HANDLE-BR-007")).toMatchObject({
        onHand: 25,
        status: "low",
      });
      expect(out.items.filter((i) => i.status === "low")).toHaveLength(6);
      expect(out.items.filter((i) => i.status === "out")).toHaveLength(1);
    });

    it("get_inventory_summary reports the seeded KPIs", async () => {
      const res = await call("get_inventory_summary", {}, aliceToken);
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        totalSkus: number;
        lowStockCount: number;
        outOfStockCount: number;
        stockValue: number;
        openPoCount: number;
        pendingApprovalCount: number;
      };
      expect(out).toMatchObject({
        totalSkus: 12,
        lowStockCount: 6,
        outOfStockCount: 1,
        stockValue: 442710,
        openPoCount: 2,
        pendingApprovalCount: 0,
      });
    });

    it("list_suppliers and get_supplier show the seeded suppliers", async () => {
      const list = await call("list_suppliers", {}, aliceToken);
      const suppliers = (
        list.structuredContent as {
          suppliers: { id: string; name: string }[];
        }
      ).suppliers;
      expect(suppliers.map((s) => s.name).sort()).toEqual([
        "Karachi Timber & Hardware",
        "Lahore Furniture Supplies",
      ]);
      const res = await call(
        "get_supplier",
        { supplierId: SUPPLIER_A1 },
        aliceToken,
      );
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        supplier: { name: string };
        products: { sku: string }[];
        openPos: { poNumber: string; status: string }[];
      };
      expect(out.supplier.name).toBe("Karachi Timber & Hardware");
      expect(out.products).toHaveLength(4);
      expect(out.openPos).toHaveLength(1);
      expect(out.openPos[0]).toMatchObject({
        poNumber: "PO-2026-001",
        status: "draft",
      });
    });

    it("list_purchase_orders filters by status and pages", async () => {
      const all = await call("list_purchase_orders", {}, aliceToken);
      expect(
        (all.structuredContent as { purchaseOrders: unknown[] })
          .purchaseOrders,
      ).toHaveLength(3);
      const drafts = await call(
        "list_purchase_orders",
        { status: "draft" },
        aliceToken,
      );
      const draftPos = (
        drafts.structuredContent as {
          purchaseOrders: { poNumber: string }[];
        }
      ).purchaseOrders;
      expect(draftPos).toHaveLength(1);
      expect(draftPos[0].poNumber).toBe("PO-2026-001");
      const received = await call(
        "list_purchase_orders",
        { status: "received" },
        aliceToken,
      );
      expect(
        (received.structuredContent as { purchaseOrders: unknown[] })
          .purchaseOrders,
      ).toHaveLength(1);
      const first = await call(
        "list_purchase_orders",
        { limit: 2 },
        aliceToken,
      );
      const firstOut = first.structuredContent as {
        purchaseOrders: { poNumber: string }[];
        nextCursor: string | null;
      };
      expect(firstOut.purchaseOrders).toHaveLength(2);
      expect(firstOut.nextCursor).not.toBeNull();
      const second = await call(
        "list_purchase_orders",
        { limit: 2, cursor: firstOut.nextCursor },
        aliceToken,
      );
      const secondOut = second.structuredContent as {
        purchaseOrders: { poNumber: string }[];
        nextCursor: string | null;
      };
      expect(secondOut.purchaseOrders).toHaveLength(1);
      expect(secondOut.nextCursor).toBeNull();
    });

    it("get_purchase_order shows the received PO with its lines", async () => {
      const res = await call(
        "get_purchase_order",
        { poId: PO_RECEIVED },
        aliceToken,
      );
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        purchaseOrder: {
          poNumber: string;
          status: string;
          supplierName: string;
          total: number;
          lines: {
            productSku: string;
            quantity: number;
            receivedQty: number;
          }[];
        };
      };
      expect(out.purchaseOrder).toMatchObject({
        poNumber: "PO-2026-003",
        status: "received",
        supplierName: "Karachi Timber & Hardware",
        total: 110000,
      });
      expect(out.purchaseOrder.lines).toHaveLength(2);
      const bySku = new Map(
        out.purchaseOrder.lines.map((l) => [l.productSku, l]),
      );
      expect(bySku.get("MATTRESS-012")).toMatchObject({
        quantity: 3,
        receivedQty: 3,
      });
      expect(bySku.get("DIN-TBL-003")).toMatchObject({
        quantity: 2,
        receivedQty: 2,
      });
    });

    // ---- Cross-tenant isolation ----

    it("one company never sees another's data", async () => {
      const bobProducts = await call("list_products", {}, bobToken);
      const bobList = (
        bobProducts.structuredContent as {
          products: { sku: string }[];
        }
      ).products;
      expect(bobList.map((p) => p.sku).sort()).toEqual([
        "FOLDER-104",
        "NOTE-A5-101",
        "PEN-BLK-102",
        "STAPLER-103",
        "TAPE-105",
      ]);
      expect(bobList.map((p) => p.sku)).not.toContain("SOFA-3S-001");

      const bobGet = await call("get_product", { productId: SOFA }, bobToken);
      expect(bobGet.isError).toBe(true);
      expect(bobGet.content?.[0]?.text).toContain("not found");

      const bobSuppliers = await call("list_suppliers", {}, bobToken);
      expect(
        (
          bobSuppliers.structuredContent as {
            suppliers: { name: string }[];
          }
        ).suppliers.map((s) => s.name),
      ).toEqual(["Rawalpindi Office Supplies"]);
      const bobGetSupplier = await call(
        "get_supplier",
        { supplierId: SUPPLIER_A1 },
        bobToken,
      );
      expect(bobGetSupplier.isError).toBe(true);

      const bobPos = await call("list_purchase_orders", {}, bobToken);
      expect(
        (bobPos.structuredContent as { purchaseOrders: unknown[] })
          .purchaseOrders,
      ).toHaveLength(1);
      const bobGetPo = await call(
        "get_purchase_order",
        { poId: PO_DRAFT },
        bobToken,
      );
      expect(bobGetPo.isError).toBe(true);
      expect(bobGetPo.content?.[0]?.text).toContain("not found");

      const bobLow = await call("list_low_stock", {}, bobToken);
      const bobLowOut = bobLow.structuredContent as {
        items: { sku: string }[];
        count: number;
      };
      expect(bobLowOut.count).toBe(1);
      expect(bobLowOut.items[0].sku).toBe("FOLDER-104");

      const bobSummary = await call("get_inventory_summary", {}, bobToken);
      expect(bobSummary.structuredContent).toMatchObject({
        totalSkus: 5,
        lowStockCount: 1,
        outOfStockCount: 0,
        openPoCount: 1,
        pendingApprovalCount: 0,
      });

      // And Alice never sees Bob's rows either.
      const aliceProducts = await call("list_products", {}, aliceToken);
      expect(
        (aliceProducts.structuredContent as { products: { sku: string }[] })
          .products.map((p) => p.sku),
      ).not.toContain("NOTE-A5-101");
    });

    // ---- Staff vs manager enforcement ----

    it("members get a clear error on every manager-only tool", async () => {
      const cases: [string, Record<string, unknown>][] = [
        [
          "create_product",
          { sku: "FORBIDDEN-001", name: "Forbidden Widget" },
        ],
        ["update_product", { productId: SOFA, salePrice: 1 }],
        ["create_supplier", { name: "Forbidden Supplier" }],
        ["update_supplier", { supplierId: SUPPLIER_A1, leadTimeDays: 1 }],
        [
          "adjust_stock",
          { productId: SOFA, quantity: -1, reason: "test" },
        ],
        ["approve_purchase_order", { poId: PO_DRAFT }],
        ["send_purchase_order", { poId: PO_DRAFT }],
        ["cancel_purchase_order", { poId: PO_DRAFT }],
        [
          "bulk_import_price_list",
          { csv: PRICE_HEADER + "\nSKU-1,Widget,,,,,\n" },
        ],
        ["get_import_status", { importId: "11111111-1111-4111-8111-111111111111" }],
      ];
      for (const [tool, args] of cases) {
        const res = await callConfirmed(tool, args, carolToken);
        expect(res.isError, tool).toBe(true);
        expect(res.content?.[0]?.text, tool).toContain("Forbidden");
        expect(res.content?.[0]?.text, tool).toContain('"member"');
        expect(res.structuredContent, tool).toBeUndefined();
      }
    });

    it("staff can use staff+ tools: list, and record a movement", async () => {
      const list = await call("list_products", {}, carolToken);
      expect(list.isError).toBeUndefined();
      expect(
        (list.structuredContent as { products: unknown[] }).products,
      ).toHaveLength(12);
      // Step 21 (M6) — a sale takes stock out, so it asks for
      // confirmation first (two-call flow); the confirmed call lands.
      const res = await callConfirmed(
        "record_stock_movement",
        { productId: CHAIR, type: "sale", quantity: 1 },
        carolToken,
      );
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        movement: { type: string; quantity: number };
      };
      expect(out.movement).toMatchObject({ type: "sale", quantity: -1 });
      const stock = await call(
        "get_stock_level",
        { productId: CHAIR },
        aliceToken,
      );
      expect(
        (stock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(3);
    });

    // ---- Writes ----

    it("create_product enforces a unique SKU per company, and update_product edits it", async () => {
      const created = await callConfirmed(
        "create_product",
        {
          sku: "TEST-WIDGET-001",
          name: "Test Widget",
          category: "Hardware",
          unitCost: 100,
          salePrice: 150,
          reorderPoint: 5,
        },
        aliceToken,
      );
      expect(created.isError).toBeUndefined();
      const product = (
        created.structuredContent as {
          product: { id: string; sku: string; salePrice: number };
        }
      ).product;
      expect(product.sku).toBe("TEST-WIDGET-001");

      const duplicate = await callConfirmed(
        "create_product",
        { sku: "TEST-WIDGET-001", name: "Test Widget Again" },
        aliceToken,
      );
      expect(duplicate.isError).toBe(true);
      expect(duplicate.content?.[0]?.text).toContain("already exists");

      // Step 21 (M6) — a price change asks for confirmation first:
      // the first call returns input_required and changes nothing,
      // the confirmed call performs the update. (A modern call: the
      // legacy shim cannot carry an elicitation form.)
      const firstPrice = toolResult(
        await callToolModern(
          "update_product",
          { productId: product.id, salePrice: 175, reorderPoint: 8 },
          rpc(),
          aliceToken,
        ),
      );
      expect(firstPrice.isError).toBeUndefined();
      expect(firstPrice.resultType).toBe("input_required");
      const stillOld = await call(
        "get_product",
        { productId: product.id },
        aliceToken,
      );
      expect(
        (stillOld.structuredContent as { product: { salePrice: number } })
          .product.salePrice,
      ).toBe(150);
      const updated = await callConfirmed(
        "update_product",
        { productId: product.id, salePrice: 175, reorderPoint: 8 },
        aliceToken,
      );
      expect(updated.isError).toBeUndefined();
      expect(
        (updated.structuredContent as { product: { salePrice: number; reorderPoint: number } })
          .product,
      ).toMatchObject({ salePrice: 175, reorderPoint: 8 });

      const missing = await call(
        "update_product",
        {
          productId: "11111111-1111-4111-8111-111111111111",
          salePrice: 1,
        },
        aliceToken,
      );
      expect(missing.isError).toBe(true);
      expect(missing.content?.[0]?.text).toContain("not found");
    });

    it("create_supplier and update_supplier work for managers", async () => {
      const created = await call(
        "create_supplier",
        {
          name: "Test Supplier",
          contactName: "Test Contact",
          paymentTerms: "Net 7",
          leadTimeDays: 4,
        },
        aliceToken,
      );
      expect(created.isError).toBeUndefined();
      const supplier = (
        created.structuredContent as {
          supplier: { id: string; name: string };
        }
      ).supplier;
      expect(supplier.name).toBe("Test Supplier");
      const updated = await call(
        "update_supplier",
        { supplierId: supplier.id, leadTimeDays: 9 },
        aliceToken,
      );
      expect(updated.isError).toBeUndefined();
      expect(
        (updated.structuredContent as { supplier: { leadTimeDays: number } })
          .supplier.leadTimeDays,
      ).toBe(9);
    });

    it("record_stock_movement writes the ledger and refuses bad movements", async () => {
      // Step 21 (M6) — a sale takes stock out, so it asks for
      // confirmation first: the first call returns input_required and
      // the stock is unchanged; the confirmed call lands as -2.
      // (A modern call: the legacy shim cannot carry an elicitation
      // form.)
      const firstSale = toolResult(
        await callToolModern(
          "record_stock_movement",
          { productId: SOFA, type: "sale", quantity: 2 },
          rpc(),
          aliceToken,
        ),
      );
      expect(firstSale.isError).toBeUndefined();
      expect(firstSale.resultType).toBe("input_required");
      const beforeSale = await call(
        "get_stock_level",
        { productId: SOFA },
        aliceToken,
      );
      expect(
        (beforeSale.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(4);
      // A sale of 2 on the sofa (4 on hand) lands as -2.
      const sale = await callConfirmed(
        "record_stock_movement",
        { productId: SOFA, type: "sale", quantity: 2 },
        aliceToken,
      );
      expect(sale.isError).toBeUndefined();
      const stock = await call(
        "get_stock_level",
        { productId: SOFA },
        aliceToken,
      );
      expect(
        (stock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(2);

      // A sale bigger than the stock is refused, not written.
      const tooBig = await call(
        "record_stock_movement",
        { productId: SOFA, type: "sale", quantity: 99 },
        aliceToken,
      );
      expect(tooBig.isError).toBe(true);
      expect(tooBig.content?.[0]?.text).toContain("Not enough stock");

      // Damage and adjustment need a reason.
      const damageNoReason = await call(
        "record_stock_movement",
        { productId: SOFA, type: "damage", quantity: 1 },
        aliceToken,
      );
      expect(damageNoReason.isError).toBe(true);
      expect(damageNoReason.content?.[0]?.text).toContain("needs a reason");
      const adjustNoReason = await call(
        "record_stock_movement",
        { productId: SOFA, type: "adjustment", quantity: -1 },
        aliceToken,
      );
      expect(adjustNoReason.isError).toBe(true);
      expect(adjustNoReason.content?.[0]?.text).toContain("needs a reason");

      // A receipt against a draft PO line is refused.
      const draftReceipt = await call(
        "record_stock_movement",
        {
          productId: SOFA,
          type: "purchase_receipt",
          quantity: 1,
          poLineId: LINE_DRAFT_SOFA,
        },
        aliceToken,
      );
      expect(draftReceipt.isError).toBe(true);
      expect(draftReceipt.content?.[0]?.text).toContain("is draft");

      // A receipt bigger than the line's remaining quantity is refused.
      const overReceipt = await call(
        "record_stock_movement",
        {
          productId: HANDLE,
          type: "purchase_receipt",
          quantity: 21,
          poLineId: LINE_SENT_HANDLE,
        },
        aliceToken,
      );
      expect(overReceipt.isError).toBe(true);
      expect(overReceipt.content?.[0]?.text).toContain("only has 20 unit(s) left");

      // A valid receipt bumps the line's received_qty and the stock.
      const receipt = await call(
        "record_stock_movement",
        {
          productId: HANDLE,
          type: "purchase_receipt",
          quantity: 5,
          poLineId: LINE_SENT_HANDLE,
        },
        aliceToken,
      );
      expect(receipt.isError).toBeUndefined();
      const receiptOut = receipt.structuredContent as {
        poLine: { receivedQty: number; quantity: number };
        poStatus: string;
      };
      expect(receiptOut.poLine).toMatchObject({
        receivedQty: 5,
        quantity: 20,
      });
      expect(receiptOut.poStatus).toBe("sent");
      const handleStock = await call(
        "get_stock_level",
        { productId: HANDLE },
        aliceToken,
      );
      expect(
        (handleStock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(30);
    });

    it(
      "adjust_stock corrects the count with a mandatory reason",
      async () => {
        // Step 21 (M7 rebuild) — the write rate limit: Alice has
        // already made 19 write calls in this minute (8 in
        // create/update_product, 2 in create/update_supplier, 9 in
        // record_stock_movement), and the limit is 20 write calls
        // per user per 60s fixed window (src/user-state.ts,
        // SECURITY.md R10). The confirmed adjust_stock call would be
        // hit 21 and be refused — the product working as designed,
        // not a bug. Wait out the window so this test and the PO
        // lifecycle, cancel, and bulk-import tests that follow (18
        // more writes, 20 total in the fresh window) run inside the
        // limit. The 61s sleep guarantees the fixed window has reset
        // no matter how fast the earlier tests ran; the per-test
        // timeout covers the wait. Every assertion below is unchanged.
        await new Promise((resolve) => setTimeout(resolve, 61_000));
        const res = await callConfirmed(
          "adjust_stock",
          { productId: SCREW, quantity: -2, reason: "Count fix after audit" },
          aliceToken,
        );
        expect(res.isError).toBeUndefined();
        const out = res.structuredContent as {
          movement: { type: string; quantity: number; reason: string };
        };
        expect(out.movement).toMatchObject({
          type: "adjustment",
          quantity: -2,
          reason: "Count fix after audit",
        });
        const stock = await call(
          "get_stock_level",
          { productId: SCREW },
          aliceToken,
        );
        expect(
          (stock.structuredContent as { stock: { onHand: number } }).stock
            .onHand,
        ).toBe(8);
      },
      180_000,
    );

    it("the PO lifecycle: draft → lines → submit → approve → send → receive", async () => {
      const created = await call(
        "create_purchase_order",
        {
          supplierId: SUPPLIER_A1,
          notes: "Test lifecycle PO",
          lines: [
            { productId: HINGE, quantity: 5, unitCost: 450 },
            { productId: BULB, quantity: 10, unitCost: 320 },
          ],
        },
        aliceToken,
      );
      expect(created.isError).toBeUndefined();
      const po = (
        created.structuredContent as {
          purchaseOrder: {
            id: string;
            poNumber: string;
            status: string;
            total: number;
            lines: { id: string; productSku: string }[];
          };
        }
      ).purchaseOrder;
      expect(po.status).toBe("draft");
      expect(po.poNumber).toMatch(/^PO-\d{8}-\d{4}$/);
      expect(po.total).toBe(5450);
      expect(po.lines).toHaveLength(2);
      const hingeLine = po.lines.find((l) => l.productSku === "HINGE-SS-006")!;
      const bulbLine = po.lines.find((l) => l.productSku === "BULB-LED-011")!;
      expect(hingeLine).toBeDefined();
      expect(bulbLine).toBeDefined();

      // Lines can change while the PO is a draft.
      const added = await call(
        "add_po_line",
        { poId: po.id, productId: SCREW, quantity: 4, unitCost: 600 },
        aliceToken,
      );
      expect(added.isError).toBeUndefined();
      const addedLine = (
        added.structuredContent as { line: { id: string } }
      ).line;
      const updatedLine = await call(
        "update_po_line",
        { lineId: addedLine.id, quantity: 6 },
        aliceToken,
      );
      expect(updatedLine.isError).toBeUndefined();
      expect(
        (updatedLine.structuredContent as { line: { quantity: number; lineTotal: number } })
          .line,
      ).toMatchObject({ quantity: 6, lineTotal: 3600 });
      const removed = await call(
        "remove_po_line",
        { lineId: addedLine.id },
        aliceToken,
      );
      expect(removed.isError).toBeUndefined();
      const afterEdit = await call(
        "get_purchase_order",
        { poId: po.id },
        aliceToken,
      );
      expect(
        (afterEdit.structuredContent as {
          purchaseOrder: { lines: unknown[]; total: number };
        }).purchaseOrder,
      ).toMatchObject({ total: 5450 });
      expect(
        (afterEdit.structuredContent as {
          purchaseOrder: { lines: unknown[] };
        }).purchaseOrder.lines,
      ).toHaveLength(2);

      // Submit, then line edits are refused.
      const submitted = await call(
        "submit_po_for_approval",
        { poId: po.id },
        aliceToken,
      );
      expect(submitted.isError).toBeUndefined();
      expect(
        (submitted.structuredContent as { purchaseOrder: { status: string } })
          .purchaseOrder.status,
      ).toBe("pending_approval");
      const lateEdit = await call(
        "add_po_line",
        { poId: po.id, productId: SCREW, quantity: 1, unitCost: 600 },
        aliceToken,
      );
      expect(lateEdit.isError).toBe(true);
      expect(lateEdit.content?.[0]?.text).toContain("still a draft");

      // A member cannot approve; a manager can (confirmed).
      const memberApprove = await callConfirmed(
        "approve_purchase_order",
        { poId: po.id },
        carolToken,
      );
      expect(memberApprove.isError).toBe(true);
      expect(memberApprove.content?.[0]?.text).toContain("Forbidden");
      const approved = await callConfirmed(
        "approve_purchase_order",
        { poId: po.id },
        aliceToken,
      );
      expect(approved.isError).toBeUndefined();
      const approvedPo = (
        approved.structuredContent as {
          purchaseOrder: { status: string; approvedBy: string };
        }
      ).purchaseOrder;
      expect(approvedPo.status).toBe("approved");
      expect(approvedPo.approvedBy).toBe(aliceId);

      const sent = await call(
        "send_purchase_order",
        { poId: po.id },
        aliceToken,
      );
      expect(sent.isError).toBeUndefined();
      expect(
        (sent.structuredContent as { purchaseOrder: { status: string } })
          .purchaseOrder.status,
      ).toBe("sent");

      // A partial delivery keeps the PO sent and bumps stock.
      const partial = await call(
        "receive_purchase_order",
        {
          poId: po.id,
          receipts: [{ lineId: hingeLine.id, quantity: 2 }],
        },
        aliceToken,
      );
      expect(partial.isError).toBeUndefined();
      const partialPo = (
        partial.structuredContent as {
          purchaseOrder: {
            status: string;
            lines: { productSku: string; receivedQty: number }[];
          };
        }
      ).purchaseOrder;
      expect(partialPo.status).toBe("sent");
      expect(
        partialPo.lines.find((l) => l.productSku === "HINGE-SS-006")
          ?.receivedQty,
      ).toBe(2);
      const hingeStock = await call(
        "get_stock_level",
        { productId: HINGE },
        aliceToken,
      );
      expect(
        (hingeStock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(55);

      // The rest of the delivery closes the PO as received.
      const rest = await call(
        "receive_purchase_order",
        {
          poId: po.id,
          receipts: [
            { lineId: hingeLine.id, quantity: 3 },
            { lineId: bulbLine.id, quantity: 10 },
          ],
        },
        aliceToken,
      );
      expect(rest.isError).toBeUndefined();
      expect(
        (rest.structuredContent as { purchaseOrder: { status: string } })
          .purchaseOrder.status,
      ).toBe("received");
      const bulbStock = await call(
        "get_stock_level",
        { productId: BULB },
        aliceToken,
      );
      expect(
        (bulbStock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(53);
    });

    // Regression: web clients (Claude/ChatGPT) read the text result, not
    // structuredContent, so the ID a tool's input description promises
    // ("from list_products" / "from list_purchase_orders") must appear
    // in the text. Both tests use a fresh admin (own company) so no
    // single user hits the 20-write-calls-per-minute rate limit.
    let freshInventoryAdminCount = 0;
    async function freshInventoryAdmin(): Promise<{ token: string }> {
      freshInventoryAdminCount += 1;
      const n = freshInventoryAdminCount;
      const user = await signUp(
        `fresh-admin-${n}-inventory@example.com`,
        `Fresh Admin ${n}`,
      );
      const token = await mintToken(discovery, user.id);
      // First call pins the user's personal company (admin).
      await callTool("get_company_settings", {}, rpc(), token);
      return { token };
    }

    it("list_products text carries the product ID, so a text-only client can receive stock with it", async () => {
      const { token } = await freshInventoryAdmin();
      const sku = `IDTEXT-${Date.now()}`;
      const supplierRes = await call(
        "create_supplier",
        { name: "ID Text Supplier" },
        token,
      );
      expect(supplierRes.isError).toBeUndefined();
      const supplier = (
        supplierRes.structuredContent as { supplier: { id: string } }
      ).supplier;
      const created = await callConfirmed(
        "create_product",
        {
          sku,
          name: "ID Text Widget",
          supplierId: supplier.id,
          unitCost: 100,
          salePrice: 150,
        },
        token,
      );
      expect(created.isError).toBeUndefined();
      const product = (
        created.structuredContent as { product: { id: string } }
      ).product;
      // The create text carries the ID too, so the client has it at once.
      expect(created.content?.[0]?.text).toContain(`ID: ${product.id}`);
      // The list text is what a text-only client actually reads.
      const listed = await call("list_products", {}, token);
      expect(listed.isError).toBeUndefined();
      const text = listed.content?.[0]?.text ?? "";
      expect(text).toContain(sku);
      const match = text.match(
        new RegExp(`${sku}.*?ID: ([0-9a-f-]{36})`),
      );
      expect(
        match,
        "list_products text must carry the product ID",
      ).not.toBeNull();
      expect(match![1]).toBe(product.id);
      // The ID taken from the text alone receives stock.
      const received = await call(
        "record_stock_movement",
        {
          productId: match![1],
          type: "purchase_receipt",
          quantity: 3,
        },
        token,
      );
      expect(received.isError).toBeUndefined();
      const stock = await call(
        "get_stock_level",
        { productId: product.id },
        token,
      );
      expect(
        (stock.structuredContent as { stock: { onHand: number } }).stock
          .onHand,
      ).toBe(3);
    });

    it("list_purchase_orders text carries the PO UUID, so a text-only client can approve and send it", async () => {
      const { token } = await freshInventoryAdmin();
      const supplierRes = await call(
        "create_supplier",
        { name: "PO Text Supplier" },
        token,
      );
      expect(supplierRes.isError).toBeUndefined();
      const supplier = (
        supplierRes.structuredContent as { supplier: { id: string } }
      ).supplier;
      const createdProduct = await callConfirmed(
        "create_product",
        {
          sku: `POTEXT-${Date.now()}`,
          name: "PO Text Widget",
          supplierId: supplier.id,
          unitCost: 85000,
          salePrice: 120000,
        },
        token,
      );
      expect(createdProduct.isError).toBeUndefined();
      const product = (
        createdProduct.structuredContent as { product: { id: string } }
      ).product;
      const created = await call(
        "create_purchase_order",
        {
          supplierId: supplier.id,
          lines: [{ productId: product.id, quantity: 2, unitCost: 85000 }],
        },
        token,
      );
      expect(created.isError).toBeUndefined();
      const po = (
        created.structuredContent as {
          purchaseOrder: { id: string; poNumber: string };
        }
      ).purchaseOrder;
      expect(po.poNumber).toMatch(/^PO-\d{8}-\d{4}$/);
      // The create text carries the UUID too, so the client has it at once.
      expect(created.content?.[0]?.text).toContain(`ID: ${po.id}`);
      // The list text is what a text-only client actually reads.
      const listed = await call("list_purchase_orders", {}, token);
      expect(listed.isError).toBeUndefined();
      const text = listed.content?.[0]?.text ?? "";
      expect(text).toContain(po.poNumber);
      const match = text.match(
        new RegExp(`${po.poNumber}.*?ID: ([0-9a-f-]{36})`),
      );
      expect(
        match,
        "list_purchase_orders text must carry the PO UUID",
      ).not.toBeNull();
      expect(match![1]).toBe(po.id);
      // The UUID taken from the text alone drives the lifecycle.
      const submitted = await call(
        "submit_po_for_approval",
        { poId: match![1] },
        token,
      );
      expect(submitted.isError).toBeUndefined();
      const approved = await callConfirmed(
        "approve_purchase_order",
        { poId: match![1] },
        token,
      );
      expect(approved.isError).toBeUndefined();
      const sent = await call(
        "send_purchase_order",
        { poId: match![1] },
        token,
      );
      expect(sent.isError).toBeUndefined();
      expect(
        (sent.structuredContent as { purchaseOrder: { status: string } })
          .purchaseOrder.status,
      ).toBe("sent");
    });

    it("cancel_purchase_order cancels a draft, and a cancelled PO stays cancelled", async () => {
      const created = await call(
        "create_purchase_order",
        {
          supplierId: SUPPLIER_A1,
          lines: [{ productId: HINGE, quantity: 1, unitCost: 450 }],
        },
        aliceToken,
      );
      const po = (
        created.structuredContent as {
          purchaseOrder: { id: string; poNumber: string };
        }
      ).purchaseOrder;
      const cancelled = await callConfirmed(
        "cancel_purchase_order",
        { poId: po.id },
        aliceToken,
      );
      expect(cancelled.isError).toBeUndefined();
      expect(
        (cancelled.structuredContent as { purchaseOrder: { status: string } })
          .purchaseOrder.status,
      ).toBe("cancelled");
      const again = await callConfirmed(
        "cancel_purchase_order",
        { poId: po.id },
        aliceToken,
      );
      expect(again.isError).toBe(true);
      expect(again.content?.[0]?.text).toContain("already cancelled");
    });

    it("bulk_import_price_list upserts products through the queue, idempotently", async () => {
      const csv =
        PRICE_HEADER +
        "\n" +
        "TEST-IMP-001,Imported Widget,Hardware,New Supplier Co,100,150,5\n" +
        "SOFA-3S-001,Three-Seater Sofa,Furniture,Karachi Timber & Hardware,45000,69000,3\n" +
        "TEST-IMP-002,Bad Row,Hardware,,abc,150,5\n" +
        "TEST-IMP-003,Another Widget,Hardware,Karachi Timber & Hardware,200,300,\n";
      const started = await callConfirmed(
        "bulk_import_price_list",
        { csv, name: "test price list" },
        aliceToken,
      );
      expect(started.isError).toBeUndefined();
      const out = started.structuredContent as {
        importId: string;
        totalRows: number;
        validRows: number;
        failedRows: number;
        batchCount: number;
      };
      expect(out.totalRows).toBe(4);
      expect(out.validRows).toBe(3);
      expect(out.failedRows).toBe(1);
      expect(out.batchCount).toBe(1);

      const message: PriceImportMessage = {
        orgId: aliceOrg,
        userId: aliceId,
        requestId: `test-${out.importId}`,
        kind: "price_list",
        importId: out.importId,
        batchIndex: 0,
        rows: [
          {
            rowNumber: 1,
            sku: "TEST-IMP-001",
            name: "Imported Widget",
            category: "Hardware",
            supplierName: "New Supplier Co",
            unitCost: 100,
            salePrice: 150,
            reorderPoint: 5,
          },
          {
            rowNumber: 2,
            sku: "SOFA-3S-001",
            name: "Three-Seater Sofa",
            category: "Furniture",
            supplierName: "Karachi Timber & Hardware",
            unitCost: 45000,
            salePrice: 69000,
            reorderPoint: 3,
          },
          {
            rowNumber: 4,
            sku: "TEST-IMP-003",
            name: "Another Widget",
            category: "Hardware",
            supplierName: "Karachi Timber & Hardware",
            unitCost: 200,
            salePrice: 300,
            reorderPoint: null,
          },
        ],
      };
      const result = await deliver(ORDER_IMPORTS_QUEUE, [message]);
      expect(result.retry).toBe(false);
      const status = await call(
        "get_import_status",
        { importId: out.importId },
        aliceToken,
      );
      expect(status.isError).toBeUndefined();
      const s = status.structuredContent as {
        status: string;
        totalRows: number;
        doneRows: number;
        failedRows: number;
        finished: boolean;
        failures: { rowNumber: number; reason: string }[];
      };
      expect(s.status).toBe("done");
      expect(s.totalRows).toBe(4);
      expect(s.doneRows).toBe(3);
      expect(s.failedRows).toBe(1);
      expect(s.finished).toBe(true);
      expect(s.failures.map((f) => f.rowNumber)).toEqual([3]);

      // The new product exists, the existing product's price changed,
      // and the new supplier was created.
      const products = await call("list_products", {}, aliceToken);
      const skus = (
        products.structuredContent as { products: { sku: string }[] }
      ).products.map((p) => p.sku);
      expect(skus).toContain("TEST-IMP-001");
      expect(skus).toContain("TEST-IMP-003");
      const sofa = await call("get_product", { productId: SOFA }, aliceToken);
      expect(
        (sofa.structuredContent as { product: { salePrice: number } }).product
          .salePrice,
      ).toBe(69000);
      const suppliers = await call("list_suppliers", {}, aliceToken);
      expect(
        (suppliers.structuredContent as { suppliers: { name: string }[] })
          .suppliers.map((sup) => sup.name),
      ).toContain("New Supplier Co");

      // Delivering the same batch again changes nothing.
      const again = await deliver(ORDER_IMPORTS_QUEUE, [message]);
      expect(again.retry).toBe(false);
      const statusAgain = await call(
        "get_import_status",
        { importId: out.importId },
        aliceToken,
      );
      const s2 = statusAgain.structuredContent as {
        doneRows: number;
        failedRows: number;
      };
      expect(s2.doneRows).toBe(3);
      expect(s2.failedRows).toBe(1);
      const productsAgain = await call("list_products", {}, aliceToken);
      const skusAgain = (
        productsAgain.structuredContent as { products: { sku: string }[] }
      ).products.map((p) => p.sku);
      expect(skusAgain.filter((sku) => sku === "TEST-IMP-001")).toHaveLength(1);

      // And Bob cannot read Alice's import status.
      const bobStatus = await call(
        "get_import_status",
        { importId: out.importId },
        bobToken,
      );
      expect(bobStatus.isError).toBe(true);
      expect(bobStatus.content?.[0]?.text).toContain("not found");
    });

    it("search_supplier_terms abstains when no passages have embeddings", async () => {
      const res = await call(
        "search_supplier_terms",
        { query: "what are the payment terms for timber suppliers?" },
        aliceToken,
      );
      expect(res.isError).toBeUndefined();
      const out = res.structuredContent as {
        passages: unknown[];
        abstained: boolean;
      };
      // The seed leaves embeddings NULL (M5 computes them), so the
      // search has nothing to match and must abstain, not invent.
      expect(out.abstained).toBe(true);
      expect(out.passages).toHaveLength(0);
    });
  },
);
