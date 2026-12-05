// Step 13 — Sales report logic (src/reports.ts).
//
// The Workflow class in src/workflows.ts is thin: named step.do
// wrappers calling these helpers with `this.env`. The helpers are
// written so the tests can call them directly (real Neon, no Workflow
// runtime) — the Workflow wiring itself is verified live on deploy.
//
// Every helper that touches Neon takes a TenantContext built fresh
// from the database (membership re-read from D1 + tier re-resolved),
// never the role captured when the run began: a user removed or
// demoted mid-run must not get their report published.

import { NonRetryableError } from "cloudflare:workflows";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import type { TenantContext, TenantEnvelope } from "./tenant";
import { forTenant, resolveTier } from "./tenant-router";
import { isAdminRole } from "./auth";
import * as schema from "./db/auth-schema";

export const REPORT_APPROVAL_TIMEOUT_SECONDS = 24 * 60 * 60; // 24h
export const REPORT_PAGE_SIZE = 100;

/** Step 14 — confirmation threshold. A report covering more than this
 * many orders in its year needs the user's confirmation first (the task
 * starts `input_required` and the Workflow waits before reading any
 * orders). Seeded data has 27 orders, so ordinary reports never trip
 * it; a big company would. The README's "more than a year of orders"
 * can only mean size — the tool reports on one year — so size is what
 * this measures. */
export const REPORT_CONFIRM_THRESHOLD = 500;

export interface ReportParams extends TenantEnvelope {
  year: number;
  name: string | null;
  runId: string;
  approvalTimeoutSeconds: number;
  /** Step 14: whether the run must wait for the user's confirmation
   * before reading orders (year's order count over the threshold). */
  requiresConfirmation: boolean;
  /** Step 14: the year's order count, counted by the tool before the
   * run starts (stated in the confirmation form). */
  orderCount: number;
}

export interface ReportLine {
  orderId: string;
  orderDate: string;
  customerName: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface ReportTotals {
  byMonth: { month: string; orders: number; revenue: number }[];
  byProduct: { product: string; orders: number; revenue: number }[];
  byCustomer: { customer: string; orders: number; totalSpent: number }[];
  grand: { orders: number; revenue: number };
}

export interface ReportRow {
  runId: string;
  orgId: string;
  userId: string;
  year: number;
  name: string | null;
  status: string;
  totals: ReportTotals | null;
  refusedReason: string | null;
  error: string | null;
  /** Step 14 (migration 012): the year's order count, as counted by the
   * tool before the run started; null for step-13 rows. */
  orderCount: number | null;
  /** Step 14 (migration 012): whether the run waits for confirmation. */
  requiresConfirmation: boolean;
  /** Step 14: row timestamps (tasks/get `createdAt` / `lastUpdatedAt`). */
  createdAt: string;
  updatedAt: string;
}

/** Thrown when a run must end refused (not errored): the starter lost
 * membership, the approver lost admin rights, or the approval timed
 * out. The Workflow's run() catches it, marks the report refused with
 * the reason, and returns normally.
 *
 * It extends NonRetryableError on purpose: a refusal is FINAL, not a
 * transient failure, so a step that throws it must NOT be retried.
 * (Without this, step.do retried the publish step 3 times over ~70s —
 * and if the membership was restored in that window, the run published
 * after all. The removal test caught exactly that.) The error keeps
 * the base class's name on purpose: the Workflow engine recognises a
 * non-retryable step failure by `error.name === "NonRetryableError"`
 * (or a message starting with it), so renaming it would make the
 * engine retry it again.
 *
 * The message carries a `RunRefused: ` marker on purpose too: the
 * engine rethrows a step's error as a NEW Error when it reaches
 * run() — `instanceof RunRefusedError` does not survive the crossing
 * (the run ended "failed" with error "NonRetryableError: …" instead
 * of "refused"). The marker in the message does survive, so run()
 * recognises refusals with runRefusedReason() below. */
const RUN_REFUSED_MARKER = "RunRefused: ";

export class RunRefusedError extends NonRetryableError {
  constructor(reason: string) {
    super(`${RUN_REFUSED_MARKER}${reason}`);
  }
}

/** Return the refusal reason when `error` is a refusal — thrown
 * directly (instanceof) or rethrown by the Workflow engine as a plain
 * Error with its own prefix (marker found in the message) — else null. */
export function runRefusedReason(error: unknown): string | null {
  if (error instanceof RunRefusedError) {
    return error.message.slice(RUN_REFUSED_MARKER.length);
  }
  if (error instanceof Error) {
    const at = error.message.indexOf(RUN_REFUSED_MARKER);
    if (at >= 0) return error.message.slice(at + RUN_REFUSED_MARKER.length);
  }
  return null;
}

/** Build the tenant context for a run: membership re-read from D1
 * right now + tier re-resolved fresh. Returns null when the starter
 * is no longer a member of the company. */
export async function contextForRun(
  env: Env,
  params: ReportParams,
): Promise<TenantContext | null> {
  const db = drizzle(env.DB);
  const memberships = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, params.orgId),
        eq(schema.member.userId, params.userId),
      ),
    )
    .limit(1);
  if (memberships.length === 0) return null;
  const tierInfo = await resolveTier(env, params.orgId);
  return {
    orgId: params.orgId,
    userId: params.userId,
    role: memberships[0].role,
    tier: tierInfo.tier,
    databaseBinding: tierInfo.databaseBinding,
  };
}

