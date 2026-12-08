// Step 12 — Bulk order imports via Queues (src/imports.ts).
//
// The tool (bulk_import_orders) records an import in Neon, splits the
// valid CSV rows into batches of 50 and sends them to the
// learn-mcp-step-21-price-imports queue. This module is the consumer:
// it validates each row, re-checks that the import belongs to the
// message's company and that the user who started it is still a member,
// inserts valid orders idempotently through the step-07 tenant router,
// and records failed rows with a reason. A second consumer handles the
// dead-letter queue, so an import whose messages ran out of retries
// still finishes instead of waiting forever.
//
// Step 21 (M3) adds a second import kind on the SAME queue, told
// apart by the message's `kind`: "price_list" rows upsert inventory
// products by SKU (a supplier name that matches no existing supplier
// creates one). The queue() handler in index.ts routes by `kind`;
// everything else — import record, claims, counters, refusal, DLQ —
// is shared, because both kinds live in the same imports/import_rows
// tables.
//
// Idempotency: import_rows is keyed by (org_id, import_id, row_number).
// A row is claimed and its order created in ONE transaction — claim
// (INSERT ... ON CONFLICT DO NOTHING) + createOrderTx + mark done +
// bump done_rows. A transient failure rolls the whole thing back,
// including the claim, so a retry re-claims cleanly; a committed claim
// makes a retry skip the row silently. Failed rows are recorded with
// ON CONFLICT DO NOTHING too, so a retried message never double-counts.
//
// Retry vs no-retry: a transient Neon/Hyperdrive error retries the
// single message (message.retry(); after 3 retries it moves to the
// DLQ). A bad row, a missing/foreign import, a removed starter or a
// refused import never retries — those fail the same way forever, so
// the row is recorded failed (or the import refused) and the message
// is acked.

import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import type { TenantContext, TenantEnvelope } from "./tenant";
import { forTenant, resolveTier } from "./tenant-router";
import { createOrderTx } from "./neon";
import type { TenantQuery } from "./neon";
import * as schema from "./db/auth-schema";
import type { CsvRow, PriceListRow } from "./csv";
import { IMPORT_BATCH_SIZE } from "./csv";
import {
  lookupOrCreateSupplierId,
  upsertProductBySku,
} from "./inventory";

export const ORDER_IMPORTS_QUEUE = "learn-mcp-step-21-price-imports";
export const ORDER_IMPORTS_DLQ = "learn-mcp-step-21-price-imports-dlq";
export const IMPORT_MAX_RETRIES = 3;

export interface ImportRowMessage {
  rowNumber: number;
  customerName: string;
  productName: string;
  quantity: number;
}

export interface ImportMessage extends TenantEnvelope {
  importId: string;
  batchIndex: number;
  rows: ImportRowMessage[];
}

export interface ImportFailure {
  rowNumber: number;
  reason: string;
}

export interface ImportStatus {
  importId: string;
  name: string | null;
  status: "pending" | "processing" | "done" | "refused";
  totalRows: number;
  doneRows: number;
  failedRows: number;
  refusedReason: string | null;
  finished: boolean;
  failures: ImportFailure[];
  failureCount: number;
  summary: string;
}

interface ImportRow {
  id: string;
  org_id: string;
  user_id: string;
  name: string | null;
  status: string;
  total_rows: number;
  done_rows: number;
  failed_rows: number;
  refused_reason: string | null;
}

/** A data error (bad row, missing record) — never retried. Anything
 * else is treated as transient and the message is retried. */
export function isDataError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not found|does not belong|must be|invalid|out of range|no .* named|more than one .* named/i.test(
    message,
  );
}

