// list_catalog — the widget-only helper tool for Step 11 (src/catalog.ts).
//
// The OrderForm widget needs pick lists (customers + products) to
// let the user choose. The model must never see this tool: it is
// registered with _meta.ui.visibility ["app"], so it shows in
// tools/list only for the app, not for the model. It is read-only
// and tenant-scoped exactly like the other tools — forTenant sets
// the company, RLS enforces it, and the widget passes no org id.
//
// The lists are capped at 100 each (the same shape as the
// list_orders page size); `truncated` tells the widget a list was
// cut, so it can say so instead of silently hiding rows.

import { z } from "zod";
import type { TenantQuery } from "./neon";

export const ListCatalogInput = z.object({});

export const ListCatalogOutput = z.object({
  customers: z.array(
    z.object({
      customer_id: z.string(),
      name: z.string(),
      email: z.string(),
      city: z.string().nullable(),
    }),
  ),
  products: z.array(
    z.object({
      product_id: z.string(),
      name: z.string(),
      current_price: z.string(),
    }),
  ),
  customerCount: z.number(),
  productCount: z.number(),
  truncated: z.boolean(),
  summary: z.string(),
});

const LIST_LIMIT = 100;

const CUSTOMERS_SQL = `SELECT customer_id, name, email, city
FROM customers
WHERE org_id = $1
ORDER BY name
LIMIT $2`;

const PRODUCTS_SQL = `SELECT product_id, name, current_price::text AS current_price
FROM products
WHERE org_id = $1
ORDER BY name
LIMIT $2`;

export async function listCatalog(
  tx: TenantQuery,
  orgId: string,
): Promise<z.infer<typeof ListCatalogOutput>> {
  const [customers, products] = await Promise.all([
    tx(CUSTOMERS_SQL, [orgId, LIST_LIMIT]),
    tx(PRODUCTS_SQL, [orgId, LIST_LIMIT]),
  ]);
  const truncated =
    customers.length === LIST_LIMIT || products.length === LIST_LIMIT;
  const summary =
    customers.length === 0 && products.length === 0
      ? "No customers or products in your company yet."
      : `${customers.length} customer(s), ${products.length} product(s) for your company` +
        (truncated ? " (lists truncated at 100)." : ".");
  return {
    customers: customers.map((r) => ({
      customer_id: String(r.customer_id),
      name: String(r.name),
      email: String(r.email),
      city: r.city === null ? null : String(r.city),
    })),
    products: products.map((r) => ({
      product_id: String(r.product_id),
      name: String(r.name),
      current_price: String(r.current_price),
    })),
    customerCount: customers.length,
    productCount: products.length,
    truncated,
    summary,
  };
}