/** The approver's current role, read from D1 right now (used by the
 * publish step, right before the consequential action). */
export async function approverIsAdmin(
  env: Env,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const db = drizzle(env.DB);
  const memberships = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, orgId),
        eq(schema.member.userId, userId),
      ),
    )
    .limit(1);
  if (memberships.length === 0) return false;
  return isAdminRole(memberships[0].role);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Page a year of the caller's orders from Neon (keyset pagination,
 * 100 lines/page, RLS-scoped through the tenant router). Reads are
 * idempotent by nature — a retried step re-reads the same year. */
export async function readYearOrders(
  env: Env,
  ctx: TenantContext,
  year: number,
): Promise<ReportLine[]> {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const lines: ReportLine[] = [];
  let cursorOrderId: string | null = null;
  let cursorItemId: string | null = null;
  for (;;) {
    const page = await forTenant(env, ctx, async (tx) => {
      if (cursorOrderId === null || cursorItemId === null) {
        return tx(
          `SELECT o.order_id, o.order_date, c.name AS customer_name,
                  p.name AS product_name, oi.quantity,
                  oi.unit_price::text AS unit_price,
                  oi.line_total::text AS line_total,
                  oi.order_item_id
             FROM orders o
             JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
             JOIN products p ON p.org_id = o.org_id AND p.product_id = oi.product_id
            WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
            ORDER BY o.order_id ASC, oi.order_item_id ASC
            LIMIT $4`,
          [ctx.orgId, from, to, REPORT_PAGE_SIZE],
        );
      }
      return tx(
        `SELECT o.order_id, o.order_date, c.name AS customer_name,
                p.name AS product_name, oi.quantity,
                oi.unit_price::text AS unit_price,
                oi.line_total::text AS line_total,
                oi.order_item_id
           FROM orders o
           JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
           JOIN products p ON p.org_id = o.org_id AND p.product_id = oi.product_id
          WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3
            AND (o.order_id, oi.order_item_id) > ($4, $5)
          ORDER BY o.order_id ASC, oi.order_item_id ASC
          LIMIT $6`,
        [ctx.orgId, from, to, cursorOrderId, cursorItemId, REPORT_PAGE_SIZE],
      );
    });
    if (page.length === 0) break;
    for (const row of page) {
      lines.push({
        orderId: String(row.order_id),
        orderDate: String(row.order_date),
        customerName: String(row.customer_name),
        productName: String(row.product_name),
        quantity: Number(row.quantity),
        unitPrice: Number(row.unit_price),
        lineTotal: Number(row.line_total),
      });
    }
    const last = page[page.length - 1];
    cursorOrderId = String(last.order_id);
    cursorItemId = String(last.order_item_id);
    if (page.length < REPORT_PAGE_SIZE) break;
  }
  return lines;
}

/** Pure aggregation: totals by month, by product, by customer, plus
 * grand totals. Pure, so a retry returns the same result. */
