# Step 05 — The ten business questions (draft, not executed)

> **Status: design only.** No Neon account exists yet, so none of this SQL
> has been run. Every query below is written to be fixed SQL behind the
> `answer_business_question` tool — the model passes only the question
> name and the listed parameters; it never writes SQL.
>
> **Naming note (read this first):** the step README does **not** list all
> ten question names. It names two in the tool prompt
> (`monthly_revenue`, `top_products`), mentions "best customers" in the
> "What you will build" section, and otherwise says "ten named questions
> (monthly revenue, top products, best customers and so on)". The ten
> below are therefore a **proposed** set: the two named ones, plus eight
> chosen to cover the step's learning goals (grouping, joins, totals,
> window functions, and one question the flat table cannot answer at
> all). The Step 05 builder should confirm or adjust the list before
> writing the tool — the enum in the tool input schema is the contract,
> and changing a name later breaks saved prompts.
>
> **Conventions for every query:** `$1` is always the `org_id` taken from
> the verified token (never from tool input). Joins between normalized
> tables always match `org_id` as well as the id, so a row can never join
> across companies. Revenue is always `SUM(quantity * unit_price)` from
> `order_items` — the price actually charged — never
> `products.current_price`.

## 1. `monthly_revenue` — revenue by month (named in the README)

Ask: "How much did we sell each month this year?"
Parameters: `year` (integer, e.g. 2026).

```sql
SELECT date_trunc('month', o.order_date)::date AS month,
       SUM(oi.quantity * oi.unit_price)        AS revenue,
       COUNT(DISTINCT o.order_id)              AS orders
FROM orders o
JOIN order_items oi
  ON oi.org_id = o.org_id AND oi.order_id = o.order_id
WHERE o.org_id = $1
  AND EXTRACT(YEAR FROM o.order_date) = $2
GROUP BY 1
ORDER BY 1;
```

## 2. `top_products` — best-selling products by revenue (named in the README)

Ask: "Which products bring in the most money?"
Parameters: `limit` (default 10, max 50).

```sql
SELECT p.name AS product,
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
LIMIT $2;
```

## 3. `best_customers` — customers by total spend (named in the README)

Ask: "Who are our best customers?"
Parameters: `limit` (default 10, max 50).

```sql
SELECT cu.name AS customer,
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
LIMIT $2;
```

## 4. `revenue_by_category` — revenue per product category

Ask: "Which categories earn the most?"
Parameters: none.

```sql
SELECT c.name AS category,
       SUM(oi.quantity * oi.unit_price) AS revenue,
       COUNT(DISTINCT oi.order_id)       AS order_lines
FROM order_items oi
JOIN products p
  ON p.org_id = oi.org_id AND p.product_id = oi.product_id
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
WHERE oi.org_id = $1
GROUP BY c.name
ORDER BY revenue DESC;
```

## 5. `orders_by_month` — order volume by month

Ask: "How many orders did we take each month?"
Parameters: `year` (integer).

```sql
SELECT date_trunc('month', order_date)::date AS month,
       COUNT(*)                              AS orders,
       COUNT(DISTINCT customer_id)           AS customers_ordering
FROM orders
WHERE org_id = $1
  AND EXTRACT(YEAR FROM order_date) = $2
GROUP BY 1
ORDER BY 1;
```

## 6. `average_order_value` — average order value, overall and by month

Ask: "What is a typical order worth?"
Parameters: `year` (integer, optional — omit for all time).

```sql
WITH per_order AS (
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
ORDER BY 1;
```

## 7. `top_customers_by_orders` — most frequent buyers (count, not spend)

Ask: "Who orders most often?" (Different from Q3: a customer with many
small orders ranks here but not there.)
Parameters: `limit` (default 10, max 50).

```sql
SELECT cu.name AS customer,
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
LIMIT $2;
```

## 8. `products_never_ordered` — products with no sales at all

Ask: "Which products have never sold?"
Parameters: none.
Why it matters: the flat table **cannot answer this** — a product only
exists in `flat_sales` if it was ordered. This is the strongest
`compare_designs` demo: the normalized schema knows about products
independently of orders.

```sql
SELECT p.name AS product,
       c.name AS category,
       p.current_price AS current_price
FROM products p
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
LEFT JOIN order_items oi
  ON oi.org_id = p.org_id AND oi.product_id = p.product_id
WHERE p.org_id = $1
  AND oi.order_item_id IS NULL
ORDER BY p.name;
```

## 9. `revenue_by_city` — revenue per customer city

Ask: "Which cities buy the most?"
Parameters: none. This is also the question that exposes the flat
table's two-cities anomaly: in `flat_sales`, Bilal Ahmed's April order
says Rawalpindi while the rest say Islamabad, so the flat answer splits
one customer's revenue across two cities; the normalized answer does not.

```sql
SELECT cu.city AS city,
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
ORDER BY revenue DESC;
```

## 10. `monthly_top_product` — the best-selling product in each month

Ask: "What was the top product each month?"
Parameters: `year` (integer).
Teaches window functions: rank products within each month, keep rank 1.

```sql
WITH monthly_product AS (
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
ORDER BY month;
```

## Flat-table equivalents (for `compare_designs`)

`compare_designs` runs the same question against `staging.flat_sales`
and the normalized tables and reports differences. Flat equivalents
exist for Q1, Q2, Q3, Q4, Q5, Q7 and Q9 — e.g. flat monthly revenue:

```sql
SELECT date_trunc('month', order_date)::date AS month,
       SUM(line_total) AS revenue
FROM staging.flat_sales
WHERE org_id = $1
  AND EXTRACT(YEAR FROM order_date) = $2
GROUP BY 1
ORDER BY 1;
```

Expected differences the tool must surface (all present in the seed):
- **Q1/Q9:** flat revenue is 2500.00 higher — the quarantined
  multi-product row ORD-2026-028 is counted flat, excluded normalized.
- **Q9:** flat splits Bilal Ahmed / Islamabad Traders across Islamabad
  and Rawalpindi; normalized reports one city.
- **Q2:** flat shows Wireless Mouse at two prices (3200 and 2900) as if
  they were different facts; normalized has one `current_price` (3200)
  and keeps 2900 only as the historical `unit_price` on the May line.
- **Q8:** no flat equivalent exists — the flat table cannot list a
  product that was never ordered. The tool reports "not answerable from
  the flat design" rather than inventing a number.
- **Q6/Q10:** flat versions are possible but fragile (same row counted
  twice if an order has two lines — `COUNT(DISTINCT order_id)` is
  required; a naive `COUNT(*)` over flat rows over-counts orders).
