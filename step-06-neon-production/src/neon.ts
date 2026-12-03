// Step 06 — Neon Postgres access for the sales tools.
//
// The business database lives in Neon; auth stays in D1 (see src/auth.ts).
// Every query here is FIXED SQL written in this file: the model only ever
// picks a question name (an enum) plus a year and/or a limit, or passes
// filter values for list_orders / get_sales_summary / create_order. It
// never supplies SQL, a table name or a company id — $1 is always the org
// id taken from the verified token (the caller resolved in D1), and every
// join re-matches org_id, so a row can never join across companies.
//
// Row-level security (migration 005) is the second guard behind that
// discipline: every business table is ENABLEd + FORCEd with a
// tenant_isolation policy (org_id = current_setting('app.tenant_id',
// true)), and every tool's database work runs inside forTenant(), which
// opens one transaction, sets app.tenant_id for that transaction only
// (set_config(..., $1, true)), runs the queries and commits. A pooled
// connection therefore never carries one call's company into the next.
//
// How the Worker reaches Neon in this step: through Cloudflare
// Hyperdrive when the HYPERDRIVE binding exists (wrangler.jsonc —
// created with `wrangler hyperdrive create` against the step-06 branch,
// query caching OFF, connecting as the least-privilege connector role
// from migration 004). Until that binding exists, the Worker falls back
// to NEON_URL (the owner connection string, local dev / tests only) —
// the fallback is what the unconfigured-mode tests and local runs use.
// The migration runner (scripts/migrate.mjs) always uses NEON_URL as
// the owner; it never runs through Hyperdrive and never connects as the
// connector role (which cannot change the schema).
//
// A new pg Client (queryNeon) or a single-client Pool (forTenant) is
// created per call and closed in a `finally` (the Worker is stateless —
// never keep a client in module state), and every Client gets an error
// listener, so a dropped connection is logged instead of crashing the
// request as an unhandled error.

import { Client, Pool } from "pg";

/**
 * The Hyperdrive binding's local connection string, when the Worker was
 * deployed with Hyperdrive bound (wrangler.jsonc). Undefined locally
 * and in tests, where no Hyperdrive config exists yet.
 */
export function getHyperdriveConnectionString(
  env: unknown,
): string | undefined {
  const value = (
    env as { HYPERDRIVE?: { connectionString?: unknown } } | null | undefined
  )?.HYPERDRIVE?.connectionString;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Read the Neon connection string out of the Worker's environment. */
export function getNeonUrl(env: unknown): string | undefined {
  const value = (env as { NEON_URL?: unknown } | null | undefined)
    ?.NEON_URL;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Which connection string the Worker uses, and where it came from.
 * Hyperdrive wins when it is bound: the deployed Worker must never hold
 * a raw connection string. Locally (and in tests) there is no Hyperdrive
 * binding yet, so NEON_URL is the fallback.
 */
export function resolveConnectionString(
  env: unknown,
): { connectionString: string; source: "hyperdrive" | "neon_url" } | undefined {
  const hyperdrive = getHyperdriveConnectionString(env);
  if (hyperdrive) return { connectionString: hyperdrive, source: "hyperdrive" };
  const neonUrl = getNeonUrl(env);
  if (neonUrl) return { connectionString: neonUrl, source: "neon_url" };
  return undefined;
}

function isNeonConfigured(env: unknown): boolean {
  return resolveConnectionString(env) !== undefined;
}

/** The error every Neon-backed tool returns when no database is wired up. */
export function neonNotConfiguredError(): Error {
  return new Error(
    "Neon is not configured for this Worker yet: bind Hyperdrive " +
      "(wrangler hyperdrive create, query caching off, against the " +
      "step-06 branch) or set NEON_URL as a Wrangler secret (and in " +
      ".dev.vars for local runs) after creating the Neon project and " +
      "the step-06 branch.",
  );
}

/** pg returns NUMERIC as string and dates as Date — make rows JSON-safe. */
function toJsonValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        toJsonValue(v),
      ]),
    );
  }
  return value;
}

/** Run one query on an already-connected client; rows come back JSON-safe. */
async function queryClient(
  client: { query: (text: string, values: unknown[]) => Promise<{ rows: unknown[] }> },
  text: string,
  values: unknown[],
): Promise<Record<string, unknown>[]> {
  const result = await client.query(text, values);
  return result.rows.map((row) => toJsonValue(row) as Record<string, unknown>);
}

