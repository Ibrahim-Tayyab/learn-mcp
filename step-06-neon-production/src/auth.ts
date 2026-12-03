// Better Auth configuration for step 04.
//
// One factory, `createAuth(env)`, builds the auth instance per request from
// the Worker's bindings (D1 for auth data, BETTER_AUTH_SECRET /
// BETTER_AUTH_URL from the environment). Nothing is kept at module level:
// a fresh instance per request is how Better Auth is meant to run on
// Workers, and it keeps request data out of shared state.
//
// Plugins (the step requires all four):
//   - jwt() from better-auth/plugins — the stable signing key for ID and
//     access tokens, and the /jwks endpoint requireMcpAuth verifies against.
//     disableSettingJwtHeader + disabledPaths ["/token"]: a session JWT
//     must never be mistaken for an access token (the docs' OAuth Provider
//     Mode warning).
//   - mcp() from @better-auth/mcp — the OAuth 2.1 provider for this server:
//     /oauth2/authorize, /oauth2/token, discovery metadata, and the
//     protected-resource document. Do NOT also add oauthProvider().
//   - cimd() from @better-auth/cimd — Client ID Metadata Documents, the
//     client identity mechanism the 2026-07-28 MCP profile pins, with the
//     Workers fetch transport in ./cimd-fetch.ts.
//   - organization() from better-auth/plugins — companies (tenants) and
//     roles. creatorRole "admin" so the creator of a personal company is an
//     admin, matching this step's member/admin roles (the default would be
//     "owner"). The default owner/admin/member roles are otherwise kept.
//
// Sign-in method: email + password (the login page at /sign-in posts to
// Better Auth's own /api/auth/sign-in/email). No social provider is
// configured — that needs a real OAuth app, which is a deployment-time
// decision, not a local-dev one. Email verification is off: there is no
// mail sender in this step, so requiring it would lock every account.
//
// Schema generation: `npx auth generate --config ./auth.config.ts
// --adapter drizzle --dialect sqlite` writes src/db/auth-schema.ts (the CLI
// config at the step root mirrors this plugin list — keep the two in sync).
// SQL migrations live in ./migrations and are applied with
// `wrangler d1 migrations apply`.

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { asc, eq } from "drizzle-orm";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import type { JWTPayload } from "jose";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { fetchClientMetadataResource } from "./cimd-fetch";
import * as schema from "./db/auth-schema";

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
}

export type Db = ReturnType<typeof drizzle>;

/** A signed-in caller, resolved fresh from D1 on every request. */
export interface Caller {
  userId: string;
  email: string;
  orgId: string;
  orgName: string;
  /** Raw role string from the member row; may be comma-separated. */
  role: string;
}

export function isAdminRole(role: string): boolean {
  const roles = role
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  // Owner outranks admin; both may do admin things.
  return roles.includes("admin") || roles.includes("owner");
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * Create the caller's personal company if they have no membership yet.
 * Idempotent: returns the existing membership when there is one. Called
 * from the sign-up hook and, as a backstop, from resolveCaller() on the
 * first MCP request.
 */
export async function ensurePersonalOrganization(
  db: Db,
  auth: Auth,
  userId: string,
): Promise<void> {
  const existing = await db
    .select({ id: schema.member.id })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .limit(1);
  if (existing.length > 0) return;

  const users = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  const found = users[0];
  if (!found) return;
  const displayName = found.name || found.email.split("@")[0] || "user";
  // Server-side call: userId in the body, no session headers (the org
  // plugin treats "no session + body.userId" as a system action).
  await auth.api.createOrganization({
    body: {
      name: `${displayName}'s company`,
      slug: `personal-${slugify(found.email)}-${userId.slice(0, 8)}`,
      userId,
    },
  });
}

/**
 * Resolve the caller for one request: the user, their (first) company and
 * their current role, read from the membership table right now — so a
 * removal or demotion takes effect on the next call, never later. A user
 * with no membership gets their personal company created here.
 */
export async function resolveCaller(
  db: Db,
  auth: Auth,
  userId: string,
): Promise<Caller | null> {
  const users = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  const user = users[0];
  if (!user) return null;

  let memberships = await db
    .select()
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt))
    .limit(1);
  if (memberships.length === 0) {
    await ensurePersonalOrganization(db, auth, userId);
    memberships = await db
      .select()
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
      .orderBy(asc(schema.member.createdAt))
      .limit(1);
  }
  const membership = memberships[0];
  if (!membership) return null;

  const orgs = await db
    .select()
    .from(schema.organization)
    .where(eq(schema.organization.id, membership.organizationId))
    .limit(1);
  return {
    userId: user.id,
    email: user.email,
    orgId: membership.organizationId,
    orgName: orgs[0]?.name ?? "",
    role: membership.role,
  };
}

