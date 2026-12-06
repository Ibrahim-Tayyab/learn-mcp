// Chart — labelled bars over one series (Step 19 library).
//
// Use it when the user asks to compare values across categories:
// months, products or customers. One bar per row, values as plain
// div bars (no chart library to bundle, so the bundle stays small).
// The totals are also shown as text, so the answer survives even if
// the bars fail to render. Do NOT use it for a single number
// (KpiCard) or a row list (Table).

export interface ChartRow {
  label: string;
  value: number;
}

export interface ChartProps {
  rows: ChartRow[];
  /** How to format a bar value, e.g. money. Defaults to two decimals. */
  formatValue?: (value: number) => string;
  /** Called with the clicked bar's label, if bars are actionable. */
  onBarClick?: (label: string) => void;
  /** Text shown when rows is empty. */
  emptyText?: string;
  /** Caption under the chart (e.g. the tool's totals + summary). */
  caption?: string;
}

export function Chart({ rows, formatValue, onBarClick, emptyText, caption }: ChartProps) {
  if (rows.length === 0) {
    return <p className="empty">{emptyText ?? "No values to chart yet."}</p>;
  }
  const format = formatValue ?? ((v: number) => v.toFixed(2));
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <>
      {rows.map((row, i) => {
        const width = max > 0 ? Math.max(1, Math.round((row.value / max) * 100)) : 0;
        return (
          <div
            key={`${row.label}-${i}`}
            className="bar-row"
            onClick={onBarClick ? () => onBarClick(row.label) : undefined}
            role={onBarClick ? "button" : undefined}
            tabIndex={onBarClick ? 0 : undefined}
            onKeyDown={
              onBarClick
                ? (e) => {
                    if (e.key === "Enter") onBarClick(row.label);
                  }
                : undefined
            }
          >
            <span className="bar-label" title={row.label}>
              {row.label}
            </span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${width}%`, display: "block" }} />
            </span>
            <span className="bar-value">{format(row.value)}</span>
          </div>
        );
      })}
      {caption && <p className="caption">{caption}</p>}
    </>
  );
}
