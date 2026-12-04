// CLI config for `npx auth generate` / `npx auth check`.
//
// The CLI loads this file to learn the plugins and options, then generates
// the Drizzle schema for them. It never talks to a real database, so there
// is no `database` key here (generate is run with --adapter drizzle
// --dialect sqlite, which builds the schema without the configured adapter).
// The secret is a placeholder: generation signs nothing.
//
// This mirrors the plugin list in src/auth.ts (the runtime config) — keep
// the two in sync. Regenerate with:
//   npx auth generate --config ./auth.config.ts --adapter drizzle --dialect sqlite --output ./src/db/auth-schema.ts -y
// then `npx drizzle-kit generate` for the SQL migration.
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { fetchClientMetadataResource } from "./src/cimd-fetch";

export const auth = betterAuth({
  baseURL: "http://localhost:8795",
  secret: "cli-generate-placeholder-secret-do-not-use",
  disabledPaths: ["/token"],
  emailAndPassword: { enabled: true },
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: "http://localhost:8795/mcp",
      refreshTokenReuseInterval: 0,
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
    organization({ creatorRole: "admin" }),
    // Step 07 — SSO per organization (Better Auth SSO plugin, OIDC and
    // SAML). Wired here so the ssoProvider table exists; no identity
    // provider is linked yet — linking one is a deployment-time step
    // (see TENANCY.md §8), and no mock IdP is connected: a stub issuer
    // that mints tokens for anyone would be a backdoor on the deployed
    // Worker, so the step does not ship one.
    sso(),
  ],
});
