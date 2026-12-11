// Step 20 — billing (src/billing.ts).
//
// Plans, the per-call plan check, and the upgrade link. The plan is
// per-company config in the shared Neon database (the plans table plus
// the plan columns on tenants, migration 016), read the same way the
// tier is read (runSharedTransaction, like resolveTier in
// src/tenant-router.ts) — NOT through forTenant, which routes
// enterprise orgs to dedicated databases: the plan is config about the
// company, and it lives in the shared DB for every tier. Usage is
// counted in the CompanyUsage Durable Object (src/company-usage.ts),
// one atomic check-and-increment per call.
//
// The choke point is checkPlanLimit, applied (via a thin wrapper)
// in the registerTool
// wrapper in src/index.ts (the same seam as the step-17 withToolLogging
// wrapper), so it covers every tool — including the registerAppTool
// widget tools, which delegate to registerTool. get_my_plan is exempt
// from counting: it only reads, and the README's test #8 requires it
// to keep working at the limit.
//
// When Neon is NOT configured, the plan check is a no-op and the call
// fails at the tool's own database step. That preserves the offline
// test suite (which runs without a database): the check is enforced
// whenever a database is configured, and a tool that needs Neon fails
// on its own terms when there is none. This is documented, not a
// bypass: there is no production deployment without Neon.

import { neonConfigured, queryNeon } from "./neon";
import { runSharedTransaction } from "./tenant-router";
import type { TenantContext } from "./tenant";
import {
  checkAndIncrementUsage,
  getUsageThisMonth,
  type CompanyUsageEnv,
} from "./company-usage";

/** The three plans, as the README defines them. The database is the
 * source of truth (migration 016 seeds these rows); this table is the
 * fallback a fresh company gets before its tenants row exists, and the
 * shape the tests assert against. */
export const PLANS = {
  free: { id: "free", name: "Free", monthlyToolCalls: 500, priceCents: 0 },
  pro: { id: "pro", name: "Pro", monthlyToolCalls: 5000, priceCents: 1900 },
  team: {
    id: "team",
    name: "Team",
    monthlyToolCalls: 25000,
    priceCents: 4900,
  },
} as const;

export type PlanId = keyof typeof PLANS;

/**
 * The Worker's environment as the billing code needs it: the usage
 * object binding, plus the two billing vars. Named optional fields,
 * not Record<string, unknown> — the generated Env type has no index
 * signature, so a Record would reject it at every call site. The
 * Stripe secrets are NOT here: they are Wrangler secrets, set with
 * `wrangler secret put`, and read in src/stripe.ts.
 */
export interface BillingEnv {
  COMPANY_USAGE: DurableObjectNamespace;
  UPGRADE_URL?: string;
  BILLING_HIDE_UPGRADE_LINK?: boolean;
}

export interface CompanyPlan {
  planId: PlanId;
  planName: string;
  planStatus: "active" | "canceled";
  monthlyToolCalls: number;
  priceCents: number;
}

const SELECT_PLAN_SQL =
  "SELECT t.plan_id, t.plan_status, p.name, p.monthly_tool_calls, p.price_cents " +
  "FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.org_id = $1";

/**
 * Read the company's plan from the shared database. A missing tenants
 * row (a company seen before the row was created) is the Free plan —
 * resolveTier creates the row as 'shared' with the default plan_id on
 * the first tool call, so this only ever happens on a brand-new
 * company. Returns null when Neon is not configured (offline tests).
 *
 * A branch WITHOUT the billing schema (migration 016: the plans table
 * plus the plan columns on tenants) is also the Free plan, not a
 * failure: this mirrors resolveTier's "does not exist" fallback for a
 * missing migration 006. The step-21-capstone branch — which steps
 * 17-20 share after the Dec 11 2026 Claude-connection fix, because
 * their own Neon branches and Hyperdrive configs were deleted in the
 * branch rotation — never had migration 016 applied (the capstone
 * removed billing in its clean base), so without this fallback every
 * tool call on step 20 is refused. The fallback is still a real
 * limit, not unlimited: the Free plan's monthlyToolCalls (500) is
 * enforced by checkPlanLimit through the CompanyUsage DO. And no
 * company can actually be on a paid plan here — there is no Stripe
 * account (Stripe does not support Pakistan), so no paid plan row
 * could exist to be missed. Any other read failure still returns
 * null, and the caller fails the tool closed.
 */
