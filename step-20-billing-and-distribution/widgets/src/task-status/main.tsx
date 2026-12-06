// TaskStatus widget ← get_report_status (Step 19: refactored onto
// the Report library — the widget now only maps the tool result onto
// Report props and owns the host connection + refresh).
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
import { Report } from "../library";
import {
  callTool,
  connectWidget,
  resultData,
  resultText,
  type HostApp,
  type ToolResultLike,
} from "../shared/runtime";
import type { GetReportStatusResult } from "../shared/types";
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

  return (
    <Report
      title={`Sales report ${data.year ?? ""}${data.name ? ` — ${data.name}` : ""}`}
      statusLabel={statusLabel(data)}
      summary={data.summary}
      currentStep={data.finished ? undefined : data.currentStep}
      error={data.error}
      refusedReason={data.refusedReason}
      totals={data.totals}
      actions={
        <>
          {!data.finished && (
            <button onClick={() => void refresh()} disabled={loading || app === null}>
              {loading ? "Refreshing…" : "Refresh status"}
            </button>
          )}
          {error !== null && <p className="error">{error}</p>}
        </>
      }
    />
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
