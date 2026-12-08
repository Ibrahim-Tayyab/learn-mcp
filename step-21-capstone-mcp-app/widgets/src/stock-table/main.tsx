// StockTable widget ← list_products (Step 21, M4).
//
// The stock question IS a table: name, SKU, category, supplier,
// on hand, reorder point, status and stock value, with low and
// out-of-stock rows highlighted. The tool returns supplier IDs only,
// so the widget resolves names with one list_suppliers call (its own
// company, same as the table — a widget never receives another
// company's rows). Read-only: it never writes anything.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Table } from "../library";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
  type WidgetConnection,
} from "../shared/runtime";
import {
  asMoney,
  asNumber,
  type ListProductsResult,
  type ListSuppliersResult,
} from "../shared/types";
import "../shared/styles.css";

function statusLabel(status: string): string {
  if (status === "low") return "Low";
  if (status === "out") return "Out";
  return "OK";
}

function StockTable() {
  const [data, setData] = useState<ListProductsResult | null>(null);
  const [suppliers, setSuppliers] = useState<Record<string, string>>({});
  const [suppliersLoaded, setSuppliersLoaded] = useState(false);
  const [conn, setConn] = useState<WidgetConnection | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("StockTable", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The stock could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as ListProductsResult | null;
        if (!parsed || !Array.isArray(parsed.products)) {
          setError("The stock could not be loaded — the text answer is above.");
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
    })
      .then((c) => {
        if (!cancelled) setConn(c);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "The stock table could not start.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Supplier names come from a second read-only call, in the same
  // company as the table. In ?payload= preview mode there is no host
  // connection, so the column falls back to "—".
  useEffect(() => {
    if (!data || !conn?.app || suppliersLoaded) return;
    let cancelled = false;
    callTool(conn.app, "list_suppliers", {})
      .then((result) => {
        if (cancelled) return;
        const parsed = resultData(result) as ListSuppliersResult | null;
        if (parsed && Array.isArray(parsed.suppliers)) {
          const map: Record<string, string> = {};
          for (const s of parsed.suppliers) map[s.id] = s.name;
          setSuppliers(map);
        }
        setSuppliersLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setSuppliersLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [data, conn, suppliersLoaded]);

  return (
    <div className="widget">
      <h1>Stock</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for the stock…</p>}
      {data && (
        <Table
          columns={[
            { key: "name", label: "Product" },
            { key: "sku", label: "SKU" },
            { key: "category", label: "Category" },
            { key: "supplier", label: "Supplier" },
            { key: "onHand", label: "On hand", numeric: true },
            { key: "reorderPoint", label: "Reorder at", numeric: true },
            { key: "status", label: "Status" },
            { key: "stockValue", label: "Stock value", numeric: true },
          ]}
          rows={data.products.map((p) => ({
            name: p.name,
            sku: p.sku,
            category: p.category ?? "—",
            supplier: p.supplierId ? (suppliers[p.supplierId] ?? "—") : "—",
            onHand: asNumber(p.onHand),
            reorderPoint: asNumber(p.reorderPoint),
            status: statusLabel(p.status),
            stockValue: asNumber(p.stockValue),
            _status: p.status,
          }))}
          format={(key, value) =>
            key === "stockValue" ? asMoney(value) : String(value ?? "")
          }
          rowClassName={(row) =>
            row._status === "out" ? "row-out" : row._status === "low" ? "row-low" : undefined
          }
          emptyText="No products match those filters."
          caption={
            data.summary +
            (data.nextCursor
              ? " More products available — ask in chat to see the next page."
              : "")
          }
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StockTable />);
