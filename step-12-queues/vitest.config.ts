import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      // Read the real D1 migrations on the Node side and hand them to the
      // worker as a test-only binding: the plugin does NOT apply migrations
      // automatically, so test/apply-migrations.ts applies them to each
      // test file's fresh local D1 before its tests run.
      const migrations = await readD1Migrations(
        path.resolve("migrations"),
      );
      return {
        // Fully offline: no Cloudflare account or remote proxy is needed.
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // TEST_MIGRATIONS is the binding channel that demonstrably
          // reaches the test worker's env in this plugin version (the
          // `vars` field did not — a run with vars set still skipped
          // the real-DB block). Real-DB mode (Step 05 finisher): when
          // the runner passes NEON_URL / NEON_TEST_URL in the shell
          // environment, hand them to the test worker as bindings —
          // never hard-coded, never written to .dev.vars or any file.
          // Without them the worker runs unconfigured, as before.
          bindings: {
            TEST_MIGRATIONS: migrations,
            ...(process.env.NEON_URL
              ? { NEON_URL: process.env.NEON_URL }
              : {}),
            ...(process.env.NEON_TEST_URL
              ? { NEON_TEST_URL: process.env.NEON_TEST_URL }
              : {}),
            // Step 08: the test embedder (EMBEDDER=test) makes the
            // search tools use the deterministic bag-of-words embedder
            // in src/embed.ts instead of the Workers AI binding —
            // remoteBindings is false, so the AI binding cannot run
            // in tests. It proves the plumbing, not retrieval quality.
            ...(process.env.EMBEDDER
              ? { EMBEDDER: process.env.EMBEDDER }
              : {}),
            // Direct RLS checks in production.test.ts connect as the
            // connector role (NOBYPASSRLS) — the Neon owner carries
            // BYPASSRLS and skips every policy even with FORCE.
            ...(process.env.NEON_CONNECTOR_URL
              ? { NEON_CONNECTOR_URL: process.env.NEON_CONNECTOR_URL }
              : {}),
            // The tenancy suite's dedicated-tier test routes one company
            // to a second database (NEON_ENTERPRISE_TEST_URL), named as
            // the Hyperdrive binding in that org's tenants row.
            ...(process.env.NEON_ENTERPRISE_TEST_URL
              ? {
                  NEON_ENTERPRISE_TEST_URL:
                    process.env.NEON_ENTERPRISE_TEST_URL,
                }
              : {}),
          },
        },
      };
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Live-worker tests call a real Neon database through the Workers
    // runtime; each call takes ~1–4s, so the 5s default times out
    // multi-call tests on slow runs. The per-test 60000s already in
    // the real-DB tests say the same thing; this makes it the default.
    testTimeout: 60000,
    // Real-DB beforeAll hooks do sign-ups plus a seed copy against
    // live Neon (a cold/suspended branch takes seconds to wake, and
    // four files' hooks run in parallel). The 10s default timed a
    // hook out on the Dec 5 finisher run even though the same hook
    // passed minutes earlier — the hook was slow, not broken. 120s
    // matches the work the hooks actually do; it cannot mask a wrong
    // result, only a slow connection.
    hookTimeout: 120000,
  },
});
