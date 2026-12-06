// Vite config for the widgets (Steps 09–20).
//
// Seven entry points, one self-contained HTML file each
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
        "orders-table": "orders-table.html",
        "sales-chart": "sales-chart.html",
        "order-form": "order-form.html",
        "task-status": "task-status.html",
        // Step 19: KPI card (import status) and draft order table.
        "kpi-card": "kpi-card.html",
        "draft-order": "draft-order.html",
        // Step 20: plan card (get_my_plan).
        "plan-card": "plan-card.html",
      },
    },
  },
});
