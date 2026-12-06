// Step 07 — the tenant module.
//
// One tenant context per request: { orgId, userId, role, tier }, resolved
// once from the verified token and handed to every tool, resource and
// prompt handler. The company comes only from the token binding — never
// from tool input — and membership + role are re-read from D1 on every
// request, so a removed member or a demoted admin loses access on the
// next call.
//
// How the company is determined (verified live 2026-12-04 against the
// Step 07 worker on localhost:8800, real OAuth flow with curl): the
// access token is a JWT (typ at+jwt, alg EdDSA) whose payload carries
// `sid` — the Better Auth session id, verified equal to the D1 session
// row's id — plus `sub`, `jti`, `aud`, `client_id`, `azp`, `scope`.
// The gate therefore reads the session row by `sid` and takes its
// `activeOrganizationId`: the company the user picked when they
// connected (set via the org plugin's setActiveOrganization, offered on
// the /consent page). The token carries no role and no org; the company
// comes from the session record the server itself issued, looked up
// server-side. A fresh sign-up leaves activeOrganizationId NULL (the
// hook creates the personal company but does not set the active org),
// so the gate falls back to the user's first (oldest) membership —
// the Step 04 behaviour — and pins it into the session, so the token
// speaks for that company for its whole life.
//
// Only this module (plus the router in ./tenant-router.ts) opens a
// transaction or sets the tenant; tools never import the database
// driver (pg) or a Hyperdrive binding (Step 17 architecture boundary).

import { asc, eq } from "drizzle-orm";
import {
  ensurePersonalOrganization,
  isAdminRole,
} from "./auth";
import type { Auth, Db } from "./auth";
import * as schema from "./db/auth-schema";
import { resolveTier } from "./tenant-router";

export type TenantTier = "shared" | "enterprise";

/** One tenant context, resolved once per request from the token. */
export interface TenantContext {
  orgId: string;
  userId: string;
  /** Raw role string from the member row; may be comma-separated. */
  role: string;
  tier: TenantTier;
  /** Hyperdrive binding name for an enterprise org; undefined for shared. */
  databaseBinding?: string;
}

/** A signed-in caller: the tenant context plus display fields. */
export interface Caller extends TenantContext {
  email: string;
  orgName: string;
}

/**
 * The tenant envelope carried by every queue message (Step 12),
 * Workflow param (Step 13), task (Step 14) and event (Step 15). The
 * handler RE-CHECKS membership + role from the database before each
 * consequential action — never trusting the role captured when the work
 * began. If the right is gone, it stops, records a clear reason and
 * does nothing.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantEnvelope(ctx: TenantContext, requestId: string): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

/**
 * Build a tenant-scoped key: every part after the org is a fixed string
 * or a server-derived id, never tool input. A part from untrusted input
 * would let a caller forge another tenant's key.
 *
 * tenantKey(ctx, "settings") -> "org:<orgId>:settings"
 * tenantKey(ctx, "user", userId, "note", noteId)
 *   -> "org:<orgId>:user:<userId>:note:<noteId>"
 */
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  for (const part of parts) {
    if (part.includes(":")) {
      throw new Error(
        "tenantKey parts must not contain ':' — a part from untrusted " +
          "input could forge another tenant's key.",
      );
    }
  }
  return [`org:${ctx.orgId}`, ...parts].join(":");
}

/**
 * Durable Object name for per-user state (Step 11): "org:<orgId>:user:<userId>".
 * Company-wide state (Step 20 quotas) uses "org:<orgId>" — call
 * tenantKey(ctx) with no extra parts for that.
 */
export function tenantObjectName(ctx: TenantContext): string {
  return tenantKey(ctx, "user", ctx.userId);
}

/** Step 15 — the CompanyEvents Durable Object name: one object per
 * company, `org:<orgId>`, the single fan-out point for company-wide
 * events (it holds every member's subscriptions). AGENTS.md sanctions
 * company-ID-alone names for company-wide state. Built from the
 * verified org id only — never from tool input. */
export function companyEventsObjectName(ctx: TenantContext): string {
  return tenantKey(ctx);
}

/** Step 20 — the CompanyUsage Durable Object name: one object per
 * company, `org:<orgId>`, the single counter for the company's monthly
 * tool-call usage. The same string as companyEventsObjectName, but a
 * different class and binding (COMPANY_USAGE, not COMPANY_EVENTS), so
 * the two objects never collide — the DO namespace is per class. Built
 * from the verified org id only — never from tool input. */
export function companyUsageObjectName(ctx: TenantContext): string {
  return tenantKey(ctx);
}

/**
 * Resolve the tenant for one request: the user, their active company
 * and their current role, read from the membership table right now.
 * `sessionId` is the `sid` claim of the verified access token.
 *
 * Returns null when there is no user or no membership (the gate turns
 * that into a 401 before any tool runs). A user with no membership
 * gets their personal company created here (Step 04 lazy fallback),
 * and the session is pinned to it.
 */
export async function resolveTenant(
  db: Db,
  auth: Auth,
  env: unknown,
  userId: string,
  sessionId: string | undefined,
): Promise<Caller | null> {
  const users = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  const user = users[0];
  if (!user) return null;

  // The company the user picked when they connected, from the session
  // the server itself issued. Never from tool input. The session row
  // must belong to this user — a token whose `sid` names another
  // user's session speaks for no company at all (defense in depth;
  // server-minted tokens always match, but the check costs nothing).
  let orgId: string | undefined;
  if (sessionId) {
    const sessions = await db
      .select()
      .from(schema.session)
      .where(eq(schema.session.id, sessionId))
      .limit(1);
    if (sessions[0] && sessions[0].userId === userId) {
      orgId = sessions[0].activeOrganizationId ?? undefined;
    }
  }

  // No active company yet (fresh sign-up, or a session minted before
  // the user ever picked): fall back to the first (oldest) membership
  // and pin it into the session, so this token speaks for that
  // company for its whole life.
  let memberships = await db
    .select()
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt));
  if (memberships.length === 0) {
    await ensurePersonalOrganization(db, auth, userId);
    memberships = await db
      .select()
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
      .orderBy(asc(schema.member.createdAt));
  }
  if (memberships.length === 0) return null;

  if (!orgId) {
    orgId = memberships[0].organizationId;
    if (sessionId) {
      await db
        .update(schema.session)
        .set({ activeOrganizationId: orgId })
        .where(eq(schema.session.id, sessionId));
    }
  }

  // Re-read membership + role for THIS (userId, orgId) pair right now:
  // a removed member or a demoted admin loses access on the next call.
  const membership = memberships.find(
    (m) => m.organizationId === orgId,
  );
  if (!membership) return null;

  const orgs = await db
    .select()
    .from(schema.organization)
    .where(eq(schema.organization.id, orgId))
    .limit(1);

  // Tier comes from the shared DB's tenants table (fresh per request;
  // never cached — a stale tier could route an enterprise org's queries
  // to the shared DB). Missing row means "shared".
  const tierInfo = await resolveTier(env, orgId);
  return {
    userId: user.id,
    email: user.email,
    orgId,
    orgName: orgs[0]?.name ?? "",
    role: membership.role,
    tier: tierInfo.tier,
    databaseBinding: tierInfo.databaseBinding,
  };
}

/** The admin check, shared by the admin-only tools. */
export function callerIsAdmin(caller: TenantContext): boolean {
  return isAdminRole(caller.role);
}