/**
 * Convert verified access-token claims + the resolved caller into the MCP
 * SDK's AuthInfo, which travels into every tool/resource/prompt handler as
 * ctx.authInfo. The caller's identity rides in `extra` — the token itself
 * only proves who the user is; org and role always come from D1.
 */
export function toAuthInfo(
  rawToken: string,
  claims: JWTPayload,
  caller: Caller,
  resource: string,
): AuthInfo {
  const scopeClaim = claims.scope;
  const scopes =
    typeof scopeClaim === "string"
      ? scopeClaim.split(" ").filter(Boolean)
      : Array.isArray(scopeClaim)
        ? scopeClaim.filter(
            (s): s is string => typeof s === "string",
          )
        : [];
  return {
    token: rawToken,
    clientId:
      typeof claims.client_id === "string" ? claims.client_id : "unknown",
    scopes,
    expiresAt:
      typeof claims.exp === "number" ? claims.exp : undefined,
    resource: new URL(resource),
    extra: {
      userId: caller.userId,
      email: caller.email,
      orgId: caller.orgId,
      orgName: caller.orgName,
      role: caller.role,
    },
  };
}

/** Read the caller back out of a tool/resource handler's context. */
export function callerFromAuthInfo(
  authInfo: AuthInfo | undefined,
): Caller | null {
  const extra = authInfo?.extra as
    | Record<string, unknown>
    | undefined;
  if (
    !extra ||
    typeof extra.userId !== "string" ||
    typeof extra.orgId !== "string" ||
    typeof extra.role !== "string"
  ) {
    return null;
  }
  return {
    userId: extra.userId,
    email: typeof extra.email === "string" ? extra.email : "",
    orgId: extra.orgId,
    orgName: typeof extra.orgName === "string" ? extra.orgName : "",
    role: extra.role,
  };
}

export function resourceUrl(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
  const baseURL = (env.BETTER_AUTH_URL ?? "http://localhost").replace(
    /\/$/,
    "",
  );
  return `${baseURL}/mcp`;
}

export function createAuth(env: AuthEnv) {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set. For local dev put it in .dev.vars; " +
        "for a deployed Worker set it with `wrangler secret put BETTER_AUTH_SECRET`.",
    );
  }
  const baseURL = (env.BETTER_AUTH_URL ?? "http://localhost").replace(
    /\/$/,
    "",
  );
  // The protected resource identifier: the /mcp URL itself. HTTP is only
  // accepted on loopback hosts (local dev); deployed it is the https
  // workers.dev URL derived from BETTER_AUTH_URL.
  const resource = resourceUrl(env);
  const db = drizzle(env.DB);

  // Assigned after betterAuth() returns; the sign-up hook below only runs
  // at request time, so the closure sees the finished instance.
  let authInstance: Auth | undefined;

  const auth = betterAuth({
    baseURL,
    secret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      // Every table Better Auth needs, core + jwt + oauth/mcp + org.
      // Leaving one out makes betterAuth() fail at startup with a
      // "Drizzle schema mismatch" error naming the missing table.
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        jwks: schema.jwks,
        oauthClient: schema.oauthClient,
        oauthResource: schema.oauthResource,
        oauthClientResource: schema.oauthClientResource,
        oauthRefreshToken: schema.oauthRefreshToken,
        oauthAccessToken: schema.oauthAccessToken,
        oauthConsent: schema.oauthConsent,
        oauthClientAssertion: schema.oauthClientAssertion,
        organization: schema.organization,
        member: schema.member,
        invitation: schema.invitation,
      },
    }),
    emailAndPassword: { enabled: true },
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // A first sign-in creates a personal company. If this fails
            // the user still exists — resolveCaller() creates the company
            // lazily on the first MCP call instead.
            try {
              if (authInstance) {
                await ensurePersonalOrganization(db, authInstance, user.id);
              }
            } catch (error) {
              console.error(
                "failed to create personal company for user",
                user.id,
                error,
              );
            }
          },
        },
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        // Strict refresh-token replay handling (the MCP default is a
        // 30-second reuse window; see the MCP plugin docs).
        refreshTokenReuseInterval: 0,
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
      organization({
        // The creator of a company is an admin here, not an owner, so the
        // step's roles stay exactly member/admin.
        creatorRole: "admin",
      }),
    ],
  });
  authInstance = auth;
  return auth;
}

/** The concrete auth instance type (carries the org plugin's api). */
export type Auth = ReturnType<typeof createAuth>;
