# Step 05 — Relational Databases with Neon: Design

> **Status: preparatory design + Step 05 build in progress (2026-12-03).**
> The folder has been RE-BASED onto the finished step 04 (Better Auth +
> D1, organization plugin — the source of `org_id`): `package.json`,
> `wrangler.jsonc` and `src/` now say `learn-mcp-step-05`, the KV notes
> tools / `note://` resource / `summarize_notes` prompt are removed, the
> D1 database is `learn-mcp-step-05-auth`, and the three read-only tools
> below are wired in `src/index.ts` + `src/neon.ts` with `pg` installed
> and a `db:migrate` runner in `scripts/migrate.mjs`. What is STILL
> design-only: no Neon account exists yet, so no SQL here has been
> executed, no migration has run, and no result has been verified
> against a real database. Files in this folder that are design: the
> 1NF→3NF walkthrough (§2), the ER diagram (§5) and the verification
> counts in `db/migrations/README.md` — all expected, not observed,
> until the migrations run on a real Neon branch.

## 1. The flat table and its anomalies

`staging.flat_sales` (migration 001) is one row per order line: order id
and date, customer name / email / city, product name / category / price,
quantity, line total — every fact repeated on every row. The seed (28
rows, 27 orders, `org_demo_stockroom`, Jan–Dec 2026) carries four
deliberate defects, each demonstrable with a query:

| Anomaly | Concrete example in the seed | Query that shows it |
| --- | --- | --- |
| **Update anomaly** — one fact, two values | Bilal Ahmed / Islamabad Traders: city `Islamabad` on ORD-2026-003/013/018/024, `Rawalpindi` on ORD-2026-009 | `SELECT DISTINCT customer_city FROM staging.flat_sales WHERE customer_email = 'bilal@isbtraders.pk';` → 2 rows |
| **Update anomaly** — one fact, two values | Wireless Mouse: `unit_price` 3200 on most rows, 2900 on ORD-2026-010 | `SELECT DISTINCT unit_price FROM staging.flat_sales WHERE product_name = 'Wireless Mouse';` → 2 rows |
| **Insert anomaly** — cannot record a fact without an unrelated one | There is no way to add a new product (or a new customer) without also inventing an order for it; the table's grain is "order line" | Attempting the insert forces a fake `order_id` / `order_date` — the anomaly is the *absence* of a place to put the fact |
| **Delete anomaly** — deleting one fact deletes another | Multan Distributors (Omar Sheikh) appears on exactly one order, ORD-2026-022; `DELETE FROM staging.flat_sales WHERE order_id = 'ORD-2026-022'` erases the only record that customer exists | `SELECT count(*) … WHERE customer_email = 'omar@multandist.pk';` → 1, then 0 after the delete |
| **1NF violation** (also the reason 003 quarantines a row) | ORD-2026-028 stores `'Desk Lamp; Notebook Set'` in one `product_name` cell, with one price (2500) and one quantity (1) | `SELECT * FROM staging.flat_sales WHERE product_name LIKE '%;%';` → 1 row |

## 2. The walkthrough: 1NF → 2NF → 3NF

The step README asks for the walkthrough to be recorded in `NOTES.md`
with a Mermaid ER diagram; this section is that walkthrough in draft —
the builder copies it into `NOTES.md` once the migrations have actually
run and the counts are verified live.

### 1NF — one value per cell, no repeating groups

- **Rule:** each cell holds one atomic value; no lists, no
  `product1, product2` columns, no multi-product cells.
- **What breaks it:** `product_name = 'Desk Lamp; Notebook Set'` on
  ORD-2026-028. The row is one order line, but it claims to be two
  products; `quantity = 1` and `unit_price = 2500` cannot be attributed
  to either product, and `SUM(line_total)` silently counts the row once
  while the customer actually bought (or did not buy) two things.
- **Fix in 003:** the row is **not** split — splitting would invent
  data. It is quarantined in `staging.unmigrated_rows` with a reason,
  and every later step skips it. The honest 1NF outcome for a messy
  spreadsheet is "one row per order line, one product per row, and the
  rows that cannot be made atomic are set aside visibly", not a silent
  guess. Everything else in `flat_sales` is already one-value-per-cell.
