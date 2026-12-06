// Step 13 — generate_sales_report Workflow (src/workflows.ts).
//
// A durable job: the report is built in named steps whose results are
// saved, so a crash or redeploy resumes the job instead of restarting
// it, and a failed step is retried. The Workflow is defined and bound
// in the same Worker that serves /mcp (wrangler.jsonc `workflows`),
// and exported from the Worker entrypoint (like the step-11 DO).
//
// Steps (each retries 3 times, 10s delay, exponential backoff):
//   [wait-confirmation — step 14 only, when the report needs confirming]
//   record-run -> read-orders -> compute-totals -> save-report ->
//   wait-approval (step.waitForEvent, default 24h) -> publish.
// While waiting the instance hibernates and uses no CPU.
//
// A run ends REFUSED (not errored) when the starter lost membership,
// the approver lost admin rights, or the approval timed out:
// run() catches RunRefusedError, marks the report refused with the
// reason, and returns normally. Any other error propagates — the run
// errors and the failed step is retried per its config.
//
// Every step re-checks the starter's membership + tier fresh from the
// database (contextForRun) — never the role captured when the run
// began. The publish step additionally re-checks the approver (from
// the event payload) is still an admin, right before the consequential
// action.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { resolveTier } from "./tenant-router";
import type { TenantContext } from "./tenant";
import { isPlanCanceled } from "./billing";
import {
  approverIsAdmin,
  computeTotals,
  contextForRun,
  markFailed,
  markPublished,
  markRefused,
  readYearOrders,
  recordRun,
  saveTotals,
  RunRefusedError,
  runRefusedReason,
  type ReportParams,
} from "./reports";

const STEP_RETRIES = { limit: 3, delay: "10 seconds" as const, backoff: "exponential" as const };

interface ApprovalEvent {
  approvedByUserId: string;
  approvedByEmail: string;
  approvedAt: string;
}

/** Step 14 — the answer to the confirmation elicitation (sent via
 * `tasks/update`, which forwards it as a Workflow event). */
interface ConfirmationEvent {
  confirmed: boolean;
  answeredByUserId: string;
  answeredAt: string;
}

/** Bookkeeping context for marking a report refused/failed when the
 * starter's membership is gone: the tier is re-resolved fresh, the
 * role is irrelevant (the write is the system's own bookkeeping). */
