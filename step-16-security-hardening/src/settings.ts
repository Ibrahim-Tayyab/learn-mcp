// Step 07 — per-company settings and membership administration.
//
// The settings and the membership writes live in the databases Better
// Auth already owns (D1 for memberships and invitations, Neon for the
// per-company settings row), written through the same drizzle tables
// the org plugin's adapter reads — so the plugin's own endpoints and
// pages see exactly what these helpers write, and vice versa.
//
// Why the DB adapter and not auth.api: the invite/remove endpoints
// (POST /organization/invite-member, /organization/remove-member)
// require the browser session cookie to find the acting user, and an
// MCP tool call carries an access token, not a cookie. The rows written
// here are exactly the rows those endpoints write (an invitation row
// with status "pending" and a 48-hour expiry; a deleted member row),
// with the same guards the endpoints enforce (admin only, no
// self-removal, never remove the last admin, never invite someone who
// is already a member). The /accept-invite page accepts an invitation
// through the plugin's own endpoint in the browser, where the cookie
// exists.
//
// Settings live in the shared database's company_settings table
// (migration 007) even for enterprise companies — the dedicated
// database holds business rows; the shared database holds the routing
// and configuration truth. Reads go through the KV cache (key
// org:<orgId>:settings, built with tenantKey from the verified
// context, never from tool input); a write updates the row and
// DELETES the cache key (invalidation, not a write-through update),
// so the next read re-populates from the source of truth. If the
// delete fails, the write is still reported as succeeded, but the
// tool result says the cache may be stale — never silently pretending
// the cache is fresh.

import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { isAdminRole } from "./auth";
import type { Db } from "./auth";
import * as schema from "./db/auth-schema";
import { tenantKey } from "./tenant";
import type { TenantContext } from "./tenant";
import { runSharedTransaction } from "./tenant-router";

/** The Worker's environment as these helpers need it (KV only). */
export interface SettingsEnv {
  SETTINGS?: KVNamespace;
}

export const CompanySettingsSchema = z.object({
  // Exactly the step README's three fields — nothing else is invented.
  currency: z
    .string()
    .length(3, "currency must be a 3-letter ISO 4217 code, e.g. USD")
    .regex(/^[A-Z]{3}$/, "currency must be three capital letters"),
  fiscalYearStart: z
    .string()
    .regex(
      /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/,
      "fiscal year start must be MM-DD, e.g. 07-01",
    ),
  salesThreshold: z
    .number()
    .min(0, "sales threshold must be 0 or more"),
});

export type CompanySettings = z.infer<typeof CompanySettingsSchema>;

export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  currency: "USD",
  fiscalYearStart: "01-01",
  salesThreshold: 0,
};

const SETTINGS_KEY_PART = "settings";
const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * Read the company's settings: KV first, the company_settings row
 * second, the defaults when the company has never set any. A cached
 * value that no longer validates is ignored (the row wins), never
 * trusted.
 */