- **Result:** 27 of 28 rows migrate; the 1 excluded row is reported by
  `compare_designs` as a 2500.00 revenue difference between the designs.

### 2NF — every fact depends on the whole key

- **Rule:** in a table with a composite key, every non-key column must
  depend on the *whole* key, not part of it.
- **What breaks it:** take the flat table's natural key
  `(order_id, product_name)` — one row per order line. `customer_name`,
  `customer_email` and `customer_city` depend only on the customer (part
  of neither key column — they do not depend on the order *or* the
  product); `category_name` depends only on `product_name`. That is why
  the same customer and the same category are re-stated on every line,
  and why they can disagree with themselves.
- **Fix in 002/003:** split the table so each fact lives with the key
  it depends on: customer facts → `customers` (key `(org_id,
  customer_id)`); category facts → `categories`; product facts
  (including which category a product is in) → `products`; order facts
  (date, status, which customer) → `orders`; and the line itself —
  which product, how many, at what price — → `order_items`, whose key is
  `(org_id, order_item_id)` and whose non-key columns genuinely depend
  on the line (quantity and price are properties of *that* line).
- **Result:** a customer is stored once. Changing Bilal Ahmed's city
  means updating one row in `customers`, and every past and future order
  agrees.

### 3NF — no fact depends on another non-key column

- **Rule:** no non-key column may depend on another non-key column; each
  fact is stored once, in the table it describes.
- **What breaks it:** in the flat table, `category_name` depends on
  `product_name` (a non-key column): "Wireless Mouse → Office Supplies"
  is a fact about the product, not about the order line. Likewise
  `customer_city` depends on `customer_email`, not on the order.
- **Fix in 002/003:** `category_name` lives only in `categories`;
  `products` points at it with `(org_id, category_id)`. `customer_city`
  lives only in `customers`. After the split, the only columns that
  describe a product sit in `products`, the only columns that describe a
  customer sit in `customers`, and `order_items` carries only line facts
  plus keys.
- **Result:** renaming a category, or moving a product to another
  category, touches one row; no order line can carry a stale copy.

### The copy we keep on purpose

`order_items.unit_price` breaks 3NF deliberately: it duplicates
`products.current_price` at the time of the sale. The README's own
example (ORD-2026-010, Wireless Mouse at 2900 while the catalog later
says 3200) is why: if the price lived only in `products`, changing the
catalog price would rewrite history and every past revenue figure would
change. The rule for a deliberate copy is that it is *frozen at write
time and never updated afterwards* — `unit_price` is set from the flat
row during migration and never synced to `current_price` again.
`line_total` is a `GENERATED ALWAYS` column (`quantity * unit_price`),
so a total can never drift from its parts; it is a derivation, not a
second copy.

## 3. Why composite `(org_id, id)` keys (multi-tenancy)

Stockroom serves many companies (tenants) from shared tables. Every
business row carries `org_id`, and every primary key is
`(org_id, <surrogate UUID>)`:

- **Isolation by construction.** A foreign key such as
  `order_items (org_id, order_id) → orders (org_id, order_id)` can only
  ever point at an order belonging to the *same* company. A bug (or a
  hostile id) that passes another company's `order_id` fails the FK
  instead of silently joining across tenants.
- **No id collisions between tenants.** Surrogate UUIDs are globally
  unique, but the composite key means the design never *relies* on that:
  even the spreadsheet's `source_order_id` (`ORD-2026-001`) can repeat
  across companies — the partial unique index is on
  `(org_id, source_order_id)`, not on the number alone.
- **Tool scoping is mechanical.** Every tool query filters
  `WHERE org_id = $1` with the org taken from the verified token (step
  4's organization plugin), and every join re-matches `org_id`. There is
  no code path where a tool accepts a company id as input (AGENTS.md:
  "No tool, resource or prompt ever takes a company or user ID as input").
- **Honest limit:** this step has **no row-level security**. RLS is
  step 06's work (forced policies, `NOBYPASSRLS` connector role,
  Hyperdrive). Step 05's isolation is the keys plus disciplined
  `WHERE org_id = $1` filtering. The builder must not describe this
  step as production-hardened.