export async function resolvePlan(
  env: unknown,
  orgId: string,
): Promise<CompanyPlan | null> {
  if (!neonConfigured(env)) return null;
  try {
    return await runSharedTransaction(env, orgId, async (tx) => {
      const rows = await tx(SELECT_PLAN_SQL, [orgId]);
      if (rows.length === 0) {
        const free = PLANS.free;
        return {
          planId: free.id,
          planName: free.name,
          planStatus: "active" as const,
          monthlyToolCalls: free.monthlyToolCalls,
          priceCents: free.priceCents,
        };
      }
      const row = rows[0];
      const planId =
        row.plan_id === "pro" || row.plan_id === "team" ? row.plan_id : "free";
      return {
        planId,
        planName: String(row.name ?? PLANS[planId].name),
        planStatus: row.plan_status === "canceled" ? "canceled" : "active",
        monthlyToolCalls:
          typeof row.monthly_tool_calls === "number"
            ? row.monthly_tool_calls
            : PLANS[planId].monthlyToolCalls,
        priceCents:
          typeof row.price_cents === "number"
            ? row.price_cents
            : PLANS[planId].priceCents,
      };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("does not exist")) {
      // Billing schema not applied on this branch (migration 016
      // missing: no plans table, or no plan columns on tenants).
      // The company is on the Free plan — the same fallback the
      // no-tenants-row branch above returns, and the same "does not
      // exist" pattern resolveTier uses for a missing migration 006.
      // Still a real limit (Free monthlyToolCalls, enforced by the
      // CompanyUsage DO), never unlimited.
      const free = PLANS.free;
      return {
        planId: free.id,
        planName: free.name,
        planStatus: "active" as const,
        monthlyToolCalls: free.monthlyToolCalls,
        priceCents: free.priceCents,
      };
    }
    // Any other plan read failure must not take the tool down with
    // it — but it must not let the call through unlimited either.
    // The caller (checkPlanLimit) treats a null plan as "Neon
    // unavailable" and fails the tool closed with a clear error.
    return null;
  }
}

/**
 * The Stripe price id for a plan, or null when the plan has no price
 * configured. The plans table is global reference data (no RLS), so
 * this is a plain query, not a tenant transaction. A null price id is
 * the honest "billing not configured" state: no Stripe account exists
 * yet (Stripe does not support Pakistan as an account country), so no
 * prices were ever created. upgrade_plan refuses with a clear error
 * instead of inventing a session.
 */
export async function getPlanPriceId(
  env: unknown,
  planId: PlanId,
): Promise<string | null> {
  if (!neonConfigured(env)) return null;
  try {
    const rows = await queryNeon(
      env,
      "SELECT stripe_price_id FROM plans WHERE id = $1",
      [planId],
    );
    if (rows.length === 0) return null;
    const priceId = rows[0].stripe_price_id;
    return typeof priceId === "string" && priceId.length > 0 ? priceId : null;
  } catch {
    return null;
  }
}

/**
 * Is the company's plan canceled? Read by the queued-work re-checks
 * (the import consumer, the report Workflow steps): work started under
 * a plan the company no longer has is refused, with a clear reason.
 * Returns false when the plan cannot be read (Neon not configured, or
 * a failed read) — a transient billing-database failure must not kill
 * background work that was already started.
 */
export async function isPlanCanceled(
  env: unknown,
  orgId: string,
): Promise<boolean> {
  const plan = await resolvePlan(env, orgId);
  return plan !== null && plan.planStatus === "canceled";
}

/**
 * The upgrade link, or null when there is none to show. The link is
 * the Worker var UPGRADE_URL (a dev placeholder in wrangler.jsonc
 * until Stripe exists; unset in staging/prod). The ChatGPT listing
 * setting (OpenAI guidelines §5.1) hides it everywhere when the
 * BILLING_HIDE_UPGRADE_LINK var is true — the limits still apply, only
 * the link disappears. A missing link never blocks a call: the
 * limit-reached message says so instead of pointing nowhere.
 */
export function upgradeLink(env: BillingEnv): string | null {
  if (env.BILLING_HIDE_UPGRADE_LINK === true) return null;
  const url = env.UPGRADE_URL;
  return typeof url === "string" && url.length > 0 ? url : null;
}

/** The first day of next month, UTC — when this month's usage resets. */
export function nextRenewalDate(now: Date = new Date()): string {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  return next.toISOString().slice(0, 10);
}

/**
 * How many tool calls a sales report costs, as the user experiences
 * it: start_sales_report, the status checks, and approve_report — 3
 * calls. The Workflow's internal steps are not tool calls, so they
 * are not counted here. The >500-order confirmation (src/tasks.ts)
 * quotes this as a share of the company's monthly limit, so the user
 * can decide with the cost in front of them.
 */
export const REPORT_TOOL_CALL_ESTIMATE = 3;

/**
 * The billing share of one sales report, as a sentence for the
 * confirmation form: "about 3 of your 500 monthly tool calls (0.6%
 * of your Free plan limit)". Returns null when the plan cannot be
 * read (Neon not configured) — the confirmation then carries no
 * billing line, exactly as before.
 */
export async function reportBillingShare(
  env: BillingEnv,
  caller: TenantContext,
): Promise<string | null> {
  const summary = await getPlanSummary(env, caller);
  if (summary === null) return null;
  const share =
    (REPORT_TOOL_CALL_ESTIMATE / summary.monthlyToolCalls) * 100;
  const shareText =
    share >= 0.1 ? share.toFixed(1) : share.toFixed(2);
  return (
    `about ${REPORT_TOOL_CALL_ESTIMATE} of your ` +
    `${summary.monthlyToolCalls} monthly tool calls (${shareText}% of ` +
    `your ${summary.planName} plan limit)`
  );
}

/**
 * The limit-reached message: recoverable, concrete, and honest about
 * what to do. It names the plan, the usage, the renewal date, and —
 * when one is configured — the upgrade link. When no link is
 * configured it says the upgrade is not set up yet, instead of
 * pointing at a dead URL. This is the message the README's test #8
 * asserts on.
 */
export function limitReachedMessage(
  plan: CompanyPlan,
  used: number,
  env: BillingEnv,
): string {
  const link = upgradeLink(env);
  const base =
    `Monthly usage limit reached: your ${plan.planName} plan allows ` +
    `${plan.monthlyToolCalls} tool calls per month and you have used ` +
    `${used}. Usage resets on ${nextRenewalDate()}.`;
  return link
    ? `${base} Upgrade to raise the limit: ${link}`
    : `${base} Upgrading is not set up yet — ask the workspace admin ` +
        `about a higher plan.`;
}

/** A recoverable tool error, in the same shape as toolError in
 * src/index.ts (isError true, plain text). Kept here so the plan
 * check can return it without importing the server factory. */
export function planToolError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true as const,
  };
}

