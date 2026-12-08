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
            // Step 20: the webhook tests sign requests with a fake
            // secret, and the Checkout tests stub fetch — both are
            // passed through from the shell (the test runner sets
            // them to test-only values). Never a real Stripe key.
            ...(process.env.STRIPE_WEBHOOK_SECRET
              ? { STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET }
              : {}),
            ...(process.env.STRIPE_SECRET_KEY
              ? { STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY }
              : {}),
          },
        },
      };
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Step 19 — isolate: false. The default (one workerd per test
    // file) breaks once the widget bundle grows past ~2.8 MB:
    // src/widgets.generated.ts is 3.76 MB with seven widgets (each
    // inlines the 514 KB ext-apps runtime), and every per-file
    // workerd startup then dies with workerd's WebSocket 1009
    // "Message is too large" — workers exit "during started state",
    // files never run, and the run reports far fewer tests than exist
    // (33–56 of 215, varying by run). Bisected Dec 6: step 18's
    // 2.26 MB bundle passes 15/15 files; a 5-widget 2.82 MB probe
    // passes 15/16; the 6-widget 3.39 MB bundle fails. Reusing one
    // worker across files uploads the bundle once and the full suite
    // passes (151 passed / 64 skipped offline). Each file still gets
    // its own isolated D1 (test/apply-migrations.ts) and its own
    // env/SELF — only the workerd process is shared — and the
    // cross-tenant tests still pass, so no isolation is lost. If a
    // future step shrinks the bundle back under the limit, this can
    // go back to the default; until then, do not remove it.
    isolate: false,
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
