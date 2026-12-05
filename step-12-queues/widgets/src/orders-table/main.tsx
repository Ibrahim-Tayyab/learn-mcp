// OrdersTable widget ← list_orders (Step 12).
//
// Renders the tool's page of orders as a table. Next-page navigation
// calls list_orders again through the host (same tenant-scoped tool,
// same re-check as a model call — the widget passes no org id).
// A row click sends a message naming the selected order; there is no
// get_order tool, so the widget never promises a detail view — the
// model answers from the table it already has.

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
      {data && data.orders.length === 0 && (
        <p className="empty">No orders match these filters.</p>
      )}
      {data && data.orders.length > 0 && (
        <>
          {data.orders.length === 1 ? (
            <div>
              <p>
                <strong>{data.orders[0].customer_name}</strong> —{" "}
                {asMoney(data.orders[0].total)}
              </p>
              <p className="muted">
                {data.orders[0].order_date} · {data.orders[0].status} ·{" "}
                {String(data.orders[0].line_count)} line(s) · Order{" "}
                {data.orders[0].order_id}
              </p>
            </div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Customer</th>
                  <th>Status</th>
                  <th className="num">Lines</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => (
                  <tr
                    key={order.order_id}
                    className="clickable"
                    onClick={() => selectOrder(order.order_id, order.customer_name)}
                  >
                    <td>{order.order_date}</td>
                    <td>{order.customer_name}</td>
                    <td>{order.status}</td>
                    <td className="num">{String(order.line_count)}</td>
                    <td className="num">{asMoney(order.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="caption">{data.summary}</p>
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
