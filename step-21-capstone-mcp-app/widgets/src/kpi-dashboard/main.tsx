// KpiDashboard widget ← get_inventory_summary (Step 21, M4).
//
// "How's the stockroom doing" is six numbers plus the list behind
// the worst two: total SKUs, low-stock count, out-of-stock count,
// stock value, open POs and orders pending approval, then the
// low-stock items themselves (a second read-only call to
// list_low_stock, same company). The low-stock list is what the
// manager acts on next — the reorder form is one question away in
// chat ("what should I order?"). Read-only.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { KpiCard, Table } from "../library";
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
  type GetInventorySummaryResult,
  type ListLowStockResult,
} from "../shared/types";
import "../shared/styles.css";

function KpiDashboard() {
  const [summary, setSummary] = useState<GetInventorySummaryResult | null>(null);
  const [lowStock, setLowStock] = useState<ListLowStockResult | null>(null);
  const [lowStockError, setLowStockError] = useState<string | null>(null);
  const [conn, setConn] = useState<WidgetConnection | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("KpiDashboard", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The inventory summary could not be loaded.");
          setSummary(null);
          return;
        }
        const parsed = resultData(result) as GetInventorySummaryResult | null;
        if (!parsed || typeof parsed.totalSkus !== "number") {
          setError("The inventory summary could not be loaded — the text answer is above.");
          setSummary(null);
          return;
        }
        setError(null);
        setSummary(parsed);
      },
    })
      .then((c) => {
        if (!cancelled) setConn(c);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "The dashboard could not start.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The low-stock list behind the two worst KPIs. A second
  // read-only call, same company. Skipped in ?payload= preview mode
  // (no host connection) — the KPI cards still render.
  useEffect(() => {
    if (!summary || !conn?.app || lowStock !== null || lowStockError !== null) return;
    let cancelled = false;
    callTool(conn.app, "list_low_stock", {})
      .then((result) => {
        if (cancelled) return;
        if (result.isError) {
          setLowStockError(resultText(result) || "The low-stock list could not be loaded.");
          return;
        }
        const parsed = resultData(result) as ListLowStockResult | null;
        if (!parsed || !Array.isArray(parsed.items)) {
          setLowStockError("The low-stock list could not be loaded.");
          return;
        }
        setLowStock(parsed);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLowStockError(
            e instanceof Error ? e.message : "The low-stock list could not be loaded.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [summary, conn, lowStock, lowStockError]);

  return (
    <div className="widget">
      <h1>Stockroom overview</h1>
      {error && <p className="error">{error}</p>}
      {!error && !summary && <p className="muted">Waiting for the inventory summary…</p>}
      {summary && (
        <>
          <div className="kpi-row">
            <KpiCard label="Total SKUs" value={String(summary.totalSkus)} tone="default" />
            <KpiCard
              label="Low on stock"
              value={String(summary.lowStockCount)}
              tone={summary.lowStockCount > 0 ? "warn" : "ok"}
            />
            <KpiCard
              label="Out of stock"
              value={String(summary.outOfStockCount)}
              tone={summary.outOfStockCount > 0 ? "danger" : "ok"}
            />
            <KpiCard
              label="Stock value"
              value={asMoney(summary.stockValue)}
              tone="default"
            />
            <KpiCard label="Open POs" value={String(summary.openPoCount)} tone="default" />
            <KpiCard
              label="Pending approval"
              value={String(summary.pendingApprovalCount)}
              tone={summary.pendingApprovalCount > 0 ? "warn" : "ok"}
            />
          </div>
          <p className="caption">{summary.summary}</p>
          <h2>Low on stock</h2>
          {lowStockError && <p className="error">{lowStockError}</p>}
          {!lowStock && !lowStockError && <p className="muted">Loading the low-stock list…</p>}
          {lowStock && (
            <Table
              columns={[
                { key: "name", label: "Product" },
                { key: "sku", label: "SKU" },
                { key: "onHand", label: "On hand", numeric: true },
                { key: "reorderPoint", label: "Reorder at", numeric: true },
                { key: "status", label: "Status" },
                { key: "suggestedQty", label: "Suggest ordering", numeric: true },
              ]}
              rows={lowStock.items.map((item) => ({
                name: item.name,
                sku: item.sku,
                onHand: asNumber(item.onHand),
                reorderPoint: asNumber(item.reorderPoint),
                status: item.status === "low" ? "Low" : item.status === "out" ? "Out" : "OK",
                suggestedQty: asNumber(item.suggestedQty),
                _status: item.status,
              }))}
              rowClassName={(row) =>
                row._status === "out" ? "row-out" : row._status === "low" ? "row-low" : undefined
              }
              emptyText="Nothing is low on stock — every product is above its reorder point."
              caption="Ask in chat what to order, and the reorder form will build the draft purchase order."
            />
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<KpiDashboard />);
