// Step 15 — MCP Events extension (src/events.ts).
//
// The installed SDK (2.4.0) has NO Events runtime (dist/ext/ holds only
// `skills`), so the events/* JSON-RPC methods are handled here, at the
// HTTP layer, inside the /mcp branch after auth + tenant resolution
// (see src/index.ts) — the same pattern as Tasks in step 14. Shapes
// follow the MCP Events overview (modelcontextprotocol.io/extensions/
// events/overview, SEP-3415 Final, Beta) where it names them; where the
// overview does not name exact param/result fields, the shapes are this
// server's own, documented in step-16-prep/DESIGN.md — NOT claimed to
// be the spec's exact wire shapes (the beta spec fetch was refused,
// and the gap is recorded in NOTES.md, not papered over).
//
// Two event types:
//   order.created — an order was placed. Payload: order ID, total,
//     customer name, order date. Never full personal data.
//   sales.threshold_reached — the month's sales crossed the company's
//     configurable sales threshold (company_settings.sales_threshold;
//     0 = never configured = no threshold events). Payload: month,
//     total, threshold, currency.
//
// Delivery (the extension's three modes; this server offers two):
//   poll    — events/poll reads the outbox for the caller's company.
//   webhook — events/subscribe registers an https callback URL; the
//     publish consumer POSTs signed occurrences to it.
//   push (events/stream) is NOT offered: a serverless Worker cannot
//     hold a durable per-subscriber stream, and no mode is mandatory.
//
// Flow: create_order / submit_draft write the event rows into the
// transactional outbox IN THE SAME Neon transaction as the order
// (src/events.ts emitOrderEvents, called inside the tool's forTenant
// callback), then enqueue a publish message after the commit. The queue
// consumer (publishOutboxRow) marks the row published and fans out to
// the company's webhook subscribers (one DO per company, src/
// company-events.ts). Every event carries a stable eventId, so a client
// that receives it twice discards the copy. Cursors are the outbox
// sequence, opaque to the client.

import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import type { TenantContext, TenantEnvelope } from "./tenant";
import { forTenant, resolveTier } from "./tenant-router";
import type { TenantQuery } from "./neon";
import type { CreatedOrder } from "./neon";
import type { CompanySettings } from "./settings";
import {
  addSubscription,
  getSubscription,
  listSubscriptions,
  removeSubscription,
  type EventSubscription,
} from "./company-events";
import * as schema from "./db/auth-schema";

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

/** Queue names (wrangler.jsonc). The step number keeps a later copy
 * from taking this step's messages. */
export const EVENTS_QUEUE = "learn-mcp-step-16-events";
export const EVENTS_DLQ = "learn-mcp-step-16-events-dlq";

/** The two event names this server emits. */
export const EVENT_NAMES = [
  "order.created",
  "sales.threshold_reached",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export interface EventDefinition {
  name: EventName;
  description: string;
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
  delivery: ("poll" | "webhook")[];
}

export const EVENT_DEFINITIONS: EventDefinition[] = [
  {
    name: "order.created",
    description:
      "A new order was placed for your company. Payload: order ID, total, customer name, order date.",
    inputSchema: { type: "object", properties: {} },
    payloadSchema: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        total: { type: "number" },
        customerName: { type: "string" },
        orderDate: { type: "string" },
      },
      required: ["orderId", "total", "customerName", "orderDate"],
    },
    delivery: ["poll", "webhook"],
  },
  {
    name: "sales.threshold_reached",
    description:
      "The month's sales crossed your company's sales threshold. Payload: month, total, threshold, currency.",
    inputSchema: { type: "object", properties: {} },
    payloadSchema: {
      type: "object",
      properties: {
        month: { type: "string" },
        total: { type: "number" },
        threshold: { type: "number" },
        currency: { type: "string" },
      },
      required: ["month", "total", "threshold", "currency"],
    },
    delivery: ["poll", "webhook"],
  },
];

export interface EventOccurrence {
  eventId: string;
  name: EventName;
  timestamp: string;
  data: Record<string, unknown>;
  /** Opaque cursor: the outbox sequence. Clients must not parse it. */
  cursor: string;
}

interface OutboxRow {
  id: string;
  seq: number;
  name: EventName;
  data: Record<string, unknown>;
  status: string;
  created_at: string;
}

function toOccurrence(row: OutboxRow): EventOccurrence {
  return {
    eventId: row.id,
    name: row.name,
    timestamp: row.created_at,
    data: row.data,
    cursor: String(row.seq),
  };
}

