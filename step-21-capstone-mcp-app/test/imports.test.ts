import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
} from "cloudflare:test";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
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
import {
  MAX_CSV_CHARS,
  MAX_CSV_ROWS,
  parseImportCsv,
  splitIntoBatches,
} from "../src/csv";
import {
  ORDER_IMPORTS_DLQ,
  ORDER_IMPORTS_QUEUE,
  type ImportMessage,
} from "../src/imports";
import * as schema from "../src/db/auth-schema";

// Step 12 tests: CSV parsing (pure), the bulk_import_orders /
// get_import_status tools, and the queue consumer — idempotency,
// cross-company refusal, removal mid-import, and the dead-letter
// consumer. The consumer is driven by importing the Worker's own
// queue() handler and calling it in this isolate with a
// createMessageBatch batch (SELF.queue cannot serialize the batch
// across the isolate boundary in this plugin version); only the
// submit end-to-end needs Neon, so the real-DB block stays skipped
// until NEON_TEST_URL is passed.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

let discovery: Discovery;

describe("parseImportCsv — pure, no database", () => {
  it("parses a small CSV with quoted fields and \\r\\n endings", () => {
    const parsed = parseImportCsv(
      "customer_name,product_name,quantity\r\n" +
        '"Smith, Jones & Co",Desk Lamp,2\r\n' +
        "Bilal Ahmed,Wireless Mouse,1\r\n",
    );
    expect(parsed.failed).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({
      rowNumber: 1,
      customerName: "Smith, Jones & Co",
      productName: "Desk Lamp",
      quantity: 2,
    });
    expect(parsed.rows[1].rowNumber).toBe(2);
  });

  it("ignores blank lines and trims whitespace", () => {
    const parsed = parseImportCsv(
      "customer_name,product_name,quantity\n\n  Bilal Ahmed , Desk Lamp , 3 \n\n",
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].customerName).toBe("Bilal Ahmed");
    expect(parsed.rows[0].quantity).toBe(3);
  });

  it("refuses a wrong header", () => {
    expect(() =>
      parseImportCsv("customer,product,qty\nBilal Ahmed,Desk Lamp,1\n"),
    ).toThrow("Wrong CSV header");
  });

  it("refuses an empty CSV and a header with no rows", () => {
    expect(() => parseImportCsv("")).toThrow("empty");
    expect(() => parseImportCsv("customer_name,product_name,quantity\n")).toThrow(
      "no order rows",
    );
  });

  it("records shape-invalid rows as failures instead of throwing", () => {
    const parsed = parseImportCsv(
      "customer_name,product_name,quantity\n" +
        "Bilal Ahmed,Desk Lamp,0\n" +
        "Bilal Ahmed,Desk Lamp,abc\n" +
        "Bilal Ahmed\n" +
        ",Desk Lamp,1\n" +
        "Bilal Ahmed,Desk Lamp,2\n",
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.failed.map((f) => f.rowNumber)).toEqual([1, 2, 3, 4]);
    expect(parsed.failed[0].reason).toContain("out of range");
    expect(parsed.failed[1].reason).toContain("not a whole number");
    expect(parsed.failed[2].reason).toContain("expected 3");
    expect(parsed.failed[3].reason).toContain("customer_name is empty");
  });

  it("refuses more than 500 rows and more than 100k characters", () => {
    const many = "customer_name,product_name,quantity\n" +
      Array.from({ length: MAX_CSV_ROWS + 1 }, () => "A,B,1").join("\n");
    expect(() => parseImportCsv(many)).toThrow("Too many rows");
    const big = "customer_name,product_name,quantity\n" + "A".repeat(MAX_CSV_CHARS);
    expect(() => parseImportCsv(big)).toThrow("too long");
  });

  it("splits rows into batches of 50", () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({
      rowNumber: i + 1,
      customerName: "A",
      productName: "B",
      quantity: 1,
    }));
    const batches = splitIntoBatches(rows);
    expect(batches).toHaveLength(3);
    expect(batches[0]).toHaveLength(50);
    expect(batches[2]).toHaveLength(20);
  });
});

