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

// Step 14 tests: MCP Tasks over the step-13 Workflow reports.
//
// What runs here: (a) no-Neon calls through the real worker proving the
// server advertises the Tasks extension, `start_sales_report` declares
// `execution.taskSupport: "optional"`, `get_report_status` has the
// TaskStatus widget, resources/list has 9 entries (7 widgets + 2
// skills), and the tasks/* methods answer -32602 "Task not found" for
// unknown IDs (and fail cleanly with "Neon is not configured" when the
// database is not configured) instead of crashing; (b) when
// NEON_TEST_URL is passed to the test worker, the real-database block
// below runs against the step-14 Neon branch — the full task lifecycle
// (start → tasks/get working → approve → tasks/get completed with the
// totals), cancel, cross-company invisibility, and the confirmation
// gate (input_required → a different user cannot answer → decline
// refuses → confirm runs to published; removal of the starter
// mid-wait cancels the task). The Workflow binding runs locally in
// the test worker, so the real-DB block exercises the real Workflow
// class, not a stub.
//
// The SDK has no Tasks runtime, so these methods are handled at the
// HTTP layer (src/tasks.ts) — the tests call them as raw JSON-RPC
// over /mcp, exactly as a client would.

const hasRealDb = Boolean(
  (env as unknown as { NEON_TEST_URL?: string }).NEON_TEST_URL,
);

const SEED_YEAR = 2026;
/** Bulk orders seeded for the confirmation tests (27 seeded + 600). */
const BULK_ORDERS = 600;

let discovery: Discovery;
let token: string;
let aliceId: string;

async function callTask(
  method: string,
  params: Record<string, unknown>,
  id: number,
  taskToken: string,
): Promise<import("./helpers").JsonRpcMessage[]> {
  return callMcp(method, params, id, taskToken);
}

function taskError(messages: import("./helpers").JsonRpcMessage[]): {
  code: number;
  message: string;
} | null {
  const message = messages.find((m) => m.error !== undefined);
  return message?.error ?? null;
}

