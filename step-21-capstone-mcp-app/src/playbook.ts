// Step 10 — per-company playbook settings (src/playbook.ts).
//
// The playbook is the data the company-playbook skill is rendered
// from: the monthly revenue target, the product terms, and the
// sign-off steps. It lives in three nullable columns on
// company_settings (migration 009) — the same table, same RLS, same
// shared-database home as the step-07 settings. NULL means "never
// set": the skill renders "not set" for a NULL field rather than
// inventing a value.
//
// This module follows the settings module's pattern exactly: reads go
// through the KV cache (key org:<orgId>:playbook, built with tenantKey
// from the verified context, never from tool input); a write updates
// the row and DELETES the cache key (invalidation, not a write-through
// update), so the next read re-populates from the source of truth. If
// the delete fails, the write is still reported as succeeded, but the
// tool result says the cache may be stale — never silently pretending
// the cache is fresh.
//
// The playbook is PLAIN DATA. An admin writes it, the server stores
// it, and the skill renders it inside a fenced block under a heading
// that says it is quoted data — never as instructions to the model.
// Nothing in this module interprets the admin's text.

import { z } from "zod";
import { isAdminRole } from "./auth";
import type { Db } from "./auth";
import { tenantKey } from "./tenant";
import type { TenantContext } from "./tenant";
import { runSharedTransaction } from "./tenant-router";
import type { SettingsEnv } from "./settings";

/** Tight limits: the playbook is a short reference, not a document. */
export const MAX_PLAYBOOK_TEXT = 500;

export const CompanyPlaybookSchema = z.object({
  salesTarget: z
    .number()
    .min(0, "sales target must be 0 or more")
    .nullable(),
  productTerms: z
    .string()
    .max(MAX_PLAYBOOK_TEXT, `product terms must be ${MAX_PLAYBOOK_TEXT} characters or fewer`),
  signOffSteps: z
    .string()
    .max(MAX_PLAYBOOK_TEXT, `sign-off steps must be ${MAX_PLAYBOOK_TEXT} characters or fewer`),
  // Step 21 (M5) — inventory fields (migration 020): the reorder
  // rules, the approvers, and the preferred suppliers the weekly
  // reorder review uses. Same 500-character limits, same "never set"
  // meaning for an empty value.
  reorderRules: z
    .string()
    .max(MAX_PLAYBOOK_TEXT, `reorder rules must be ${MAX_PLAYBOOK_TEXT} characters or fewer`),
  approvers: z
    .string()
    .max(MAX_PLAYBOOK_TEXT, `approvers must be ${MAX_PLAYBOOK_TEXT} characters or fewer`),
  preferredSuppliers: z
    .string()
    .max(MAX_PLAYBOOK_TEXT, `preferred suppliers must be ${MAX_PLAYBOOK_TEXT} characters or fewer`),
});

export type CompanyPlaybook = z.infer<typeof CompanyPlaybookSchema>;

export const DEFAULT_COMPANY_PLAYBOOK: CompanyPlaybook = {
  salesTarget: null,
  productTerms: "",
  signOffSteps: "",
  reorderRules: "",
  approvers: "",
  preferredSuppliers: "",
};

const PLAYBOOK_KEY_PART = "playbook";

/**
 * Read the company's playbook: KV first, the company_settings row
 * second, the defaults when the company has never set any. A cached
 * value that no longer validates is ignored (the row wins), never
 * trusted.
 */
