// Vite config for the widgets (Step 21).
//
// Two entry points, one self-contained HTML file each
// (vite-plugin-singlefile inlines JS + CSS; no external asset
// requests — the iframe CSP blocks them). The ext-apps runtime is
// NOT bundled by Vite: it is inlined afterwards by
// scripts/build-widgets.mjs, because the bundle's export shape
// needs the rewrite that exposes globalThis.ExtApps.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  // The widgets live in their own directory; the build root is that
  // directory, so the entry HTMLs and the outDir are relative to it.
  root: "widgets",
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: {
        // Step 21 (M4): KPI card (import status) plus the four
        // inventory widgets — StockTable, ReorderForm,
        // PurchaseOrderCard, KpiDashboard. The sales draft-order
        // widget was removed with the sales tools in M1/M4: it
        // rendered view_draft, which no longer exists.
        "kpi-card": "kpi-card.html",
        "stock-table": "stock-table.html",
        "reorder-form": "reorder-form.html",
        "purchase-order-card": "purchase-order-card.html",
        "kpi-dashboard": "kpi-dashboard.html",
      },
    },
  },
});
