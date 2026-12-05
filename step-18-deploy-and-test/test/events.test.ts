import { beforeAll, describe, expect, it } from "vitest";
import {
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
} from "./helpers";
import { validateWebhookUrl } from "../src/events";
import type { EventPublishMessage } from "../src/events";

// Step 15 tests: MCP Events — order.created and sales.threshold_reached,
// published from a Neon outbox, delivered to webhook subscribers via a
// Queue consumer, and readable with events/poll and list_recent_events.
//
// What runs here: (a) pure URL-validation tests for the webhook guard;
// (b) no-Neon calls through the real worker proving the server advertises
// the Events extension, tools/list has 29 tools (15 read-only), the
// events/* methods list the two event types, subscribe works without
// Neon (subscriptions live in the company Durable Object), and poll +
// list_recent_events fail cleanly with "Neon is not configured" instead
// of crashing; (c) when NEON_TEST_URL is passed to the test worker, the
// real-database block below runs against the step-18 Neon branch —
// create_order writes the outbox row in the same transaction, the queue
// consumer publishes it, poll and list_recent_events see it, a second
// publish of the same row never duplicates the occurrence, the threshold
// fires exactly once per month, cross-company callers see nothing, and
// a rolled-back order leaves no outbox row.
//
// The SDK has no Events runtime, so events/* are handled at the HTTP
// layer (src/events.ts) — the tests call them as raw JSON-RPC over
// /mcp, exactly as a client would.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

/** The month new orders land in (the test worker runs in Dec 2026). */
const SEED_YEAR = 2026;
const ORDER_MONTH = "2026-12";

let discovery: Discovery;
let token: string;
let aliceId: string;

function eventError(messages: import("./helpers").JsonRpcMessage[]): {
  code: number;
  message: string;
} | null {
  const message = messages.find((m) => m.error !== undefined);
  return message?.error ?? null;
}

describe("validateWebhookUrl — pure, no database", () => {
  // validateWebhookUrl returns null when the URL is valid, and the
  // reason string when it is not (it never throws).
  it("accepts a public https URL", () => {
    expect(validateWebhookUrl("https://example.com/hooks/stockroom")).toBeNull();
  });

  it("rejects plain http", () => {
    expect(validateWebhookUrl("http://example.com/hook")).toMatch(/https/);
  });

  it("rejects localhost and loopback in every form", () => {
    for (const url of [
      "https://localhost/hook",
      "https://localhost:8443/hook",
      "https://127.0.0.1/hook",
      "https://[::1]/hook",
      "https://0.0.0.0/hook",
    ]) {
      expect(validateWebhookUrl(url)).toMatch(/localhost|private/i);
    }
  });

  it("rejects private networks", () => {
    for (const url of [
      "https://10.1.2.3/hook",
      "https://172.16.0.9/hook",
      "https://172.31.255.255/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data/",
    ]) {
      expect(validateWebhookUrl(url)).toMatch(/private/i);
    }
  });

  it("rejects the metadata hostname and non-URLs", () => {
    expect(validateWebhookUrl("https://metadata.google.internal/")).toMatch(
      /localhost|private/i,
    );
    expect(validateWebhookUrl("not a url")).toMatch(/valid URL/i);
    expect(validateWebhookUrl("")).toMatch(/valid URL/i);
  });
});

