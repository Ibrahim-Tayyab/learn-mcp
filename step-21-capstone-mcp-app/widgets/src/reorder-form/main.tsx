// ReorderForm widget ← list_low_stock (Step 21, M4).
//
// "What should I order" is a form, not a table: every low-stock
// product with its suggested quantity (reorder point − on hand +
// buffer, computed by the tool), editable quantities and unit costs,
// grouped by supplier — a purchase order goes to one supplier, so
// the user picks the supplier and orders that supplier's items.
// Submit creates a DRAFT purchase order via create_purchase_order;
// a manager still has to submit and approve it before it can be
// sent. Items with no supplier set cannot go on an order and are
// listed separately, never silently dropped. Quantities and costs
// come from list_products (the low-stock result carries neither a
// supplier nor a unit cost), resolved with two read-only calls in
// the caller's own company.

import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Form } from "../library";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
  type WidgetConnection,
} from "../shared/runtime";
import {
  asNumber,
  type ListLowStockResult,
  type ListProductsResult,
  type ListSuppliersResult,
  type LowStockItem,
} from "../shared/types";
import "../shared/styles.css";

interface Enriched {
  supplierId: string | null;
  unitCost: number | null;
}

function ReorderForm() {
  const [items, setItems] = useState<LowStockItem[] | null>(null);
  const [enriched, setEnriched] = useState<Record<string, Enriched>>({});
  const [enrichedLoaded, setEnrichedLoaded] = useState(false);
  const [supplierNames, setSupplierNames] = useState<Record<string, string>>({});
  const [supplierId, setSupplierId] = useState<string>("");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [cost, setCost] = useState<Record<string, number>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [conn, setConn] = useState<WidgetConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    connectWidget("ReorderForm", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The low-stock list could not be loaded.");
          setItems(null);
          return;
        }
        const parsed = resultData(result) as ListLowStockResult | null;
        if (!parsed || !Array.isArray(parsed.items)) {
          setError("The low-stock list could not be loaded — the text answer is above.");
          setItems(null);
          return;
        }
        setError(null);
        setItems(parsed.items);
        const q: Record<string, number> = {};
        const c: Record<string, boolean> = {};
        for (const item of parsed.items) {
          q[item.productId] = asNumber(item.suggestedQty);
          c[item.productId] = true;
        }
        setQty(q);
        setChecked(c);
      },
    })
      .then((c) => {
        if (!cancelled) setConn(c);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "The reorder form could not start.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Enrichment: supplier + unit cost per product, and supplier
  // names. Two read-only calls, same company. Skipped in ?payload=
  // preview mode (no host connection) — quantities stay editable
  // from the suggested values and the order step explains itself.
  useEffect(() => {
    if (!items || !conn?.app || enrichedLoaded) return;
    let cancelled = false;
    (async () => {
      try {
        const [productsResult, suppliersResult] = await Promise.all([
          callTool(conn.app!, "list_products", { lowStockOnly: true, limit: 100 }),
          callTool(conn.app!, "list_suppliers", {}),
        ]);
        if (cancelled) return;
        const products = resultData(productsResult) as ListProductsResult | null;
        if (products && Array.isArray(products.products)) {
          const map: Record<string, Enriched> = {};
          const costs: Record<string, number> = {};
          for (const p of products.products) {
            map[p.id] = {
              supplierId: p.supplierId,
              unitCost: p.unitCost === null ? null : asNumber(p.unitCost),
            };
            costs[p.id] = p.unitCost === null ? 0 : asNumber(p.unitCost);
          }
          setEnriched(map);
          setCost((prev) => ({ ...costs, ...prev }));
        }
        const suppliers = resultData(suppliersResult) as ListSuppliersResult | null;
        if (suppliers && Array.isArray(suppliers.suppliers)) {
          const names: Record<string, string> = {};
          for (const s of suppliers.suppliers) names[s.id] = s.name;
          setSupplierNames(names);
        }
      } catch {
        // Enrichment is best-effort: without it the items still show
        // with their suggested quantities, and the submit step says
        // which supplier each item needs.
      } finally {
        if (!cancelled) setEnrichedLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [items, conn, enrichedLoaded]);

  // Suppliers that have low-stock items, most items first.
  const supplierGroups = useMemo(() => {
    if (!items) return [];
    const counts = new Map<string, number>();
    for (const item of items) {
      const sid = enriched[item.productId]?.supplierId;
      if (sid) counts.set(sid, (counts.get(sid) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, count]) => ({ id, count }));
  }, [items, enriched]);

  const noSupplierItems = useMemo(
    () =>
      (items ?? []).filter((item) => !enriched[item.productId]?.supplierId),
    [items, enriched],
  );

  // Default to the supplier with the most low-stock items.
  useEffect(() => {
    if (!supplierId && supplierGroups.length > 0) {
      setSupplierId(supplierGroups[0].id);
    }
  }, [supplierGroups, supplierId]);

  const supplierItems = useMemo(
    () =>
      (items ?? []).filter(
        (item) => enriched[item.productId]?.supplierId === supplierId,
      ),
    [items, enriched, supplierId],
  );

  async function handleSubmit() {
    if (!conn?.app) {
      setError("This form cannot submit here — ask in chat to create the purchase order.");
      return;
    }
    const lines = supplierItems
      .filter((item) => checked[item.productId] && (qty[item.productId] ?? 0) >= 1)
      .map((item) => ({
        productId: item.productId,
        quantity: qty[item.productId],
        unitCost: cost[item.productId] ?? 0,
      }));
    if (lines.length === 0) {
      setError("Select at least one item with a quantity of 1 or more.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await callTool(conn.app, "create_purchase_order", {
        supplierId,
        lines,
      });
      if (result.isError) {
        setError(resultText(result) || "The purchase order could not be created.");
        return;
      }
      const parsed = resultData(result) as {
        purchaseOrder?: { poNumber?: string };
      } | null;
      const poNumber = parsed?.purchaseOrder?.poNumber;
      setSuccess(
        poNumber
          ? `Draft ${poNumber} created with ${lines.length} line(s). It is still a draft — ask a manager to submit it for approval.`
          : `Draft purchase order created with ${lines.length} line(s). It is still a draft — ask a manager to submit it for approval.`,
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "The purchase order could not be created.");
    } finally {
      setSubmitting(false);
    }
  }

  const formError = error;
  return (
    <Form
      title="Reorder low stock"
      submitLabel="Create draft purchase order"
      submittingLabel="Creating…"
      submitting={submitting}
      onSubmit={handleSubmit}
      error={formError}
      success={success}
    >
      {!items && !formError && <p className="muted">Waiting for the low-stock list…</p>}
      {items && items.length === 0 && (
        <p className="empty">Nothing is low on stock — every product is above its reorder point.</p>
      )}
      {items && items.length > 0 && (
        <>
          {supplierGroups.length === 0 && (
            <p className="muted">
              The low-stock items have no supplier set yet — set a supplier on each product
              before it can be ordered.
            </p>
          )}
          {supplierGroups.length > 0 && (
            <>
              <label htmlFor="reorder-supplier">Supplier</label>
              <select
                id="reorder-supplier"
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
              >
                {supplierGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {supplierNames[g.id] ?? g.id} ({g.count} item{g.count === 1 ? "" : "s"})
                  </option>
                ))}
              </select>
              {supplierItems.map((item) => (
                <div className="reorder-item" key={item.productId}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked[item.productId] ?? true}
                      onChange={(e) =>
                        setChecked((prev) => ({ ...prev, [item.productId]: e.target.checked }))
                      }
                    />
                    <span className="reorder-name">
                      {item.name} ({item.sku})
                    </span>
                  </label>
                  <p className="muted">
                    On hand {asNumber(item.onHand)} · reorder at{" "}
                    {asNumber(item.reorderPoint)} · suggested{" "}
                    {asNumber(item.suggestedQty)}
                  </p>
                  <div className="reorder-inputs">
                    <div>
                      <label htmlFor={`qty-${item.productId}`}>Quantity</label>
                      <input
                        id={`qty-${item.productId}`}
                        type="number"
                        min={1}
                        step={1}
                        value={qty[item.productId] ?? asNumber(item.suggestedQty)}
                        onChange={(e) =>
                          setQty((prev) => ({
                            ...prev,
                            [item.productId]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                          }))
                        }
                      />
                    </div>
                    <div>
                      <label htmlFor={`cost-${item.productId}`}>Unit cost</label>
                      <input
                        id={`cost-${item.productId}`}
                        type="number"
                        min={0}
                        step="any"
                        value={cost[item.productId] ?? 0}
                        onChange={(e) =>
                          setCost((prev) => ({
                            ...prev,
                            [item.productId]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}
          {noSupplierItems.length > 0 && (
            <p className="muted">
              Not orderable yet (no supplier set):{" "}
              {noSupplierItems.map((i) => `${i.name} (${i.sku})`).join(", ")}.
            </p>
          )}
        </>
      )}
    </Form>
  );
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