/**
 * Run one fixed, parameterized query against Neon and return JSON-safe
 * rows. Throws a plain Error (never containing the connection string)
 * when Neon is not configured or the query fails — the tool handlers
 * turn that into a recoverable `isError` result.
 */
export async function queryNeon(
  env: unknown,
  text: string,
  values: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const resolved = resolveConnectionString(env);
  if (!resolved) {
    throw neonNotConfiguredError();
  }
  const client = new Client({ connectionString: resolved.connectionString });
  client.on("error", (error) => {
    // A dropped connection must be logged, not crash the request as an
    // unhandled 'error' event on the client.
    console.error("Neon client error:", error);
  });
  try {
    await client.connect();
    return await queryClient(client, text, values);
  } finally {
    await client.end().catch(() => {
      // Closing a broken connection can itself fail; the query result
      // (or its error) is what the caller cares about.
    });
  }
}

export function neonConfigured(env: unknown): boolean {
  return isNeonConfigured(env);
}

/** Where the Worker's Neon connection comes from (for the / status line). */
export function neonConnectionSource(env: unknown): string {
  const resolved = resolveConnectionString(env);
  if (!resolved) return "not configured";
  return resolved.source === "hyperdrive"
    ? "Hyperdrive (query caching off)"
    : "NEON_URL (direct — local/dev only, Hyperdrive not bound yet)";
}

// ---- forTenant: one transaction, one company ----------------------------
// Book lessons 19.8/19.9: the company is set per transaction with
// set_config('app.tenant_id', $1, true) — the third argument `true`
// makes it local to the current transaction, so when the transaction
// commits or rolls back the setting is gone and a pooled connection
// handed to the next request never carries the last call's company.
// The org id is passed as a parameter ($1), never interpolated into
// the SQL text. This helper is the ONLY place that opens a transaction
// or sets the tenant; tools never import the pg driver and never set
// the tenant themselves.

/** The tenant-setting statement, exported so tests can assert its shape. */
export const SET_TENANT_SQL =
  "SELECT set_config('app.tenant_id', $1, true)";

/** A query function bound to the transaction's client. */
export type TenantQuery = (
  text: string,
  values?: unknown[],
) => Promise<Record<string, unknown>[]>;

/**
 * Run `fn` inside one transaction scoped to `orgId` (from the verified
 * token only). Commits on success, rolls back on any error, and always
 * releases the client. The connection comes from a single-client Pool
 * built on the resolved connection string — the Hyperdrive + pg pattern
 * from the Cloudflare docs (a Pool, checked out for one transaction).
 */
export async function forTenant<T>(
  env: unknown,
  orgId: string,
  fn: (tx: TenantQuery) => Promise<T>,
): Promise<T> {
  const resolved = resolveConnectionString(env);
  if (!resolved) {
    throw neonNotConfiguredError();
  }
  const pool = new Pool({ connectionString: resolved.connectionString, max: 1 });
  pool.on("error", (error) => {
    console.error("Neon pool error:", error);
  });
  const client = await pool.connect();
  client.on("error", (error) => {
    console.error("Neon client error:", error);
  });
  const tx: TenantQuery = (text, values = []) =>
    queryClient(client, text, values);
  try {
    await client.query("BEGIN");
    await client.query(SET_TENANT_SQL, [orgId]);
    const out = await fn(tx);
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      // Rolling back a broken connection can itself fail; the original
      // error is what the caller cares about.
    });
    throw error;
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

// ---- The ten business questions ---------------------------------------
// The step README names only three of the ten (monthly_revenue,
// top_products, best customers) and says "and so on". The other seven
// below are the prep design's proposed set (QUESTIONS.md), adopted here
// because they cover the step's learning goals — grouping, joins,
// totals, a window function, and one question the flat table cannot
// answer at all (products_never_ordered). The enum in the tool input
// schema is the contract; changing a name later breaks saved prompts.
// Decision recorded in DESIGN.md §8.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_by_month",
  "average_order_value",
  "top_customers_by_orders",
  "products_never_ordered",
  "revenue_by_city",
  "monthly_top_product",
] as const;

export type QuestionName = (typeof QUESTION_NAMES)[number];

