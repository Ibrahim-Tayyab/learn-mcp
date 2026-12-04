// OrderForm widget → create_order (Step 10).
//
// The widget collects customer + items and submits by calling
// create_order through the host — the server runs the exact same
// handler (same Zod validation, same forTenant transaction, same
// catalog price copy). The pick lists come from the widget-only
// helper tool list_catalog (called after mount through the host;
// hidden from the model's tool list, tenant-scoped like any other
// tool). On a validation error the form keeps its state so the user
// can correct it. A retried submit creates a second order — the
// step-06 known limit (no idempotency key until step 12); the widget
// disables double-submit while a call is in flight, but that is UI
// hygiene, not idempotency.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type HostApp,
  type ToolResultLike,
} from "../shared/runtime";
import {
  asMoney,
  type CatalogResult,
  type CreateOrderResult,
} from "../shared/types";
import "../shared/styles.css";

interface ItemDraft {
  productId: string;
  quantity: number;
}

function OrderForm() {
  const [app, setApp] = useState<HostApp | null>(null);
  const [catalog, setCatalog] = useState<CatalogResult | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [items, setItems] = useState<ItemDraft[]>([{ productId: "", quantity: 1 }]);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<CreateOrderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("OrderForm", {
      onResult: () => {
        // create_order's own tool result is not the form's data: the
        // form loads its pick lists itself (list_catalog) and submits
        // through the host. A tool result arriving here is ignored.
      },
    })
      .then(async (conn) => {
        if (cancelled) return;
        setApp(conn.app);
        if (!conn.app) return;
        try {
          const res = await callTool(conn.app, "list_catalog", {});
          if (res.isError) {
            setCatalogError(
              resultText(res) || "The customer and product lists could not be loaded.",
            );
            return;
          }
          const parsed = resultData(res) as CatalogResult | null;
          if (!parsed || !Array.isArray(parsed.customers) || !Array.isArray(parsed.products)) {
            setCatalogError(
              "The customer and product lists could not be loaded.",
            );
            return;
          }
          setCatalog(parsed);
        } catch (e: unknown) {
          setCatalogError(
            e instanceof Error ? e.message : "The lists could not be loaded.",
          );
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setCatalogError(
            e instanceof Error ? e.message : "The order form could not start.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function setItem(index: number, patch: Partial<ItemDraft>) {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  async function submit() {
    if (!app || submitting) return;
    const cleaned = items.filter((i) => i.productId !== "" && i.quantity >= 1);
    if (!customerId || cleaned.length === 0) {
      setError("Pick a customer and at least one product with a quantity.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await callTool(app, "create_order", {
        customerId,
        items: cleaned.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      });
      if (res.isError) {
        setError(resultText(res) || "The order could not be created.");
        return;
      }
      const parsed = resultData(res) as CreateOrderResult | null;
      if (!parsed || !parsed.orderId) {
        setError("The order could not be created — the text answer is above.");
        return;
      }
      setResult(parsed);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="widget">
      <h1>New order</h1>
      {catalogError && <p className="error">{catalogError}</p>}
      {!catalog && !catalogError && (
        <p className="muted">Loading customers and products…</p>
      )}
      {catalog && (
        <>
          <label htmlFor="customer">Customer</label>
          <select
            id="customer"
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">Choose a customer…</option>
            {catalog.customers.map((c) => (
              <option key={c.customer_id} value={c.customer_id}>
                {c.name} ({c.email})
              </option>
            ))}
          </select>
          <h2>Items</h2>
          {items.map((item, i) => (
            <div className="item-row" key={i}>
              <select
                aria-label={`Product ${i + 1}`}
                value={item.productId}
                onChange={(e) => setItem(i, { productId: e.target.value })}
              >
                <option value="">Choose a product…</option>
                {catalog.products.map((p) => (
                  <option key={p.product_id} value={p.product_id}>
                    {p.name} ({asMoney(p.current_price)})
                  </option>
                ))}
              </select>
              <input
                aria-label={`Quantity ${i + 1}`}
                type="number"
                min={1}
                max={1000}
                value={item.quantity}
                onChange={(e) =>
                  setItem(i, { quantity: Math.max(1, Number(e.target.value) || 1) })
                }
              />
              <button
                type="button"
                className="secondary"
                aria-label={`Remove item ${i + 1}`}
                disabled={items.length <= 1}
                onClick={() => setItems((prev) => prev.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary"
            onClick={() =>
              setItems((prev) => [...prev, { productId: "", quantity: 1 }])
            }
          >
            Add item
          </button>
          {catalog.truncated && (
            <p className="caption">
              Showing the first {catalog.customerCount} customer(s) and{" "}
              {catalog.productCount} product(s).
            </p>
          )}
          <button onClick={() => void submit()} disabled={submitting}>
            {submitting ? "Placing order…" : "Place order"}
          </button>
          {error && <p className="error">{error}</p>}
          {result && (
            <p className="success">
              Order {result.orderId} created for {result.customerName} — total{" "}
              {asMoney(result.total)}, status {result.status}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