## 4. Tables, constraints, indexes

Full DDL: `db/migrations/002_create_normalized_tables.sql`. Summary:

| Table | Key | Foreign keys (all include `org_id`) | Notable constraints |
| --- | --- | --- | --- |
| `customers` | `(org_id, customer_id)` | — | `email LIKE '%@%.%'`; unique `(org_id, lower(email))` — email is the de-duplication identity in 003 |
| `categories` | `(org_id, category_id)` | — | `UNIQUE (org_id, name)` |
| `products` | `(org_id, product_id)` | `(org_id, category_id)` → categories | `current_price >= 0`; `UNIQUE (org_id, name)` — assumes a product name means one product per company |
| `orders` | `(org_id, order_id)` | `(org_id, customer_id)` → customers | `status IN ('completed','cancelled','refunded')`; partial unique `(org_id, source_order_id)` |
| `order_items` | `(org_id, order_item_id)` | `(org_id, order_id)` → orders; `(org_id, product_id)` → products | `quantity > 0`; `unit_price >= 0`; `UNIQUE (org_id, order_id, product_id)` — one line per product per order; `line_total` generated |

Surrogate UUIDs (`gen_random_uuid()`) were chosen over the spreadsheet's
text ids because emails, product names and order numbers can change or
collide; the spreadsheet order number survives only as
`orders.source_order_id` for traceability.