/** The cursor is the outbox sequence, as a string. Returns null when
 * the cursor is not a non-negative integer. */
export function parseCursor(cursor: unknown): number | null {
  if (typeof cursor !== "string") return null;
  if (!/^\d+$/.test(cursor)) return null;
  const n = Number(cursor);
  return Number.isSafeInteger(n) ? n : null;
}

/** Insert one event row into the outbox, in the caller's transaction.
 * ON CONFLICT DO NOTHING on the dedup key: a retried write (or a
 * second order crossing the same month's threshold) inserts nothing.
 * Returns the new row's id, or null when the row already existed. */
export async function writeOutboxEvent(
  tx: TenantQuery,
  orgId: string,
  name: EventName,
  dedupKey: string,
  data: Record<string, unknown>,
): Promise<string | null> {
  const rows = await tx(
    `INSERT INTO event_outbox (org_id, name, dedup_key, data)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (dedup_key) DO NOTHING
     RETURNING id`,
    [orgId, name, dedupKey, JSON.stringify(data)],
  );
  if (rows.length === 0) return null;
  return String(rows[0].id);
}

/** The month's revenue for the company, read inside the order's own
 * transaction (the new order is visible in-tx). */
async function monthTotalInTx(
  tx: TenantQuery,
  orgId: string,
  month: string,
): Promise<number> {
  const rows = await tx(
    `SELECT COALESCE(SUM(oi.line_total), 0)::text AS total
       FROM orders o JOIN order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
        AND o.order_date >= $2 AND o.order_date <= $3`,
    [orgId, `${month}-01`, `${month}-31`],
  );
  return Number(rows[0]?.total ?? 0);
}

/** Write the events one order causes, in the SAME transaction as the
 * order itself — a rolled-back order never sends an event. Always
 * writes `order.created`; writes `sales.threshold_reached` only when
 * the company configured a threshold (> 0) and this order takes the
 * month's total to or over it. The threshold insert is deduped on
 * `threshold:<orgId>:<YYYY-MM>`, so it fires once per month per
 * company however many orders cross it. Returns the order.created
 * outbox row id (for the publish enqueue after the commit), or null
 * when the row already existed (a retried write). */
export async function emitOrderEvents(
  tx: TenantQuery,
  ctx: TenantContext,
  created: CreatedOrder,
  settings: CompanySettings,
): Promise<{ orderEventId: string | null; thresholdEventId: string | null }> {
  const orderEventId = await writeOutboxEvent(
    tx,
    ctx.orgId,
    "order.created",
    `order:${created.orderId}`,
    {
      orderId: created.orderId,
      // A number, not the pg-numeric string create_order returns:
      // the threshold event's total is a number too, and clients do
      // arithmetic on totals. (Caught by the step-16 tests: the outbox
      // stored "5000.00" while the threshold stored 87000.)
      total: Number(created.total),
      customerName: created.customerName,
      orderDate: created.orderDate,
    },
  );
  let thresholdEventId: string | null = null;
  const threshold = settings.salesThreshold;
  if (threshold > 0) {
    const month = created.orderDate.slice(0, 7);
    const total = await monthTotalInTx(tx, ctx.orgId, month);
    if (total >= threshold) {
      thresholdEventId = await writeOutboxEvent(
        tx,
        ctx.orgId,
        "sales.threshold_reached",
        `threshold:${ctx.orgId}:${month}`,
        {
          month,
          total,
          threshold,
          currency: settings.currency,
        },
      );
    }
  }
  return { orderEventId, thresholdEventId };
}

/** Read the caller's company's outbox rows, newest first (the
 * `list_recent_events` fallback tool). `cursor` pages backwards:
 * rows with seq < cursor. Returns occurrences + nextCursor (null when
 * there are no more rows). */