describe("Events methods without Neon (live worker, local D1)", () => {
  it("advertises the Events extension in initialize", async () => {
    discovery = await discover();
    const alice = await signUp("alice-events@example.com", "Alice Events");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    const messages = await callMcp(
      "initialize",
      {
        protocolVersion: "2026-03-05",
        capabilities: {},
        clientInfo: { name: "events-test", version: "0.0.1" },
      },
      1,
      token,
    );
    const result = resultOf(messages) as {
      capabilities?: { extensions?: Record<string, unknown> };
    };
    expect(
      result.capabilities?.extensions?.["io.modelcontextprotocol/events"],
    ).toBeDefined();
    // The Tasks extension from step 14 is still advertised alongside it.
    expect(
      result.capabilities?.extensions?.["io.modelcontextprotocol/tasks"],
    ).toBeDefined();
  });

  it("lists 29 tools (15 read-only), including the three event tools", async () => {
    const messages = await callMcp("tools/list", {}, 2, token);
    const result = resultOf(messages) as {
      tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[];
    };
    const toolsList = result.tools ?? [];
    expect(toolsList).toHaveLength(29);
    expect(
      toolsList.filter((t) => t.annotations?.readOnlyHint === true),
    ).toHaveLength(15);
    expect(toolsList.map((t) => t.name)).toContain("list_recent_events");
    expect(toolsList.map((t) => t.name)).toContain("subscribe_to_events");
    expect(toolsList.map((t) => t.name)).toContain("unsubscribe_from_events");
    expect(
      toolsList.find((t) => t.name === "list_recent_events")?.annotations
        ?.readOnlyHint,
    ).toBe(true);
    expect(
      toolsList.find((t) => t.name === "subscribe_to_events")?.annotations
        ?.readOnlyHint,
    ).toBe(false);
  });

  it("events/list returns the two event types with poll + webhook delivery", async () => {
    const messages = await callMcp("events/list", {}, 3, token);
    const result = resultOf(messages) as {
      events?: {
        name: string;
        inputSchema?: unknown;
        payloadSchema?: unknown;
        delivery?: string[];
      }[];
    };
    const names = (result.events ?? []).map((e) => e.name).sort();
    expect(names).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of result.events ?? []) {
      expect(event.delivery).toEqual(["poll", "webhook"]);
      expect(event.inputSchema).toBeDefined();
      expect(event.payloadSchema).toBeDefined();
    }
  });

  it("events/subscribe works without Neon (subscriptions live in the company DO)", async () => {
    const messages = await callMcp(
      "events/subscribe",
      {
        name: "order.created",
        webhookUrl: "https://example.com/hooks/stockroom",
      },
      4,
      token,
    );
    expect(eventError(messages)).toBeNull();
    const result = resultOf(messages) as {
      subscriptionId?: string;
      name?: string;
      mode?: string;
    };
    expect(result.subscriptionId).toBeTruthy();
    expect(result.name).toBe("order.created");
    expect(result.mode).toBe("webhook");
  });

  it("events/subscribe rejects a non-https URL with -32602", async () => {
    const messages = await callMcp(
      "events/subscribe",
      { name: "order.created", webhookUrl: "http://example.com/hook" },
      5,
      token,
    );
    const error = eventError(messages);
    expect(error?.code).toBe(-32602);
    expect(error?.message).toMatch(/https/);
  });

  it("events/subscribe rejects a localhost URL with -32602", async () => {
    const messages = await callMcp(
      "events/subscribe",
      { name: "order.created", webhookUrl: "https://localhost:8443/hook" },
      6,
      token,
    );
    const error = eventError(messages);
    expect(error?.code).toBe(-32602);
    expect(error?.message).toMatch(/localhost|private/i);
  });

  it("events/subscribe rejects an unknown event name with -32602", async () => {
    const messages = await callMcp(
      "events/subscribe",
      {
        name: "order.deleted",
        webhookUrl: "https://example.com/hook",
      },
      7,
      token,
    );
    const error = eventError(messages);
    expect(error?.code).toBe(-32602);
    expect(error?.message).toMatch(/requires name to be one of/);
  });

  // Premise test: only holds when Neon is NOT configured — in the full
  // run Neon is configured, so poll reads the real outbox instead
  // (step-10/11/12 precedent: skipIf(hasRealDb)).
  it.skipIf(hasRealDb)("events/poll fails cleanly when Neon is not configured", async () => {
    const messages = await callMcp("events/poll", {}, 8, token);
    const error = eventError(messages);
    // -32000, the same internal-error code the tasks handler uses for
    // "Neon is not configured" (it is a server configuration problem,
    // not a bad parameter).
    expect(error?.code).toBe(-32000);
    expect(error?.message).toContain("Neon is not configured");
  });

  it("events/stream is not implemented and answers -32601", async () => {
    const messages = await callMcp(
      "events/stream",
      { name: "order.created" },
      9,
      token,
    );
    const error = eventError(messages);
    expect(error?.code).toBe(-32601);
    expect(error?.message).toMatch(/not.*implement|Method not found/i);
  });

  // Premise test: only holds when Neon is NOT configured — in the full
  // run Neon is configured, so the tool reads the real outbox instead
  // (step-10/11/12 precedent: skipIf(hasRealDb)).
  it.skipIf(hasRealDb)("list_recent_events fails cleanly when Neon is not configured", async () => {
    const messages = await callTool("list_recent_events", {}, 10, token);
    const { isError, content } = toolResult(messages);
    expect(isError).toBe(true);
    expect(content?.[0]?.text).toContain("Neon is not configured");
  });
});

