// OrdersTable widget ← list_orders (Step 19: refactored onto the
// Table library — the widget now only maps the tool result onto
// Table props and owns the host connection + paging).
//
// Renders the tool's page of orders as a table. Next-page navigation
// calls list_orders again through the host (same tenant-scoped tool,
// same re-check as a model call — the widget passes no org id).
// A row click sends a message naming the selected order; there is no
// get_order tool, so the widget never promises a detail view — the
// model answers from the table it already has.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Table } from "../library";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type HostApp,
  type ToolResultLike,
} from "../shared/runtime";
import { asMoney, type ListOrdersResult } from "../shared/types";
import "../shared/styles.css";

function OrdersTable() {
  const [app, setApp] = useState<HostApp | null>(null);
  const [data, setData] = useState<ListOrdersResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<Record<string, unknown>>({});

  useEffect(() => {
    let cancelled = false;
    connectWidget("OrdersTable", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The orders could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as ListOrdersResult | null;
        if (!parsed || !Array.isArray(parsed.orders)) {
          setError(
            "The orders view could not be loaded — the text answer is above.",
          );
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
      onInput: (args) => {
        if (!cancelled) setFilters(args);
      },
    })
      .then((conn) => {
        if (!cancelled) setApp(conn.app);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : "The orders view could not start.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function nextPage() {
    if (!app || !data?.nextCursor || loading) return;
    setLoading(true);
    try {
      const result = await callTool(app, "list_orders", {
        ...filters,
        cursor: data.nextCursor,
      });
      if (result.isError) {
        setError(resultText(result) || "The next page could not be loaded.");
        return;
      }
      const parsed = resultData(result) as ListOrdersResult | null;
      if (parsed && Array.isArray(parsed.orders)) {
        setError(null);
        setData(parsed);
      }
    } finally {
      setLoading(false);
    }
  }

  function selectOrder(orderId: string, customerName: string) {
    if (!app) return;
    void app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `Selected order ${orderId} (${customerName}). What can you tell me about it?`,
        },
      ],
    });
  }

  return (
    <div className="widget">
      <h1>Orders</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for the orders…</p>}
      {data && (
        <>
          <Table
            columns={[
              { key: "order_date", label: "Date" },
              { key: "customer_name", label: "Customer" },
              { key: "status", label: "Status" },
              { key: "line_count", label: "Lines", numeric: true },
              { key: "total", label: "Total", numeric: true },
            ]}
            rows={data.orders.map((o) => ({
              order_date: o.order_date,
              customer_name: o.customer_name,
              status: o.status,
              line_count: o.line_count,
              total: o.total,
              order_id: o.order_id,
            }))}
            format={(key, value) =>
              key === "total" ? asMoney(value) : String(value ?? "")
            }
            onRowClick={(row) =>
              selectOrder(String(row.order_id), String(row.customer_name))
            }
            emptyText="No orders match these filters."
            caption={data.summary}
          />
          {data.nextCursor && (
            <button onClick={() => void nextPage()} disabled={loading}>
              {loading ? "Loading…" : "Next page"}
            </button>
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
