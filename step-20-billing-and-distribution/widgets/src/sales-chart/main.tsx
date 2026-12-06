// SalesChart widget ← get_sales_summary (Step 19: refactored onto
// the Chart library — the widget now only maps the tool result onto
// Chart props and owns the host connection).
//
// Renders the tool's aggregates as bars. The label column and the
// value column come from the grouping: month → the month + revenue;
// product → the product name + revenue; customer → the customer name
// + total spent. Totals are shown as a text caption too, so the answer
// survives even if the chart fails to render — those totals are the
// KPI numbers of the dashboard (total revenue, order count). A bar
// click sends a message for the model to act on — it never calls a
// tool that does not exist.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chart } from "../library";
import {
  connectWidget,
  resultData,
  resultText,
  type HostApp,
  type ToolResultLike,
} from "../shared/runtime";
import { asMoney, asNumber, type SalesSummaryResult } from "../shared/types";
import "../shared/styles.css";

function labelOf(groupBy: string, row: Record<string, unknown>): string {
  if (groupBy === "month") return String(row.month ?? "");
  if (groupBy === "product") return String(row.product ?? "");
  return String(row.customer ?? "");
}

function valueOf(groupBy: string, row: Record<string, unknown>): number {
  if (groupBy === "customer") return asNumber(row.total_spent);
  return asNumber(row.revenue);
}

function SalesChart() {
  const [app, setApp] = useState<HostApp | null>(null);
  const [data, setData] = useState<SalesSummaryResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("SalesChart", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The sales summary could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as SalesSummaryResult | null;
        if (!parsed || !Array.isArray(parsed.rows)) {
          setError(
            "The sales chart could not be loaded — the text answer is above.",
          );
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
    })
      .then((conn) => {
        if (!cancelled) setApp(conn.app);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : "The sales chart could not start.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function drillInto(label: string) {
    if (!app || !data) return;
    void app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `Show me more about ${label} (sales by ${data.groupBy}).`,
        },
      ],
    });
  }

  const caption =
    data && data.rows.length > 0
      ? `${data.totals.revenue !== null ? `Total revenue ${asMoney(data.totals.revenue)}. ` : ""}${
          data.totals.orders !== null ? `${data.totals.orders} order(s) in total. ` : ""
        }${data.summary}`
      : data?.summary;

  return (
    <div className="widget">
      <h1>Sales by {data?.groupBy ?? "…"}</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for the sales summary…</p>}
      {data && (
        <Chart
          rows={data.rows.map((row) => ({
            label: labelOf(data.groupBy, row),
            value: valueOf(data.groupBy, row),
          }))}
          formatValue={(v) => asMoney(v)}
          onBarClick={drillInto}
          emptyText="No sales to summarize yet."
          caption={caption}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