export function computeTotals(lines: ReportLine[]): ReportTotals {
  const byMonth = new Map<string, { orders: Set<string>; revenue: number }>();
  const byProduct = new Map<string, { orders: Set<string>; revenue: number }>();
  const byCustomer = new Map<string, { orders: Set<string>; totalSpent: number }>();
  const grandOrders = new Set<string>();
  let grandRevenue = 0;
  for (const line of lines) {
    const month = line.orderDate.slice(0, 7);
    const m = byMonth.get(month) ?? { orders: new Set(), revenue: 0 };
    m.orders.add(line.orderId);
    m.revenue += line.lineTotal;
    byMonth.set(month, m);
    const p = byProduct.get(line.productName) ?? { orders: new Set(), revenue: 0 };
    p.orders.add(line.orderId);
    p.revenue += line.lineTotal;
    byProduct.set(line.productName, p);
    const c = byCustomer.get(line.customerName) ?? { orders: new Set(), totalSpent: 0 };
    c.orders.add(line.orderId);
    c.totalSpent += line.lineTotal;
    byCustomer.set(line.customerName, c);
    grandOrders.add(line.orderId);
    grandRevenue += line.lineTotal;
  }
  return {
    byMonth: [...byMonth.entries()]
      .map(([month, v]) => ({ month, orders: v.orders.size, revenue: round2(v.revenue) }))
      .sort((a, b) => (a.month < b.month ? -1 : 1)),
    byProduct: [...byProduct.entries()]
      .map(([product, v]) => ({ product, orders: v.orders.size, revenue: round2(v.revenue) }))
      .sort((a, b) => b.revenue - a.revenue),
    byCustomer: [...byCustomer.entries()]
      .map(([customer, v]) => ({ customer, orders: v.orders.size, totalSpent: round2(v.totalSpent) }))
      .sort((a, b) => b.totalSpent - a.totalSpent),
    grand: { orders: grandOrders.size, revenue: round2(grandRevenue) },
  };
}

/** Step 14 — count the year's orders (one cheap COUNT, no order lines
 * read). The start tool calls this before creating the Workflow, to
 * decide whether the report needs confirming first. */
export async function countYearOrders(
  env: Env,
  ctx: TenantContext,
  year: number,
): Promise<number> {
  const rows = await forTenant(env, ctx, async (tx) =>
    tx(
      `SELECT COUNT(*)::text AS n FROM orders
        WHERE org_id = $1 AND order_date >= $2 AND order_date <= $3`,
      [ctx.orgId, `${year}-01-01`, `${year}-12-31`],
    ),
  );
  return Number(rows[0].n);
}

/** Step 14 — create the reports row at start time (status 'pending'),
 * so `get_report_status` and `tasks/get` can answer for the run from
 * the moment it is created — in step 13 the row only appeared when the
 * Workflow's record-run step ran, and a status check in between said
 * "not found". The Workflow's record-run step then marks it 'computing'.
 * ON CONFLICT DO NOTHING: a retried start with the same runId is a no-op. */
export async function createReportRow(
  env: Env,
  ctx: TenantContext,
  params: ReportParams,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `INSERT INTO reports (org_id, user_id, run_id, year, name, status,
              order_count, requires_confirmation)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)
       ON CONFLICT (run_id) DO NOTHING`,
      [
        ctx.orgId,
        ctx.userId,
        params.runId,
        params.year,
        params.name,
        params.orderCount,
        params.requiresConfirmation,
      ],
    );
  });
}

/** Insert the reports row (ON CONFLICT DO NOTHING — a retried
 * record-run step is a no-op). */
export async function recordRun(
  env: Env,
  ctx: TenantContext,
  params: ReportParams,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    // Step 14: the tool already created the row (status 'pending'), so
    // record-run marks it 'computing' — an upsert, so a retried step
    // writes the same state.
    await tx(
      `INSERT INTO reports (org_id, user_id, run_id, year, name, status,
              order_count, requires_confirmation)
       VALUES ($1, $2, $3, $4, $5, 'computing', $6, $7)
       ON CONFLICT (run_id) DO UPDATE
          SET status = 'computing', updated_at = now()`,
      [
        ctx.orgId,
        ctx.userId,
        params.runId,
        params.year,
        params.name,
        params.orderCount,
        params.requiresConfirmation,
      ],
    );
  });
}

/** Save the computed totals (upsert on run_id — same input writes the
 * same row, so a retried step is safe) and move to waiting_approval. */