/** Questions that take a year; questions that take a limit. */
const YEAR_QUESTIONS: ReadonlySet<QuestionName> = new Set([
  "monthly_revenue",
  "orders_by_month",
  "average_order_value",
  "monthly_top_product",
]);
const LIMIT_QUESTIONS: ReadonlySet<QuestionName> = new Set([
  "top_products",
  "best_customers",
  "top_customers_by_orders",
]);

export function questionTakesYear(question: QuestionName): boolean {
  return YEAR_QUESTIONS.has(question);
}

export function questionTakesLimit(question: QuestionName): boolean {
  return LIMIT_QUESTIONS.has(question);
}

/** Current UTC year — the default when a monthly question omits `year`. */
export function currentYear(): number {
  return new Date().getUTCFullYear();
}

export interface QuestionQuery {
  text: string;
  values: unknown[];
}

/**
 * The fixed SQL for one question, parameterized. $1 is always the org id
 * from the verified token; $2 is the year (monthly questions) or the
 * limit (top-N questions), never model-supplied SQL. Revenue is always
 * SUM(quantity * unit_price) from order_items — the price actually
 * charged — never products.current_price.
 */
export function normalizedQuestionQuery(
  question: QuestionName,
  orgId: string,
  year?: number,
  limit?: number,
): QuestionQuery {
  const y = year ?? currentYear();
  const n = limit ?? 10;
  switch (question) {
    case "monthly_revenue":
      return {
        text: `SELECT date_trunc('month', o.order_date)::date AS month,
       SUM(oi.quantity * oi.unit_price)        AS revenue,
       COUNT(DISTINCT o.order_id)              AS orders
FROM orders o
JOIN order_items oi
  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1
  AND EXTRACT(YEAR FROM o.order_date) = $2
GROUP BY 1
ORDER BY 1`,
        values: [orgId, y],
      };
    case "top_products":
      return {
        text: `SELECT p.name AS product,
       c.name AS category,
       SUM(oi.quantity * oi.unit_price) AS revenue,
       SUM(oi.quantity)                 AS units_sold
FROM order_items oi
JOIN products p
  ON p.org_id = oi.org_id AND p.product_id = oi.product_id
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
WHERE oi.org_id = $1
GROUP BY p.name, c.name
ORDER BY revenue DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "best_customers":
      return {
        text: `SELECT cu.name AS customer,
       cu.email AS email,
       cu.city AS city,
       SUM(oi.quantity * oi.unit_price) AS total_spent,
       COUNT(DISTINCT o.order_id)        AS orders
FROM orders o
JOIN customers cu
  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
JOIN order_items oi
  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1
GROUP BY cu.name, cu.email, cu.city
ORDER BY total_spent DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "revenue_by_category":
      return {
        text: `SELECT c.name AS category,
       SUM(oi.quantity * oi.unit_price) AS revenue,
       COUNT(DISTINCT oi.order_id)       AS order_lines
FROM order_items oi
JOIN products p
  ON p.org_id = oi.org_id AND p.product_id = oi.product_id
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
WHERE oi.org_id = $1
GROUP BY c.name
ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "orders_by_month":
      return {
        text: `SELECT date_trunc('month', order_date)::date AS month,
       COUNT(*)                              AS orders,
       COUNT(DISTINCT customer_id)           AS customers_ordering
FROM orders
WHERE org_id = $1
  AND EXTRACT(YEAR FROM order_date) = $2
GROUP BY 1
ORDER BY 1`,
        values: [orgId, y],
      };
    case "average_order_value":
      return {
        text: `WITH per_order AS (
  SELECT o.order_id,
         date_trunc('month', o.order_date)::date AS month,
         SUM(oi.quantity * oi.unit_price)        AS order_total
  FROM orders o
  JOIN order_items oi
    ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::integer IS NULL OR EXTRACT(YEAR FROM o.order_date) = $2)
  GROUP BY o.order_id, 2
)
SELECT month,
       COUNT(*)             AS orders,
       AVG(order_total)     AS average_order_value
FROM per_order
GROUP BY 1
ORDER BY 1`,
        values: [orgId, year ?? null],
      };
    case "top_customers_by_orders":
      return {
        text: `SELECT cu.name AS customer,
       cu.email AS email,
       COUNT(*) AS orders,
       SUM(oi.quantity * oi.unit_price) AS total_spent
FROM orders o
JOIN customers cu
  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
JOIN order_items oi
  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1
GROUP BY cu.name, cu.email
ORDER BY orders DESC, total_spent DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "products_never_ordered":
      return {
        text: `SELECT p.name AS product,
       c.name AS category,
       p.current_price AS current_price
FROM products p
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
LEFT JOIN order_items oi
  ON oi.org_id = p.org_id AND oi.product_id = p.product_id
WHERE p.org_id = $1
  AND oi.order_item_id IS NULL
ORDER BY p.name`,
        values: [orgId],
      };
    case "revenue_by_city":
      return {
        text: `SELECT cu.city AS city,
       SUM(oi.quantity * oi.unit_price) AS revenue,
       COUNT(DISTINCT o.order_id)        AS orders,
       COUNT(DISTINCT cu.customer_id)    AS customers
FROM orders o
JOIN customers cu
  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
JOIN order_items oi
  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1
GROUP BY cu.city
ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "monthly_top_product":
      return {
        text: `WITH monthly_product AS (
  SELECT date_trunc('month', o.order_date)::date AS month,
         p.name AS product,
         SUM(oi.quantity * oi.unit_price) AS revenue,
         ROW_NUMBER() OVER (
           PARTITION BY date_trunc('month', o.order_date)
           ORDER BY SUM(oi.quantity * oi.unit_price) DESC
         ) AS rank_in_month
  FROM orders o
  JOIN order_items oi
    ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  JOIN products p
    ON p.org_id = oi.org_id AND p.product_id = oi.product_id
  WHERE o.org_id = $1
    AND EXTRACT(YEAR FROM o.order_date) = $2
  GROUP BY 1, p.name
)
SELECT month, product, revenue
FROM monthly_product
WHERE rank_in_month = 1
ORDER BY month`,
        values: [orgId, y],
      };
  }
}

// ---- Flat-table equivalents (for compare_designs) ----------------------
// Same question, same parameters, run against staging.flat_sales.
// products_never_ordered has NO flat equivalent: a product only exists
// in the flat table if it was ordered, so the flat side is unanswerable
// — that is itself the finding. The flat versions use COUNT(DISTINCT
// order_id) where a naive COUNT(*) would over-count orders that have
// more than one line.

export function flatQuestionQuery(
  question: QuestionName,
  orgId: string,
  year?: number,
  limit?: number,
): QuestionQuery | null {
  const y = year ?? currentYear();
  const n = limit ?? 10;
  switch (question) {
    case "monthly_revenue":
      return {
        text: `SELECT date_trunc('month', order_date)::date AS month,
       SUM(line_total) AS revenue
FROM staging.flat_sales
WHERE org_id = $1
  AND EXTRACT(YEAR FROM order_date) = $2
GROUP BY 1
ORDER BY 1`,
        values: [orgId, y],
      };
    case "top_products":
      return {
        text: `SELECT product_name AS product,
       category_name AS category,
       SUM(line_total) AS revenue,
       SUM(quantity)   AS units_sold
FROM staging.flat_sales
WHERE org_id = $1
GROUP BY product_name, category_name
ORDER BY revenue DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "best_customers":
      return {
        text: `SELECT customer_name AS customer,
       customer_email AS email,
       customer_city AS city,
       SUM(line_total) AS total_spent,
       COUNT(DISTINCT order_id) AS orders
FROM staging.flat_sales
WHERE org_id = $1
GROUP BY customer_name, customer_email, customer_city
ORDER BY total_spent DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "revenue_by_category":
      return {
        text: `SELECT category_name AS category,
       SUM(line_total) AS revenue,
       COUNT(DISTINCT order_id) AS order_lines
FROM staging.flat_sales
WHERE org_id = $1
GROUP BY category_name
ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "orders_by_month":
      return {
        text: `SELECT date_trunc('month', order_date)::date AS month,
       COUNT(DISTINCT order_id) AS orders,
       COUNT(DISTINCT customer_email) AS customers_ordering
FROM staging.flat_sales
WHERE org_id = $1
  AND EXTRACT(YEAR FROM order_date) = $2
GROUP BY 1
ORDER BY 1`,
        values: [orgId, y],
      };
    case "average_order_value":
      return {
        text: `WITH per_order AS (
  SELECT order_id,
         date_trunc('month', order_date)::date AS month,
         SUM(line_total) AS order_total
  FROM staging.flat_sales
  WHERE org_id = $1
    AND ($2::integer IS NULL OR EXTRACT(YEAR FROM order_date) = $2)
  GROUP BY order_id, 2
)
SELECT month,
       COUNT(*)         AS orders,
       AVG(order_total) AS average_order_value
FROM per_order
GROUP BY 1
ORDER BY 1`,
        values: [orgId, year ?? null],
      };
    case "top_customers_by_orders":
      return {
        text: `SELECT customer_name AS customer,
       customer_email AS email,
       COUNT(DISTINCT order_id) AS orders,
       SUM(line_total) AS total_spent
FROM staging.flat_sales
WHERE org_id = $1
GROUP BY customer_name, customer_email
ORDER BY orders DESC, total_spent DESC
LIMIT $2`,
        values: [orgId, n],
      };
    case "products_never_ordered":
      // No flat equivalent exists: see the comment above.
      return null;
    case "revenue_by_city":
      return {
        text: `SELECT customer_city AS city,
       SUM(line_total) AS revenue,
       COUNT(DISTINCT order_id) AS orders,
       COUNT(DISTINCT customer_email) AS customers
FROM staging.flat_sales
WHERE org_id = $1
GROUP BY customer_city
ORDER BY revenue DESC`,
        values: [orgId],
      };
    case "monthly_top_product":
      return {
        text: `WITH monthly_product AS (
  SELECT date_trunc('month', order_date)::date AS month,
         product_name AS product,
         SUM(line_total) AS revenue,
         ROW_NUMBER() OVER (
           PARTITION BY date_trunc('month', order_date)
           ORDER BY SUM(line_total) DESC
         ) AS rank_in_month
  FROM staging.flat_sales
  WHERE org_id = $1
    AND EXTRACT(YEAR FROM order_date) = $2
  GROUP BY 1, product_name
)
SELECT month, product, revenue
FROM monthly_product
WHERE rank_in_month = 1
ORDER BY month`,
        values: [orgId, y],
      };
  }
}

// ---- describe_schema ---------------------------------------------------
// Fixed introspection queries, restricted to the public schema (the 3NF
// tables) and staging (the flat table), so the model can explain both
// designs. No parameters, no model SQL.

const SCHEMA_TABLES_SQL = `SELECT table_schema AS schema, table_name AS name
FROM information_schema.tables
WHERE table_schema IN ('public', 'staging')
  AND table_type = 'BASE TABLE'
ORDER BY table_schema, table_name`;

const SCHEMA_COLUMNS_SQL = `SELECT table_schema AS schema, table_name, column_name AS name,
       data_type AS type, is_nullable, column_default AS default_value
FROM information_schema.columns
WHERE table_schema IN ('public', 'staging')
ORDER BY table_schema, table_name, ordinal_position`;

const SCHEMA_PRIMARY_KEYS_SQL = `SELECT tc.table_schema AS schema, tc.table_name, kcu.column_name AS name
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_schema = tc.constraint_schema
 AND kcu.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'PRIMARY KEY'
  AND tc.table_schema IN ('public', 'staging')`;

const SCHEMA_FOREIGN_KEYS_SQL = `SELECT tc.table_schema AS schema, tc.table_name,
       kcu.column_name AS name,
       ccu.table_schema AS ref_schema, ccu.table_name AS ref_table,
       ccu.column_name AS ref_column
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_schema = tc.constraint_schema
 AND kcu.constraint_name = tc.constraint_name
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_schema = tc.constraint_schema
 AND ccu.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'FOREIGN KEY'
  AND tc.table_schema IN ('public', 'staging')`;

export interface SchemaColumn {
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  references: string | null;
}

export interface SchemaTable {
  schema: string;
  name: string;
  columns: SchemaColumn[];
  primaryKey: string[];
  foreignKeys: { column: string; references: string }[];
}

/** Run the four fixed introspection queries and assemble the schema. */
export async function describeSchema(
  env: unknown,
): Promise<SchemaTable[]> {
  const [tables, columns, pks, fks] = await Promise.all([
    queryNeon(env, SCHEMA_TABLES_SQL),
    queryNeon(env, SCHEMA_COLUMNS_SQL),
    queryNeon(env, SCHEMA_PRIMARY_KEYS_SQL),
    queryNeon(env, SCHEMA_FOREIGN_KEYS_SQL),
  ]);
  const pkByTable = new Map<string, string[]>();
  for (const row of pks) {
    const key = `${String(row.schema)}.${String(row.table_name)}`;
    const list = pkByTable.get(key) ?? [];
    list.push(String(row.name));
    pkByTable.set(key, list);
  }
  const fkByTable = new Map<
    string,
    { column: string; references: string }[]
  >();
  const fkColumnRef = new Map<string, string>();
  for (const row of fks) {
    const key = `${String(row.schema)}.${String(row.table_name)}`;
    const ref = `${String(row.ref_schema)}.${String(row.ref_table)}(${String(row.ref_column)})`;
    const list = fkByTable.get(key) ?? [];
    list.push({ column: String(row.name), references: ref });
    fkByTable.set(key, list);
    fkColumnRef.set(`${key}.${String(row.name)}`, ref);
  }
  const out: SchemaTable[] = [];
  for (const t of tables) {
    const schema = String(t.schema);
    const name = String(t.name);
    const key = `${schema}.${name}`;
    const pk = pkByTable.get(key) ?? [];
    const tableColumns: SchemaColumn[] = columns
      .filter(
        (c) =>
          String(c.schema) === schema && String(c.table_name) === name,
      )
      .map((c) => {
        const colName = String(c.name);
        return {
          name: colName,
          type: String(c.type),
          nullable: String(c.is_nullable) === "YES",
          isPrimaryKey: pk.includes(colName),
          isForeignKey: fkColumnRef.has(`${key}.${colName}`),
          references: fkColumnRef.get(`${key}.${colName}`) ?? null,
        };
      });
    out.push({
      schema,
      name,
      columns: tableColumns,
      primaryKey: pk,
      foreignKeys: fkByTable.get(key) ?? [],
    });
  }
  return out;
}

// ---- Step 06: list_orders (cursor pagination) ---------------------------
// Keyset pagination, not OFFSET: the cursor is an opaque base64url
// encoding of the last row's (order_date, order_id) — never a row
// number, never a client-supplied offset (OFFSET skips more work the
// further you page, and shifts when rows are inserted). The pair is
// unique per company because order_id is unique within (org_id,
// order_id) and the ordering is deterministic.

export function encodeOrderCursor(orderDate: string, orderId: string): string {
  return Buffer.from(
    JSON.stringify({ d: orderDate, id: orderId }),
    "utf8",
  ).toString("base64url");
}

export function decodeOrderCursor(cursor: string): {
  orderDate: string;
  orderId: string;
} {
  const invalid = new Error(
    "Invalid page cursor: not a cursor returned by list_orders. " +
      "Drop the cursor and start from the first page.",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
  } catch {
    throw invalid;
  }
  const value = parsed as { d?: unknown; id?: unknown } | null;
  const orderDate = typeof value?.d === "string" ? value.d : "";
  const orderId = typeof value?.id === "string" ? value.id : "";
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(orderDate) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)
  ) {
    throw invalid;
  }
  return { orderDate, orderId };
}

export interface ListOrdersFilters {
  dateFrom?: string;
  dateTo?: string;
  customerId?: string;
  productId?: string;
  status?: "completed" | "cancelled" | "refunded";
  limit?: number;
  cursor?: string;
}

/**
 * The fixed SQL for list_orders. $1 is always the org id from the
 * verified token. The query fetches pageSize + 1 rows so the handler
 * can tell whether another page exists; `pageSize` is the number of
 * rows the handler returns. Each row carries its line count and total
 * (not the individual lines) so the response stays small enough for
 * the model's context.
 */
export function listOrdersQuery(
  orgId: string,
  filters: ListOrdersFilters = {},
): { text: string; values: unknown[]; pageSize: number } {
  const pageSize = Math.min(Math.max(filters.limit ?? 20, 1), 50);
  const values: unknown[] = [orgId];
  const where = ["o.org_id = $1"];
  if (filters.dateFrom) {
    values.push(filters.dateFrom);
    where.push(`o.order_date >= $${values.length}`);
  }
  if (filters.dateTo) {
    values.push(filters.dateTo);
    where.push(`o.order_date <= $${values.length}`);
  }
  if (filters.customerId) {
    values.push(filters.customerId);
    where.push(`o.customer_id = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    where.push(`o.status = $${values.length}`);
  }
  if (filters.productId) {
    values.push(filters.productId);
    where.push(
      `EXISTS (SELECT 1 FROM order_items x ` +
        `WHERE x.org_id = o.org_id AND x.order_id = o.order_id ` +
        `AND x.product_id = $${values.length})`,
    );
  }
  let cursorClause = "";
  if (filters.cursor) {
    const { orderDate, orderId } = decodeOrderCursor(filters.cursor);
    values.push(orderDate, orderId);
    cursorClause =
      ` AND (o.order_date, o.order_id) < ` +
      `($${values.length - 1}, $${values.length})`;
  }
  values.push(pageSize + 1);
  return {
    text:
      `SELECT o.order_id, o.order_date, o.status, o.customer_id, ` +
      `cu.name AS customer_name, ` +
      `COUNT(oi.order_item_id) AS line_count, ` +
      `COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total ` +
      `FROM orders o ` +
      `JOIN customers cu ` +
      `  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id ` +
      `LEFT JOIN order_items oi ` +
      `  ON oi.org_id = o.org_id AND oi.order_id = o.order_id ` +
      `WHERE ${where.join(" AND ")}${cursorClause} ` +
      `GROUP BY o.order_id, o.order_date, o.status, o.customer_id, cu.name ` +
      `ORDER BY o.order_date DESC, o.order_id DESC ` +
      `LIMIT $${values.length}`,
    values,
    pageSize,
  };
}

// ---- Step 06: get_sales_summary -----------------------------------------
// Reuse, don't rewrite: the same fixed SQL behind
// answer_business_question, the same revenue definition
// (SUM(quantity * unit_price) — the price actually charged, never
// products.current_price). month -> monthly_revenue, product ->
// top_products, customer -> best_customers. Totals only, never whole
// tables.
//
// Deviation from the DESIGN.md proposal, recorded: the proposed
// dateFrom/dateTo filters are NOT in the input. The reused step-05
// queries are parameterized by year (monthly) and limit (top-N), and
// bolting a date range onto those fixed strings would mean rewriting
// them instead of reusing them. Date-range summaries are a step-07+
// change if Stockroom asks for them.

export type SalesGroupBy = "month" | "product" | "customer";

export function salesSummaryQuery(
  groupBy: SalesGroupBy,
  orgId: string,
  opts: { year?: number; limit?: number } = {},
): QuestionQuery {
  if (groupBy === "month") {
    return normalizedQuestionQuery("monthly_revenue", orgId, opts.year);
  }
  if (groupBy === "product") {
    return normalizedQuestionQuery(
      "top_products",
      orgId,
      undefined,
      opts.limit,
    );
  }
  return normalizedQuestionQuery(
    "best_customers",
    orgId,
    undefined,
    opts.limit,
  );
}

// ---- Step 06: create_order (one transaction, inside forTenant) ----------
// No company id, no price, no status in the input: the company comes
// from the token, the price is copied from the catalog at write time,
// and the status is 'completed'. The composite FKs can only ever point
// at same-company rows, so a hostile or mistaken id from another
// company fails the FK instead of joining across tenants. All steps
// commit together or roll back together — a half-created order is
// impossible.
//
// The "not found" messages are IDENTICAL whether the row is missing or
// belongs to another company (book lesson 19.10): the error must never
// reveal that the id exists under a different company.
//
// Known limit, recorded not hidden: no idempotency key in this step
// (idempotent imports are step 12's work) — a retried call creates a
// second order.

export const CUSTOMER_NOT_FOUND_MESSAGE =
  "customer not found — check the customer id";
export const PRODUCT_NOT_FOUND_MESSAGE =
  "product not found — check the product id";

export const CREATE_ORDER_CUSTOMER_SQL =
  `SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2`;
export const CREATE_ORDER_PRODUCT_SQL =
  `SELECT current_price FROM products WHERE org_id = $1 AND product_id = $2`;
export const CREATE_ORDER_INSERT_ORDER_SQL =
  `INSERT INTO orders (org_id, customer_id, order_date, status) ` +
  `VALUES ($1, $2, CURRENT_DATE, 'completed') ` +
  `RETURNING order_id, order_date`;
export const CREATE_ORDER_INSERT_ITEM_SQL =
  `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) ` +
  `VALUES ($1, $2, $3, $4, $5)`;

export interface CreateOrderItemInput {
  productId: string;
  quantity: number;
}

export interface CreatedOrder {
  orderId: string;
  orderDate: string;
  status: string;
  customerId: string;
  customerName: string;
  lineCount: number;
  /** Total charged, two decimals — computed from the frozen unit prices. */
  total: string;
}

export async function createOrderTx(
  tx: TenantQuery,
  orgId: string,
  customerId: string,
  items: CreateOrderItemInput[],
): Promise<CreatedOrder> {
  const customers = await tx(CREATE_ORDER_CUSTOMER_SQL, [orgId, customerId]);
  if (customers.length === 0) {
    throw new Error(CUSTOMER_NOT_FOUND_MESSAGE);
  }
  // Read every product's current price FIRST, so a missing product
  // fails before any row is inserted (the transaction would roll back
  // anyway, but failing early keeps the error clean and recoverable).
  const prices: string[] = [];
  for (const item of items) {
    const rows = await tx(CREATE_ORDER_PRODUCT_SQL, [orgId, item.productId]);
    if (rows.length === 0) {
      throw new Error(PRODUCT_NOT_FOUND_MESSAGE);
    }
    prices.push(String(rows[0].current_price));
  }
  const orderRows = await tx(CREATE_ORDER_INSERT_ORDER_SQL, [
    orgId,
    customerId,
  ]);
  const orderId = String(orderRows[0].order_id);
  // order_date arrives JSON-safe as an ISO string; keep the date part.
  const orderDate = String(orderRows[0].order_date).slice(0, 10);
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    // unit_price is frozen at write time: the catalog price is copied
    // into the line and never synced afterwards (the deliberate 3NF
    // break from step 05), so a later price change never rewrites
    // history.
    await tx(CREATE_ORDER_INSERT_ITEM_SQL, [
      orgId,
      orderId,
      items[i].productId,
      items[i].quantity,
      prices[i],
    ]);
    total += items[i].quantity * Number.parseFloat(prices[i]);
  }
  return {
    orderId,
    orderDate,
    status: "completed",
    customerId,
    customerName: String(customers[0].name),
    lineCount: items.length,
    total: total.toFixed(2),
  };
}

// ---- Step 06: the query check (book lesson 19.12, bug 3) ---------------
// The data matrix cannot catch a tool query with no org_id in its
// WHERE clause, because RLS still hides the other company's rows —
// the tool returns the caller's rows and looks correct. This registry
// is the check that does catch it: a test scans every tool query that
// touches a business table and fails when a SELECT has no parameterized
// org_id filter, or an INSERT does not carry org_id as a column.
// describe_schema is deliberately NOT in this list: it reads
// information_schema (the catalog, not business rows) and takes no
// tenant. get_sales_summary reuses the question queries, so it is
// covered by the normalized entries below.

export interface BusinessQueryCheck {
  name: string;
  kind: "select" | "insert";
  text: string;
}

export function listBusinessQueries(orgId: string): BusinessQueryCheck[] {
  const out: BusinessQueryCheck[] = [];
  for (const question of QUESTION_NAMES) {
    out.push({
      name: `normalized:${question}`,
      kind: "select",
      text: normalizedQuestionQuery(question, orgId, 2026, 5).text,
    });
    const flat = flatQuestionQuery(question, orgId, 2026, 5);
    if (flat) {
      out.push({
        name: `flat:${question}`,
        kind: "select",
        text: flat.text,
      });
    }
  }
  out.push({
    name: "list_orders",
    kind: "select",
    text: listOrdersQuery(orgId, {
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31",
      customerId: "00000000-0000-0000-0000-000000000000",
      productId: "00000000-0000-0000-0000-000000000000",
      status: "completed",
      limit: 5,
    }).text,
  });
  out.push({
    name: "create_order:customer_lookup",
    kind: "select",
    text: CREATE_ORDER_CUSTOMER_SQL,
  });
  out.push({
    name: "create_order:product_lookup",
    kind: "select",
    text: CREATE_ORDER_PRODUCT_SQL,
  });
  out.push({
    name: "create_order:insert_order",
    kind: "insert",
    text: CREATE_ORDER_INSERT_ORDER_SQL,
  });
  out.push({
    name: "create_order:insert_order_item",
    kind: "insert",
    text: CREATE_ORDER_INSERT_ITEM_SQL,
  });
  return out;
}