describe("Tasks methods without Neon (live worker, local D1)", () => {
  it("advertises the Tasks extension in initialize", async () => {
    discovery = await discover();
    const alice = await signUp("alice-tasks@example.com", "Alice Tasks");
    aliceId = alice.id;
    token = await mintToken(discovery, alice.id);
    const messages = await callMcp(
      "initialize",
      {
        protocolVersion: "2026-03-05",
        capabilities: {},
        clientInfo: { name: "tasks-test", version: "0.0.1" },
      },
      1,
      token,
    );
    const result = resultOf(messages) as {
      capabilities?: { extensions?: Record<string, unknown> };
    };
    expect(result.capabilities?.extensions?.["io.modelcontextprotocol/tasks"]).toBeDefined();
  });

  it("declares start_sales_report taskSupport optional, and get_report_status has the TaskStatus widget", async () => {
    const messages = await callMcp("tools/list", {}, 2, token);
    const result = resultOf(messages) as {
      tools?: {
        name: string;
        execution?: { taskSupport?: string };
        _meta?: { ui?: { resourceUri?: string } };
      }[];
    };
    const toolsList = result.tools ?? [];
    expect(
      toolsList.find((t) => t.name === "start_sales_report")?.execution
        ?.taskSupport,
    ).toBe("optional");
    expect(
      toolsList.find((t) => t.name === "get_report_status")?._meta?.ui
        ?.resourceUri,
    ).toBe("ui://stockroom/task-status");
  });

  it("lists 9 resources (7 widgets + 2 skills)", async () => {
    const messages = await callMcp("resources/list", {}, 3, token);
    const result = resultOf(messages) as { resources?: { uri: string }[] };
    const uris = (result.resources ?? []).map((r) => r.uri).sort();
    expect(uris).toContain("ui://stockroom/task-status");
    expect(uris).toHaveLength(9);
  });

  // Premise tests: only hold when Neon is NOT configured — in the full
  // run Neon is configured, so the methods reach the real database
  // instead (step-10/11/12 precedent: skipIf(hasRealDb)).
  it.skipIf(hasRealDb)("tasks/get for an unknown task fails cleanly when Neon is not configured", async () => {
    // Without Neon the ownership read cannot run at all — the method
    // fails cleanly with "Neon is not configured" instead of crashing.
    // The -32602 "Task not found" answer for an unknown ID is asserted
    // in the real-DB block below, where the read can run.
    const messages = await callTask(
      "tasks/get",
      { taskId: crypto.randomUUID() },
      4,
      token,
    );
    const error = taskError(messages);
    expect(error?.code).toBe(-32000);
    expect(error?.message).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("tasks/cancel and tasks/update fail cleanly when Neon is not configured", async () => {
    const cancel = await callTask(
      "tasks/cancel",
      { taskId: crypto.randomUUID() },
      5,
      token,
    );
    expect(taskError(cancel)?.code).toBe(-32000);
    expect(taskError(cancel)?.message).toContain("Neon is not configured");
    const update = await callTask(
      "tasks/update",
      {
        taskId: crypto.randomUUID(),
        inputResponses: {
          "confirm-report": { action: "accept", content: { confirm: true } },
        },
      },
      6,
      token,
    );
    expect(taskError(update)?.code).toBe(-32000);
    expect(taskError(update)?.message).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("tasks/list fails cleanly when Neon is not configured", async () => {
    const messages = await callTask("tasks/list", {}, 7, token);
    const error = taskError(messages);
    expect(error?.code).toBe(-32000);
    expect(error?.message).toContain("Neon is not configured");
  });

  it.skipIf(hasRealDb)("start_sales_report fails cleanly when Neon is not configured (the count runs before any Workflow starts)", async () => {
    const messages = await callTool(
      "start_sales_report",
      { year: SEED_YEAR },
      8,
      token,
    );
    const { isError, content } = toolResult(messages);
    expect(isError).toBe(true);
    expect(content?.[0]?.text).toContain("Neon is not configured");
  });

  it("an unknown tasks/* method answers -32601, and non-tasks methods still reach the MCP handler", async () => {
    const messages = await callTask("tasks/bogus", {}, 9, token);
    expect(taskError(messages)?.code).toBe(-32601);
    const listed = await callMcp("tools/list", {}, 10, token);
    const result = resultOf(listed) as { tools?: unknown[] };
    expect((result.tools ?? []).length).toBeGreaterThan(0);
  });
});

describe.skipIf(!hasRealDb)(
  "Tasks against a real test database (needs NEON_TEST_URL)",
  () => {
    let aliceOrg: string;
    let aliceToken: string;
    let carolToken: string;
    let daveToken: string;
    /** The input_required run created by the threshold test, answered
     * by the two tests that follow it (vitest runs `it` blocks in
     * order within a file). */
    let confirmRunId: string | undefined;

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

    async function queryNeon<T extends import("pg").QueryResultRow>(
      sql: string,
      values: unknown[],
    ): Promise<T[]> {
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

    async function startReport(year = SEED_YEAR): Promise<string> {
      const messages = await callTool(
        "start_sales_report",
        { year, name: "tasks test report" },
        101,
        aliceToken,
      );
      const { structuredContent, isError, content } = toolResult(messages);
      expect(isError, content?.[0]?.text).toBeUndefined();
      const runId = structuredContent?.runId as string;
      expect(runId).toBeTruthy();
      return runId;
    }

    /** Poll tasks/get until the task reaches one of the given statuses. */
    async function waitForTaskStatus(
      runId: string,
      statuses: string[],
      taskToken: string,
      timeoutMs = 60_000,
    ): Promise<Record<string, unknown>> {
      const deadline = Date.now() + timeoutMs;
      let last: Record<string, unknown> = {};
      for (;;) {
        const messages = await callTask(
          "tasks/get",
          { taskId: runId },
          102,
          taskToken,
        );
        const error = taskError(messages);
        expect(error, JSON.stringify(messages)).toBeNull();
        last = resultOf(messages);
        if (statuses.includes(String(last.status))) return last;
        if (Date.now() > deadline) {
          throw new Error(
            `task ${runId} never reached ${statuses.join("/")} (last: ${JSON.stringify(last)})`,
          );
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    /** Poll get_report_status until the report row reaches a step. */
    async function waitForReportStep(
      runId: string,
      steps: string[],
      timeoutMs = 60_000,
    ): Promise<Record<string, unknown>> {
      const deadline = Date.now() + timeoutMs;
      let last: Record<string, unknown> = {};
      for (;;) {
        const messages = await callTool(
          "get_report_status",
          { runId },
          103,
          aliceToken,
        );
        const { structuredContent, isError, content } = toolResult(messages);
        expect(isError, content?.[0]?.text).toBeUndefined();
        last = structuredContent ?? {};
        if (steps.includes(String(last.currentStep))) return last;
        if (Date.now() > deadline) {
          throw new Error(
            `report ${runId} never reached ${steps.join("/")} (last: ${JSON.stringify(last)})`,
          );
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    beforeAll(async () => {
      discovery = await discover();
      const alice = await signUp("alice-tasks-db@example.com", "Alice Tasks DB");
      aliceId = alice.id;
      aliceToken = await mintToken(discovery, alice.id);
      await seedOrg();
      // Carol: a member of Alice's company (not an admin). Sign-up
      // gives her a personal company where she is admin, so drop that
      // first (the auth/skills tests' pattern): with two memberships
      // the no-session fallback picks her oldest — her personal org —
      // and her calls would resolve to the wrong company.
      const carol = await signUp("carol-tasks@example.com", "Carol Tasks");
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
      // Dave: a second admin of Alice's company (answers the
      // removal-mid-wait test, where Alice herself is gone). Same
      // treatment: drop his personal company first, so he has exactly
      // one membership.
      const dave = await signUp("dave-tasks@example.com", "Dave Tasks");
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

    it("an unknown taskId answers -32602 Task not found on every method", async () => {
      const unknown = crypto.randomUUID();
      const get = await callTask("tasks/get", { taskId: unknown }, 115, aliceToken);
      expect(taskError(get)?.code).toBe(-32602);
      expect(taskError(get)?.message).toContain("Task not found");
      const cancel = await callTask(
        "tasks/cancel",
        { taskId: unknown },
        116,
        aliceToken,
      );
      expect(taskError(cancel)?.code).toBe(-32602);
      const update = await callTask(
        "tasks/update",
        {
          taskId: unknown,
          inputResponses: {
            "confirm-report": { action: "accept", content: { confirm: true } },
          },
        },
        117,
        aliceToken,
      );
      expect(taskError(update)?.code).toBe(-32602);
      expect(taskError(update)?.message).toContain("Task not found");
    }, 120_000);

    it("runs start -> tasks/get working -> approve -> tasks/get completed, with the totals", async () => {
      const expected = await expectedTotals();
      expect(expected.orders).toBeGreaterThan(0);
      const runId = await startReport();
      // The run ID is the task handle: tasks/get answers for it.
      const working = await waitForTaskStatus(runId, ["working"], aliceToken);
      expect(working.taskId).toBe(runId);
      expect(working.ttlMs).toBe(3 * 24 * 60 * 60 * 1000);
      await waitForReportStep(runId, ["waiting_approval"]);
      // Step 16: approve_report is gated — confirm through the two-call
      // fallback.
      const approved = await callToolConfirmed(
        "approve_report",
        { runId },
        104,
        aliceToken,
      );
      const approvedResult = toolResult(approved);
      expect(approvedResult.isError, approvedResult.content?.[0]?.text).toBeUndefined();
      const completed = await waitForTaskStatus(runId, ["completed"], aliceToken);
      const result = completed.result as {
        structuredContent?: {
          totals?: { grand?: { orders: number; revenue: number } };
        };
      };
      expect(result.structuredContent?.totals?.grand?.orders).toBe(
        expected.orders,
      );
      expect(result.structuredContent?.totals?.grand?.revenue).toBeCloseTo(
        expected.revenue,
        2,
      );
      const introspector = await introspectWorkflowInstance(
        (env as unknown as { REPORT_WORKFLOW: never }).REPORT_WORKFLOW,
        runId,
      );
      await introspector.waitForStatus("complete");
      const output = (await introspector.getOutput()) as { published?: boolean };
      expect(output.published).toBe(true);
    }, 120_000);

    it("tasks/cancel cancels the run, and tasks/get then reports cancelled", async () => {
      const runId = await startReport();
      await waitForTaskStatus(runId, ["working"], aliceToken);
      const cancelled = await callTask(
        "tasks/cancel",
        { taskId: runId },
        105,
        aliceToken,
      );
      expect(taskError(cancelled)).toBeNull();
      expect(
        (resultOf(cancelled) as { resultType?: string }).resultType,
      ).toBe("complete");
      const state = await waitForTaskStatus(runId, ["cancelled"], aliceToken);
      expect(state.statusMessage).toContain("Cancelled by the user");
      // The fallback tool agrees: the report row is cancelled too.
      const status = await waitForReportStep(runId, ["cancelled"]);
      expect(status.currentStep).toBe("cancelled");
    }, 120_000);

    it("a second company cannot see, list or cancel the first company's tasks", async () => {
      const runId = await startReport();
      await waitForTaskStatus(runId, ["working"], aliceToken);
      const bob = await signUp("bob-tasks@example.com", "Bob Tasks");
      const bobToken = await mintToken(discovery, bob.id);
      const get = await callTask("tasks/get", { taskId: runId }, 106, bobToken);
      expect(taskError(get)?.code).toBe(-32602);
      expect(taskError(get)?.message).toContain("Task not found");
      const cancel = await callTask(
        "tasks/cancel",
        { taskId: runId },
        107,
        bobToken,
      );
      expect(taskError(cancel)?.code).toBe(-32602);
      const listed = await callTask("tasks/list", {}, 108, bobToken);
      expect(taskError(listed)).toBeNull();
      const tasks = (resultOf(listed) as { tasks?: { taskId: string }[] }).tasks ?? [];
      expect(tasks.map((t) => t.taskId)).not.toContain(runId);
      // Alice's own list does contain it.
      const mine = await callTask("tasks/list", {}, 109, aliceToken);
      expect(taskError(mine)).toBeNull();
      const mineTasks = (resultOf(mine) as { tasks?: { taskId: string }[] }).tasks ?? [];
      expect(mineTasks.map((t) => t.taskId)).toContain(runId);
    }, 120_000);

    it("a report over the threshold starts input_required with a confirmation form", async () => {
      // Seed 600 more orders for 2026 (no order lines — the count is
      // what trips the threshold; the totals still come from the 27
      // seeded orders with lines).
      const customers = await queryNeon<{ customer_id: string }>(
        `SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1`,
        [aliceOrg],
      );
      expect(customers.length).toBe(1);
      await queryNeon(
        `INSERT INTO orders (org_id, customer_id, order_date, status)
         SELECT $1, $2, '2026-06-15', 'completed'
           FROM generate_series(1, $3)`,
        [aliceOrg, customers[0].customer_id, BULK_ORDERS],
      );
      const runId = await startReport();
      const state = await waitForTaskStatus(
        runId,
        ["input_required"],
        aliceToken,
      );
      expect(state.taskId).toBe(runId);
      const requests = state.inputRequests as Record<
        string,
        {
          method: string;
          params: {
            message: string;
            mode: string;
            requestedSchema: {
              properties: { confirm?: { type: string } };
              required: string[];
            };
          }
        }
      >;
      const form = requests["confirm-report"];
      expect(form.method).toBe("elicitation/create");
      expect(form.params.mode).toBe("form");
      // 27 seeded + 600 bulk orders.
      expect(form.params.message).toContain("627 orders");
      expect(form.params.requestedSchema.properties.confirm?.type).toBe(
        "boolean",
      );
      expect(form.params.requestedSchema.required).toContain("confirm");
      // The Workflow has read nothing yet: the report row is still pending.
      const status = await waitForReportStep(runId, ["pending"]);
      expect(status.currentStep).toBe("pending");
      // Keep this run for the answer tests below.
      confirmRunId = runId;
    }, 120_000);

    it("a different user cannot answer the confirmation", async () => {
      const runId = confirmRunId;
      expect(runId).toBeTruthy();
      const update = await callTask(
        "tasks/update",
        {
          taskId: runId,
          inputResponses: {
            "confirm-report": { action: "accept", content: { confirm: true } },
          },
        },
        110,
        carolToken,
      );
      const error = taskError(update);
      expect(error?.code).toBe(-32602);
      expect(error?.message).toContain("Only the user who started this task");
      // Still waiting — the wrong answer changed nothing.
      const state = await waitForTaskStatus(
        runId!,
        ["input_required"],
        aliceToken,
      );
      expect(state.status).toBe("input_required");
    }, 120_000);

    it("declining the confirmation refuses the report", async () => {
      const runId = confirmRunId;
      expect(runId).toBeTruthy();
      const update = await callTask(
        "tasks/update",
        {
          taskId: runId,
          inputResponses: {
            "confirm-report": { action: "decline" },
          },
        },
        111,
        aliceToken,
      );
      expect(taskError(update)).toBeNull();
      expect(
        (resultOf(update) as { resultType?: string }).resultType,
      ).toBe("complete");
      const state = await waitForTaskStatus(runId!, ["failed"], aliceToken);
      const taskErrorValue = state.error as { message?: string } | undefined;
      expect(taskErrorValue?.message).toContain("not confirmed");
      const status = await waitForReportStep(runId!, ["refused"]);
      expect(status.refusedReason).toContain("not confirmed");
    }, 120_000);

    it("confirming runs the report to published, with the seeded totals", async () => {
      const expected = await expectedTotals();
      const runId = await startReport();
      await waitForTaskStatus(runId, ["input_required"], aliceToken);
      const update = await callTask(
        "tasks/update",
        {
          taskId: runId,
          inputResponses: {
            "confirm-report": { action: "accept", content: { confirm: true } },
          },
        },
        112,
        aliceToken,
      );
      expect(taskError(update)).toBeNull();
      await waitForReportStep(runId, ["waiting_approval"]);
      // Step 16: approve_report is gated — confirm through the two-call
      // fallback.
      const approved = await callToolConfirmed(
        "approve_report",
        { runId },
        113,
        aliceToken,
      );
      expect(toolResult(approved).isError).toBeUndefined();
      const completed = await waitForTaskStatus(runId, ["completed"], aliceToken);
      const result = completed.result as {
        structuredContent?: {
          totals?: { grand?: { orders: number; revenue: number } };
        };
      };
      // The 600 bulk orders have no lines, so the totals are the 27
      // seeded orders — the count that tripped the gate is not the total.
      expect(result.structuredContent?.totals?.grand?.orders).toBe(
        expected.orders,
      );
      expect(result.structuredContent?.totals?.grand?.revenue).toBeCloseTo(
        expected.revenue,
        2,
      );
    }, 120_000);

    it("removing the starter mid-wait cancels the task", async () => {
      const runId = await startReport();
      await waitForTaskStatus(runId, ["input_required"], aliceToken);
      // Alice (the starter) loses her membership; Dave (still an admin)
      // tries to answer. The task is cancelled with a clear reason.
      await env.DB.prepare("DELETE FROM member WHERE user_id = ?").bind(aliceId).run();
      const update = await callTask(
        "tasks/update",
        {
          taskId: runId,
          inputResponses: {
            "confirm-report": { action: "accept", content: { confirm: true } },
          },
        },
        114,
        daveToken,
      );
      try {
        const error = taskError(update);
        expect(error?.code).toBe(-32602);
        expect(error?.message).toContain("no longer a member");
        const state = await waitForTaskStatus(runId, ["cancelled"], daveToken);
        expect(state.statusMessage).toContain("no longer a member");
      } finally {
        // Restore Alice's membership for cleanliness, even if an
        // assertion above failed.
        await env.DB.prepare(
          "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        )
          .bind(crypto.randomUUID(), aliceOrg, aliceId, "admin", Date.now())
          .run();
      }
    }, 120_000);
  },
);
