// Step 05 — migration runner.
//
// Applies db/migrations/*.sql in numeric order against Neon, exactly
// once each, and records which ones ran in public.schema_migrations.
//
// Usage (from the step folder):
//   NEON_URL=postgresql://... npm run db:migrate
//   # or put NEON_URL in .dev.vars (git-ignored) and run:
//   npm run db:migrate
//
// The connection string comes only from the environment or from the
// local .dev.vars file — never from code, never committed, and never
// printed (not even on failure: pg error messages do not include it,
// and this script never logs it).
//
// Contract (db/migrations/README.md):
//   - creates schema_migrations if missing (migration 000 does the same);
//   - reads db/migrations/*.sql in numeric order, skips versions already
//     recorded, applies each unapplied file in a single transaction and
//     records its version on success;
//   - stops at the first failure WITHOUT recording that version, so a
//     re-run retries it;
//   - down-migrations are NOT run by this script (apply them by hand on a
//     dev/test database, in reverse order, and delete the matching
//     schema_migrations rows by hand afterwards).
// Target: the Neon branch `step-06` (experiments on a `dev` branch cut
// from it). Never run these against another step's branch.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;

const stepDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(stepDir, "db", "migrations");
const devVarsPath = path.join(stepDir, ".dev.vars");

/** Minimal KEY=VALUE reader for the local .dev.vars file. */
async function readDevVars() {
  try {
    const text = await readFile(devVarsPath, "utf8");
    const out = {};
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
  } catch {
    return {};
  }
}

async function main() {
  const devVars = await readDevVars();
  const connectionString = process.env.NEON_URL ?? devVars.NEON_URL;
  if (!connectionString) {
    console.error(
      "NEON_URL is not set. Set it in the environment or in .dev.vars " +
        "(git-ignored), e.g. NEON_URL=postgresql://<user>:<password>@<host>/<database>?sslmode=require",
    );
    process.exitCode = 1;
    return;
  }

  const files = (await readdir(migrationsDir))
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort();
  if (files.length === 0) {
    console.error(`No migration files found in ${migrationsDir}`);
    process.exitCode = 1;
    return;
  }

  const client = new Client({ connectionString });
  // A dropped connection is logged, not an unhandled 'error' crash.
  client.on("error", (error) => {
    console.error("Neon client error:", error.message);
  });
  await client.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS public.schema_migrations (
         version TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const applied = await client.query(
      "SELECT version FROM public.schema_migrations",
    );
    const done = new Set(applied.rows.map((r) => r.version));

    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      if (done.has(version)) {
        console.log(`skip ${version} (already applied)`);
        continue;
      }
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      console.log(`apply ${version} ...`);
      // One transaction per migration: the file's statements plus the
      // bookkeeping row commit together, or neither does.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (version) VALUES ($1)",
          [version],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
      console.log(`applied ${version}`);
    }
    console.log("migrations done");
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error("migration failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
