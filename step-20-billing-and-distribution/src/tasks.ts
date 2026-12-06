// Step 14 — MCP Tasks extension (src/tasks.ts).
//
// The installed SDK (2.4.0) has NO Tasks runtime: the task wire types are
// importable, but the typed method surface does not offer `tasks/get`,
// `tasks/list`, `tasks/cancel` or `tasks/update`, and a tool handler cannot
// return a `CreateTaskResult`. So the tasks/* JSON-RPC methods are handled
// here, at the HTTP layer, inside the /mcp branch after auth + tenant
// resolution (see src/index.ts). Shapes follow the ext-tasks stable schema
// 2026-07-28 (`io.modelcontextprotocol/tasks`).
//
// A task IS a Workflow run: taskId = runId (the Workflow instance ID, the
// same ID `start_sales_report` returns). The source of truth is the
// `reports` row + the Workflow instance status — no new table. Every
// handler re-checks ownership through `readReport` (RLS-scoped): a foreign
// or missing run reads as "Task not found", the same message either way,
// so a guessed ID reveals nothing.
//
// Status mapping (row + instance):
//   published → completed (result = the CallToolResult the original call
//     would have returned, with the totals in structuredContent)
//   refused / failed → failed (error = the refusal reason / run error)
//   cancelled, or instance terminated → cancelled
//   instance errored → failed
//   pending + requires_confirmation + instance waiting → input_required
//     (inputRequests carries the confirmation elicitation form)
//   waiting_approval / otherwise waiting → working ("Waiting for an admin…")
//   otherwise → working (status message from the row status)

import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import type { TenantContext } from "./tenant";
import {
  listReports,
  markCancelled,
  readReport,
  type ReportRow,
} from "./reports";
import * as schema from "./db/auth-schema";
import { reportBillingShare } from "./billing";

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
/** Task TTL: 3 days — the free-plan Workflow state retention (step 13). */
export const TASK_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 2000;
/** The one input request id a confirmation task carries. */
export const CONFIRM_INPUT_REQUEST_ID = "confirm-report";

export type TaskStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

