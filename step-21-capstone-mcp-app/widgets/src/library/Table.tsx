// Table — a generalised data table (Step 19 library).
//
// Columns are props, not hard-coded: the same component renders orders,
// draft lines, or any other row set. Use it when the user asks to see,
// browse or compare rows. Do NOT use it for a single number (KpiCard)
// or a trend (Chart). Rows are plain data; React escapes every cell.

export interface TableColumn {
  /** Key into each row object. */
  key: string;
  /** Header label shown to the user. */
  label: string;
  /** Right-align the column (numbers). */
  numeric?: boolean;
}

export interface TableProps {
  columns: TableColumn[];
  rows: Record<string, unknown>[];
  /** Optional per-column formatting (e.g. money). Defaults to String(). */
  format?: (key: string, value: unknown) => string;
  /** Called with the clicked row, if rows are actionable. */
  onRowClick?: (row: Record<string, unknown>) => void;
  /** Optional per-row class (e.g. highlight low/out-of-stock rows). */
  rowClassName?: (row: Record<string, unknown>, index: number) => string | undefined;
  /** Text shown when rows is empty. */
  emptyText?: string;
  /** Caption under the table (e.g. the tool's summary). */
  caption?: string;
}

function cellText(key: string, value: unknown, format?: TableProps["format"]): string {
  if (format) return format(key, value);
  if (value === null || value === undefined) return "";
  return String(value);
}

export function Table({ columns, rows, format, onRowClick, rowClassName, emptyText, caption }: TableProps) {
  if (rows.length === 0) {
    return <p className="empty">{emptyText ?? "No rows to show."}</p>;
  }
  return (
    <>
      <table>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} className={col.numeric ? "num" : undefined}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={i}
              className={
                [onRowClick ? "clickable" : undefined, rowClassName?.(row, i)]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((col) => (
                <td key={col.key} className={col.numeric ? "num" : undefined}>
                  {cellText(col.key, row[col.key], format)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {caption && <p className="caption">{caption}</p>}
    </>
  );
}