async function bookkeepingContext(
  env: Env,
  params: ReportParams,
): Promise<TenantContext> {
  const tierInfo = await resolveTier(env, params.orgId);
  return {
    orgId: params.orgId,
    userId: params.userId,
    role: "member",
    tier: tierInfo.tier,
    databaseBinding: tierInfo.databaseBinding,
  };
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep) {
    const params = event.payload;
    try {
      // Step 14 — wait-confirmation: only when the report needs
      // confirming (the year's order count was over the threshold). The
      // run waits here BEFORE reading any orders; the client answers
      // through `tasks/update`, which forwards the answer as a Workflow
      // event. A decline (or a timeout) ends the run refused, never
      // published. The timeout is the same 24h as the approval wait.
      if (params.requiresConfirmation) {
        let confirmation: ConfirmationEvent;
        try {
          const received = await step.waitForEvent<ConfirmationEvent>(
            "wait-confirmation",
            {
              type: "confirm",
              timeout: params.approvalTimeoutSeconds * 1000,
            },
          );
          confirmation = received.payload;
        } catch (error) {
          throw new RunRefusedError(
            `Confirmation timed out after ${params.approvalTimeoutSeconds} seconds — the report was not generated. (${error instanceof Error ? error.message : String(error)})`,
          );
        }
        if (!confirmation.confirmed) {
          throw new RunRefusedError(
            "The report was not confirmed — the user declined to generate it.",
          );
        }
      }

      // record-run: insert the reports row (ON CONFLICT DO NOTHING,
      // so a retried step is a no-op).
      await step.do(
        "record-run",
        { retries: STEP_RETRIES },
        async () => {
          const c = await contextForRun(this.env, params);
          if (c === null) {
            throw new RunRefusedError(
              "The user who started this report is no longer a member of the company.",
            );
          }
          // Step 20 — the plan re-check: a report started under a plan
          // the company no longer has (canceled) is refused, with a
          // clear reason, instead of finishing on a plan the company
          // no longer has. Checked at each step, not just at the
          // start — the plan can be canceled while the run waits.
          if (await isPlanCanceled(this.env, params.orgId)) {
            throw new RunRefusedError(
              "The company's plan was canceled, so this report was stopped instead of finishing on a plan the company no longer has.",
            );
          }
          await recordRun(this.env, c, params);
          return { recorded: true };
        },
      );

      // read-orders: page a year of orders from Neon (reads are
      // idempotent — a retried step re-reads the same year).
      const lines = await step.do(
        "read-orders",
        { retries: STEP_RETRIES },
        async () => {
          const c = await contextForRun(this.env, params);
          if (c === null) {
            throw new RunRefusedError(
              "The user who started this report is no longer a member of the company.",
            );
          }
          // Step 20 — the plan re-check: a report started under a plan
          // the company no longer has (canceled) is refused, with a
          // clear reason, instead of finishing on a plan the company
          // no longer has. Checked at each step, not just at the
          // start — the plan can be canceled while the run waits.
          if (await isPlanCanceled(this.env, params.orgId)) {
            throw new RunRefusedError(
              "The company's plan was canceled, so this report was stopped instead of finishing on a plan the company no longer has.",
            );
          }
          return readYearOrders(this.env, c, params.year);
        },
      );

      // compute-totals: pure aggregation — a retry returns the same result.
      const totals = await step.do("compute-totals", { retries: STEP_RETRIES }, async () =>
        computeTotals(lines),
      );

      // save-report: upsert the totals (same input writes the same
      // row) and move to waiting_approval.
      await step.do(
        "save-report",
        { retries: STEP_RETRIES },
        async () => {
          const c = await contextForRun(this.env, params);
          if (c === null) {
            throw new RunRefusedError(
              "The user who started this report is no longer a member of the company.",
            );
          }
          // Step 20 — the plan re-check: a report started under a plan
          // the company no longer has (canceled) is refused, with a
          // clear reason, instead of finishing on a plan the company
          // no longer has. Checked at each step, not just at the
          // start — the plan can be canceled while the run waits.
          if (await isPlanCanceled(this.env, params.orgId)) {
            throw new RunRefusedError(
              "The company's plan was canceled, so this report was stopped instead of finishing on a plan the company no longer has.",
            );
          }
          await saveTotals(this.env, c, params.runId, params.year, totals);
          return { saved: true };
        },
      );

      // wait-approval: hibernate until an admin approves (or the
      // timeout — default 24h — expires). A timeout throws, and is
      // turned into a refusal below.
      let approval: ApprovalEvent;
      try {
        const received = await step.waitForEvent<ApprovalEvent>("wait-approval", {
          type: "approve",
          timeout: params.approvalTimeoutSeconds * 1000,
        });
        approval = received.payload;
      } catch (error) {
        throw new RunRefusedError(
          `Approval timed out after ${params.approvalTimeoutSeconds} seconds — the report was not published. (${error instanceof Error ? error.message : String(error)})`,
        );
      }

      // publish: re-check BOTH rights right before the consequential
      // action — the approver is still an admin, and the starter is
      // still a member. Either lost → refused, never published.
      await step.do(
        "publish",
        { retries: STEP_RETRIES },
        async () => {
          const approverStillAdmin = await approverIsAdmin(
            this.env,
            params.orgId,
            approval.approvedByUserId,
          );
          if (!approverStillAdmin) {
            throw new RunRefusedError(
              "The approver is no longer an admin of the company.",
            );
          }
          const c = await contextForRun(this.env, params);
          if (c === null) {
            throw new RunRefusedError(
              "The user who started this report is no longer a member of the company.",
            );
          }
          // Step 20 — the plan re-check: a report started under a plan
          // the company no longer has (canceled) is refused, with a
          // clear reason, instead of finishing on a plan the company
          // no longer has. Checked at each step, not just at the
          // start — the plan can be canceled while the run waits.
          if (await isPlanCanceled(this.env, params.orgId)) {
            throw new RunRefusedError(
              "The company's plan was canceled, so this report was stopped instead of finishing on a plan the company no longer has.",
            );
          }
          await markPublished(this.env, c, params.runId);
          return { published: true };
        },
      );

      return { published: true, runId: params.runId, year: params.year };
    } catch (error) {
      const refusedReason = runRefusedReason(error);
      if (refusedReason !== null) {
        // End the run as refused (complete, not errored), with the
        // reason on the report row — best effort: the context may be
        // gone (starter removed), so use the bookkeeping context. If
        // even that fails, the row keeps its last status and the run
        // still completes.
        try {
          await markRefused(
            this.env,
            await bookkeepingContext(this.env, params),
            params.runId,
            refusedReason,
          );
        } catch {
          // Nothing more can be done — the refusal reason is in the
          // run's return value below.
        }
        return { refused: true, reason: refusedReason, runId: params.runId };
      }
      // A real error: mark the report failed (best effort) and let the
      // run error, so the failed step is retried per its config.
      try {
        await markFailed(
          this.env,
          await bookkeepingContext(this.env, params),
          params.runId,
          error instanceof Error ? error.message : String(error),
        );
      } catch {
        // Best effort only.
      }
      throw error;
    }
  }
}
