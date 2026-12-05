// KpiCard — one number + label + optional delta (Step 19 library).
//
// Use it when the answer IS a number: a total, a count, a progress
// figure. Do NOT use it for a list (Table), a comparison across
// categories (Chart), or a narrative (Report). The value is rendered
// as plain text — pass a pre-formatted string, never raw HTML.

export type KpiTone = "default" | "ok" | "warn" | "danger";

export interface KpiCardProps {
  /** Short label, e.g. "Rows imported". */
  label: string;
  /** The number to show, already formatted, e.g. "42" or "84%". */
  value: string;
  /** Optional change vs a previous period, e.g. "+12% vs last month". */
  delta?: string;
  /** Optional one-line note under the value. */
  caption?: string;
  tone?: KpiTone;
}

const TONE_CLASS: Record<KpiTone, string> = {
  default: "",
  ok: "kpi-ok",
  warn: "kpi-warn",
  danger: "kpi-danger",
};

export function KpiCard({ label, value, delta, caption, tone = "default" }: KpiCardProps) {
  return (
    <div className={`kpi-card ${TONE_CLASS[tone]}`.trim()}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {delta && <div className="kpi-delta">{delta}</div>}
      {caption && <p className="caption">{caption}</p>}
    </div>
  );
}
