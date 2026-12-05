import { beforeAll, describe, expect, it } from "vitest";
import { env, introspectWorkflowInstance } from "cloudflare:test";
import {
  callMcp,
  callTool,
  callToolConfirmed,
  discover,
  memberRow,
  mintToken,
  resultOf,
  signUp,
  toolResult,
  type Discovery,
} from "./helpers";
import {
  computeTotals,
  type ReportLine,
} from "../src/reports";
import type { ReportParams } from "../src/reports";

// Step 13 tests: durable sales reports via Cloudflare Workflows.
//
// What runs here: (a) pure checks on computeTotals — the aggregation
// is pure, so a retried step returns the same result; (b) live calls
// through the real worker (real D1, real auth) proving the report
// tools fail CLEANLY with "Neon is not configured" instead of
// crashing when Neon is not configured, and that bad input is
// rejected by the Zod schemas before any Workflow starts; (c) when
// NEON_TEST_URL is passed to the test worker, the real-database block
// below runs against the step-14 Neon branch (migrations applied,
// demo data seeded in-test into the signed-up user's org) — the full
// start → wait → approve → publish run, plus the three refusal paths
// (member cannot approve, starter removed mid-run, approval times
// out). The Workflow binding runs locally in the test worker (the
// vitest plugin runs Workflows, with introspection), so the real-DB
// block exercises the real Workflow class, not a stub.
//
// Design Q1 (does the vitest plugin run Workflows locally?): YES —
// env.REPORT_WORKFLOW is a real binding in the test worker, and
// introspectWorkflowInstance gives waitForStatus / getOutput.
// Design Q2 (does a waitForEvent timeout throw catchably inside
// run()?): the timeout test below proves it — the run ends refused,
// not errored.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

const SEED_YEAR = 2026;

function linesFixture(): ReportLine[] {
  return [
    { orderId: "o1", orderDate: "2026-01-05", customerName: "Acme", productName: "Desk Lamp", quantity: 2, unitPrice: 50, lineTotal: 100 },
    { orderId: "o1", orderDate: "2026-01-05", customerName: "Acme", productName: "Keyboard", quantity: 1, unitPrice: 80, lineTotal: 80 },
    { orderId: "o2", orderDate: "2026-01-20", customerName: "Beta", productName: "Desk Lamp", quantity: 1, unitPrice: 50, lineTotal: 50 },
    { orderId: "o3", orderDate: "2026-03-02", customerName: "Acme", productName: "Monitor", quantity: 1, unitPrice: 300, lineTotal: 300 },
  ];
}

describe("computeTotals (pure)", () => {
  it("totals by month, product and customer, with distinct-order counts", () => {
    const totals = computeTotals(linesFixture());
    // Grand: 3 distinct orders, 100+80+50+300 = 530.
    expect(totals.grand).toEqual({ orders: 3, revenue: 530 });
    // By month: Jan has 2 orders (o1, o2), 230; Mar has 1 order, 300.
    expect(totals.byMonth).toEqual([
      { month: "2026-01", orders: 2, revenue: 230 },
      { month: "2026-03", orders: 1, revenue: 300 },
    ]);
    // By product, revenue descending: Monitor 300, Desk Lamp 150, Keyboard 80.
    expect(totals.byProduct).toEqual([
      { product: "Monitor", orders: 1, revenue: 300 },
      { product: "Desk Lamp", orders: 2, revenue: 150 },
      { product: "Keyboard", orders: 1, revenue: 80 },
    ]);
    // By customer, total spent descending: Acme 480 (o1 180 + o3 300), Beta 50.
    expect(totals.byCustomer).toEqual([
      { customer: "Acme", orders: 2, totalSpent: 480 },
      { customer: "Beta", orders: 1, totalSpent: 50 },
    ]);
  });

  it("is pure: the same lines give the same totals, and empty input totals zero", () => {
    expect(computeTotals(linesFixture())).toEqual(computeTotals(linesFixture()));
    expect(computeTotals([])).toEqual({
      byMonth: [],
      byProduct: [],
      byCustomer: [],
      grand: { orders: 0, revenue: 0 },
    });
  });
});

let discovery: Discovery;
let token: string;
let aliceId: string;

