// Step 16 — the audit log (src/audit.ts).
//
// One row per consequential tool call, in Neon (migration 015), under
// the same forced row-level security as every other business table — a
// company can only ever read its own rows, and the Worker only ever
// INSERTs (never UPDATEs or DELETEs; the log is append-only).
//
// What is recorded: user, tool, time, result — never secrets, never
// full personal data, never tool arguments. `detail` holds at most the
// id of the thing acted on (an order id, a member id, an import id).
// A row whose detail would need an argument is recorded without one.
//
// Best-effort by design: the audit write runs AFTER the tool's own
// work, and a failure to write it (Neon down, table missing) is logged
// to the Worker console and swallowed — it must never fail the tool
// call it records, and it must never leak a connection string (the
// error is reduced to its message, like safeErrorMessage in index.ts).

import { forTenant } from "./tenant-router";
import type { TenantContext } from "./tenant";

export type AuditResult = "ok" | "error" | "refused" | "declined";

/**
 * Record one consequential call. Never throws. `detail` is an id or a
 * short label only — never arguments, never personal data.
 */
export async function recordAudit(
  env: unknown,
  caller: TenantContext,
  tool: string,
  result: AuditResult,
  detail?: string,
): Promise<void> {
  try {
    await forTenant(env, caller, async (tx) => {
      await tx(
        "INSERT INTO audit_log (org_id, user_id, tool, result, detail) " +
          "VALUES ($1, $2, $3, $4, $5)",
        [caller.orgId, caller.userId, tool, result, detail ?? null],
      );
    });
  } catch (error) {
    // Best effort: the audit trail must not break the call it records.
    console.error(
      "audit log write failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}
