// TaskStatus widget ← get_report_status (Step 14).
//
// A report task is a long-running Workflow run (the same run the
// `tasks/get` method reports on). The widget shows the task's status
// and current step, a Refresh button that re-calls get_report_status
// through the host (same tenant-scoped tool, same re-check as a model
// call — the widget passes no org id), and the totals when the report
// is published. A finished task shows its terminal state; a refused or
// cancelled one shows the reason, not a spinner.
//
// The widget never calls tasks/* itself: those are client methods, not
// tools, and the widget only speaks to the server through tool calls.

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
  asNumber,
  type GetReportStatusResult,
} from "../shared/types";
import "../shared/styles.css";

function statusLabel(data: GetReportStatusResult): string {
  if (data.published) return "Published";
  if (data.state === "terminated") return "Cancelled";
  if (data.state === "errored") return "Failed";
  if (data.finished) return "Finished";
  return "Working";
}

function TaskStatus() {
  const [app, setApp] = useState<HostApp | null>(null);
  const [data, setData] = useState<GetReportStatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    connectWidget("TaskStatus", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The report status could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as GetReportStatusResult | null;
        if (!parsed || typeof parsed.runId !== "string") {
          setError(
            "The report status could not be loaded — the text answer is above.",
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
            e instanceof Error ? e.message : "The widget could not connect.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function refresh() {
    if (!app || !data || loading) return;
    setLoading(true);
    try {
      const result = await callTool(app, "get_report_status", {
        runId: data.runId,
      });
      if (result.isError) {
        setError(resultText(result) || "The refresh failed.");
        return;
      }
      const parsed = resultData(result) as GetReportStatusResult | null;
      if (!parsed || typeof parsed.runId !== "string") {
        setError("The refresh returned no report status.");
        return;
      }
      setError(null);
      setData(parsed);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "The refresh failed.");
    } finally {
      setLoading(false);
    }
  }

  if (error !== null && data === null) {
    return (
      <div className="widget">
        <p className="error">{error}</p>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="widget">
        <p>Loading report status…</p>
      </div>
    );
  }

  const totals = data.totals;
  return (
    <div className="widget">
      <header className="widget-header">
        <h2>
          Sales report {data.year ?? ""} {data.name ? `— ${data.name}` : ""}
        </h2>
        <span className="status">{statusLabel(data)}</span>
      </header>
      <p className="summary">{data.summary}</p>
      <p className="step">Current step: {data.currentStep}</p>
      {data.error !== null && data.error !== "" && (
        <p className="error">Error: {data.error}</p>
      )}
      {data.refusedReason !== null && data.refusedReason !== "" && (
        <p className="error">Reason: {data.refusedReason}</p>
      )}
      {totals !== null && (
        <section>
          <p>
            <strong>{asNumber(totals.grand.orders)} orders</strong> · total
            revenue <strong>{asMoney(totals.grand.revenue)}</strong>
          </p>
          {totals.byMonth.length > 0 && (
            <details>
              <summary>By month</summary>
              <ul>
                {totals.byMonth.slice(0, 6).map((row) => (
                  <li key={row.key}>
                    {row.key}: {asNumber(row.orders)} orders,{" "}
                    {asMoney(row.revenue)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {totals.byProduct.length > 0 && (
            <details>
              <summary>By product</summary>
              <ul>
                {totals.byProduct.slice(0, 6).map((row) => (
                  <li key={row.key}>
                    {row.key}: {asNumber(row.orders)} orders,{" "}
                    {asMoney(row.revenue)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {totals.byCustomer.length > 0 && (
            <details>
              <summary>By customer</summary>
              <ul>
                {totals.byCustomer.slice(0, 6).map((row) => (
                  <li key={row.key}>
                    {row.key}: {asNumber(row.orders)} orders,{" "}
                    {asMoney(row.revenue)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {!data.finished && (
        <button onClick={refresh} disabled={loading || app === null}>
          {loading ? "Refreshing…" : "Refresh status"}
        </button>
      )}
      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