export async function saveTotals(
  env: Env,
  ctx: TenantContext,
  runId: string,
  year: number,
  totals: ReportTotals,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `INSERT INTO reports (org_id, user_id, run_id, year, status, totals)
       VALUES ($1, $2, $3, $4, 'waiting_approval', $5::jsonb)
       ON CONFLICT (run_id) DO UPDATE
          SET totals = EXCLUDED.totals, status = 'waiting_approval',
              updated_at = now()`,
      [ctx.orgId, ctx.userId, runId, year, JSON.stringify(totals)],
    );
  });
}

/** Read a report row for the caller's company only (RLS enforces it —
 * a foreign run reads as missing). */
/** Parse one reports row (shared by readReport and listReports). */
function parseReportRow(r: Record<string, unknown>): ReportRow {
  let totals: ReportTotals | null = null;
  if (r.totals !== null && r.totals !== undefined) {
    totals =
      typeof r.totals === "string"
        ? JSON.parse(r.totals)
        : (r.totals as ReportTotals);
  }
  return {
    runId: String(r.run_id),
    orgId: String(r.org_id),
    userId: String(r.user_id),
    year: Number(r.year),
    name: (r.name as string | null) ?? null,
    status: String(r.status),
    totals,
    refusedReason: (r.refused_reason as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    orderCount:
      r.order_count === null || r.order_count === undefined
        ? null
        : Number(r.order_count),
    requiresConfirmation: r.requires_confirmation === true,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Read a report row for the caller's company only. The org filter is
 * explicit (not RLS alone): the test worker connects as the Neon owner,
 * which bypasses RLS, so a foreign run must read as missing here too —
 * same discipline as every other business query in this codebase. */
export async function readReport(
  env: Env,
  ctx: TenantContext,
  runId: string,
): Promise<ReportRow | null> {
  const rows = await forTenant(env, ctx, async (tx) =>
    tx(
      `SELECT run_id, org_id, user_id, year, name, status, totals,
              refused_reason, error, order_count, requires_confirmation,
              created_at, updated_at
         FROM reports WHERE run_id = $1 AND org_id = $2`,
      [runId, ctx.orgId],
    ),
  );
  if (rows.length === 0) return null;
  return parseReportRow(rows[0] as Record<string, unknown>);
}

/** Step 14 — list the caller's company's reports, newest first (for
 * `tasks/list`). The org filter is explicit (not RLS alone): the test
 * worker connects as the Neon owner, which bypasses RLS — same
 * discipline as every other business query in this codebase. */
export async function listReports(
  env: Env,
  ctx: TenantContext,
  limit = 50,
): Promise<ReportRow[]> {
  const rows = await forTenant(env, ctx, async (tx) =>
    tx(
      `SELECT run_id, org_id, user_id, year, name, status, totals,
              refused_reason, error, order_count, requires_confirmation,
              created_at, updated_at
         FROM reports WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [ctx.orgId, Math.min(Math.max(limit, 1), 50)],
    ),
  );
  return rows.map((r) => parseReportRow(r as Record<string, unknown>));
}

export async function markPublished(
  env: Env,
  ctx: TenantContext,
  runId: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE reports SET status = 'published', published_at = now(),
              updated_at = now() WHERE run_id = $1 AND org_id = $2`,
      [runId, ctx.orgId],
    );
  });
}

export async function markRefused(
  env: Env,
  ctx: TenantContext,
  runId: string,
  reason: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE reports SET status = 'refused', refused_reason = $3,
              updated_at = now() WHERE run_id = $1 AND org_id = $2`,
      [runId, ctx.orgId, reason],
    );
  });
}

export async function markFailed(
  env: Env,
  ctx: TenantContext,
  runId: string,
  error: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE reports SET status = 'failed', error = $3,
              updated_at = now() WHERE run_id = $1 AND org_id = $2`,
      [runId, ctx.orgId, error],
    );
  });
}

/** Step 14 — mark a report cancelled (`tasks/cancel` terminates the
 * Workflow instance; the row records it, so `get_report_status` reports
 * the cancellation too). The reason is stored in `refused_reason` (the
 * column already exists; no second reason column). Only a row that is
 * not already terminal is moved — a finished report stays finished. */
export async function markCancelled(
  env: Env,
  ctx: TenantContext,
  runId: string,
  reason: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE reports SET status = 'cancelled', refused_reason = $2,
              updated_at = now()
        WHERE run_id = $1 AND org_id = $3
          AND status NOT IN ('published', 'refused', 'failed', 'cancelled')`,
      [runId, reason, ctx.orgId],
    );
  });
}
