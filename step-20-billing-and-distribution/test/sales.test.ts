import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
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
import {
  QUESTION_NAMES,
  currentYear,
  flatQuestionQuery,
  normalizedQuestionQuery,
  questionTakesLimit,
  questionTakesYear,
} from "../src/neon";
import type { QuestionName } from "../src/neon";

// Step 07 tests, part 1: the fixed-SQL contract and the tools' behaviour
// WITHOUT a Neon database. Nothing here pretends to test against a real
// database — the README requires the real-DB tests to run against a test
// database the test run owns (a local Postgres or a Neon branch made for
// the run), not a mock, and no such database exists yet. Those tests are
// written below in the skipped "against a real test database" block; the
// Step 07 builder removes the `.skipIf` once NEON_TEST_URL points at one.
// What runs here: (a) pure checks on the question map — every query is
// fixed SQL scoped to the org from the token, with no model-supplied SQL
// and no org id interpolated into the text; (b) live calls through the
// real worker (real D1, real auth) proving the sales tools fail CLEANLY
// with "Neon is not configured" instead of crashing when Neon is not
// configured, and that bad input is rejected by the Zod schemas before
// any query runs; (c) when NEON_TEST_URL is passed to the test worker,
// the real-database block below runs against the step-20 Neon branch
// (migrations applied, demo data seeded in-test into the signed-up
// user's org) instead of a mock.

const ORG = "org_test_company";

describe("the ten business questions (fixed SQL, no database)", () => {
  it("has exactly ten questions, including the three the README names", () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    expect(QUESTION_NAMES).toContain("monthly_revenue");
    expect(QUESTION_NAMES).toContain("top_products");
    expect(QUESTION_NAMES).toContain("best_customers");
  });

  it("scopes every normalized query to the org from the token ($1)", () => {
    for (const question of QUESTION_NAMES) {
      const q = normalizedQuestionQuery(question, ORG, 2026, 5);
      // $1 is the org, passed as a parameter — never baked into the text.
      expect(q.text).toContain("$1");
      expect(q.text).not.toContain(ORG);
      expect(q.values[0]).toBe(ORG);
      // The org id is the only company value in the query: no second
      // org placeholder and no literal company id anywhere in the SQL.
      expect(q.text).not.toMatch(/org_id\s*=\s*'[^']*'/);
    }
  });

  it("parameterizes year and limit, with sane defaults", () => {
    const monthly = normalizedQuestionQuery("monthly_revenue", ORG);
    expect(monthly.values).toEqual([ORG, currentYear()]);
    const top = normalizedQuestionQuery("top_products", ORG);
    expect(top.values).toEqual([ORG, 10]);
    expect(top.text).toContain("LIMIT $2");
    const top5 = normalizedQuestionQuery("top_products", ORG, undefined, 5);
    expect(top5.values).toEqual([ORG, 5]);
    // average_order_value takes an optional year: null means "all time".
    const aov = normalizedQuestionQuery("average_order_value", ORG);
    expect(aov.values).toEqual([ORG, null]);
  });

  it("knows which questions take a year and which take a limit", () => {
    expect(questionTakesYear("monthly_revenue")).toBe(true);
    expect(questionTakesYear("monthly_top_product")).toBe(true);
    expect(questionTakesYear("top_products")).toBe(false);
    expect(questionTakesLimit("top_products")).toBe(true);
    expect(questionTakesLimit("best_customers")).toBe(true);
    expect(questionTakesLimit("revenue_by_category")).toBe(false);
    expect(questionTakesYear("revenue_by_category")).toBe(false);
  });

  it("answers revenue from the price actually charged, never the catalog price", () => {
    for (const q of ["monthly_revenue", "top_products", "best_customers"] as QuestionName[]) {
      const { text } = normalizedQuestionQuery(q, ORG, 2026, 5);
      expect(text).toContain("quantity * oi.unit_price");
      expect(text).not.toContain("current_price");
    }
  });

  it("has flat-table equivalents for every question except products_never_ordered", () => {
    for (const question of QUESTION_NAMES) {
      const flat = flatQuestionQuery(question, ORG, 2026, 5);
      if (question === "products_never_ordered") {
        // The flat table cannot list a product that was never ordered —
        // a product only exists there if it was ordered. That absence
        // IS the finding compare_designs reports.
        expect(flat).toBeNull();
      } else {
        expect(flat).not.toBeNull();
        expect(flat!.text).toContain("staging.flat_sales");
        expect(flat!.text).toContain("$1");
        expect(flat!.text).not.toContain(ORG);
        expect(flat!.values[0]).toBe(ORG);
      }
    }
  });
});

let discovery: Discovery;
let token: string;
let aliceId: string;

// Real-DB mode is on only when the runner passed NEON_TEST_URL to the
// test worker; otherwise the real-DB block stays skipped, exactly as
// before, and the "fails cleanly" test covers the unconfigured path.
const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

