// Step 07 — the tenant router.
//
// One function the tools use: forTenant(env, ctx, fn) runs `fn` inside
// one transaction scoped to the caller's company. The router decides
// which database the transaction runs on; tools never know the tier.
//
//   - shared tier: the shared Hyperdrive config (or NEON_URL locally),
//     with the company set for one transaction (Step 06).
//   - enterprise tier: that org's own Hyperdrive config (binding name
//     from tenants.database_binding), same set_config belt-and-braces.
//
// The tier itself is read from the shared DB's tenants table (migration
// 006) — the source of truth for routing is the shared DB, never a
// dedicated DB's copy. The tier read is fresh per request and is NOT
// cached: a stale tier could route an enterprise org's queries to the
// shared DB (a leak) or a shared org's to a DB it does not own.
//
// Only this module opens a transaction or sets the tenant; tools never
// import the database driver (pg) or a Hyperdrive binding (Step 17
// architecture boundary).

import { Pool } from "pg";
import type { TenantContext, TenantTier } from "./tenant";
import {
  SET_TENANT_SQL,
  neonNotConfiguredError,
  queryClient,
  resolveConnectionString,
} from "./neon";
import type { TenantQuery } from "./neon";

/** A query function bound to the transaction's client. */
export type { TenantQuery };

/**
 * Which connection string the Worker's request uses, and where it came
 * from. Shared tier: the Step 06 resolution (Hyperdrive when bound,
 * NEON_URL as the local fallback). Enterprise tier: the org's own
 * Hyperdrive binding, named in tenants.database_binding.
 */
export function resolveTenantConnectionString(
  env: unknown,
  ctx: TenantContext,
): { connectionString: string; source: string } {
  if (ctx.tier === "enterprise" && ctx.databaseBinding) {
    const binding = ctx.databaseBinding;
    // Binding names are server-controlled (written by the ops flow that
    // provisions the dedicated database, never by tool input), but
    // validate the shape anyway: a binding name is a wrangler binding
    // identifier, never a path or a URL.
    if (!/^[A-Z][A-Z0-9_]*$/.test(binding)) {
      throw new Error(
        `Enterprise database binding for ${ctx.orgId} has an invalid ` +
          `name — refusing to look it up.`,
      );
    }
    const bound = (
      env as Record<string, { connectionString?: unknown } | string | undefined>
    )[binding];
    // Hyperdrive bindings arrive as objects with a connectionString.
    if (
      bound !== null &&
      typeof bound === "object" &&
      typeof bound.connectionString === "string" &&
      bound.connectionString.length > 0
    ) {
      return {
        connectionString: bound.connectionString,
        source: `hyperdrive:${binding}`,
      };
    }
    // Fallback: a raw connection string under the same name (tests,
    // where the enterprise database is forwarded as a plain env var,
    // and local runs without a Hyperdrive config). The deployed Worker
    // always uses the Hyperdrive object above, never this path.
    if (typeof bound === "string" && bound.length > 0) {
      return { connectionString: bound, source: `env:${binding}` };
    }
    throw new Error(
      `Enterprise database for this company is not configured: ` +
        `Hyperdrive binding ${binding} is not bound on this Worker.`,
    );
  }
  const resolved = resolveConnectionString(env);
  if (!resolved) {
    throw neonNotConfiguredError();
  }
  return resolved;
}

/**
 * One transaction on one connection string, scoped to `orgId` for that
 * transaction only (set_config(..., $1, true) — the third argument
 * makes it local to the current transaction, so a pooled connection
 * handed to the next request never carries the last call's company).
 * Commits on success, rolls back on any error, always releases the
 * client. The org id is passed as a parameter ($1), never interpolated
 * into the SQL text.
 */
async function runTransaction<T>(
  connectionString: string,
  orgId: string,
  fn: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const pool = new Pool({ connectionString, max: 1 });
  pool.on("error", (error) => {
    console.error("Neon pool error:", error);
  });
  const client = await pool.connect();
  client.on("error", (error) => {
    console.error("Neon client error:", error);
  });
  const tx: TenantQuery = (text, values = []) =>
    queryClient(client, text, values);
  try {
    await client.query("BEGIN");
    await client.query(SET_TENANT_SQL, [orgId]);
    const out = await fn(tx);
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      // Rolling back a broken connection can itself fail; the original
      // error is what the caller cares about.
    });
    throw error;
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

/**
 * Run `fn` inside one transaction scoped to the caller's company, on
 * the database the router picks for their tier. This is the ONLY place
 * that opens a transaction or sets the tenant.
 */
export async function forTenant<T>(
  env: unknown,
  ctx: TenantContext,
  fn: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const resolved = resolveTenantConnectionString(env, ctx);
  return runTransaction(resolved.connectionString, ctx.orgId, fn);
}

/** The shared-tier transaction (the Step 06 helper, unchanged). */
export async function runSharedTransaction<T>(
  env: unknown,
  orgId: string,
  fn: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const resolved = resolveConnectionString(env);
  if (!resolved) {
    throw neonNotConfiguredError();
  }
  return runTransaction(resolved.connectionString, orgId, fn);
}

export interface TierInfo {
  tier: TenantTier;
  databaseBinding?: string;
}

const SELECT_TIER_SQL =
  "SELECT tier, database_binding FROM tenants WHERE org_id = $1";
const INSERT_TENANT_SQL =
  "INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared') " +
  "ON CONFLICT (org_id) DO NOTHING";

/**
 * Read the org's tier (and enterprise binding) from the shared DB's
 * tenants table, creating the row as 'shared' when it does not exist
 * yet. Runs inside a shared transaction with the tenant set, so the
 * tenants table's RLS policy passes for the org's own row.
 *
 * Falls back to "shared" only when Neon is not configured, or when the
 * tenants table does not exist yet (migration 006 not applied — no
 * enterprise org can exist without the table, so shared is the correct
 * default there). Any other failure FAILS CLOSED: it is rethrown, so
 * the gate fails the call instead of silently routing an enterprise
 * org's queries to the shared database (which would break its
 * isolation guarantee).
 */
export async function resolveTier(
  env: unknown,
  orgId: string,
): Promise<TierInfo> {
  const resolved = resolveConnectionString(env);
  if (!resolved) return { tier: "shared" };
  try {
    return await runSharedTransaction(env, orgId, async (tx) => {
      const rows = await tx(SELECT_TIER_SQL, [orgId]);
      if (rows.length === 0) {
        await tx(INSERT_TENANT_SQL, [orgId]);
        return { tier: "shared" as TenantTier };
      }
      const tier = String(rows[0].tier);
      const binding = rows[0].database_binding;
      return {
        tier: tier === "enterprise" ? "enterprise" : "shared",
        databaseBinding:
          typeof binding === "string" && binding.length > 0
            ? binding
            : undefined,
      };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("does not exist")) {
      // Migration 006 not applied yet: no enterprise orgs exist.
      return { tier: "shared" };
    }
    throw error;
  }
}
