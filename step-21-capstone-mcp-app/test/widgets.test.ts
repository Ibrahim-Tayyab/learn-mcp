import { beforeAll, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import {
  callMcp,
  discover,
  mintToken,
  resultOf,
  signUp,
  type Discovery,
} from "./helpers";
import { WIDGET_HTML, WIDGET_MIME_TYPE } from "../src/widgets";

// Step 21 widget tests: the MCP Apps widgets — registration, the
// ui:// resources they are served from, and the payload budget. The
// registration and resource tests need no Neon database (the HTML is
// static build output). The sales widgets (orders table, sales chart,
// order form, report task status, plan card, draft order) and the
// widget-only list_catalog helper are removed with the sales tools;
// the inventory widgets land in M4.

const WIDGET_TOOLS: Record<string, string> = {
  list_products: "ui://stockroom/stock-table",
  list_low_stock: "ui://stockroom/reorder-form",
  get_purchase_order: "ui://stockroom/purchase-order-card",
  get_inventory_summary: "ui://stockroom/kpi-dashboard",
  get_import_status: "ui://stockroom/kpi-card",
};

const WIDGET_URIS = Object.values(WIDGET_TOOLS);

// Seeded demo-company markers that must never appear in a widget
// bundle: the bundles are static build output and carry no company
// data at all. (Names from db/migrations/001 — the flat seed rows.)
const SEEDED_MARKERS = [
  "org_demo_stockroom",
  "Fatima Noor",
  "Bilal Ahmed",
  "Sara Khan",
  "fatima@lahoremart.pk",
  "Ergonomic Chair",
  "Standing Desk",
  "postgresql://",
  "NEON_URL",
];

let discovery: Discovery;
let aliceToken: string;

describe("widget registration (no Neon needed)", () => {
  beforeAll(async () => {
    discovery = await discover();
    const alice = await signUp("alice-widgets@example.com", "Alice Widgets");
    aliceToken = await mintToken(discovery, alice.id);
  });

  it("the five widget tools point at their ui:// resources", async () => {
    const listed = await callMcp("tools/list", {}, 300, aliceToken);
    const tools = resultOf(listed).tools as {
      name: string;
      _meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
    }[];
    for (const [tool, uri] of Object.entries(WIDGET_TOOLS)) {
      const entry = tools.find((t) => t.name === tool);
      expect(entry, `${tool} must be listed`).toBeDefined();
      expect(entry?._meta?.ui?.resourceUri).toBe(uri);
    }
    // No other tool carries UI metadata.
    for (const tool of tools) {
      if (tool.name in WIDGET_TOOLS) continue;
      expect(tool._meta?.ui).toBeUndefined();
    }
  });

  it("resources/list returns exactly the five widget resources plus the two skill resources", async () => {
    const listed = await callMcp("resources/list", {}, 301, aliceToken);
    const resources = resultOf(listed).resources as {
      uri: string;
      mimeType?: string;
      name?: string;
    }[];
    expect(resources.map((r) => r.uri).sort()).toEqual(
      [
        ...WIDGET_URIS,
        "skill://stockroom/company-playbook/SKILL.md",
        // Step 21 (M5): the shared weekly-reorder-review skill, served
        // to every company alongside the per-company playbook.
        "skill://stockroom/weekly-reorder-review/SKILL.md",
      ].sort(),
    );
    for (const resource of resources) {
      if (resource.uri.startsWith("ui://")) {
        expect(resource.mimeType).toBe(WIDGET_MIME_TYPE);
      } else {
        expect(resource.mimeType).toBe("text/markdown");
      }
    }
  });

  it("resources/read serves each widget as self-contained HTML", async () => {
    for (const uri of WIDGET_URIS) {
      const name = uri.split("/").pop()!;
      const read = await callMcp("resources/read", { uri }, 302, aliceToken);
      const contents = resultOf(read).contents as {
        uri: string;
        mimeType: string;
        text: string;
      }[];
      expect(contents).toHaveLength(1);
      expect(contents[0].uri).toBe(uri);
      expect(contents[0].mimeType).toBe(WIDGET_MIME_TYPE);
      const html = contents[0].text;
      // The exact bytes the build produced — the server serves the
      // generated file, not a stale copy.
      expect(html).toBe(WIDGET_HTML[name]);
      // The ext-apps runtime is inlined (the /*__EXT_APPS_BUNDLE__*/
      // placeholder was replaced), and the widget mounts into #root.
      expect(html).toContain("ExtApps");
      expect(html).toContain('id="root"');
      // No external asset requests: the iframe CSP blocks them, so a
      // widget that fetches a script, stylesheet or font renders blank.
      expect(html).not.toMatch(/src="https?:\/\//);
      expect(html).not.toMatch(/href="https?:\/\//);
      expect(html).not.toMatch(/@import\s+url\(/);
      // Payload budget (same 2 MB as the build script): a widget over
      // budget is a build failure, and this test catches a regression
      // that bypasses the script.
      expect(html.length).toBeLessThan(2_000_000);
      // No company data baked into the bundle.
      for (const marker of SEEDED_MARKERS) {
        expect(html).not.toContain(marker);
      }
    }
  });

  it("resources/read rejects an unknown ui:// URI", async () => {
    const read = await callMcp(
      "resources/read",
      { uri: "ui://stockroom/no-such-widget" },
      303,
      aliceToken,
    );
    const error = read.find((m) => m.error !== undefined)?.error;
    expect(error).toBeDefined();
  });

  it("resources/list rejects unauthenticated access with 401", async () => {
    const response = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Host: "localhost",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 304,
        method: "resources/list",
        params: {},
      }),
    });
    expect(response.status).toBe(401);
  });
});