/** Look a customer up by exact name inside the tenant transaction. */
async function lookupCustomerId(
  tx: TenantQuery,
  orgId: string,
  name: string,
): Promise<string> {
  const rows = await tx(
    "SELECT customer_id AS id FROM customers WHERE org_id = $1 AND name = $2",
    [orgId, name],
  );
  if (rows.length === 0) {
    throw new Error(`no customer named "${name}" in your company`);
  }
  if (rows.length > 1) {
    throw new Error(
      `more than one customer named "${name}" in your company — use a unique name`,
    );
  }
  return String(rows[0].id);
}

async function lookupProductId(
  tx: TenantQuery,
  orgId: string,
  name: string,
): Promise<string> {
  const rows = await tx(
    "SELECT product_id AS id FROM products WHERE org_id = $1 AND name = $2",
    [orgId, name],
  );
  if (rows.length === 0) {
    throw new Error(`no product named "${name}" in your company`);
  }
  if (rows.length > 1) {
    throw new Error(
      `more than one product named "${name}" in your company — use a unique name`,
    );
  }
  return String(rows[0].id);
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

/** The same context for bookkeeping writes (refusal, DLQ failures)
 * where the starter's membership no longer matters — the import is
 * already dead; marking its rows failed is bookkeeping, not a
 * consequential write for the user. */
async function bookkeepingContext(
  env: Env,
  envelope: TenantEnvelope,
): Promise<TenantContext> {
  const tierInfo = await resolveTier(env, envelope.orgId);
  return {
    orgId: envelope.orgId,
    userId: envelope.userId,
    role: "member",
    tier: tierInfo.tier,
    databaseBinding: tierInfo.databaseBinding,
  };
}

async function readImport(
  env: Env,
  ctx: TenantContext,
  importId: string,
): Promise<ImportRow | null> {
  // Step 21 (M3): the org filter is explicit, not left to RLS alone.
  // The worker connects as neondb_owner, which carries BYPASSRLS, so
  // row-level security never filters anything for it — a bare
  // `WHERE id = $1` let any company read any other company's import
  // (found by the M3 cross-tenant test: Bob read Alice's import
  // status). Every query carries its org_id filter, as the inventory
  // tools do.
  const rows = await forTenant(env, ctx, async (tx) =>
    tx(
      "SELECT id, org_id, user_id, name, status, total_rows, done_rows, failed_rows, refused_reason FROM imports WHERE id = $1 AND org_id = $2",
      [importId, ctx.orgId],
    ),
  );
  if (rows.length === 0) return null;
  const r = rows[0] as Record<string, unknown>;
  return {
    id: String(r.id),
    org_id: String(r.org_id),
    user_id: String(r.user_id),
    name: (r.name as string | null) ?? null,
    status: String(r.status),
    total_rows: Number(r.total_rows),
    done_rows: Number(r.done_rows),
    failed_rows: Number(r.failed_rows),
    refused_reason: (r.refused_reason as string | null) ?? null,
  };
}

/** Mark rows failed (new failures only — ON CONFLICT DO NOTHING keeps
 * a retried message from double-counting), then finish the import if
 * every row is now accounted for. */
async function recordFailures(
  env: Env,
  ctx: TenantContext,
  importId: string,
  failures: ImportFailure[],
): Promise<void> {
  if (failures.length === 0) return;
  await forTenant(env, ctx, async (tx) => {
    let inserted = 0;
    for (const failure of failures) {
      const claimed = await tx(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
         VALUES ($1, $2, $3, 'failed', $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING
         RETURNING row_number`,
        [ctx.orgId, importId, failure.rowNumber, failure.reason],
      );
      inserted += claimed.length;
    }
    if (inserted > 0) {
      await tx(
        "UPDATE imports SET failed_rows = failed_rows + $2, updated_at = now() WHERE id = $1",
        [importId, inserted],
      );
    }
  });
  await finishImportIfComplete(env, ctx, importId);
}

async function finishImportIfComplete(
  env: Env,
  ctx: TenantContext,
  importId: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `UPDATE imports SET status = 'done', updated_at = now()
        WHERE id = $1 AND status IN ('pending', 'processing')
          AND done_rows + failed_rows >= total_rows`,
      [importId],
    );
  });
}

/** Refuse the whole import: status 'refused' with a reason, and every
 * row that is not already done becomes a failed row with the same
 * reason — including rows from batches that have not arrived yet
 * (they are acked as already-failed when they do arrive). */
async function refuseImport(
  env: Env,
  ctx: TenantContext,
  importId: string,
  reason: string,
): Promise<void> {
  await forTenant(env, ctx, async (tx) => {
    await tx(
      `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
       SELECT i.org_id, i.id, g.n, 'failed', $2
         FROM imports i, generate_series(1, i.total_rows) AS g(n)
        WHERE i.id = $1
       ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
      [importId, reason],
    );
    await tx(
      `UPDATE imports
          SET status = 'refused', refused_reason = $2,
              failed_rows = (SELECT COUNT(*) FROM import_rows
                             WHERE import_id = $1 AND status = 'failed'),
              updated_at = now()
        WHERE id = $1`,
      [importId, reason],
    );
  });
}

/** Process one row: validate (customer/product by exact name), then
 * claim + create the order + mark done in ONE transaction. Returns
 * "done", "failed" (reason recorded) or "skipped" (already claimed by
 * an earlier attempt). Throws only on transient errors — the caller
 * retries the message. */
async function processRow(
  env: Env,
  ctx: TenantContext,
  importId: string,
  row: ImportRowMessage,
): Promise<"done" | "failed" | "skipped"> {
  let customerId: string;
  let productId: string;
  try {
    // Lookups run in their own short transaction: they read, never
    // write, so a retry re-reads fresh data.
    const found = await forTenant(env, ctx, async (tx) => ({
      customerId: await lookupCustomerId(tx, ctx.orgId, row.customerName),
      productId: await lookupProductId(tx, ctx.orgId, row.productName),
    }));
    customerId = found.customerId;
    productId = found.productId;
  } catch (error) {
    if (!isDataError(error)) throw error;
    await recordFailures(env, ctx, importId, [
      {
        rowNumber: row.rowNumber,
        reason: error instanceof Error ? error.message : String(error),
      },
    ]);
    return "failed";
  }
  try {
    const outcome = await forTenant(env, ctx, async (tx) => {
      const claimed = await tx(
        `INSERT INTO import_rows (org_id, import_id, row_number, status)
         VALUES ($1, $2, $3, 'claimed')
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING
         RETURNING row_number`,
        [ctx.orgId, importId, row.rowNumber],
      );
      if (claimed.length === 0) return "skipped" as const;
      const created = await createOrderTx(tx, ctx.orgId, customerId, [
        { productId, quantity: row.quantity },
      ]);
      await tx(
        "UPDATE import_rows SET status = 'done', order_id = $4 WHERE org_id = $1 AND import_id = $2 AND row_number = $3",
        [ctx.orgId, importId, row.rowNumber, created.orderId],
      );
      await tx(
        "UPDATE imports SET done_rows = done_rows + 1, updated_at = now() WHERE id = $1",
        [importId],
      );
      return "done" as const;
    });
    return outcome;
  } catch (error) {
    if (!isDataError(error)) throw error;
    await recordFailures(env, ctx, importId, [
      {
        rowNumber: row.rowNumber,
        reason: error instanceof Error ? error.message : String(error),
      },
    ]);
    return "failed";
  }
}

/**
 * Process one import message. Returns "ok" (ack), "retry" (the caller
 * retries this message) or "refused" (ack — the import is dead).
 * Never throws for a single message's data problems; throws only when
 * the whole batch cannot be processed at all (e.g. Neon down before
 * any row was touched — the runtime then retries the batch).
 */
export async function processImportMessage(
  env: Env,
  message: ImportMessage,
): Promise<"ok" | "retry" | "refused"> {
  const ctx = await contextForEnvelope(env, message);
  if (ctx === null) {
    // The starter is no longer a member: refuse the import. The
    // bookkeeping context needs no membership — the refusal is the
    // system's own act, and it writes nothing for the removed user.
    const bookkeeping = await bookkeepingContext(env, message);
    const existing = await readImport(env, bookkeeping, message.importId);
    if (existing === null) return "ok";
    if (existing.status === "refused" || existing.status === "done") {
      return "ok";
    }
    await refuseImport(
      env,
      bookkeeping,
      message.importId,
      "The user who started this import is no longer a member of the company.",
    );
    return "refused";
  }
  const existing = await readImport(env, ctx, message.importId);
  if (existing === null) return "ok"; // foreign or deleted import: ack, record nothing
  if (existing.status === "refused" || existing.status === "done") {
    return "ok"; // already finished: a retried message is a no-op
  }
  if (existing.status === "pending") {
    await forTenant(env, ctx, async (tx) => {
      await tx(
        "UPDATE imports SET status = 'processing', updated_at = now() WHERE id = $1 AND status = 'pending'",
        [message.importId],
      );
    });
  }
  let needsRetry = false;
  for (const row of message.rows) {
    try {
      await processRow(env, ctx, message.importId, row);
    } catch {
      // Transient error on this row's write: retry the whole message.
      // Rows already processed in this batch are protected by their
      // claims, so the retry never duplicates them.
      needsRetry = true;
      break;
    }
  }
  if (!needsRetry) {
    await finishImportIfComplete(env, ctx, message.importId);
    return "ok";
  }
  return "retry";
}

/**
 * Process one dead-letter message: every row in it failed after 3
 * retries, so mark them failed with the retry-exhausted reason and
 * finish the import. No membership check — the import is already
 * dead; this is bookkeeping, not a write for the user.
 */
export async function processDeadLetterMessage(
  env: Env,
  message: ImportMessage,
): Promise<void> {
  const ctx = await bookkeepingContext(env, message);
  const existing = await readImport(env, ctx, message.importId);
  if (existing === null) return;
  if (existing.status === "refused" || existing.status === "done") return;
  await recordFailures(
    env,
    ctx,
    message.importId,
    message.rows.map((row) => ({
      rowNumber: row.rowNumber,
      reason:
        "Import failed after 3 retries — the order could not be written. Check the product and customer names and try the import again.",
    })),
  );
}

/** Tool helper: record the import + its tool-time shape failures. */
export async function createImport(
  env: Env,
  caller: TenantContext,
  opts: {
    name: string | null;
    totalRows: number;
    toolFailures: ImportFailure[];
  },
): Promise<string> {
  const importId = await forTenant(env, caller, async (tx) => {
    const inserted = await tx(
      `INSERT INTO imports (org_id, user_id, name, status, total_rows, failed_rows)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        caller.orgId,
        caller.userId,
        opts.name,
        // No valid rows (every row failed shape validation): no message
        // will ever arrive, so the import is finished at once instead
        // of waiting forever in 'pending'.
        opts.totalRows === opts.toolFailures.length ? "done" : "pending",
        opts.totalRows,
        opts.toolFailures.length,
      ],
    );
    const id = String(inserted[0].id);
    for (const failure of opts.toolFailures) {
      await tx(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
         VALUES ($1, $2, $3, 'failed', $4)`,
        [caller.orgId, id, failure.rowNumber, failure.reason],
      );
    }
    return id;
  });
  return importId;
}

/** Tool helper: read an import's status for the signed-in user's
 * company only (the explicit org_id filter enforces it — a foreign
 * import reads as missing; RLS alone is not enough, see readImport). */
export async function getImportStatus(
  env: Env,
  caller: TenantContext,
  importId: string,
): Promise<ImportStatus | null> {
  const existing = await readImport(env, caller, importId);
  if (existing === null) return null;
  const failures = await forTenant(env, caller, async (tx) =>
    tx(
      `SELECT row_number, reason FROM import_rows
        WHERE import_id = $1 AND org_id = $2 AND status = 'failed'
        ORDER BY row_number ASC LIMIT 10`,
      [importId, caller.orgId],
    ),
  );
  const finished =
    existing.status === "done" || existing.status === "refused";
  const summary =
    existing.status === "refused"
      ? `Import refused: ${existing.refused_reason ?? "the import was refused."}`
      : `${existing.done_rows} of ${existing.total_rows} rows imported, ` +
        `${existing.failed_rows} failed` +
        (finished ? " — finished." : " — still running.");
  return {
    importId: existing.id,
    name: existing.name,
    status: existing.status as ImportStatus["status"],
    totalRows: existing.total_rows,
    doneRows: existing.done_rows,
    failedRows: existing.failed_rows,
    refusedReason: existing.refused_reason,
    finished,
    failures: failures.map((f) => ({
      rowNumber: Number(f.row_number),
      reason: String(f.reason ?? ""),
    })),
    failureCount: existing.failed_rows,
    summary,
  };
}

/** Split validated rows into queue messages for one import. */
export function buildImportMessages(
  envelope: TenantEnvelope,
  importId: string,
  rows: CsvRow[],
): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (
    let i = 0;
    i < rows.length;
    i += IMPORT_BATCH_SIZE
  ) {
    const batch = rows.slice(i, i + IMPORT_BATCH_SIZE);
    messages.push({
      ...envelope,
      importId,
      batchIndex: messages.length,
      rows: batch.map((row) => ({
        rowNumber: row.rowNumber,
        customerName: row.customerName,
        productName: row.productName,
        quantity: row.quantity,
      })),
    });
  }
  return messages;
}

// ---- Step 21 (M3) — supplier price-list imports -----------------------
//
// Same queue as the order imports, told apart by `kind: "price_list"`.
// A row upserts one product by SKU: a new SKU creates the product, an
// existing SKU updates its name, prices and reorder point (empty cells
// leave the old values alone). A supplier name that matches no
// existing supplier creates one with no contact details. The same
// claim/idempotency rules as the order consumer apply: claim + upsert
// + mark done in ONE transaction, so a retried message never
// double-counts.

export interface PriceImportRowMessage {
  rowNumber: number;
  sku: string;
  name: string;
  category: string | null;
  supplierName: string | null;
  unitCost: number | null;
  salePrice: number | null;
  reorderPoint: number | null;
}

export interface PriceImportMessage extends TenantEnvelope {
  kind: "price_list";
  importId: string;
  batchIndex: number;
  rows: PriceImportRowMessage[];
}

/** Process one price row: claim + upsert + mark done in ONE
 * transaction. Returns "done", "failed" (reason recorded) or
 * "skipped" (already claimed by an earlier attempt). Throws only on
 * transient errors — the caller retries the message. */
async function processPriceRow(
  env: Env,
  ctx: TenantContext,
  importId: string,
  row: PriceImportRowMessage,
): Promise<"done" | "failed" | "skipped"> {
  try {
    const outcome = await forTenant(env, ctx, async (tx) => {
      const claimed = await tx(
        `INSERT INTO import_rows (org_id, import_id, row_number, status)
         VALUES ($1, $2, $3, 'claimed')
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING
         RETURNING row_number`,
        [ctx.orgId, importId, row.rowNumber],
      );
      if (claimed.length === 0) return "skipped" as const;
      let supplierId: string | null = null;
      if (row.supplierName !== null) {
        supplierId = await lookupOrCreateSupplierId(
          tx, ctx.orgId, row.supplierName,
        );
      }
      await upsertProductBySku(tx, ctx.orgId, {
        sku: row.sku,
        name: row.name,
        category: row.category,
        supplierId,
        unitCost: row.unitCost,
        salePrice: row.salePrice,
        reorderPoint: row.reorderPoint,
      });
      await tx(
        "UPDATE import_rows SET status = 'done' WHERE org_id = $1 AND import_id = $2 AND row_number = $3",
        [ctx.orgId, importId, row.rowNumber],
      );
      await tx(
        "UPDATE imports SET done_rows = done_rows + 1, updated_at = now() WHERE id = $1",
        [importId],
      );
      return "done" as const;
    });
    return outcome;
  } catch (error) {
    if (!isDataError(error)) throw error;
    await recordFailures(env, ctx, importId, [
      {
        rowNumber: row.rowNumber,
        reason: error instanceof Error ? error.message : String(error),
      },
    ]);
    return "failed";
  }
}

/**
 * Process one price-list import message. Same contract as
 * processImportMessage: "ok" (ack), "retry" (transient error) or
 * "refused" (ack — the import is dead because its starter left).
 */
export async function processPriceImportMessage(
  env: Env,
  message: PriceImportMessage,
): Promise<"ok" | "retry" | "refused"> {
  const ctx = await contextForEnvelope(env, message);
  if (ctx === null) {
    const bookkeeping = await bookkeepingContext(env, message);
    const existing = await readImport(env, bookkeeping, message.importId);
    if (existing === null) return "ok";
    if (existing.status === "refused" || existing.status === "done") {
      return "ok";
    }
    await refuseImport(
      env,
      bookkeeping,
      message.importId,
      "The user who started this import is no longer a member of the company.",
    );
    return "refused";
  }
  const existing = await readImport(env, ctx, message.importId);
  if (existing === null) return "ok"; // foreign or deleted import: ack, record nothing
  if (existing.status === "refused" || existing.status === "done") {
    return "ok"; // already finished: a retried message is a no-op
  }
  if (existing.status === "pending") {
    await forTenant(env, ctx, async (tx) => {
      await tx(
        "UPDATE imports SET status = 'processing', updated_at = now() WHERE id = $1 AND status = 'pending'",
        [message.importId],
      );
    });
  }
  let needsRetry = false;
  for (const row of message.rows) {
    try {
      await processPriceRow(env, ctx, message.importId, row);
    } catch {
      needsRetry = true;
      break;
    }
  }
  if (!needsRetry) {
    await finishImportIfComplete(env, ctx, message.importId);
    return "ok";
  }
  return "retry";
}

/**
 * Process one dead-letter price-list message: every row in it failed
 * after 3 retries, so mark them failed with the retry-exhausted reason
 * and finish the import. No membership check — bookkeeping only.
 */
export async function processPriceDeadLetterMessage(
  env: Env,
  message: PriceImportMessage,
): Promise<void> {
  const ctx = await bookkeepingContext(env, message);
  const existing = await readImport(env, ctx, message.importId);
  if (existing === null) return;
  if (existing.status === "refused" || existing.status === "done") return;
  await recordFailures(
    env,
    ctx,
    message.importId,
    message.rows.map((row) => ({
      rowNumber: row.rowNumber,
      reason:
        "Import failed after 3 retries — the product could not be written. Check the row and try the import again.",
    })),
  );
}

/** Split validated price-list rows into queue messages for one import. */
export function buildPriceImportMessages(
  envelope: TenantEnvelope,
  importId: string,
  rows: PriceListRow[],
): PriceImportMessage[] {
  const messages: PriceImportMessage[] = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    const batch = rows.slice(i, i + IMPORT_BATCH_SIZE);
    messages.push({
      ...envelope,
      kind: "price_list",
      importId,
      batchIndex: messages.length,
      rows: batch.map((row) => ({
        rowNumber: row.rowNumber,
        sku: row.sku,
        name: row.name,
        category: row.category,
        supplierName: row.supplierName,
        unitCost: row.unitCost,
        salePrice: row.salePrice,
        reorderPoint: row.reorderPoint,
      })),
    });
  }
  return messages;
}