describe.skipIf(!hasRealDb)(
  "events against a real test database (needs NEON_TEST_URL)",
  () => {
    let aliceOrg: string;
    let aliceToken: string;
    let carolToken: string;
    let bobToken: string;
    let customerId: string;
    let productId: string;
    let productPrice: number;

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
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function queryNeon<T extends import("pg").QueryResultRow>(
      sql: string,
      values: unknown[],
    ): Promise<T[]> {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const res = await client.query<T>(sql, values as never[]);
        return res.rows;
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function outboxCount(name?: string): Promise<number> {
      const rows = await queryNeon<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM event_outbox WHERE org_id = $1` +
          (name ? ` AND name = $2` : ``),
        name ? [aliceOrg, name] : [aliceOrg],
      );
      return Number(rows[0].n);
    }

    /** Drive the events queue consumer by calling the Worker's own
     * queue() handler directly in this isolate — SELF.queue cannot
     * serialize the batch across the isolate boundary in this plugin
     * version (steps 12–14 precedent: structured clone refuses the
     * QueueController). The handler is the same code the live Worker
     * runs, and getQueueResult still reads its outcome. */
    async function deliverPublish(
      messages: EventPublishMessage[],
    ): Promise<{ retry: boolean; ackAll: boolean }> {
      const batch = createMessageBatch(
        "learn-mcp-step-18-events",
        messages.map((body, i) => ({
          id: `test-events-${i}`,
          timestamp: new Date(),
          attempts: 1,
          body,
        })),
      );
      const ctx = createExecutionContext();
      const worker = (await import("../src/index")).default;
      await worker.queue(batch, env);
      const result = await getQueueResult(batch, ctx);
      // The handler retries per message (message.retry()), which the
      // plugin reports in retryMessages — retryBatch.retry only covers
      // a whole-batch retryAll(), which this handler never calls.
      // ackAll is the batch-level flag, set only when the runtime
      // delivers the batch (or batch.ackAll() is called) — a direct
      // worker.queue() call never sets it, even when every message
      // was explicitly acked. explicitAcks is the per-message record,
      // so "all acked" is every message id in explicitAcks.
      return {
        retry: result.retryBatch.retry || result.retryMessages.length > 0,
        ackAll: result.explicitAcks.length === messages.length,
      };
    }

    function publishMessage(outboxId: string): EventPublishMessage {
      return {
        kind: "publish",
        outboxId,
        orgId: aliceOrg,
        userId: aliceId,
        requestId: crypto.randomUUID(),
      };
    }

    async function createOrder(): Promise<{
      orderId: string;
      total: number;
    }> {
      const messages = await callTool(
        "create_order",
        {
          customerId,
          items: [{ productId, quantity: 2 }],
        },
        200,
        aliceToken,
      );
      const { structuredContent, isError, content } = toolResult(messages);
      expect(isError, content?.[0]?.text).toBeUndefined();
      return {
        orderId: structuredContent?.orderId as string,
        // The tool's output schema allows total as string or number
        // (pg numerics arrive as strings); coerce so callers can do
        // arithmetic on it.
        total: Number(structuredContent?.total as string),
      };
    }

    async function poll(
      cursor: string | null,
      callToken: string,
    ): Promise<{
      events: {
        eventId: string;
        name: string;
        timestamp: string;
        data: Record<string, unknown>;
        cursor: string;
      }[];
      nextCursor: string;
      truncated: boolean;
    }> {
      const messages = await callMcp(
        "events/poll",
        cursor === null ? {} : { cursor },
        201,
        callToken,
      );
      expect(eventError(messages)).toBeNull();
      return resultOf(messages) as {
        events: {
          eventId: string;
          name: string;
          timestamp: string;
          data: Record<string, unknown>;
          cursor: string;
        }[];
        nextCursor: string;
        truncated: boolean;
      };
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp("alice-events-db@example.com", "Alice Events DB");
      aliceId = alice.id;
      aliceToken = await mintToken(discovery, alice.id);
      await seedOrg();
      // Carol: a member of Alice's company (not an admin). Sign-up
      // gives her a personal company where she is admin, so drop that
      // first (the step-14 tasks/reports pattern): with two memberships
      // the no-session fallback picks her oldest — her personal org —
      // and her calls would resolve to the wrong company (her own empty
      // org, not Alice's — her poll would see no events at all).
      const carol = await signUp("carol-events@example.com", "Carol Events");
      const carolMembership = await memberRow(carol.id);
      expect(carolMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(carol.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(carolMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), aliceOrg, carol.id, "member", Date.now())
        .run();
      carolToken = await mintToken(discovery, carol.id);
      // Bob: a second company entirely (own org, no seed).
      const bob = await signUp("bob-events@example.com", "Bob Events");
      bobToken = await mintToken(discovery, bob.id);
      const customers = await queryNeon<{ id: string }>(
        "SELECT customer_id AS id FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
        [aliceOrg],
      );
      customerId = customers[0].id;
      const products = await queryNeon<{ id: string; current_price: string }>(
        "SELECT product_id AS id, current_price FROM products WHERE org_id = $1 ORDER BY name LIMIT 1",
        [aliceOrg],
      );
      productId = products[0].id;
      productPrice = Number(products[0].current_price);
    });

    it("create_order writes the outbox row in the same transaction; poll and list_recent_events see it", async () => {
      const before = await outboxCount("order.created");
      const beforePoll = await poll(null, aliceToken);
      expect(beforePoll.events).toHaveLength(0);
      const cursorBefore = beforePoll.nextCursor;

      const created = await createOrder();
      expect(created.total).toBe(productPrice * 2);
      expect(await outboxCount("order.created")).toBe(before + 1);

      const rows = await queryNeon<{
        id: string;
        seq: string;
        name: string;
        data: { orderId: string; total: number; customerName: string };
        status: string;
      }>(
        `SELECT id, seq, name, data, status FROM event_outbox
          WHERE org_id = $1 AND name = 'order.created' ORDER BY seq DESC LIMIT 1`,
        [aliceOrg],
      );
      expect(rows[0].data.orderId).toBe(created.orderId);
      expect(rows[0].data.total).toBe(created.total);
      expect(rows[0].status).toBe("pending");
      // The payload is minimal: no email, address or line detail.
      expect(rows[0].data).not.toHaveProperty("email");
      expect(rows[0].data).not.toHaveProperty("address");

      const afterPoll = await poll(cursorBefore, aliceToken);
      expect(afterPoll.events).toHaveLength(1);
      expect(afterPoll.events[0].eventId).toBe(rows[0].id);
      expect(afterPoll.events[0].name).toBe("order.created");
      expect(afterPoll.events[0].data.orderId).toBe(created.orderId);
      expect(afterPoll.events[0].cursor).toBe(rows[0].seq);
      expect(afterPoll.truncated).toBe(false);

      const listMessages = await callTool("list_recent_events", {}, 202, aliceToken);
      const { structuredContent, isError } = toolResult(listMessages);
      expect(isError).toBeUndefined();
      const listed = (structuredContent?.events ?? []) as {
        eventId: string;
        name: string;
      }[];
      expect(listed.some((e) => e.eventId === rows[0].id)).toBe(true);
      expect(listed[0].name).toBe("order.created");
    });

    it("publishing the same outbox row twice never duplicates the occurrence", async () => {
      // Create this test's own order — never assume an earlier test
      // left an outbox row behind.
      await createOrder();
      const rows = await queryNeon<{ id: string }>(
        `SELECT id FROM event_outbox WHERE org_id = $1 AND name = 'order.created' ORDER BY seq DESC LIMIT 1`,
        [aliceOrg],
      );
      const outboxId = rows[0].id;
      const first = await deliverPublish([publishMessage(outboxId)]);
      expect(first.retry).toBe(false);
      expect(first.ackAll).toBe(true);
      const statusRows = await queryNeon<{ status: string }>(
        "SELECT status FROM event_outbox WHERE org_id = $1 AND id = $2",
        [aliceOrg, outboxId],
      );
      expect(statusRows[0].status).toBe("published");
      // Publish the same row again — the consumer skips the re-mark and
      // the occurrence still appears exactly once in poll. Cursor "0"
      // reads from the beginning: a null cursor means "from now".
      const second = await deliverPublish([publishMessage(outboxId)]);
      expect(second.retry).toBe(false);
      const all = await poll("0", aliceToken);
      const seen = all.events.filter((e) => e.eventId === outboxId);
      expect(seen).toHaveLength(1);
    });

    it("a threshold crossing emits exactly one threshold event per month", async () => {
      // The current month's total so far, then a threshold just above it.
      const totals = await queryNeon<{ total: string }>(
        `SELECT COALESCE(SUM(oi.line_total), 0)::text AS total
           FROM orders o JOIN order_items oi
             ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date < $3`,
        [aliceOrg, `${SEED_YEAR}-12-01`, `${SEED_YEAR + 1}-01-01`],
      );
      const monthTotal = Number(totals[0].total);
      const threshold = monthTotal + productPrice;
      // Step 16: update_company_settings is gated — confirm through
      // the two-call fallback.
      const setMessages = await callToolConfirmed(
        "update_company_settings",
        { salesThreshold: threshold },
        203,
        aliceToken,
      );
      const setResult = toolResult(setMessages);
      expect(setResult.isError, setResult.content?.[0]?.text).toBeUndefined();

      // One order of 2 × price crosses the threshold (monthTotal + 2×price
      // >= monthTotal + price); a second order must NOT emit a second one.
      await createOrder();
      await createOrder();
      expect(await outboxCount("sales.threshold_reached")).toBe(1);
      const rows = await queryNeon<{
        data: { month: string; total: number; threshold: number; currency: string };
      }>(
        `SELECT data FROM event_outbox
          WHERE org_id = $1 AND name = 'sales.threshold_reached' ORDER BY seq DESC LIMIT 1`,
        [aliceOrg],
      );
      expect(rows[0].data.month).toBe(ORDER_MONTH);
      expect(rows[0].data.threshold).toBe(threshold);
      expect(rows[0].data.total).toBeGreaterThanOrEqual(threshold);
      expect(typeof rows[0].data.currency).toBe("string");

      // list_recent_events names the follow-up for the threshold event.
      const listMessages = await callTool(
        "list_recent_events",
        { name: "sales.threshold_reached" },
        204,
        aliceToken,
      );
      const { structuredContent, isError } = toolResult(listMessages);
      expect(isError).toBeUndefined();
      expect(
        (structuredContent?.summary as string) ?? "",
      ).toContain("start a sales report");
    });

    it("cross-company callers see none of Alice's events and cannot unsubscribe her subscription", async () => {
      const bobPoll = await poll(null, bobToken);
      expect(bobPoll.events).toHaveLength(0);
      const bobList = await callTool("list_recent_events", {}, 205, bobToken);
      const bobResult = toolResult(bobList);
      expect(bobResult.isError).toBeUndefined();
      expect((bobResult.structuredContent?.events as unknown[]) ?? []).toHaveLength(0);

      // Alice subscribes; Bob cannot remove it (reads as missing).
      const subMessages = await callTool(
        "subscribe_to_events",
        { name: "order.created", webhookUrl: "https://example.com/hooks/alice" },
        206,
        aliceToken,
      );
      const subResult = toolResult(subMessages);
      expect(subResult.isError).toBeUndefined();
      const subscriptionId = subResult.structuredContent?.subscriptionId as string;
      expect(subscriptionId).toBeTruthy();
      const bobUnsub = await callTool(
        "unsubscribe_from_events",
        { subscriptionId },
        207,
        bobToken,
      );
      const bobUnsubResult = toolResult(bobUnsub);
      expect(bobUnsubResult.isError).toBe(true);
      expect(bobUnsubResult.content?.[0]?.text).toContain(
        "Subscription not found",
      );
      // Alice can remove her own.
      // Step 16: unsubscribe_from_events is gated — confirm through the
      // two-call fallback.
      const aliceUnsub = await callToolConfirmed(
        "unsubscribe_from_events",
        { subscriptionId },
        208,
        aliceToken,
      );
      const aliceUnsubResult = toolResult(aliceUnsub);
      expect(aliceUnsubResult.isError).toBeUndefined();
      expect(aliceUnsubResult.structuredContent?.removed).toBe(true);
      // A second removal reads as missing.
      const again = await callTool(
        "unsubscribe_from_events",
        { subscriptionId },
        209,
        aliceToken,
      );
      expect(toolResult(again).isError).toBe(true);
    });

    it("a member of the same company can poll and list the company's events", async () => {
      // Create this test's own order — never assume an earlier test
      // left events behind.
      await createOrder();
      // Cursor "0" reads from the beginning: a null cursor means
      // "from now" (empty list + the current max seq), by design.
      const carolPoll = await poll("0", carolToken);
      expect(carolPoll.events.length).toBeGreaterThan(0);
      const carolList = await callTool("list_recent_events", {}, 210, carolToken);
      const result = toolResult(carolList);
      expect(result.isError).toBeUndefined();
      expect(
        ((result.structuredContent?.events as unknown[]) ?? []).length,
      ).toBeGreaterThan(0);
    });

    it("a failed create_order leaves no outbox row", async () => {
      const before = await outboxCount();
      const messages = await callTool(
        "create_order",
        {
          customerId,
          items: [
            { productId: "00000000-0000-0000-0000-000000000000", quantity: 1 },
          ],
        },
        211,
        aliceToken,
      );
      const { isError } = toolResult(messages);
      expect(isError).toBe(true);
      expect(await outboxCount()).toBe(before);
    });
  },
);