export interface DetailedTask {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function jsonRpcResult(id: string | number | null, result: unknown): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", result, id: id ?? null }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: id ?? null }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The confirmation elicitation form for a task waiting on the user.
 * The message states the size (the year's order count), so the user can
 * decide with the facts in front of them. Step 20: when the caller's
 * billing share is known (tasks/get — the precise state), the message
 * also states what the report costs against the monthly limit, so the
 * user can decide with the cost in front of them too. tasks/list has
 * no env/caller, so it passes nothing and the message is unchanged. */
export function confirmationInputRequests(
  row: ReportRow,
  billingShare?: string | null,
): Record<string, unknown> {
  const count =
    row.orderCount === null ? "a large number of" : String(row.orderCount);
  const billingLine = billingShare
    ? ` Generating it uses ${billingShare}.`
    : "";
  return {
    [CONFIRM_INPUT_REQUEST_ID]: {
      method: "elicitation/create",
      params: {
        message:
          `This sales report for ${row.year} covers ${count} orders — more than the ` +
          `usual size. Generating it will read every order line for the year.${billingLine} ` +
          `Do you want to go ahead?`,
        mode: "form",
        requestedSchema: {
          type: "object",
          properties: {
            confirm: {
              type: "boolean",
              title: "Generate this report",
              description: `Yes, generate the ${row.year} sales report (${count} orders).`,
            },
          },
          required: ["confirm"],
        },
      },
    },
  };
}

function workingMessage(row: ReportRow): string {
  switch (row.status) {
    case "pending":
      return "Starting the report…";
    case "computing":
      return "Reading orders and computing totals…";
    case "waiting_approval":
      return "Waiting for an admin to approve the report.";
    default:
      return `Report is ${row.status}.`;
  }
}

/** The completed task's result: what the original `start_sales_report`
 * call would have returned synchronously, with the totals included. */
function completedResult(row: ReportRow): Record<string, unknown> {
  const summary = row.totals
    ? `Report for ${row.year} published: ${row.totals.grand.orders} order(s), total revenue ${row.totals.grand.revenue.toFixed(2)}.`
    : `Report for ${row.year} published.`;
  return {
    content: [{ type: "text", text: summary }],
    structuredContent: {
      runId: row.runId,
      year: row.year,
      name: row.name,
      summary,
      totals: row.totals,
    },
  };
}

async function instanceStatus(
  env: Env,
  runId: string,
): Promise<string | null> {
  try {
    const instance = await env.REPORT_WORKFLOW.get(runId);
    const status = await instance.status();
    return status.status;
  } catch {
    // The instance is gone (a free-plan run keeps its state for 3 days)
    // or never existed — the DB row below is the source of truth then.
    return null;
  }
}

/** The precise task state for one run (instance-backed). Returns null
 * when the run does not belong to the caller's company (or does not
 * exist) — the caller cannot tell which. */
export async function getTaskState(
  env: Env,
  caller: TenantContext,
  runId: string,
): Promise<DetailedTask | null> {
  const row = await readReport(env, caller, runId);
  if (row === null) return null;
  const instance = await instanceStatus(env, runId);
  const base = {
    taskId: row.runId,
    createdAt: row.createdAt,
    lastUpdatedAt: row.updatedAt,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
  };
  if (row.status === "published") {
    return { ...base, status: "completed", result: completedResult(row) };
  }
  if (row.status === "refused" || row.status === "failed") {
    return {
      ...base,
      status: "failed",
      error: {
        code: -32000,
        message:
          row.refusedReason ?? row.error ?? "The report failed.",
      },
    };
  }
  if (row.status === "cancelled" || instance === "terminated") {
    return {
      ...base,
      status: "cancelled",
      statusMessage:
        row.refusedReason ?? "The report task was cancelled.",
    };
  }
  if (instance === "errored") {
    return {
      ...base,
      status: "failed",
      error: {
        code: -32000,
        message: row.error ?? "The report run errored.",
      },
    };
  }
  // Step 14 — the confirmation wait. The row is the source of truth
  // that the run needs confirmation (the Workflow cannot leave
  // `pending` without it: record-run runs after wait-confirmation).
  // The instance must be alive: the vitest plugin reports "running"
  // while a Workflow waits on step.waitForEvent (probed 2026-12-05 —
  // the local simulator does not model a distinct "waiting" state),
  // and the live runtime reports "waiting" — accept both.
  if (
    row.status === "pending" &&
    row.requiresConfirmation &&
    (instance === "waiting" || instance === "running")
  ) {
    // Step 20 — the confirmation states the billing share (what this
    // report costs against the monthly limit), read from the plan now.
    // A null share (Neon not configured) leaves the message as before.
    const billingShare = await reportBillingShare(env, caller);
    const billingLine = billingShare
      ? ` Generating it uses ${billingShare}.`
      : "";
    return {
      ...base,
      status: "input_required",
      statusMessage: `This report covers ${row.orderCount ?? "a large number of"} orders — confirmation needed before it is generated.${billingLine}`,
      inputRequests: confirmationInputRequests(row, billingShare),
    };
  }
  return { ...base, status: "working", statusMessage: workingMessage(row) };
}

/** The row-derived task state for `tasks/list` (no per-row instance
 * lookups — the precise state comes from `tasks/get`). A row that is
 * `pending` + `requires_confirmation` is waiting for confirmation: the
 * Workflow only leaves `pending` via record-run, which runs after the
 * confirmation arrives. */
function taskFromRow(row: ReportRow): DetailedTask {
  const base = {
    taskId: row.runId,
    createdAt: row.createdAt,
    lastUpdatedAt: row.updatedAt,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
  };
  if (row.status === "published") {
    return { ...base, status: "completed", result: completedResult(row) };
  }
  if (row.status === "refused" || row.status === "failed") {
    return {
      ...base,
      status: "failed",
      error: {
        code: -32000,
        message: row.refusedReason ?? row.error ?? "The report failed.",
      },
    };
  }
  if (row.status === "cancelled") {
    return {
      ...base,
      status: "cancelled",
      statusMessage: row.refusedReason ?? "The report task was cancelled.",
    };
  }
  if (row.status === "pending" && row.requiresConfirmation) {
    return {
      ...base,
      status: "input_required",
      statusMessage: `This report covers ${row.orderCount ?? "a large number of"} orders — confirmation needed before it is generated.`,
      inputRequests: confirmationInputRequests(row),
    };
  }
  return { ...base, status: "working", statusMessage: workingMessage(row) };
}

/** Is the starter still a member of the company, re-read from D1 now? */
async function starterStillMember(
  env: Env,
  orgId: string,
  userId: string,
): Promise<boolean> {
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, orgId),
        eq(schema.member.userId, userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function handleGet(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
  params: Record<string, unknown>,
): Promise<Response> {
  const taskId = params.taskId;
  if (typeof taskId !== "string" || taskId.length === 0) {
    return jsonRpcError(id, -32602, "tasks/get requires a taskId string.");
  }
  try {
    const state = await getTaskState(env, caller, taskId);
    if (state === null) {
      return jsonRpcError(id, -32602, "Task not found.");
    }
    return jsonRpcResult(id, state);
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

async function handleList(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
): Promise<Response> {
  try {
    const rows = await listReports(env, caller, 50);
    return jsonRpcResult(id, { tasks: rows.map(taskFromRow) });
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

async function handleCancel(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
  params: Record<string, unknown>,
): Promise<Response> {
  const taskId = params.taskId;
  if (typeof taskId !== "string" || taskId.length === 0) {
    return jsonRpcError(id, -32602, "tasks/cancel requires a taskId string.");
  }
  try {
    const row = await readReport(env, caller, taskId);
    if (row === null) {
      return jsonRpcError(id, -32602, "Task not found.");
    }
    const terminal = ["published", "refused", "failed", "cancelled"];
    if (!terminal.includes(row.status)) {
      // Terminate the Workflow run (throws when the instance is already
      // terminal — that is fine, the row update below is the record).
      try {
        const instance = await env.REPORT_WORKFLOW.get(taskId);
        await instance.terminate();
      } catch {
        // Already finished, or already terminated — the row is the record.
      }
      await markCancelled(
        env,
        caller,
        taskId,
        "Cancelled by the user.",
      );
    }
    return jsonRpcResult(id, { resultType: "complete" });
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

async function handleUpdate(
  env: Env,
  caller: TenantContext,
  id: string | number | null,
  params: Record<string, unknown>,
): Promise<Response> {
  const taskId = params.taskId;
  if (typeof taskId !== "string" || taskId.length === 0) {
    return jsonRpcError(id, -32602, "tasks/update requires a taskId string.");
  }
  try {
    const row = await readReport(env, caller, taskId);
    if (row === null) {
      return jsonRpcError(id, -32602, "Task not found.");
    }
    // The task must actually be waiting for confirmation.
    if (!(row.status === "pending" && row.requiresConfirmation)) {
      return jsonRpcError(id, -32602, "Task is not waiting for input.");
    }
    const instance = await env.REPORT_WORKFLOW.get(taskId);
    const instanceState = await instance.status().catch(() => null);
    // Alive and waiting for the confirmation event: "waiting" on the
    // live runtime, "running" in the vitest plugin (see getTaskState).
    if (
      instanceState === null ||
      (instanceState.status !== "waiting" &&
        instanceState.status !== "running")
    ) {
      return jsonRpcError(id, -32602, "Task is not waiting for input.");
    }
    // The starter must still be a member when the answer arrives — this
    // check comes BEFORE the same-user check, because a removed starter
    // cannot reach this handler at all (tenant resolution 401s them
    // first). So it is another member of the company — an admin
    // noticing the task — who triggers the cancellation: the task is
    // cancelled with a clear reason, and the update call itself is
    // refused with that reason.
    if (!(await starterStillMember(env, row.orgId, row.userId))) {
      try {
        await instance.terminate();
      } catch {
        // Already terminal — the row update below is the record.
      }
      await markCancelled(
        env,
        caller,
        taskId,
        "The user who started this task is no longer a member of the company.",
      );
      return jsonRpcError(
        id,
        -32602,
        "Task cancelled: the user who started this task is no longer a member of the company.",
      );
    }
    // Only the user who started the task may answer it.
    if (caller.userId !== row.userId) {
      return jsonRpcError(
        id,
        -32602,
        "Only the user who started this task can answer it.",
      );
    }
    // The elicitation answer: { action: "accept"|"decline"|"cancel",
    // content?: { confirm?: boolean } } under the confirm-report id.
    const responses = params.inputResponses;
    if (typeof responses !== "object" || responses === null) {
      return jsonRpcError(id, -32602, "tasks/update requires inputResponses.");
    }
    const answer = (responses as Record<string, unknown>)[
      CONFIRM_INPUT_REQUEST_ID
    ] as { action?: unknown; content?: unknown } | undefined;
    if (
      !answer ||
      typeof answer !== "object" ||
      (answer.action !== "accept" &&
        answer.action !== "decline" &&
        answer.action !== "cancel")
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Missing or invalid confirmation answer.",
      );
    }
    let confirmed = false;
    if (answer.action === "accept") {
      const content = answer.content as { confirm?: unknown } | undefined;
      if (content?.confirm !== true) {
        return jsonRpcError(
          id,
          -32602,
          "Missing or invalid confirmation answer.",
        );
      }
      confirmed = true;
    }
    // A decline/cancel, or confirm: false, is a refusal, not an error:
    // the Workflow ends refused with a clear reason.
    await instance.sendEvent({
      type: "confirm",
      payload: {
        confirmed,
        answeredByUserId: caller.userId,
        answeredAt: new Date().toISOString(),
      },
    });
    return jsonRpcResult(id, { resultType: "complete" });
  } catch (error) {
    return jsonRpcError(id, -32000, errorMessage(error));
  }
}

/** Route one tasks/* JSON-RPC request (already authenticated, caller
 * already resolved). Returns null when the method is not a tasks method
 * the server handles — the caller then passes the request to the MCP
 * handler. Notifications (no id) get no response (202, empty). */
export async function handleTaskRequest(
  env: Env,
  caller: TenantContext,
  req: JsonRpcRequest,
): Promise<Response | null> {
  const method = req.method;
  if (!method.startsWith("tasks/")) return null;
  const id = req.id ?? null;
  if (id === null || id === undefined) {
    // A notification: tasks methods are requests, not notifications.
    return new Response(null, { status: 202 });
  }
  const params =
    req.params !== undefined && typeof req.params === "object" && req.params !== null
      ? (req.params as Record<string, unknown>)
      : {};
  switch (method) {
    case "tasks/get":
      return handleGet(env, caller, id, params);
    case "tasks/list":
      return handleList(env, caller, id);
    case "tasks/cancel":
      return handleCancel(env, caller, id, params);
    case "tasks/update":
      return handleUpdate(env, caller, id, params);
    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}
