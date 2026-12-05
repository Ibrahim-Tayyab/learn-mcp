// Test setup: apply the real D1 migrations to this test file's fresh
// local D1 before its tests run. The migrations are read on the Node side
// (vitest.config.ts) and passed in as the TEST_MIGRATIONS binding; the
// plugin does not apply them on its own. Runs once per test file, and each
// file gets its own isolated D1.
import { applyD1Migrations, env } from "cloudflare:test";

const testEnv = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: { name: string; queries: string[] }[];
};

await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