export async function listRecentEvents(
  env: Env,
  ctx: TenantContext,
  opts: { name?: EventName; limit?: number; cursor?: number | null },
): Promise<{ events: EventOccurrence[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const rows = await forTenant(env, ctx, async (tx) => {
    if (opts.name !== undefined) {
      if (opts.cursor !== undefined && opts.cursor !== null) {
        return tx(
          `SELECT id, seq, name, data, status, created_at FROM event_outbox
            WHERE org_id = $1 AND name = $2 AND seq < $3
            ORDER BY seq DESC LIMIT $4`,
          [ctx.orgId, opts.name, opts.cursor, limit],
        );
      }
      return tx(
        `SELECT id, seq, name, data, status, created_at FROM event_outbox
          WHERE org_id = $1 AND name = $2
          ORDER BY seq DESC LIMIT $3`,
        [ctx.orgId, opts.name, limit],
      );
    }
    if (opts.cursor !== undefined && opts.cursor !== null) {
      return tx(
        `SELECT id, seq, name, data, status, created_at FROM event_outbox
          WHERE org_id = $1 AND seq < $2
          ORDER BY seq DESC LIMIT $3`,
        [ctx.orgId, opts.cursor, limit],
      );
    }
    return tx(
      `SELECT id, seq, name, data, status, created_at FROM event_outbox
        WHERE org_id = $1
        ORDER BY seq DESC LIMIT $2`,
      [ctx.orgId, limit],
    );
  });
  const parsed = rows.map((r) => parseOutboxRow(r as Record<string, unknown>));
  const events = parsed.map(toOccurrence);
  const nextCursor =
    parsed.length === limit ? String(parsed[parsed.length - 1].seq) : null;
  return { events, nextCursor };
}

function parseOutboxRow(r: Record<string, unknown>): OutboxRow {
  return {
    id: String(r.id),
    seq: Number(r.seq),
    name: String(r.name) as EventName,
    data:
      typeof r.data === "string"
        ? (JSON.parse(r.data) as Record<string, unknown>)
        : (r.data as Record<string, unknown>),
    status: String(r.status),
    created_at: String(r.created_at),
  };
}

/** Poll the outbox for events after a cursor (`events/poll`). A null /
 * absent cursor means "start from now": the first poll returns no
 * events and the current max sequence as nextCursor, which the client
 * stores and passes next time. `truncated` is always false in this
 * step — and the code says so plainly rather than computing a number
 * that looks meaningful but is not. Why: seq is ONE global sequence
 * shared by every company, so an org's rows are sparse in it (an org
 * whose first event is seq 77 simply never had rows 1–76), and the
 * poll runs inside forTenant, so RLS scopes every MIN/MAX to the
 * caller's own rows anyway. Comparing the cursor against either the
 * "global" min (which RLS turns into the org's min) or the org's min
 * cannot tell this org whether ITS rows were deleted — it only fires
 * when the cursor predates the org's own history, which is exactly
 * when nothing was missed. The earlier formula did that: it passed
 * once only because the first test org's first row happened to be
 * seq 1, then failed on every later run. There is no cleanup job in
 * this step, so no row can have been deleted and nothing can have
 * been truncated. A step that adds retention (step 18 ops item) must
 * introduce a per-org watermark before `truncated` can ever be true. */
export async function pollEvents(
  env: Env,
  ctx: TenantContext,
  opts: { name?: EventName; cursor?: number | null; limit?: number },
): Promise<{
  events: EventOccurrence[];
  nextCursor: string;
  truncated: boolean;
}> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const result = await forTenant(env, ctx, async (tx) => {
    const maxRows = await tx(
      `SELECT COALESCE(MAX(seq), 0)::text AS max_seq
         FROM event_outbox WHERE org_id = $1`,
      [ctx.orgId],
    );
    const maxSeq = Number(maxRows[0]?.max_seq ?? 0);
    if (opts.cursor === undefined || opts.cursor === null) {
      return { events: [], nextCursor: String(maxSeq), truncated: false };
    }
    const cursor = opts.cursor;
    const rows =
      opts.name !== undefined
        ? await tx(
            `SELECT id, seq, name, data, status, created_at FROM event_outbox
              WHERE org_id = $1 AND name = $2 AND seq > $3
              ORDER BY seq ASC LIMIT $4`,
            [ctx.orgId, opts.name, cursor, limit],
          )
        : await tx(
            `SELECT id, seq, name, data, status, created_at FROM event_outbox
              WHERE org_id = $1 AND seq > $2
              ORDER BY seq ASC LIMIT $3`,
            [ctx.orgId, cursor, limit],
          );
    const parsed = rows.map((r) => parseOutboxRow(r as Record<string, unknown>));
    const nextCursor =
      parsed.length > 0
        ? String(parsed[parsed.length - 1].seq)
        : String(cursor);
    return {
      events: parsed.map(toOccurrence),
      nextCursor,
      // Always false: see the doc comment above (no cleanup job, and
      // a global sparse sequence cannot prove this org lost rows).
      truncated: false,
    };
  });
  return result;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/** Validate a webhook callback URL. Returns an error message, or null
 * when the URL is acceptable. Rules (README prompt 4 + the extension's
 * security model): https only; the host must not be localhost or a
 * loopback / private / link-local address. The check is LEXICAL — a
 * Worker cannot do a DNS lookup — so a hostname that resolves to a
 * private address is not caught; that limit is recorded in NOTES.md.
 * The mitigation is that the URL is supplied by the subscriber
 * themselves, so the SSRF target is their own endpoint; the check
 * stops accidental or internal mistakes, not a determined attacker
 * with DNS control. */
export function validateWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "webhookUrl is not a valid URL.";
  }
  if (url.protocol !== "https:") {
    return "webhookUrl must use https.";
  }
  // URL.hostname keeps the brackets on IPv6 literals ("[::1]") in
  // this runtime — strip them so the checks below see "::1".
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost")
  ) {
    return "webhookUrl must not point at localhost.";
  }
  // IPv4: reject loopback, private (10/8, 172.16/12, 192.168/16),
  // link-local (169.254/16, incl. the cloud metadata address), and
  // the unspecified address 0.0.0.0 (not a public routable address).
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 0 ||
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    ) {
      return "webhookUrl must not point at a private or loopback address.";
    }
  }
  // IPv6: loopback, unique-local, link-local, IPv4-mapped loopback.
  if (
    host === "::1" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe8") ||
    host.startsWith("fe9") ||
    host.startsWith("fea") ||
    host.startsWith("feb") ||
    host.includes(":127.0.0.1") ||
    host.includes(":10.") ||
    host.includes(":192.168.")
  ) {
    return "webhookUrl must not point at a private or loopback address.";
  }
  return null;
}