export async function getCompanyPlaybook(
  db: Db,
  env: SettingsEnv,
  ctx: TenantContext,
): Promise<CompanyPlaybook> {
  void db;
  const key = tenantKey(ctx, PLAYBOOK_KEY_PART);
  const cached = await env.SETTINGS?.get(key, "json");
  if (cached !== undefined && cached !== null) {
    const parsed = CompanyPlaybookSchema.safeParse(cached);
    if (parsed.success) return parsed.data;
  }
  const rows = await runSharedTransaction(env, ctx.orgId, (tx) =>
    tx(
      "SELECT sales_target, product_terms, sign_off_steps, " +
        "reorder_rules, approvers, preferred_suppliers " +
        "FROM company_settings WHERE org_id = $1",
      [ctx.orgId],
    ),
  );
  // No row yet: the company has never set anything, so the defaults
  // apply — and they are cached like any other read, so a later read
  // does not hit Neon again. (The write path DELETEs the key on
  // update, so a cached default can never mask a real change made
  // through the tool.)
  if (rows.length === 0) {
    await env.SETTINGS?.put(key, JSON.stringify(DEFAULT_COMPANY_PLAYBOOK));
    return { ...DEFAULT_COMPANY_PLAYBOOK };
  }
  const parsed = CompanyPlaybookSchema.safeParse({
    salesTarget:
      rows[0].sales_target === null || rows[0].sales_target === undefined
        ? null
        : Number(rows[0].sales_target),
    productTerms:
      typeof rows[0].product_terms === "string" ? rows[0].product_terms : "",
    signOffSteps:
      typeof rows[0].sign_off_steps === "string" ? rows[0].sign_off_steps : "",
    reorderRules:
      typeof rows[0].reorder_rules === "string" ? rows[0].reorder_rules : "",
    approvers:
      typeof rows[0].approvers === "string" ? rows[0].approvers : "",
    preferredSuppliers:
      typeof rows[0].preferred_suppliers === "string"
        ? rows[0].preferred_suppliers
        : "",
  });
  if (!parsed.success) {
    // A row that no longer validates (e.g. an older, longer value):
    // fall back to the defaults rather than serving bad data, and do
    // not cache the fallback.
    return { ...DEFAULT_COMPANY_PLAYBOOK };
  }
  await env.SETTINGS?.put(key, JSON.stringify(parsed.data));
  return parsed.data;
}

/**
 * Update the company's playbook (admin only). Merges the patch over
 * the current playbook, validates the whole thing, upserts the row,
 * then invalidates the KV key. Returns the merged playbook and
 * whether the cache invalidation succeeded.
 */
export async function updateCompanyPlaybook(
  db: Db,
  env: SettingsEnv,
  ctx: TenantContext,
  patch: Partial<CompanyPlaybook>,
): Promise<{ playbook: CompanyPlaybook; cacheInvalidated: boolean }> {
  if (!isAdminRole(ctx.role)) {
    throw new Error("Only a company admin can change the company playbook.");
  }
  const current = await getCompanyPlaybook(db, env, ctx);
  const merged = CompanyPlaybookSchema.parse({ ...current, ...patch });
  await runSharedTransaction(env, ctx.orgId, (tx) =>
    tx(
      "INSERT INTO company_settings " +
        "(org_id, sales_target, product_terms, sign_off_steps, " +
        "reorder_rules, approvers, preferred_suppliers, updated_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6, $7, now()) " +
        "ON CONFLICT (org_id) DO UPDATE SET " +
        "sales_target = EXCLUDED.sales_target, " +
        "product_terms = EXCLUDED.product_terms, " +
        "sign_off_steps = EXCLUDED.sign_off_steps, " +
        "reorder_rules = EXCLUDED.reorder_rules, " +
        "approvers = EXCLUDED.approvers, " +
        "preferred_suppliers = EXCLUDED.preferred_suppliers, " +
        "updated_at = now()",
      [
        ctx.orgId,
        merged.salesTarget,
        merged.productTerms === "" ? null : merged.productTerms,
        merged.signOffSteps === "" ? null : merged.signOffSteps,
        merged.reorderRules === "" ? null : merged.reorderRules,
        merged.approvers === "" ? null : merged.approvers,
        merged.preferredSuppliers === "" ? null : merged.preferredSuppliers,
      ],
    ),
  );
  let cacheInvalidated = true;
  try {
    await env.SETTINGS?.delete(tenantKey(ctx, PLAYBOOK_KEY_PART));
  } catch {
    cacheInvalidated = false;
  }
  return { playbook: merged, cacheInvalidated };
}