/**
 * The plan check's decision, for the registerTool wrapper in
 * src/index.ts. It runs before the handler, on every tool call except
 * get_my_plan (which only reads, and must keep working at the limit —
 * the wrapper exempts it by name). The sequence:
 *
 * 1. No Neon configured → allowed (no-op; offline tests). The check
 *    is enforced whenever a database is configured.
 * 2. Read the plan. A failed read fails the tool closed — a call must
 *    never run unlimited because the plan could not be read.
 * 3. Check-and-increment the month's usage in the CompanyUsage DO
 *    (atomic: one object, one request at a time — the README's test #5
 *    relies on this). At the limit, refuse WITHOUT counting the call
 *    twice and without running the handler.
 *
 * A canceled plan is already the Free plan (the webhook flips
 * plan_id to 'free' when it sets plan_status to 'canceled'), so new
 * calls after cancellation work within the free limit. The queued-work
 * re-checks (the import consumer and the report Workflow steps) are
 * what refuse work started under a plan the company no longer has —
 * they read plan_status, not just the limit.
 *
 * The wrapper itself lives in src/index.ts (not here): it is a
 * schema-agnostic generic over each tool's zod schema, and the
 * architecture rule R6 allows `any` only in src/index.ts and
 * src/logging.ts. This function is the billing logic the wrapper
 * calls; it needs no `any`.
 */
export async function checkPlanLimit(
  env: BillingEnv,
  caller: TenantContext,
): Promise<{ allowed: true } | { allowed: false; message: string }> {
  if (!neonConfigured(env)) {
    return { allowed: true };
  }
  const plan = await resolvePlan(env, caller.orgId);
  if (plan === null) {
    return {
      allowed: false,
      message:
        "Could not read your company's plan, so this call was refused " +
        "rather than running without a usage limit. Try again — if " +
        "it keeps failing, the billing database is unreachable.",
    };
  }
  let check;
  try {
    check = await checkAndIncrementUsage(env, caller, plan.monthlyToolCalls);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      allowed: false,
      message:
        `Could not check your monthly usage (${message}), so this call ` +
        `was refused rather than running without a usage limit. ` +
        `Try again.`,
    };
  }
  if (!check.allowed) {
    return { allowed: false, message: limitReachedMessage(plan, check.used, env) };
  }
  return { allowed: true };
}

/**
 * The get_my_plan summary: the plan, this month's usage, what is
 * left, the renewal date, and the upgrade link (or null). Used by the
 * get_my_plan tool and its widget. Returns null when Neon is not
 * configured (the tool then says billing is not configured).
 */
export interface PlanSummary {
  planId: PlanId;
  planName: string;
  planStatus: "active" | "canceled";
  monthlyToolCalls: number;
  priceCents: number;
  usedThisMonth: number;
  remaining: number;
  usageMonth: string;
  renewalDate: string;
  upgradeUrl: string | null;
}

export async function getPlanSummary(
  env: BillingEnv,
  caller: TenantContext,
): Promise<PlanSummary | null> {
  if (!neonConfigured(env)) return null;
  const plan = await resolvePlan(env, caller.orgId);
  if (plan === null) return null;
  const usage = await getUsageThisMonth(env, caller);
  return {
    planId: plan.planId,
    planName: plan.planName,
    planStatus: plan.planStatus,
    monthlyToolCalls: plan.monthlyToolCalls,
    priceCents: plan.priceCents,
    usedThisMonth: usage.used,
    remaining: Math.max(0, plan.monthlyToolCalls - usage.used),
    usageMonth: usage.month,
    renewalDate: nextRenewalDate(),
    upgradeUrl: upgradeLink(env),
  };
}