/** Standard Webhooks signature: `v1,<base64 HMAC-SHA256(secret,
 * "<eventId>.<timestamp>.<body>")>`. */
export async function signWebhook(
  secret: string,
  eventId: string,
  timestamp: number,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${eventId}.${timestamp}.${body}`),
  );
  const bytes = new Uint8Array(signature);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `v1,${btoa(binary)}`;
}

/** POST one signed occurrence to one subscriber. Throws on any
 * failure (network, timeout, non-2xx) — the queue consumer treats it
 * as a retryable delivery failure. No redirects are followed
 * (`redirect: "manual"` — any 3xx is a failure). 5s timeout. */
export async function deliverWebhook(
  sub: EventSubscription,
  occurrence: EventOccurrence,
): Promise<void> {
  const body = JSON.stringify(occurrence);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signWebhook(
    sub.secret,
    occurrence.eventId,
    timestamp,
    body,
  );
  const res = await fetch(sub.webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": occurrence.eventId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) {
    throw new Error(
      `webhook delivery to ${sub.webhookUrl} failed with HTTP ${res.status}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Queue publishing
// ---------------------------------------------------------------------------

/** The events-queue message: publish one outbox row. Carries the
 * step-07 tenant envelope; the consumer re-checks membership before
 * touching data. */
export interface EventPublishMessage extends TenantEnvelope {
  kind: "publish";
  outboxId: string;
}

/** Build the tenant context for a queue message: membership re-read
 * from D1 right now + tier re-resolved fresh (never trusted from the
 * message). Returns null when the starter is no longer a member. */
async function contextForEnvelope(
  env: Env,
  envelope: TenantEnvelope,
): Promise<TenantContext | null> {
  const db = drizzle(env.DB);
  const memberships = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, envelope.orgId),
        eq(schema.member.userId, envelope.userId),
      ),
    )
    .limit(1);
  if (memberships.length === 0) return null;
  const tierInfo = await resolveTier(env, envelope.orgId);
  return {
    orgId: envelope.orgId,
    userId: envelope.userId,
    role: memberships[0].role,
    tier: tierInfo.tier,
    databaseBinding: tierInfo.databaseBinding,
  };
}