describe("report tools without Neon (live worker, local D1)", () => {
  it("lists start_sales_report, get_report_status and approve_report with the right annotations", async () => {
    discovery = await discover();
    const alice = await signUp("alice-reports@example.com", "Alice Reports");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    const messages = await callMcp("tools/list", {}, 2, token);
    const result = resultOf(messages) as {
      tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[];
    };
    const toolsList = result.tools ?? [];
    expect(toolsList.find((t) => t.name === "start_sales_report")?.annotations?.readOnlyHint).toBe(false);
    expect(toolsList.find((t) => t.name === "approve_report")?.annotations?.readOnlyHint).toBe(false);
    expect(toolsList.find((t) => t.name === "get_report_status")?.annotations?.readOnlyHint).toBe(true);
  });

  it("rejects a year outside 2000-2100 before any Workflow starts", async () => {
    const messages = await callTool("start_sales_report", { year: 1999 }, 3, token);
    const { isError, content } = toolResult(messages);
    expect(isError).toBe(true);
    expect(content?.[0]?.text).toContain("year must be 2000 or later");
  });

  // Premise tests: only hold when Neon is NOT configured — in the full
  // run Neon is configured, so the tools reach the real database
  // instead (step-10/11/12 precedent: skipIf(hasRealDb)). The year
  // test above is not a premise test — Zod rejects the year before
  // any Neon call — so it stays unskipped.
  it.skipIf(hasRealDb)("get_report_status fails cleanly when Neon is not configured", async () => {
    const messages = await callTool(
      "get_report_status",
      { runId: crypto.randomUUID() },
      4,
      token,
    );
    const { isError, content } = toolResult(messages);
    expect(isError).toBe(true);
    expect(content?.[0]?.text).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("approve_report fails cleanly when Neon is not configured (admin caller)", async () => {
    const messages = await callTool(
      "approve_report",
      { runId: crypto.randomUUID() },
      5,
      token,
    );
    const { isError, content } = toolResult(messages);
    expect(isError).toBe(true);
    expect(content?.[0]?.text).toContain("Neon is not configured");
  });
});

describe.skipIf(!hasRealDb)(
  "report tools + Workflow against a real test database (needs NEON_TEST_URL)",
  () => {
    let aliceOrg: string;
    let aliceToken: string;
    let carolToken: string;
    let daveToken: string;

    async function seedOrg(): Promise<void> {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const url = testEnv.NEON_TEST_URL;
      expect(url, "NEON_TEST_URL must be set for the real-DB tests").toBeTruthy();
      const org = await memberRow(aliceId);
      expect(org, "Alice must have a company (org) by now").not.toBeNull();
      aliceOrg = org!.organization_id;
      const { default: seedSql } = await import(
        "../db/seed/copy-demo-to-my-company.sql?raw"
      );
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url });
      client.on("error", () => {});
      await client.connect();
      try {
        await client.query(
          seedSql.replaceAll(":'my_org_id'", `'${aliceOrg.replaceAll("'", "''")}'`),
        );
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function queryNeon<T extends import("pg").QueryResultRow>(sql: string, values: unknown[]): Promise<T[]> {
      const testEnv = env as unknown as { NEON_TEST_URL?: string };
      const { Client } = await import("pg");
      const client = new Client({ connectionString: testEnv.NEON_TEST_URL });
      client.on("error", () => {});
      await client.connect();
      try {
        const res = await client.query<T>(sql, values as never[]);
        return res.rows;
      } finally {
        await client.end().catch(() => {});
      }
    }

    async function expectedTotals(): Promise<{ orders: number; revenue: number }> {
      const rows = await queryNeon<{ orders: string; revenue: string }>(
        `SELECT COUNT(DISTINCT o.order_id) AS orders,
                COALESCE(SUM(oi.line_total), 0)::text AS revenue
           FROM orders o JOIN order_items oi
             ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1 AND o.order_date >= $2 AND o.order_date <= $3`,
        [aliceOrg, `${SEED_YEAR}-01-01`, `${SEED_YEAR}-12-31`],
      );
      return { orders: Number(rows[0].orders), revenue: Number(rows[0].revenue) };
    }

    /** Poll get_report_status until the report row reaches one of the
     * given statuses (or the deadline passes). Polls as `token`
     * (default Alice) — a test that removes Alice must pass a token
     * whose user is still a member (e.g. Dave), or the call resolves
     * no company at all. */
    async function waitForReportStatus(
      runId: string,
      statuses: string[],
      timeoutMs = 60_000,
      token: string = aliceToken,
    ): Promise<Record<string, unknown>> {
      const deadline = Date.now() + timeoutMs;
      let last: Record<string, unknown> = {};
      for (;;) {
        const messages = await callTool(
          "get_report_status",
          { runId },
          100,
          token,
        );
        const { structuredContent, isError, content } = toolResult(messages);
        // A successful tools/call omits isError (MCP default false) —
        // the repo convention is toBeUndefined() on success (see the
        // step-12 import tests), not toBe(false). A "not found" error
        // is tolerated here and treated as "not yet": a run created
        // directly via the Workflow binding has no reports row until
        // its record-run step inserts it, so the first polls can miss.
        // (Runs started through the tool always have their row already.)
        if (isError) {
          last = {
            currentStep: "__not_found__",
            summary: content?.[0]?.text ?? "",
          };
        } else {
          last = structuredContent ?? {};
        }
        if (statuses.includes(String(last.currentStep))) return last;
        if (Date.now() > deadline) {
          throw new Error(
            `report ${runId} never reached ${statuses.join("/")} (last: ${JSON.stringify(last)})`,
          );
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    async function startReport(year = SEED_YEAR): Promise<string> {
      const messages = await callTool(
        "start_sales_report",
        { year, name: "test report" },
        101,
        aliceToken,
      );
      const { structuredContent, isError, content } = toolResult(messages);
      expect(isError, content?.[0]?.text).toBeUndefined();
      const runId = structuredContent?.runId as string;
      expect(runId).toBeTruthy();
      return runId;
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp("alice-reports-db@example.com", "Alice Reports DB");
      aliceId = alice.id;
      aliceToken = await mintToken(discovery, alice.id);
      await seedOrg();
      // Carol: a member of Alice's company (not an admin). Sign-up
      // gives her a personal company where she is admin, so drop that
      // first (the auth/skills tests' pattern): with two memberships
      // the no-session fallback picks her oldest — her personal org —
      // and she would approve as admin of the wrong company.
      const carol = await signUp("carol-reports@example.com", "Carol Reports");
      const carolMembership = await memberRow(carol.id);
      expect(carolMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(carol.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(carolMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), aliceOrg, carol.id, "member", Date.now())
        .run();
      carolToken = await mintToken(discovery, carol.id);
      // Dave: a second admin of Alice's company (approves the
      // removal-mid-run test, where Alice herself is gone). Same
      // treatment: drop his personal company first, so he has exactly
      // one membership.
      const dave = await signUp("dave-reports@example.com", "Dave Reports");
      const daveMembership = await memberRow(dave.id);
      expect(daveMembership).not.toBeNull();
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(dave.id)
        .run();
      await env.DB.prepare("DELETE FROM organization WHERE id = ?")
        .bind(daveMembership!.organization_id)
        .run();
      await env.DB.prepare(
        "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), aliceOrg, dave.id, "admin", Date.now())
        .run();
      daveToken = await mintToken(discovery, dave.id);
    });

    it("runs start -> wait -> approve -> publish end to end, with totals matching Neon", async () => {
      const expected = await expectedTotals();
      expect(expected.orders).toBeGreaterThan(0);
      const runId = await startReport();
      const waiting = await waitForReportStatus(runId, ["waiting_approval"]);
      expect(waiting.state).toBeDefined();
      const approved = await callToolConfirmed(
        "approve_report",
        { runId },
        102,
        aliceToken,
      );
      const approvedResult = toolResult(approved);
      expect(approvedResult.isError, approvedResult.content?.[0]?.text).toBeUndefined();
      expect(approvedResult.structuredContent?.approved).toBe(true);
      const published = await waitForReportStatus(runId, ["published"]);
      expect(published.published).toBe(true);
      expect(published.finished).toBe(true);
      const totals = published.totals as {
        grand: { orders: number; revenue: number };
      };
      expect(totals.grand.orders).toBe(expected.orders);
      expect(totals.grand.revenue).toBeCloseTo(expected.revenue, 2);
      // The Workflow run itself completed with the published output.
      const introspector = await introspectWorkflowInstance(
        (env as unknown as { REPORT_WORKFLOW: never }).REPORT_WORKFLOW,
        runId,
      );
      await introspector.waitForStatus("complete");
      const output = (await introspector.getOutput()) as { published?: boolean };
      expect(output.published).toBe(true);
    }, 120_000);

    it("a member cannot approve a report", async () => {
      const runId = await startReport();
      await waitForReportStatus(runId, ["waiting_approval"]);
      const messages = await callTool("approve_report", { runId }, 103, carolToken);
      const { isError, content } = toolResult(messages);
      expect(isError).toBe(true);
      expect(content?.[0]?.text).toContain("only company admins can approve");
      // The report is still waiting — the member's refusal changed nothing.
      const status = await waitForReportStatus(runId, ["waiting_approval"], 10_000);
      expect(status.currentStep).toBe("waiting_approval");
    }, 120_000);

    it("removing the starter mid-run refuses the report instead of publishing it", async () => {
      const runId = await startReport();
      await waitForReportStatus(runId, ["waiting_approval"]);
      // Alice (the starter) loses her membership; Dave (still an admin)
      // approves. The publish step must re-check the starter and refuse.
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?")
        .bind(aliceId)
        .run();
      try {
        // Step 16: approve_report is gated — confirm through the
        // two-call fallback.
        const approved = await callToolConfirmed(
          "approve_report",
          { runId },
          104,
          daveToken,
        );
        const approvedResult = toolResult(approved);
        expect(approvedResult.isError, approvedResult.content?.[0]?.text).toBeUndefined();
        // Poll as Dave, not Alice: Alice is no longer a member, so her
        // calls resolve no company at all — Dave (same company, still
        // admin) is the one who can watch the row become refused.
        const refused = await waitForReportStatus(runId, ["refused"], 60_000, daveToken);
        expect(refused.refusedReason).toContain("no longer a member");
        expect(refused.published).toBe(false);
      } finally {
        // Restore Alice's membership for the remaining tests, even if
        // an assertion above failed — otherwise every later test in
        // this file calls as a user with no membership.
        await env.DB.prepare(
          "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        )
          .bind(crypto.randomUUID(), aliceOrg, aliceId, "admin", Date.now())
          .run();
      }
    }, 120_000);

    it("an approval that times out refuses the report instead of publishing it", async () => {
      // Create the instance directly with a 2-second approval window
      // (the tool always passes the 24h default).
      const runId = crypto.randomUUID();
      const params: ReportParams = {
        orgId: aliceOrg,
        userId: aliceId,
        requestId: crypto.randomUUID(),
        year: SEED_YEAR,
        name: "timeout test",
        runId,
        approvalTimeoutSeconds: 2,
        // Step 14: the confirmation fields — this run is small, so it
        // needs no confirmation.
        requiresConfirmation: false,
        orderCount: 27,
      };
      const binding = (env as unknown as { REPORT_WORKFLOW: never }).REPORT_WORKFLOW;
      await (binding as unknown as {
        create: (opts: { id: string; params: ReportParams }) => Promise<unknown>;
      }).create({ id: runId, params });
      const refused = await waitForReportStatus(runId, ["refused"], 60_000);
      expect(refused.refusedReason).toContain("timed out");
      expect(refused.published).toBe(false);
      const introspector = await introspectWorkflowInstance(binding, runId);
      await introspector.waitForStatus("complete");
      const output = (await introspector.getOutput()) as { refused?: boolean };
      expect(output.refused).toBe(true);
    }, 120_000);

    it("a second company cannot see or approve the first company's runs", async () => {
      const runId = await startReport();
      await waitForReportStatus(runId, ["waiting_approval"]);
      const bob = await signUp("bob-reports@example.com", "Bob Reports");
      const bobToken = await mintToken(discovery, bob.id);
      const statusMessages = await callTool(
        "get_report_status",
        { runId },
        105,
        bobToken,
      );
      const statusResult = toolResult(statusMessages);
      expect(statusResult.isError).toBe(true);
      expect(statusResult.content?.[0]?.text).toContain("not found");
      const approveMessages = await callTool(
        "approve_report",
        { runId },
        106,
        bobToken,
      );
      const approveResult = toolResult(approveMessages);
      expect(approveResult.isError).toBe(true);
      expect(approveResult.content?.[0]?.text).toContain("not found");
    }, 120_000);
  },
);
