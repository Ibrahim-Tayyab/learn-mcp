import { defineConfig } from "drizzle-kit";

// D1 (SQLite) migrations for the Better Auth schema in src/db/auth-schema.ts.
// Generated SQL goes to ./migrations and is applied by Wrangler:
//   wrangler d1 migrations apply learn-mcp-step-08-auth --local   (local dev)
//   wrangler d1 migrations apply learn-mcp-step-08-auth --remote  (after login)
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/auth-schema.ts",
  out: "./migrations",
});