describe("sales tools without Neon (live worker, local D1)", () => {
  it("lists exactly the thirty-one step-20 tools, sixteen of them read-only", async () => {
    discovery = await discover();
    const alice = await signUp("alice-sales@example.com", "Alice Sales");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    const listed = await callMcp("tools/list", {}, 1, token);
    const tools = resultOf(listed).tools as {
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_catalog",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "start_sales_report",
      "submit_draft",
      "subscribe_to_events",
      "unsubscribe_from_events",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    // The KV notes tools are gone in this step.
    expect(names).not.toContain("list_notes");
    expect(names).not.toContain("create_note");
    for (const name of [
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "list_catalog",
      "list_orders",
      "list_company_members",
      "list_my_companies",
      "list_recent_events",
      "search_sales_policy",
      "view_draft",
    ]) {
      expect(
        tools.find((t) => t.name === name)?.annotations?.readOnlyHint,
      ).toBe(true);
    }
    // The fifteen write tools must NOT claim read-only: create_order, the
    // three step-07 company write tools, add_policy_document,
    // update_company_playbook, the three step-11 draft write tools
    // (add_to_draft, clear_draft, submit_draft), bulk_import_orders,
    // the two step-13 report write tools (start_sales_report,
    // approve_report), and the two step-16 event write tools
    // (subscribe_to_events, unsubscribe_from_events).
    for (const name of [
      "add_policy_document",
      "add_to_draft",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "create_order",
      "invite_member",
      "remove_member",
      "start_sales_report",
      "submit_draft",
      "subscribe_to_events",
      "unsubscribe_from_events",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
    ]) {
      expect(
        tools.find((t) => t.name === name)?.annotations?.readOnlyHint,
      ).toBe(false);
    }
    // clear_draft deletes the draft, so it must claim destructive.
    expect(
      tools.find((t) => t.name === "clear_draft")?.annotations
        ?.destructiveHint,
    ).toBe(true);
  });

  it("fails cleanly — not a crash — when Neon is not configured", async () => {
    // Gated on configuration: when the run configures Neon (NEON_URL
    // passed to the test worker), the tools must answer from the
    // database instead, so the not-configured behaviour does not apply
    // — the real-DB block below covers that case. Probe first, then
    // assert only the behaviour that applies to this run.
    const probe = await callTool("describe_schema", {}, 2, token);
    const probeOut = toolResult(probe);
    if (!probeOut.isError) {
      expect(probeOut.structuredContent).toBeDefined();
      return;
    }
    expect(probeOut.content?.[0]?.text).toContain("Neon is not configured");
    for (const [name, args] of [
      ["describe_schema", {}],
      ["answer_business_question", { question: "monthly_revenue", year: 2026 }],
      ["compare_designs", { question: "revenue_by_city" }],
      ["list_orders", {}],
      ["get_sales_summary", { groupBy: "month", year: 2026 }],
      [
        "create_order",
        {
          customerId: "00000000-0000-0000-0000-000000000000",
          items: [
            {
              productId: "00000000-0000-0000-0000-000000000000",
              quantity: 1,
            },
          ],
        },
      ],
    ] as const) {
      const res = await callTool(name, args, 2, token);
      const out = toolResult(res);
      expect(out.isError).toBe(true);
      expect(out.content?.[0]?.text).toContain("Neon is not configured");
      expect(out.content?.[0]?.text).not.toContain("NEON_URL=postgresql");
    }
  });

  it("rejects an unknown question, a bad limit and a bad year before any query runs", async () => {
    const badQuestion = await callTool(
      "answer_business_question",
      { question: "total_profit" },
      3,
      token,
    );
    expect(toolResult(badQuestion).isError).toBe(true);
    const badLimit = await callTool(
      "answer_business_question",
      { question: "top_products", limit: 0 },
      4,
      token,
    );
    expect(toolResult(badLimit).isError).toBe(true);
    const badYear = await callTool(
      "answer_business_question",
      { question: "monthly_revenue", year: 1999 },
      5,
      token,
    );
    expect(toolResult(badYear).isError).toBe(true);
  });

  it("has no prompts in this step (resources are the three widgets)", async () => {
    // Prompts are gone: with nothing registered, the SDK answers
    // -32601 Method not found (verified live in a diagnostic run).
    // Resources DO exist in step 13 — the three ui:// widget
    // resources, fully asserted in test/widgets.test.ts.
    const messages = await callMcp("prompts/list", {}, 6, token);
    const error = messages.find((m) => m.error !== undefined)?.error;
    expect(error).toBeDefined();
    expect(error?.code).toBe(-32601);
  });
});

// ---------------------------------------------------------------------------
// Real-database tests — run when NEON_TEST_URL is passed to the test
// worker (Step 07 builder: the step-20 Neon branch, migrations applied
// with `npm run db:migrate`). The step README requires tests against a
// test database the test run owns, not a mock. Seeding happens in-test
// (beforeAll below): the test D1 is ephemeral and the signed-up test
// user's org id is random per run, so the seed copy cannot be pre-run.
// Expected counts after migrations 000–003:
// flat_sales 28 · unmigrated_rows 1 · customers 5 · categories 3 ·
// products 9 · orders 27 · order_items 27; flat revenue = normalized
// revenue + 2500.00 (the quarantined row ORD-2026-028).
// ---------------------------------------------------------------------------
describe.skipIf(!hasRealDb)(
  "sales tools against a real test database (needs NEON_TEST_URL)",
  () => {
  beforeAll(async () => {
    const testEnv = env as unknown as { NEON_TEST_URL?: string };
    const url = testEnv.NEON_TEST_URL;
    expect(
      url,
      "NEON_TEST_URL must be set for the real-DB tests",
    ).toBeTruthy();
    const aliceOrg = await memberRow(aliceId);
    expect(aliceOrg, "Alice must have a company (org) by now").not.toBeNull();
    const orgId = aliceOrg!.organization_id;
    // Copy the demo company's sales into Alice's org, in-test. Reuses
    // db/seed/copy-demo-to-my-company.sql (its psql variable :'my_org_id'
    // becomes the org id literal, escaped); idempotent via
    // ON CONFLICT DO NOTHING. Run as one simple (unparameterized)
    // query: pg refuses multi-statement SQL in a prepared statement,
    // and this file is five INSERTs.
    const { default: seedSql } = await import(
      "../db/seed/copy-demo-to-my-company.sql?raw"
    );
    const { Client } = await import("pg");
    const client = new Client({ connectionString: url });
    client.on("error", () => {});
    await client.connect();
    try {
      await client.query(
        seedSql.replaceAll(":'my_org_id'", `'${orgId.replaceAll("'", "''")}'`),
      );
      // Test fixture (in-test only, not in the seed file): one product
      // in Alice's org that was never ordered. The demo data orders all
      // 9 of its products, so without this the normalized side of
      // products_never_ordered would be empty and the test could not
      // prove the flat table cannot answer it. It has no order items,
      // so no revenue/count test sees it. Idempotent via ON CONFLICT.
      await client.query(
        `INSERT INTO products (org_id, category_id, name, current_price)
         SELECT $1, category_id, 'Never-Ordered Test Widget', 100.00
         FROM categories WHERE org_id = $1 LIMIT 1
         ON CONFLICT (org_id, name) DO NOTHING`,
        [orgId],
      );
    } finally {
      await client.end().catch(() => {});
    }
  });

  it("describe_schema lists the 3NF tables and the flat table", async () => {
    const res = await callTool("describe_schema", {}, 100, token);
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const tables = (
      out.structuredContent as {
        tables: { schema: string; name: string }[];
      }
    ).tables;
    for (const name of [
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]) {
      expect(tables.map((t) => `${t.schema}.${t.name}`)).toContain(
        `public.${name}`,
      );
    }
    expect(tables.map((t) => `${t.schema}.${t.name}`)).toContain(
      "staging.flat_sales",
    );
  });

  it("monthly_revenue returns 12 months for 2026", async () => {
    const res = await callTool(
      "answer_business_question",
      { question: "monthly_revenue", year: 2026 },
      101,
      token,
    );
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    expect(
      (out.structuredContent as { rowCount: number }).rowCount,
    ).toBe(12);
  });

  it("compare_designs finds the 2500.00 quarantined-row gap on monthly_revenue", async () => {
    const res = await callTool(
      "compare_designs",
      { question: "monthly_revenue", year: 2026 },
      102,
      token,
    );
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const body = out.structuredContent as {
      differences: string[];
      anomalies: string[];
    };
    expect(body.differences.join(" ")).toContain("2500.00");
    expect(body.anomalies.join(" ")).toContain("ORD-2026-028");
  });

  it("compare_designs surfaces the two-cities anomaly on revenue_by_city", async () => {
    const res = await callTool(
      "compare_designs",
      { question: "revenue_by_city" },
      103,
      token,
    );
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const body = out.structuredContent as { anomalies: string[] };
    expect(body.anomalies.join(" ")).toContain("Rawalpindi");
  });

  it("products_never_ordered is unanswerable from the flat table", async () => {
    const res = await callTool(
      "compare_designs",
      { question: "products_never_ordered" },
      104,
      token,
    );
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    const body = out.structuredContent as {
      flat: { answerable: boolean };
      normalized: { rowCount: number };
    };
    expect(body.flat.answerable).toBe(false);
    expect(body.normalized.rowCount).toBeGreaterThan(0);
  });

  it("a second company sees none of the first company's rows", async () => {
    const bob = await signUp("bob-sales@example.com", "Bob Sales");
    const bobToken = await mintToken(discovery, bob.id);
    const res = await callTool(
      "answer_business_question",
      { question: "monthly_revenue", year: 2026 },
      105,
      bobToken,
    );
    const out = toolResult(res);
    expect(out.isError).toBeUndefined();
    expect(
      (out.structuredContent as { rowCount: number }).rowCount,
    ).toBe(0);
  });
});