export async function getCompanySettings(
  db: Db,
  env: SettingsEnv,
  ctx: TenantContext,
): Promise<CompanySettings> {
  void db;
  const key = tenantKey(ctx, SETTINGS_KEY_PART);
  const cached = await env.SETTINGS?.get(key, "json");
  if (cached !== undefined && cached !== null) {
    const parsed = CompanySettingsSchema.safeParse(cached);
    if (parsed.success) return parsed.data;
  }
  const rows = await runSharedTransaction(env, ctx.orgId, (tx) =>
    tx(
      "SELECT currency, fiscal_year_start, sales_threshold " +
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
    await env.SETTINGS?.put(key, JSON.stringify(DEFAULT_COMPANY_SETTINGS));
    return { ...DEFAULT_COMPANY_SETTINGS };
  }
  const parsed = CompanySettingsSchema.safeParse({
    currency:
      typeof rows[0].currency === "string" ? rows[0].currency : "",
    fiscalYearStart:
      typeof rows[0].fiscal_year_start === "string"
        ? rows[0].fiscal_year_start
        : "",
    salesThreshold:
      typeof rows[0].sales_threshold === "number"
        ? rows[0].sales_threshold
        : Number(rows[0].sales_threshold),
  });
  const settings = parsed.success
    ? parsed.data
    : { ...DEFAULT_COMPANY_SETTINGS };
  await env.SETTINGS?.put(key, JSON.stringify(settings));
  return settings;
}

/**
 * Change the company's settings (admin only). The patch is merged over
 * the current settings and validated as a whole, so a partial update
 * can never leave a half-valid row. Writes the row, then DELETES the
 * KV key so the next read re-populates from the source of truth.
 * Returns the new settings plus whether the cache invalidation
 * succeeded — a failed delete still reports the write as succeeded,
 * with the staleness flagged, never silently pretending the cache is
 * fresh.
 */
export async function updateCompanySettings(
  db: Db,
  env: SettingsEnv,
  ctx: TenantContext,
  patch: Partial<CompanySettings>,
): Promise<{ settings: CompanySettings; cacheInvalidated: boolean }> {
  if (!isAdminRole(ctx.role)) {
    throw new Error("Only a company admin can change company settings.");
  }
  const current = await getCompanySettings(db, env, ctx);
  const merged = CompanySettingsSchema.parse({ ...current, ...patch });
  await runSharedTransaction(env, ctx.orgId, (tx) =>
    tx(
      "INSERT INTO company_settings " +
        "(org_id, currency, fiscal_year_start, sales_threshold, updated_at) " +
        "VALUES ($1, $2, $3, $4, now()) " +
        "ON CONFLICT (org_id) DO UPDATE SET " +
        "currency = EXCLUDED.currency, " +
        "fiscal_year_start = EXCLUDED.fiscal_year_start, " +
        "sales_threshold = EXCLUDED.sales_threshold, " +
        "updated_at = now()",
      [
        ctx.orgId,
        merged.currency,
        merged.fiscalYearStart,
        merged.salesThreshold,
      ],
    ),
  );
  let cacheInvalidated = true;
  try {
    await env.SETTINGS?.delete(tenantKey(ctx, SETTINGS_KEY_PART));
  } catch {
    cacheInvalidated = false;
  }
  return { settings: merged, cacheInvalidated };
}

export interface CompanyMembership {
  orgId: string;
  orgName: string;
  role: string;
}

/** Every company the user belongs to, oldest first. */
export async function listMyCompanies(
  db: Db,
  userId: string,
): Promise<CompanyMembership[]> {
  const memberships = await db
    .select()
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt));
  if (memberships.length === 0) return [];
  const orgs = await db
    .select()
    .from(schema.organization)
    .where(
      inArray(
        schema.organization.id,
        memberships.map((m) => m.organizationId),
      ),
    );
  const byId = new Map(orgs.map((o) => [o.id, o]));
  return memberships.map((m) => ({
    orgId: m.organizationId,
    orgName: byId.get(m.organizationId)?.name ?? "",
    role: m.role,
  }));
}

export interface InvitationResult {
  invitationId: string;
  email: string;
  role: "member";
  status: string;
  /** True when a pending invitation for this email already existed. */
  alreadyInvited: boolean;
  expiresAt: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Invite someone to the caller's company (admin only), always as a
 * member — an invitee is never invited as admin through this tool
 * (an admin promotes a member through the org plugin's own
 * update-member-role). Writes the invitation row the org plugin
 * reads: status "pending", expiring in 48 hours. No email is sent —
 * the plugin has no mail sender configured in this step — so the
 * invitee accepts from the /accept-invite page, which lists their
 * pending invitations.
 */
export async function inviteMember(
  db: Db,
  ctx: TenantContext,
  email: string,
): Promise<InvitationResult> {
  if (!isAdminRole(ctx.role)) {
    throw new Error("Only a company admin can invite members.");
  }
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized) || normalized.length > 254) {
    throw new Error("That does not look like a valid email address.");
  }
  const users = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.email, normalized))
    .limit(1);
  if (users[0]) {
    const existing = await db
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(
        and(
          eq(schema.member.userId, users[0].id),
          eq(schema.member.organizationId, ctx.orgId),
        ),
      )
      .limit(1);
    if (existing.length > 0) {
      throw new Error(`${normalized} is already a member of this company.`);
    }
  }
  const pending = await db
    .select()
    .from(schema.invitation)
    .where(
      and(
        eq(schema.invitation.organizationId, ctx.orgId),
        eq(schema.invitation.email, normalized),
        eq(schema.invitation.status, "pending"),
      ),
    )
    .limit(1);
  if (pending[0]) {
    return {
      invitationId: pending[0].id,
      email: normalized,
      role: "member",
      status: pending[0].status,
      alreadyInvited: true,
      expiresAt: pending[0].expiresAt.toISOString(),
    };
  }
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  await db.insert(schema.invitation).values({
    id,
    organizationId: ctx.orgId,
    email: normalized,
    role: "member",
    status: "pending",
    expiresAt,
    inviterId: ctx.userId,
  });
  return {
    invitationId: id,
    email: normalized,
    role: "member",
    status: "pending",
    alreadyInvited: false,
    expiresAt: expiresAt.toISOString(),
  };
}