describe("import tools without Neon (live worker, local D1)", () => {
  // The first test in this block used to set `discovery`; it is now a
  // premise test skipped in the full run, so set discovery here instead
  // (the header test and the real-DB block both need it).
  beforeAll(async () => {
    if (!discovery) discovery = await discover();
  });
  // Premise tests: only hold when Neon is NOT configured — in the full
  // run Neon is configured, so the tools proceed to the real database
  // instead (step-10/11 precedent: skipIf(hasRealDb)). The header test
  // below is not a premise test — the header check runs before any
  // Neon call — so it stays unskipped.
  it.skipIf(hasRealDb)("bulk_import_orders fails cleanly — not a crash — when Neon is not configured", async () => {
    discovery = await discover();
    const alice = await signUp("alice-imports@example.com", "Alice Imports");
    const token = await mintToken(discovery, alice.id);
    // Step 16: bulk_import_orders is gated — the confirmed call runs
    // the handler, which hits Neon and fails cleanly.
    const res = toolResult(
      await callToolConfirmed(
        "bulk_import_orders",
        {
          csv: "customer_name,product_name,quantity\nBilal Ahmed,Desk Lamp,2\n",
        },
        1,
        token,
      ),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("get_import_status fails cleanly without Neon", async () => {
    const alice = await signUp(
      "alice-import-status@example.com",
      "Alice Import Status",
    );
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callTool(
        "get_import_status",
        { importId: "11111111-1111-1111-8111-111111111111" },
        2,
        token,
      ),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Neon is not configured");
  });

  it("a wrong header is refused before any Neon call", async () => {
    const alice = await signUp(
      "alice-import-header@example.com",
      "Alice Import Header",
    );
    const token = await mintToken(discovery, alice.id);
    const res = toolResult(
      await callTool(
        "bulk_import_orders",
        { csv: "customer,product,qty\nBilal Ahmed,Desk Lamp,1\n" },
        3,
        token,
      ),
    );
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Wrong CSV header");
  });
});

describe.skipIf(!hasRealDb)(
  "import tools + consumer against a real test database (needs NEON_TEST_URL)",
  () => {
    // Do not depend on the "without Neon" block for `discovery` — its
    // first test is a premise test skipped in the full run.
    beforeAll(async () => {
      if (!discovery) discovery = await discover();
    });
    let token: string;
    let aliceId: string;
    let aliceOrg: string;
    let customerName: string;
    let productA: string;
    let productB: string;
    // Shared by the first three real-DB tests, which run in order:
    // the import the first test starts, and its message.
    let sharedImportId = "";
    let sharedMessage: ImportMessage | null = null;

    async function seedOrg(): Promise<void> {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const org = await memberRow(aliceId);
      expect(org, "Alice must have a company (org) by now").not.toBeNull();
      aliceOrg = org!.organization_id;
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${aliceOrg.replaceAll("'", "''")}'`),
        );
        const customers = await client.query<{ name: string }>(
          "SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
          [aliceOrg],
        );
        const products = await client.query<{ name: string }>(
          "SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 2",
          [aliceOrg],
        );
        expect(customers.rows.length).toBe(1);
        expect(products.rows.length).toBe(2);
        customerName = customers.rows[0].name;
        [productA, productB] = products.rows.map((r) => r.name);
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function orderCount(orgId: string): Promise<number> {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const res = await client.query<{ n: string }>(
          "SELECT COUNT(*) AS n FROM orders WHERE org_id = $1",
          [orgId],
        );
        return Number(res.rows[0].n);
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function deliver(
      queueName: string,
      messages: ImportMessage[],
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
      // Call the Worker's queue() handler directly in this isolate:
      // SELF.queue crosses an isolate boundary and cannot serialize the
      // QueueController batch (nor the ORDER_IMPORTS producer binding in
      // env) in this plugin version — the handler is the same code the
      // live Worker runs, and getQueueResult still reads its outcome.
      // (Verified with a throwaway test: direct worker.queue returns OK
      // and getQueueResult reports retry/ack flags correctly.)
      const worker = (await import("../src/index")).default;
      await worker.queue(batch, env);
      const result = await getQueueResult(batch, ctx);
      // The handler retries per message (message.retry()), which the
      // plugin reports in retryMessages — retryBatch.retry only covers
      // a whole-batch retryAll(), which this handler never calls.
      return {
        retry: result.retryBatch.retry || result.retryMessages.length > 0,
        ackAll: result.ackAll,
      };
    }

    function envelope(
      orgId: string,
      userId: string,
      requestId: string,
    ): { orgId: string; userId: string; requestId: string } {
      return { orgId, userId, requestId };
    }

    it("bulk_import_orders records the import and the consumer writes the orders", async () => {
      const alice = await signUp("alice-imports-db@example.com", "Alice Imports DB");
      aliceId = alice.id;
      token = await mintToken(discovery, alice.id);
      await seedOrg();
      const before = await orderCount(aliceOrg);
      const csv =
        "customer_name,product_name,quantity\n" +
        `${customerName},${productA},2\n` +
        `${customerName},${productB},1\n` +
        `${customerName},${productA},1\n` +
        `No Such Customer,${productA},1\n` +
        `${customerName},No Such Product,1\n`;
      const started = toolResult(
        // Step 16: bulk_import_orders is gated — confirm through the
        // two-call fallback.
        await callToolConfirmed(
          "bulk_import_orders",
          { csv, name: "test import" },
          10,
          token,
        ),
      );
      expect(started.isError).toBeUndefined();
      const out = started.structuredContent as {
        importId: string;
        totalRows: number;
        validRows: number;
        failedRows: number;
        batchCount: number;
      };
      expect(out.totalRows).toBe(5);
      expect(out.validRows).toBe(5); // shape is fine; the 2 bad rows fail at consume time
      expect(out.failedRows).toBe(0);
      expect(out.batchCount).toBe(1);
      const message: ImportMessage = {
        ...envelope(aliceOrg, aliceId, `test-${out.importId}`),
        importId: out.importId,
        batchIndex: 0,
        rows: [
          { rowNumber: 1, customerName, productName: productA, quantity: 2 },
          { rowNumber: 2, customerName, productName: productB, quantity: 1 },
          { rowNumber: 3, customerName, productName: productA, quantity: 1 },
          { rowNumber: 4, customerName: "No Such Customer", productName: productA, quantity: 1 },
          { rowNumber: 5, customerName, productName: "No Such Product", quantity: 1 },
        ],
      };
      const result = await deliver(ORDER_IMPORTS_QUEUE, [message]);
      expect(result.retry).toBe(false);
      const status = toolResult(
        await callTool("get_import_status", { importId: out.importId }, 11, token),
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
      expect(s.totalRows).toBe(5);
      expect(s.doneRows).toBe(3);
      expect(s.failedRows).toBe(2);
      expect(s.finished).toBe(true);
      expect(s.failures.map((f) => f.rowNumber)).toEqual([4, 5]);
      expect(s.failures[0].reason).toContain("No Such Customer");
      expect(s.failures[1].reason).toContain("No Such Product");
      expect(await orderCount(aliceOrg)).toBe(before + 3);
      sharedImportId = out.importId;
      sharedMessage = message;
    });

    it("delivering the same batch twice creates no duplicate orders", async () => {
      const importId = sharedImportId;
      const message = sharedMessage;
      expect(importId).toBeTruthy();
      expect(message).not.toBeNull();
      const before = await orderCount(aliceOrg);
      const result = await deliver(ORDER_IMPORTS_QUEUE, [message!]);
      expect(result.retry).toBe(false);
      const status = toolResult(
        await callTool("get_import_status", { importId }, 12, token),
      );
      const s = status.structuredContent as {
        doneRows: number;
        failedRows: number;
      };
      expect(s.doneRows).toBe(3);
      expect(s.failedRows).toBe(2);
      expect(await orderCount(aliceOrg)).toBe(before);
    });

    it("a message for another company writes nothing", async () => {
      const importId = sharedImportId;
      const message = sharedMessage;
      expect(importId).toBeTruthy();
      const foreign: ImportMessage = {
        ...message!,
        orgId: "org-some-other-company",
        userId: aliceId,
      };
      const before = await orderCount(aliceOrg);
      const result = await deliver(ORDER_IMPORTS_QUEUE, [foreign]);
      expect(result.retry).toBe(false);
      expect(await orderCount(aliceOrg)).toBe(before);
      const status = toolResult(
        await callTool("get_import_status", { importId }, 13, token),
      );
      const s = status.structuredContent as {
        doneRows: number;
        failedRows: number;
      };
      expect(s.doneRows).toBe(3);
      expect(s.failedRows).toBe(2);
    });

    it("removing the starter mid-import refuses the import and writes nothing", async () => {
      const carol = await signUp("carol-imports-db@example.com", "Carol Imports DB");
      const carolToken = await mintToken(discovery, carol.id);
      const carolOrgRow = await memberRow(carol.id);
      expect(carolOrgRow).not.toBeNull();
      const carolOrg = carolOrgRow!.organization_id;
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${carolOrg.replaceAll("'", "''")}'`),
        );
        const names = await client.query<{ name: string }>(
          "SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
          [carolOrg],
        );
        const prods = await client.query<{ name: string }>(
          "SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1",
          [carolOrg],
        );
        const cust = names.rows[0].name;
        const prod = prods.rows[0].name;
        const started = toolResult(
          await callToolConfirmed(
            "bulk_import_orders",
            {
              csv: `customer_name,product_name,quantity\n${cust},${prod},1\n${cust},${prod},2\n`,
              name: "carol removal test",
            },
            14,
            carolToken,
          ),
        );
        expect(started.isError).toBeUndefined();
        const importId = (
          started.structuredContent as { importId: string }
        ).importId;
        // Remove Carol from her company (direct D1 delete in the test —
        // the product code reads membership from the same table).
        const db = drizzle(env.DB);
        await db
          .delete(schema.member)
          .where(
            and(
              eq(schema.member.userId, carol.id),
              eq(schema.member.organizationId, carolOrg),
            ),
          );
        const before = await orderCount(carolOrg);
        const message: ImportMessage = {
          ...envelope(carolOrg, carol.id, `test-removal-${importId}`),
          importId,
          batchIndex: 0,
          rows: [
            { rowNumber: 1, customerName: cust, productName: prod, quantity: 1 },
            { rowNumber: 2, customerName: cust, productName: prod, quantity: 2 },
          ],
        };
        const result = await deliver(ORDER_IMPORTS_QUEUE, [message]);
        expect(result.retry).toBe(false);
        expect(await orderCount(carolOrg)).toBe(before);
        // Carol can no longer read the import (she is not a member) —
        // so check it as Alice would not work either (different org).
        // Read it directly from Neon instead: refused, 0 done, 2 failed.
        const check = await client.query<{
          status: string;
          done_rows: number;
          failed_rows: number;
          refused_reason: string | null;
        }>(
          "SELECT status, done_rows, failed_rows, refused_reason FROM imports WHERE id = $1",
          [importId],
        );
        expect(check.rows[0].status).toBe("refused");
        expect(check.rows[0].done_rows).toBe(0);
        expect(check.rows[0].failed_rows).toBe(2);
        expect(check.rows[0].refused_reason).toContain("no longer a member");
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("the dead-letter consumer marks the rows failed and finishes the import", async () => {
      const started = toolResult(
        await callToolConfirmed(
          "bulk_import_orders",
          {
            csv:
              "customer_name,product_name,quantity\n" +
              `${customerName},${productA},1\n` +
              `${customerName},${productB},1\n`,
            name: "dlq test",
          },
          15,
          token,
        ),
      );
      expect(started.isError).toBeUndefined();
      const importId = (started.structuredContent as { importId: string }).importId;
      const message: ImportMessage = {
        ...envelope(aliceOrg, aliceId, `test-dlq-${importId}`),
        importId,
        batchIndex: 0,
        rows: [
          { rowNumber: 1, customerName, productName: productA, quantity: 1 },
          { rowNumber: 2, customerName, productName: productB, quantity: 1 },
        ],
      };
      // Never delivered to the main queue — straight to the DLQ, as
      // if it had run out of retries.
      const result = await deliver(ORDER_IMPORTS_DLQ, [message]);
      expect(result.retry).toBe(false);
      const status = toolResult(
        await callTool("get_import_status", { importId }, 16, token),
      );
      const s = status.structuredContent as {
        status: string;
        doneRows: number;
        failedRows: number;
        finished: boolean;
        failures: { rowNumber: number; reason: string }[];
      };
      expect(s.status).toBe("done");
      expect(s.doneRows).toBe(0);
      expect(s.failedRows).toBe(2);
      expect(s.finished).toBe(true);
      expect(s.failures).toHaveLength(2);
      expect(s.failures[0].reason).toContain("3 retries");
    });

    // Step 21 (M5) — the same DLQ proof for the price-list kind: a
    // poisoned price batch lands in the DLQ, its rows are marked
    // failed and the import finishes — and a later import still runs
    // through the main queue untouched.
    it("a poisoned price-list batch lands in the DLQ and does not block later imports", async () => {
      const PRICE_HEADER =
        "sku,name,category,supplier_name,unit_cost,sale_price,reorder_point";
      const started = toolResult(
        await callToolConfirmed(
          "bulk_import_price_list",
          {
            csv:
              PRICE_HEADER +
              "\nTEST-DLQ-001,DLQ Widget,Hardware,Karachi Timber & Hardware,100,150,5\n" +
              "TEST-DLQ-002,DLQ Gadget,Hardware,Karachi Timber & Hardware,200,300,5\n",
            name: "dlq price test",
          },
          17,
          token,
        ),
      );
      expect(started.isError).toBeUndefined();
      const importId = (started.structuredContent as { importId: string })
        .importId;
      const priceMessage = {
        ...envelope(aliceOrg, aliceId, `test-dlq-price-${importId}`),
        kind: "price_list",
        importId,
        batchIndex: 0,
        rows: [
          {
            rowNumber: 1,
            sku: "TEST-DLQ-001",
            name: "DLQ Widget",
            category: "Hardware",
            supplierName: "Karachi Timber & Hardware",
            unitCost: 100,
            salePrice: 150,
            reorderPoint: 5,
          },
          {
            rowNumber: 2,
            sku: "TEST-DLQ-002",
            name: "DLQ Gadget",
            category: "Hardware",
            supplierName: "Karachi Timber & Hardware",
            unitCost: 200,
            salePrice: 300,
            reorderPoint: 5,
          },
        ],
      };
      // Straight to the DLQ, as if it had run out of retries.
      const dlqResult = await deliver(
        ORDER_IMPORTS_DLQ,
        [priceMessage as unknown as ImportMessage],
      );
      expect(dlqResult.retry).toBe(false);
      const status = toolResult(
        await callTool("get_import_status", { importId }, 18, token),
      );
      const s = status.structuredContent as {
        status: string;
        doneRows: number;
        failedRows: number;
        finished: boolean;
        failures: { rowNumber: number; reason: string }[];
      };
      expect(s.status).toBe("done");
      expect(s.doneRows).toBe(0);
      expect(s.failedRows).toBe(2);
      expect(s.finished).toBe(true);
      expect(s.failures).toHaveLength(2);
      expect(s.failures[0].reason).toContain("3 retries");
      // The poisoned rows were never upserted.
      const listedBefore = toolResult(
        await callTool("list_products", { lowStockOnly: false }, 19, token),
      );
      const skusBefore = (
        listedBefore.structuredContent as {
          products: { sku: string }[];
        }
      ).products.map((p) => p.sku);
      expect(skusBefore).not.toContain("TEST-DLQ-001");
      expect(skusBefore).not.toContain("TEST-DLQ-002");

      // A later import still runs: start a second price import and
      // deliver it to the MAIN queue.
      const started2 = toolResult(
        await callToolConfirmed(
          "bulk_import_price_list",
          {
            csv:
              PRICE_HEADER +
              "\nTEST-DLQ-003,After DLQ Widget,Hardware,Karachi Timber & Hardware,100,150,5\n",
            name: "after dlq price test",
          },
          20,
          token,
        ),
      );
      expect(started2.isError).toBeUndefined();
      const importId2 = (started2.structuredContent as { importId: string })
        .importId;
      const message2 = {
        ...envelope(aliceOrg, aliceId, `test-after-dlq-${importId2}`),
        kind: "price_list",
        importId: importId2,
        batchIndex: 0,
        rows: [
          {
            rowNumber: 1,
            sku: "TEST-DLQ-003",
            name: "After DLQ Widget",
            category: "Hardware",
            supplierName: "Karachi Timber & Hardware",
            unitCost: 100,
            salePrice: 150,
            reorderPoint: 5,
          },
        ],
      };
      const mainResult = await deliver(
        ORDER_IMPORTS_QUEUE,
        [message2 as unknown as ImportMessage],
      );
      expect(mainResult.retry).toBe(false);
      const status2 = toolResult(
        await callTool("get_import_status", { importId: importId2 }, 21, token),
      );
      const s2 = status2.structuredContent as {
        status: string;
        doneRows: number;
        failedRows: number;
        finished: boolean;
      };
      expect(s2.status).toBe("done");
      expect(s2.doneRows).toBe(1);
      expect(s2.failedRows).toBe(0);
      expect(s2.finished).toBe(true);
      const listedAfter = toolResult(
        await callTool("list_products", { lowStockOnly: false }, 22, token),
      );
      const skusAfter = (
        listedAfter.structuredContent as {
          products: { sku: string }[];
        }
      ).products.map((p) => p.sku);
      expect(skusAfter).toContain("TEST-DLQ-003");
    });
  },
);
