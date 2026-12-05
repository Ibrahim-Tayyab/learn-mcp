// Report — a finished (or in-progress) report run (Step 19 library).
//
// Use it when the answer is a report: totals by month / product /
// customer plus the run's status and approval state. The totals are
// shown as short lists (first 6 rows each) so a long report stays
// small; the full numbers live in the tool result the model already
// has. A refused, failed or cancelled run shows the reason, not a
// spinner. Do NOT use it for a live list (Table) or a single figure
// (KpiCard).

import type { ReactNode } from "react";
import { asMoney, asNumber } from "../shared/types";

export interface ReportTotals {
  grand: { orders: number | string; revenue: number | string };
  byMonth: { key: string; orders: number | string; revenue: number | string }[];
  byProduct: { key: string; orders: number | string; revenue: number | string }[];
  byCustomer: { key: string; orders: number | string; revenue: number | string }[];
}

export interface ReportProps {
  /** e.g. "Sales report 2026". */
  title: string;
  /** Human status: Published, Working, Waiting for approval, … */
  statusLabel: string;
  /** The tool's one-line summary. */
  summary: string;
  /** Current Workflow step, when the run is still going. */
  currentStep?: string;
  error?: string | null;
  refusedReason?: string | null;
  totals?: ReportTotals | null;
  /** Optional actions rendered under the report (e.g. a Refresh button). */
  actions?: ReactNode;
}

function TotalsList({
  heading,
  rows,
}: {
  heading: string;
  rows: { key: string; orders: number | string; revenue: number | string }[];
}) {
  if (rows.length === 0) return null;
  return (
    <details>
      <summary>{heading}</summary>
      <ul>
        {rows.slice(0, 6).map((row) => (
          <li key={row.key}>
            {row.key}: {asNumber(row.orders)} orders, {asMoney(row.revenue)}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Report({
  title,
  statusLabel,
  summary,
  currentStep,
  error,
  refusedReason,
  totals,
  actions,
}: ReportProps) {
  return (
    <div className="widget">
      <h1>{title}</h1>
      <p>
        <strong>{statusLabel}</strong>
      </p>
      <p>{summary}</p>
      {currentStep && <p className="caption">Current step: {currentStep}</p>}
      {error !== null && error !== undefined && error !== "" && (
        <p className="error">Error: {error}</p>
      )}
      {refusedReason !== null && refusedReason !== undefined && refusedReason !== "" && (
        <p className="error">Reason: {refusedReason}</p>
      )}
      {totals !== null && totals !== undefined && (
        <section>
          <p>
            <strong>{asNumber(totals.grand.orders)} orders</strong> · total revenue{" "}
            <strong>{asMoney(totals.grand.revenue)}</strong>
          </p>
          <TotalsList heading="By month" rows={totals.byMonth} />
          <TotalsList heading="By product" rows={totals.byProduct} />
          <TotalsList heading="By customer" rows={totals.byCustomer} />
        </section>
      )}
      {actions}
    </div>
  );
}