export interface RemovedMember {
  memberId: string;
  userId: string;
  email: string;
  role: string;
}

/**
 * Step 16 — resolve a member of the caller's company by member id or
 * email, read-only. Used by remove_member to name the member in its
 * confirmation form (the user types the member's email to confirm)
 * before anything is removed; removeMember below uses the same lookup,
 * so the form and the removal can never disagree about who the target
 * is. Returns null when no member of this company matches.
 */
export async function findMember(
  db: Db,
  ctx: TenantContext,
  memberIdOrEmail: string,
): Promise<RemovedMember | null> {
  const target = memberIdOrEmail.trim();
  let member: typeof schema.member.$inferSelect | undefined;
  if (target.includes("@")) {
    const normalized = target.toLowerCase();
    const users = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, normalized))
      .limit(1);
    if (users[0]) {
      const rows = await db
        .select()
        .from(schema.member)
        .where(
          and(
            eq(schema.member.userId, users[0].id),
            eq(schema.member.organizationId, ctx.orgId),
          ),
        )
        .limit(1);
      member = rows[0];
    }
  } else {
    const rows = await db
      .select()
      .from(schema.member)
      .where(
        and(
          eq(schema.member.id, target),
          eq(schema.member.organizationId, ctx.orgId),
        ),
      )
      .limit(1);
    member = rows[0];
  }
  if (!member) return null;
  const users = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, member.userId))
    .limit(1);
  return {
    memberId: member.id,
    userId: member.userId,
    email: users[0]?.email ?? "",
    role: member.role,
  };
}

/**
 * Remove a member from the caller's company (admin only). The target
 * is a member id or an email address. Refuses to remove the caller
 * themselves and refuses to remove the company's last admin — a
 * company with no admin cannot be administered. The removal takes
 * effect on the member's next call: resolveTenant re-reads membership
 * from D1 on every request and returns null when the row is gone.
 */
export async function removeMember(
  db: Db,
  ctx: TenantContext,
  memberIdOrEmail: string,
): Promise<RemovedMember> {
  if (!isAdminRole(ctx.role)) {
    throw new Error("Only a company admin can remove members.");
  }
  const member = await findMember(db, ctx, memberIdOrEmail);
  if (!member) {
    throw new Error(
      "No member with that id or email belongs to this company.",
    );
  }
  if (member.userId === ctx.userId) {
    throw new Error(
      "You cannot remove yourself. Ask another admin to remove you.",
    );
  }
  if (isAdminRole(member.role)) {
    const all = await db
      .select()
      .from(schema.member)
      .where(eq(schema.member.organizationId, ctx.orgId));
    const adminCount = all.filter((m) => isAdminRole(m.role)).length;
    if (adminCount <= 1) {
      throw new Error(
        "This member is the company's last admin. A company needs at " +
          "least one admin — promote someone else first.",
      );
    }
  }
  await db
    .delete(schema.member)
    .where(eq(schema.member.id, member.memberId));
  return member;
}
