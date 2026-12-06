import { beforeAll, describe, expect, it } from "vitest";
import { callMcp, discover, mintToken, resultOf, signUp, type Discovery } from "./helpers";

// Step 19 tests: the intent-driven dashboard — the 10 intents in
// INTENTS.md map to the right tool and widget, and the 20-prompt eval
// set (evals/dashboard-prompts.json) agrees with the live tool
// catalogue (expected tool exists; expected widget matches the tool's
// declared `_meta.ui.resourceUri`, including null where no widget is
// correct). No Neon database is needed: tools/list and
// resources/list are served from the built server, and the prompt
// file is static data.

let discovery: Discovery;
let token: string;

describe("dashboard intent map (no Neon needed)", () => {
  beforeAll(async () => {
    discovery = await discover();
    const alice = await signUp("alice-dashboard@example.com", "Alice Dashboard");
    token = await mintToken(discovery, alice.id);
  });

  it("the ten intents map to their tools and widgets", async () => {
    const listed = await callMcp("tools/list", {}, 400, token);
    const tools = resultOf(listed).tools as {
      name: string;
      _meta?: { ui?: { resourceUri?: string } };
    }[];
    const widgetOf = (name: string) =>
      tools.find((t) => t.name === name)?._meta?.ui?.resourceUri ?? null;
    // INTENTS.md rows 1–10: one tool per intent (row 10 calls the
    // same tool twice; row 9 deliberately has no widget).
    expect(widgetOf("get_sales_summary")).toBe("ui://stockroom/sales-chart");
    expect(widgetOf("list_orders")).toBe("ui://stockroom/orders-table");
    expect(widgetOf("view_draft")).toBe("ui://stockroom/draft-order");
    expect(widgetOf("create_order")).toBe("ui://stockroom/order-form");
    expect(widgetOf("get_report_status")).toBe("ui://stockroom/task-status");
    expect(widgetOf("get_import_status")).toBe("ui://stockroom/kpi-card");
    expect(widgetOf("get_my_plan")).toBe("ui://stockroom/plan-card");
    expect(widgetOf("search_sales_policy")).toBeNull();
  });

  it("the 20 dashboard prompts agree with the tool catalogue", async () => {
    const listed = await callMcp("tools/list", {}, 401, token);
    const tools = resultOf(listed).tools as {
      name: string;
      _meta?: { ui?: { resourceUri?: string } };
    }[];
    const byName = new Map(tools.map((t) => [t.name, t]));
    const { default: raw } = await import(
      "../evals/dashboard-prompts.json?raw"
    );
    const file = JSON.parse(raw) as {
      prompts: {
        id: string;
        prompt: string;
        expectedTool: string;
        arguments: Record<string, unknown>;
        widget: string | null;
        readOnly: boolean;
      }[];
    };
    expect(file.prompts).toHaveLength(20);
    const ids = new Set<string>();
    for (const p of file.prompts) {
      expect(p.id, "prompt id must be unique").not.toBe("");
      expect(ids.has(p.id), `duplicate prompt id ${p.id}`).toBe(false);
      ids.add(p.id);
      const tool = byName.get(p.expectedTool);
      expect(tool, `prompt ${p.id}: unknown tool ${p.expectedTool}`).toBeDefined();
      expect(
        tool?._meta?.ui?.resourceUri ?? null,
        `prompt ${p.id}: widget mismatch`,
      ).toBe(p.widget);
    }
    // Exactly two prompts expect no widget (intent 9, both phrasings).
    const noWidget = file.prompts.filter((p) => p.widget === null);
    expect(noWidget.map((p) => p.id).sort()).toEqual([
      "dash-policy-manager",
      "dash-policy-staff",
    ]);
    // The six widget URIs are all exercised by at least one prompt.
    const used = new Set(
      file.prompts.filter((p) => p.widget !== null).map((p) => p.widget),
    );
    expect([...used].sort()).toEqual([
      "ui://stockroom/draft-order",
      "ui://stockroom/kpi-card",
      "ui://stockroom/order-form",
      "ui://stockroom/orders-table",
      "ui://stockroom/sales-chart",
      "ui://stockroom/task-status",
    ]);
  });
});
