// Step 05 — Neon Postgres access for the sales tools.
//
// The business database lives in Neon; auth stays in D1 (see src/auth.ts).
// Every query here is FIXED SQL written in this file: the model only ever
// picks a question name (an enum) plus a year and/or a limit. It never
// supplies SQL, a table name or a company id — $1 is always the org id
// taken from the verified token (the caller resolved in D1), and every
// join re-matches org_id, so a row can never join across companies.
//
// No row-level security in this step (that is step 06): isolation is the
// composite (org_id, id) keys plus `WHERE org_id = $1` on every query.
// The pg driver is used directly here, per the step README; step 06
// moves the Worker onto Hyperdrive.
//
// A new pg Client is created per query and closed in a `finally` (the
// Worker is stateless — never keep a client in module state), and every
// Client gets an error listener, so a dropped connection is logged
// instead of crashing the request as an unhandled error.

import { Client } from "pg";

/** Read the Neon connection string out of the Worker's environment. */
export function getNeonUrl(env: unknown): string | undefined {
  const value = (env as { NEON_URL?: unknown } | null | undefined)
    ?.NEON_URL;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isNeonConfigured(env: unknown): boolean {
  return getNeonUrl(env) !== undefined;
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
  const connectionString = getNeonUrl(env);
  if (!connectionString) {
    throw new Error(
      "Neon is not configured for this Worker yet: set NEON_URL as a " +
        "Wrangler secret (and in .dev.vars for local runs) after creating " +
        "the Neon project and the step-05 branch.",
    );
  }
  const client = new Client({ connectionString });
  client.on("error", (error) => {
    // A dropped connection must be logged, not crash the request as an
    // unhandled 'error' event on the client.
    console.error("Neon client error:", error);
  });
  try {
    await client.connect();
    const result = await client.query(text, values);
    return result.rows.map((row) => toJsonValue(row) as Record<string, unknown>);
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
