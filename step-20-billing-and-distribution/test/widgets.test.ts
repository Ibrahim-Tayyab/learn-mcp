import { beforeAll, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import {
  callMcp,
  callTool,
  discover,
  memberRow,
  mintToken,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import { WIDGET_HTML, WIDGET_MIME_TYPE } from "../src/widgets";

// Step 09 tests (extended step 20 to seven widgets): the MCP Apps widgets — registration, the ui://
// resources they are served from, the payload budget, and the
// widget-only list_catalog helper's tenancy. The registration and
// resource tests need no Neon database (the HTML is static build
// output); the list_catalog tenancy tests run against the real test
// database like the other real-DB blocks.

const WIDGET_TOOLS: Record<string, string> = {
  list_orders: "ui://stockroom/orders-table",
  get_sales_summary: "ui://stockroom/sales-chart",
  create_order: "ui://stockroom/order-form",
  // Step 14: get_report_status renders the TaskStatus widget.
  get_report_status: "ui://stockroom/task-status",
  // Step 19: get_import_status renders the KPI card widget, and
  // view_draft renders the draft-order table. The four step-09/14
  // URIs above are unchanged.
  get_import_status: "ui://stockroom/kpi-card",
  view_draft: "ui://stockroom/draft-order",
  // Step 20: get_my_plan renders the plan card widget.
  get_my_plan: "ui://stockroom/plan-card",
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

  it("the seven widget tools point at their ui:// resources", async () => {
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
    // list_catalog is widget-only: visible to the app, never to the
    // model — and it has no widget of its own.
    const catalog = tools.find((t) => t.name === "list_catalog");
    expect(catalog, "list_catalog must be listed").toBeDefined();
    expect(catalog?._meta?.ui?.visibility).toEqual(["app"]);
    expect(catalog?._meta?.ui?.resourceUri).toBeUndefined();
    // No other tool carries UI metadata.
    for (const tool of tools) {
      if (tool.name in WIDGET_TOOLS || tool.name === "list_catalog") continue;
      expect(tool._meta?.ui).toBeUndefined();
    }
  });

  it("resources/list returns exactly the seven widget resources plus the two skill resources", async () => {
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
        "skill://stockroom/monthly-sales-review/SKILL.md",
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

// Real-database tests for list_catalog — run when NEON_TEST_URL is
// passed to the test worker. Same seeding as the sales real-DB block:
// the demo company's sales copied into the signed-up user's org, so
// list_catalog must return exactly that company's customers and
// products — and a second company must see none of them.
const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

describe.skipIf(!hasRealDb)(
  "list_catalog tenancy (needs NEON_TEST_URL)",
  () => {
    let token: string;
    let bobToken: string;
    let aliceOrgId: string;

    beforeAll(async () => {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const d = await discover();
      const alice = await signUp("alice-catalog@example.com", "Alice Catalog");
      const bob = await signUp("bob-catalog@example.com", "Bob Catalog");
      token = await mintToken(d, alice.id);
      bobToken = await mintToken(d, bob.id);
      const aliceOrg = await memberRow(alice.id);
      expect(aliceOrg, "Alice must have a company (org) by now").not.toBeNull();
      aliceOrgId = aliceOrg!.organization_id;
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${aliceOrgId.replaceAll("'", "''")}'`),
        );
      } finally {
        await client.end().catch(() => {});
      }
    });

    it("returns the caller's own customers and products, capped at 100", async () => {
      const res = await callTool("list_catalog", {}, 310, token);
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        customers: { name: string; email: string }[];
        products: { name: string; current_price: string }[];
        customerCount: number;
        productCount: number;
        truncated: boolean;
      };
      expect(body.customerCount).toBe(5);
      expect(body.productCount).toBe(9);
      expect(body.truncated).toBe(false);
      expect(body.customers.map((c) => c.name)).toContain("Bilal Ahmed");
      expect(body.products.map((p) => p.name)).toContain("Ergonomic Chair");
    });

    it("a second company sees none of the first company's catalog", async () => {
      const res = await callTool("list_catalog", {}, 311, bobToken);
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        customers: { name: string }[];
        products: { name: string }[];
        customerCount: number;
        productCount: number;
      };
      expect(body.customerCount).toBe(0);
      expect(body.productCount).toBe(0);
      expect(body.customers.map((c) => c.name)).not.toContain("Bilal Ahmed");
      expect(body.products.map((p) => p.name)).not.toContain("Ergonomic Chair");
    });

    it("a member (not admin) can use the catalog for their own company", async () => {
      const d = discovery ?? (await discover());
      const carol = await signUp("carol-catalog@example.com", "Carol Catalog");
      const carolMembership = await memberRow(carol.id);
      expect(carolMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(carol.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(carolMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
      )
        .bind(crypto.randomUUID(), aliceOrgId, carol.id, Date.now())
        .run();
      const carolToken = await mintToken(d, carol.id);
      const res = await callTool("list_catalog", {}, 312, carolToken);
      const out = toolResult(res);
      expect(out.isError).toBeUndefined();
      const body = out.structuredContent as {
        customerCount: number;
        productCount: number;
      };
      expect(body.customerCount).toBe(5);
      expect(body.productCount).toBe(9);
    });
  },
);