/** Is this user still a member of this company, re-read from D1 now? */
async function stillMember(
  env: Env,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, orgId),
        eq(schema.member.userId, userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Publish one outbox row: mark it published, then fan out to the
 * company's webhook subscribers of that event name. Returns "done"
 * (ack), "retry" (a transient failure — re-queue), or "dead" (the row
 * does not belong to this company, or the starter is gone — ack, the
 * row stays pending and is never published for a stranger).
 *
 * Idempotency: a row already marked published is skipped (a retried
 * message re-sends webhooks — at-least-once — and clients dedup by
 * eventId, per the extension). The mark happens BEFORE the fan-out, so
 * a crash mid-fan-out never double-marks; a retry re-sends, never
 * re-marks. */
export async function processEventPublishMessage(
  env: Env,
  message: EventPublishMessage,
): Promise<"done" | "retry" | "dead"> {
  const ctx = await contextForEnvelope(env, message);
  if (ctx === null) return "dead";
  let row: OutboxRow | null = null;
  try {
    const rows = await forTenant(env, ctx, async (tx) =>
      tx(
        `SELECT id, seq, name, data, status, created_at FROM event_outbox
          WHERE org_id = $1 AND id = $2`,
        [ctx.orgId, message.outboxId],
      ),
    );
    if (rows.length === 0) return "dead";
    row = parseOutboxRow(rows[0] as Record<string, unknown>);
  } catch (error) {
    // A Neon/Hyperdrive error is transient — retry the message.
    if (isTransientError(error)) return "retry";
    throw error;
  }
  if (row.status === "published") {
    // Already published (a retried message): re-send the webhooks
    // below — at-least-once, clients dedup by eventId.
  } else if (row.status === "failed") {
    return "done";
  } else {
    try {
      await forTenant(env, ctx, async (tx) => {
        await tx(
          `UPDATE event_outbox SET status = 'published',
                  published_at = now()
            WHERE org_id = $1 AND id = $2 AND status = 'pending'`,
          [ctx.orgId, row!.id],
        );
      });
    } catch (error) {
      if (isTransientError(error)) return "retry";
      throw error;
    }
  }
  const occurrence = toOccurrence(row);
  let subscribers: EventSubscription[];
  try {
    subscribers = await listSubscriptions(env, ctx);
  } catch {
    // The DO is unreachable — transient, retry the whole message.
    return "retry";
  }
  for (const sub of subscribers) {
    if (sub.eventName !== row.name) continue;
    // Delivery-time authorization re-check: a removed member's
    // subscription is deleted and never delivered to.
    if (!(await stillMember(env, ctx.orgId, sub.createdByUserId))) {
      await removeSubscription(env, ctx, sub.id).catch(() => {});
      continue;
    }
    try {
      await deliverWebhook(sub, occurrence);
    } catch {
      // One subscriber's failure must not block the others — but the
      // message retries, so the failed delivery is attempted again
      // (and the others receive a duplicate, which they dedup by
      // eventId). After 3 retries the message moves to the DLQ.
      return "retry";
    }
  }
  return "done";
}

/** Mark an outbox row failed (the events DLQ consumer's job): the
 * event itself was published; the delivery failed 3 times. The row
 * stays readable via list_recent_events — the fallback never depends
 * on webhook delivery. */
export async function markEventRowFailed(
  env: Env,
  message: EventPublishMessage,
): Promise<void> {
  const ctx = await contextForEnvelope(env, message);
  if (ctx === null) return;
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE event_outbox SET status = 'failed'
        WHERE org_id = $1 AND id = $2 AND status = 'published'`,
      [ctx.orgId, message.outboxId],
    );
  }).catch(() => {});
}

function isTransientError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Neon is not configured") ||
    message.includes("fetch failed") ||
    message.includes("connection") ||
    message.includes("timeout") ||
    message.includes("Too many") ||
    message.includes("rate limit")
  );
}

// ---------------------------------------------------------------------------
// HTTP-layer wire methods (events/list, events/subscribe, events/poll)
// ---------------------------------------------------------------------------

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function jsonRpcResult(id: string | number | null, result: unknown): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", result, id: id ?? null }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: id ?? null }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function handleList(
  id: string | number | null,
): Promise<Response> {
  return jsonRpcResult(id, {
    events: EVENT_DEFINITIONS.map((d) => ({
      name: d.name,
      description: d.description,
      inputSchema: d.inputSchema,
      payloadSchema: d.payloadSchema,
      delivery: d.delivery,
    })),
  });
}

async function handleSubscribe(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
  params: Record<string, unknown>,
): Promise<Response> {
  const name = params.name;
  if (typeof name !== "string" || !(EVENT_NAMES as readonly string[]).includes(name)) {
    return jsonRpcError(
      id,
      -32602,
      `events/subscribe requires name to be one of: ${EVENT_NAMES.join(", ")}.`,
    );
  }
  const webhookUrl = params.webhookUrl;
  if (typeof webhookUrl !== "string" || webhookUrl.length === 0) {
    return jsonRpcError(
      id,
      -32602,
      "events/subscribe requires a webhookUrl string (webhook is the only subscribable mode on this server).",
    );
  }
  // This server's events take no subscription arguments.
  if (
    params.arguments !== undefined &&
    params.arguments !== null &&
    typeof params.arguments === "object" &&
    Object.keys(params.arguments as Record<string, unknown>).length > 0
  ) {
    return jsonRpcError(
      id,
      -32602,
      "This event takes no subscription arguments.",
    );
  }
  const urlError = validateWebhookUrl(webhookUrl);
  if (urlError !== null) {
    return jsonRpcError(id, -32602, urlError);
  }
  try {
    const sub: EventSubscription = {
      id: crypto.randomUUID(),
      eventName: name as EventName,
      webhookUrl,
      // The secret is generated here and stored in the DO; it is never
      // returned to the client (see src/company-events.ts).
      secret: crypto.randomUUID(),
      createdByUserId: caller.userId,
      createdAt: Date.now(),
    };
    await addSubscription(env, caller, sub);
    return jsonRpcResult(id, {
      subscriptionId: sub.id,
      name: sub.eventName,
      mode: "webhook",
    });
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

async function handlePoll(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
  params: Record<string, unknown>,
): Promise<Response> {
  const name = params.name;
  if (
    name !== undefined &&
    (typeof name !== "string" ||
      !(EVENT_NAMES as readonly string[]).includes(name))
  ) {
    return jsonRpcError(
      id,
      -32602,
      `events/poll name must be one of: ${EVENT_NAMES.join(", ")}.`,
    );
  }
  const cursor =
    params.cursor === undefined || params.cursor === null
      ? null
      : parseCursor(params.cursor);
  if (params.cursor !== undefined && params.cursor !== null && cursor === null) {
    return jsonRpcError(
      id,
      -32602,
      "events/poll cursor must be an opaque cursor returned by a previous poll.",
    );
  }
  const limit =
    typeof params.limit === "number" ? Math.floor(params.limit) : undefined;
  try {
    const result = await pollEvents(env, caller, {
      name: name as EventName | undefined,
      cursor,
      limit,
    });
    return jsonRpcResult(id, result);
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

/** Route one events/* JSON-RPC request (already authenticated, caller
 * already resolved). Returns null when the method is not an events
 * method the server handles — the caller then passes the request to
 * the MCP handler. Notifications (no id) get no response (202, empty). */
export async function handleEventRequest(
  env: Env,
  caller: TenantContext,
  req: JsonRpcRequest,
): Promise<Response | null> {
  const method = req.method;
  if (!method.startsWith("events/")) return null;
  const id = req.id ?? null;
  if (id === null || id === undefined) {
    // A notification: events methods are requests, not notifications.
    return new Response(null, { status: 202 });
  }
  const params =
    req.params !== undefined &&
    typeof req.params === "object" &&
    req.params !== null
      ? (req.params as Record<string, unknown>)
      : {};
  switch (method) {
    case "events/list":
      return handleList(id);
    case "events/subscribe":
      return handleSubscribe(env, caller, id, params);
    case "events/poll":
      return handlePoll(env, caller, id, params);
    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** The subscribe/unsubscribe tool helpers (src/index.ts tools). */
export async function subscribeTool(
  env: Env,
  caller: TenantContext,
  name: EventName,
  webhookUrl: string,
): Promise<{ subscriptionId: string; name: EventName; mode: "webhook" }> {
  const urlError = validateWebhookUrl(webhookUrl);
  if (urlError !== null) throw new Error(urlError);
  const sub: EventSubscription = {
    id: crypto.randomUUID(),
    eventName: name,
    webhookUrl,
    secret: crypto.randomUUID(),
    createdByUserId: caller.userId,
    createdAt: Date.now(),
  };
  await addSubscription(env, caller, sub);
  return { subscriptionId: sub.id, name: sub.eventName, mode: "webhook" };
}

export async function unsubscribeTool(
  env: Env,
  caller: TenantContext,
  subscriptionId: string,
  isAdmin: boolean,
): Promise<boolean> {
  const sub = await getSubscription(env, caller, subscriptionId);
  if (sub === null) return false;
  // Only the subscriber or an admin may remove it. A foreign id reads
  // as missing either way (the DO is company-scoped, so a foreign id
  // is simply not there).
  if (sub.createdByUserId !== caller.userId && !isAdmin) return false;
  return removeSubscription(env, caller, subscriptionId);
}
