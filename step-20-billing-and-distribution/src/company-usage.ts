// Step 20 — CompanyUsage Durable Object (src/company-usage.ts).
//
// One object per company, named `org:<orgId>` by the worker
// (src/tenant.ts companyUsageObjectName, from the verified tenant
// context — never from tool input). It is the single counter for the
// company's monthly tool-call usage: one number per calendar month
// (UTC), counted in the object so the check and the increment happen in
// one atomic step. A Durable Object runs one request at a time, so two
// concurrent tool calls cannot both read "499 of 500" and both pass —
// the second one sees 500 and is refused. That is the property the
// README's test #5 checks (20 concurrent calls cannot pass the limit).
//
// Why a Durable Object, not a Neon counter (DESIGN.md Q1): a Neon
// counter would need a serializable transaction per call (slow, and a
// retry storm under contention), and the usage number is not a business
// record — it is ephemeral quota state, exactly what AGENTS.md says
// Durable Objects are for ("small per-key state that must be strongly
// consistent, such as ... quotas"). The plan itself (the limit) lives in
// Neon, where the billing code reads it; the DO only holds the count.
//
// The object is SQLite-backed (new_sqlite_classes tag v3 in
// wrangler.jsonc) but uses the simple storage KV API — one key per
// month, `usage:YYYY-MM`, holding a plain number. The month rolls over
// in UTC on the 1st: a new key starts at zero, so no reset job is
// needed and last month's count is simply never read again.
//
// The object trusts the Worker: the Worker resolves the caller, reads
// the company's plan from Neon, and passes the limit in. The object
// never knows a plan — it only compares a count against the limit it
// was given. get_my_plan is exempt from counting (it only reads), so
// the Worker never calls the object for it.

import { DurableObject } from "cloudflare:workers";
import type { TenantContext } from "./tenant";
import { companyUsageObjectName } from "./tenant";

/** The month key: the current calendar month in UTC, `YYYY-MM`. */
export function currentUsageMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function usageKey(month: string): string {
  return `usage:${month}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case "/usage/check-and-increment": {
          // Atomic check-and-increment: the DO runs one request at a
          // time, so the read, the limit comparison and the write are
          // one indivisible step — no two concurrent calls can both
          // pass on the same last slot.
          const { limit } = (await request.json()) as { limit: number };
          const month = currentUsageMonth();
          const key = usageKey(month);
          const used = (await this.ctx.storage.get<number>(key)) ?? 0;
          if (used >= limit) {
            return jsonResponse({ allowed: false, used, limit, month });
          }
          const next = used + 1;
          await this.ctx.storage.put(key, next);
          return jsonResponse({ allowed: true, used: next, limit, month });
        }
        case "/usage/get": {
          const month = currentUsageMonth();
          const used =
            (await this.ctx.storage.get<number>(usageKey(month))) ?? 0;
          return jsonResponse({ used, month });
        }
        default:
          return jsonResponse({ error: "Not found" }, 404);
      }
    } catch (error) {
      return jsonResponse(
        {
          error:
            error instanceof Error ? error.message : "CompanyUsage error",
        },
        500,
      );
    }
  }
}

/**
 * The Worker's environment as the usage code needs it: only the
 * COMPANY_USAGE binding. (The fetch handler's Env has it too; this
 * alias keeps the stub helpers below honest about what they touch.)
 */
export interface CompanyUsageEnv {
  COMPANY_USAGE: DurableObjectNamespace;
}

/**
 * The check-and-increment result, as the Worker reads it. `used` is
 * the count AFTER this call when allowed, the count at the limit when
 * refused — either way the number the limit message quotes.
 */
export interface UsageCheck {
  allowed: boolean;
  used: number;
  limit: number;
  month: string;
}

/**
 * Ask the company's usage object to count this call, and say whether
 * the plan still has room. The object is named from the verified
 * tenant context only (companyUsageObjectName) — never from tool
 * input — so one company can never count against another's object.
 * The stub is fetched from the Worker's own binding: no HTTP leaves
 * the Worker.
 */
export async function checkAndIncrementUsage(
  env: CompanyUsageEnv,
  ctx: TenantContext,
  limit: number,
): Promise<UsageCheck> {
  const stub = env.COMPANY_USAGE.get(
    env.COMPANY_USAGE.idFromName(companyUsageObjectName(ctx)),
  );
  const res = await stub.fetch(
    new Request("https://usage/usage/check-and-increment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit }),
    }),
  );
  if (!res.ok) {
    throw new Error(`CompanyUsage check failed: HTTP ${res.status}`);
  }
  return (await res.json()) as UsageCheck;
}

/** Read the company's usage this month, without counting a call. */
export async function getUsageThisMonth(
  env: CompanyUsageEnv,
  ctx: TenantContext,
): Promise<{ used: number; month: string }> {
  const stub = env.COMPANY_USAGE.get(
    env.COMPANY_USAGE.idFromName(companyUsageObjectName(ctx)),
  );
  const res = await stub.fetch(
    new Request("https://usage/usage/get", { method: "POST" }),
  );
  if (!res.ok) {
    throw new Error(`CompanyUsage read failed: HTTP ${res.status}`);
  }
  return (await res.json()) as { used: number; month: string };
}
