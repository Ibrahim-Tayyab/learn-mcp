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
          bindings: { TEST_MIGRATIONS: migrations },
        },
      };
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