**Indexes and why** (all composite with `org_id` first, so each index
serves one tenant's queries):

- `orders (org_id, customer_id)` — `best_customers`,
  `top_customers_by_orders` group orders by customer.
- `orders (org_id, order_date)` — every monthly question
  (`monthly_revenue`, `orders_by_month`, `average_order_value`,
  `monthly_top_product`) filters and groups by month.
- `order_items (org_id, order_id)` — the join every revenue question
  uses (order → its lines).
- `order_items (org_id, product_id)` — `top_products`,
  `revenue_by_category`, `products_never_ordered`.
- `products (org_id, category_id)` — `revenue_by_category`.
- `customers (org_id, lower(email))` unique — de-duplication in 003 and
  the seed-copy script.
- `flat_sales (org_id, order_date)`, `(org_id, lower(customer_email))`
  — the `compare_designs` scans of the flat table.

## 5. ER diagram (draft for NOTES.md)

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : contains
    products ||--o{ order_items : sold_as
    orders ||--o{ order_items : has
    customers {
        text org_id PK
        uuid customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        uuid category_id PK
        text name
    }
    products {
        text org_id PK
        uuid product_id PK
        uuid category_id FK
        text name
        numeric current_price
    }
    orders {
        text org_id PK
        uuid order_id PK
        uuid customer_id FK
        date order_date
        text status
        text source_order_id
    }
    order_items {
        text org_id PK
        uuid order_item_id PK
        uuid order_id FK
        uuid product_id FK
        int quantity
        numeric unit_price
        numeric line_total
    }
```

## 6. The read-only tools (signatures for the builder)

All three are read-only (`readOnlyHint: true`), scoped to the signed-in
user's company (org from the verified token, never from input), and run
**fixed SQL only** — the model never supplies SQL. Zod 4 schemas,
`z.object(...)` wrapping, per AGENTS.md. Full question SQL:
`QUESTIONS.md`.

### `describe_schema`

- **Input:** none (`z.object({})`).
- **Output:** `{ tables: [{ name, columns: [{ name, type, nullable, isPrimaryKey, isForeignKey, references }], primaryKey, foreignKeys }] }`
  plus a short text summary.
- **Implementation:** fixed queries against `information_schema.tables`
  / `.columns` / `.key_column_usage` (or `pg_catalog`), restricted to
  the `public` schema and the `staging` schema (flat table included, so
  the model can explain both designs). No parameters, no model SQL.
- **Use when:** the user asks what data exists, what the tables are, or
  how the design works ("explain the schema").

### `answer_business_question`

- **Input:**
  ```ts
  z.object({
    question: z.enum([
      "monthly_revenue", "top_products", "best_customers",
      "revenue_by_category", "orders_by_month", "average_order_value",
      "top_customers_by_orders", "products_never_ordered",
      "revenue_by_city", "monthly_top_product",
    ]),
    year:  z.number().int().min(2000).max(2100).optional(), // Q1, Q5, Q6, Q10
    limit: z.number().int().min(1).max(50).optional(),     // Q2, Q3, Q7; default 10
  })
  ```
- **Output:** `{ question, rows: [...], rowCount, summary }` — a short
  text summary plus structured rows. The SQL text itself is **not**
  returned (the model does not need it, and the tool's contract is the
  answer, not the query).
- **Implementation:** a server-side map from question name to its fixed
  parameterized query (QUESTIONS.md); `$1` is always the org from the
  token. Unknown enum values are rejected by Zod before any query runs.
  `year` defaults to the current year for the monthly questions when
  omitted; `limit` defaults to 10.
- **Use when:** the user asks a business question in words ("who bought
  the most?", "top products last quarter?") — the model picks the enum
  value, never writes SQL.

### `compare_designs`

- **Input:** same as `answer_business_question` (question enum + the
  same optional `year` / `limit`).
- **Output:**
  ```ts
  { question,
    flat:      { rows, rowCount, answerable: boolean },
    normalized:{ rows, rowCount },
    differences: string[],   // e.g. "Flat revenue is 2500.00 higher (quarantined row ORD-2026-028)"
    anomalies:   string[] }  // e.g. "Bilal Ahmed has 2 cities in the flat table"
  ```
- **Implementation:** runs the flat equivalent and the normalized query
  for the same question, then diffs them in code (row counts, totals,
  and the known seed anomalies). For `products_never_ordered` the flat
  side is `answerable: false` with the explanation that a flat table
  cannot list a product that was never ordered — that *is* the finding.
- **Use when:** the user asks why the old spreadsheet was wrong, or why
  normalization matters ("why did the spreadsheet give a customer two
  different cities?").

## 7. Migration plan

`db/migrations/` — `000` (tracking table) → `001` (flat table + seed)
→ `002` (3NF tables) → `003` (data move + quarantine). Runner contract
and verification counts in `db/migrations/README.md`. Down-migrations
live in `db/migrations/down/` and are dev-only, applied by hand in
reverse order (003 → 002 → 001). The demo seed lives in
`org_demo_stockroom`; `db/seed/copy-demo-to-my-company.sql` copies it
into the signed-in user's own company by natural key (email, category
name, product name, `source_order_id`) — it is a one-off helper, not a
migration, and takes the org id as a psql variable, never hard-coded.

## 8. Assumptions the builder must confirm (not facts)

1. **DECIDED 2026-12-03 (Step 05 build): the ten-question enum is the
   prep's proposed set, adopted as-is.** The README specifies TEN
   questions and names only three (`monthly_revenue`, `top_products`,
   `best_customers`); the other seven in `QUESTIONS.md` are adopted
   because they cover the step's learning goals (grouping, joins,
   totals, a window function in `monthly_top_product`, and one question
   the flat table cannot answer at all, `products_never_ordered`).
   The enum lives in `src/neon.ts` (`QUESTION_NAMES`) and is the tool
   contract — changing a name later breaks saved prompts.
2. Seed scope is 28 rows / 27 orders for one demo company — an
   illustrative year, not a production volume. Currency is not modelled.
3. Conflicts in the flat data resolve to the **latest** row (city,
   price): a judgement call, documented in 003, exposed by
   `compare_designs`.
4. Product names are unique per company; a repeated product on one
   order is one line with summed quantity.
5. All migrated orders are `status = 'completed'` — the spreadsheet has
   no status column.
6. No RLS in this step (arrives step 06); isolation is composite keys +
   `WHERE org_id = $1`.
7. ~~The copied base is step 03; the builder must re-base onto step 04
   and rename to step 05 before anything else.~~ DONE 2026-12-03: the
   folder was re-based onto the finished step 04 and renamed to step 05
   (Worker `learn-mcp-step-05`, D1 `learn-mcp-step-05-auth`, KV notes
   binding and tools removed, `BETTER_AUTH_URL` on port 8792).
