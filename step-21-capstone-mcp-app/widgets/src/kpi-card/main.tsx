// KpiCard widget ← get_import_status (Step 19).
//
// An import's progress IS three numbers — done, failed, percent — so
// it gets KPI cards, not a table or a chart. The widget is read-only:
// it never starts or retries an import (there is no such tool), it
// only shows the queue's counters for the caller's own company.

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { KpiCard } from "../library";
import {
  connectWidget,
  resultData,
  resultText,
  type ToolResultLike,
} from "../shared/runtime";
import type { GetImportStatusResult } from "../shared/types";
import "../shared/styles.css";

function ImportKpis() {
  const [data, setData] = useState<GetImportStatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectWidget("ImportKpis", {
      onResult: (result: ToolResultLike) => {
        if (cancelled) return;
        if (result.isError) {
          setError(resultText(result) || "The import status could not be loaded.");
          setData(null);
          return;
        }
        const parsed = resultData(result) as GetImportStatusResult | null;
        if (!parsed || typeof parsed.importId !== "string") {
          setError("The import status could not be loaded — the text answer is above.");
          setData(null);
          return;
        }
        setError(null);
        setData(parsed);
      },
    }).catch((e: unknown) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : "The import status could not start.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="widget">
      <h1>Import status{data?.name ? ` — ${data.name}` : ""}</h1>
      {error && <p className="error">{error}</p>}
      {!error && !data && <p className="muted">Waiting for the import status…</p>}
      {data && (
        <>
          <div className="kpi-row">
            <KpiCard
              label="Rows done"
              value={String(data.doneRows)}
              caption={`of ${data.totalRows} rows`}
              tone="ok"
            />
            <KpiCard
              label="Rows failed"
              value={String(data.failedRows)}
              caption={
                data.failureCount > 0
                  ? `${data.failureCount} failure(s) listed below`
                  : "No failures"
              }
              tone={data.failedRows > 0 ? "danger" : "default"}
            />
            <KpiCard
              label="Progress"
              value={
                data.totalRows > 0
                  ? `${Math.round(((data.doneRows + data.failedRows) / data.totalRows) * 100)}%`
                  : "—"
              }
              caption={data.finished ? "Finished" : `Status: ${data.status}`}
              tone={data.finished ? "ok" : "warn"}
            />
          </div>
          <p className="caption">{data.summary}</p>
          {data.failures.length > 0 && (
            <>
              <h2>Failures</h2>
              <ul>
                {data.failures.slice(0, 6).map((f) => (
                  <li key={f.rowNumber}>
                    Row {f.rowNumber}: {f.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<ImportKpis />);
