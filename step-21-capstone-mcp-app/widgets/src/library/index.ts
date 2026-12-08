// Composable widget library (Step 19).
//
// Five small components with consistent props and theming, shared by
// every widget in this step. A widget is a thin wrapper: it reads one
// tool result, maps it onto library props, and lets the library render.
// The model chooses between widgets from the tool descriptions and the
// resource descriptions in src/widgets.ts — never from widget code.
//
// Rules for every library component:
//   - Props only, no tool calls, no host access (the wrapper owns the
//     host connection). That keeps each component testable by props
//     alone and reusable across widgets.
//   - React escapes all text by default; never use
//     dangerouslySetInnerHTML — untrusted text (customer names, policy
//     passages, CSV names) is data, never markup (Step 16 rule).
//   - Theming comes from widgets/src/shared/styles.css only (CSS
//     variables, .dark on <html>); no per-component colours.

export { KpiCard } from "./KpiCard";
export type { KpiCardProps, KpiTone } from "./KpiCard";
export { Table } from "./Table";
export type { TableColumn } from "./Table";
export { Chart } from "./Chart";
export type { ChartRow } from "./Chart";
export { Form } from "./Form";
export type { FormProps } from "./Form";
export { Report } from "./Report";
export type { ReportTotals } from "./Report";
