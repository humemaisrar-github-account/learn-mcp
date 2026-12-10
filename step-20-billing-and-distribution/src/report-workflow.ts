import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { buildPeriodSummary } from "./report-summary.ts";
import { forTenant, resolveTenantContext } from "./tenant.ts";
import { loadCompanyPlan } from "./billing-db.ts";
import { planChangedAway } from "./billing-plans.ts";
import {
  approvalEventType,
  approvalPayloadSchema,
  approvalTimeout,
  confirmationEventType,
  confirmationPayloadSchema,
  confirmationTimeout,
  markReportCancelled,
  markReportFailed,
  markReportRunning,
  monthsNeedingConfirmation,
  publishReport,
  reportParamsSchema,
  setReportProgress,
  type ApprovalPayload,
  type ConfirmationPayload,
  type ReportParams,
} from "./reports.ts";

export type ReportWorkflowOutput = {
  report_id: string;
  published: boolean;
  reason: string | null;
};

export const DECLINED = "The person who asked for this report declined it.";
export const DISMISSED = "The confirmation form was closed without an answer.";
export const NOBODY_CONFIRMED = "Nobody confirmed this report within a day.";
export const ASKER_GONE_WHILE_WAITING = "The person who asked for this report is no longer a member of the company.";
export const ANSWER_NOT_FROM_ASKER = "The confirmation did not come from the person who started this report.";
export const ANSWER_UNREADABLE = "The confirmation could not be read, so the report was not made.";

const retryPolicy = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } } as const;

// Durable execution: each step's result is saved, so a retry or redeploy resumes
// here instead of reading the period again or re-publishing a report.
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportWorkflowOutput> {
    const params = reportParamsSchema.parse(event.payload);
    const connection = params.databaseBinding === "ENTERPRISE_SALES_DB"
      ? this.env.ENTERPRISE_SALES_DB?.connectionString
      : this.env.SALES_DB?.connectionString;
    if (!connection) throw new Error("The company database is unavailable.");

    const cancelled = async (reason: string): Promise<ReportWorkflowOutput> => {
      await step.do("record-cancellation", async () => {
        await markReportCancelled(connection, params.orgId, params.runId, reason);
      }).catch(() => undefined);
      return { report_id: params.reportId, published: false, reason };
    };

    try {
      if (params.months > monthsNeedingConfirmation) {
        let confirmation: ConfirmationPayload | null = null;
        try {
          const answered = await step.waitForEvent<ConfirmationPayload>("await-confirmation", {
            type: confirmationEventType,
            timeout: confirmationTimeout,
          });
          const parsed = confirmationPayloadSchema.safeParse(answered.payload);
          confirmation = parsed.success ? parsed.data : null;
        } catch {
          return await cancelled(NOBODY_CONFIRMED);
        }

        if (!confirmation) return await cancelled(ANSWER_UNREADABLE);
        if (confirmation.orgId !== params.orgId || confirmation.userId !== params.userId) {
          return await cancelled(ANSWER_NOT_FROM_ASKER);
        }
        // The answer may have waited a day. The database is the only place that
        // says whether the person who asked is still a member right now.
        const asker = await resolveTenantContext(this.env.AUTH_DB, { sub: params.userId, org_id: params.orgId });
        if (!asker) return await cancelled(ASKER_GONE_WHILE_WAITING);
        if (confirmation.answer === "no") return await cancelled(DECLINED);
        if (confirmation.answer === "dismissed") return await cancelled(DISMISSED);

        await step.do("begin-reading", async () => {
          await markReportRunning(connection, params.orgId, params.runId, `Reading ${params.months} months of orders.`);
        });
      }

      // The plan can change while the report waits for confirmation or approval.
      // Checked here, at the last moment before reading, so a canceled company
      // does not get a report it no longer pays for.
      const stopped = await step.do("check-plan", async () =>
        planChangedAway(params.billingPlanId, await loadCompanyPlan(connection, params.orgId)));
      if (stopped) return await cancelled(stopped);

      await step.do("read-and-summarize", retryPolicy, async () => {
        await setReportProgress(connection, params.orgId, params.runId, `Reading ${params.months} months of orders.`);
        await forTenant(connection, params.orgId, async (client, orgId) => {
          const summary = await buildPeriodSummary(client, orgId, params.fromMonth, params.months);
          // Upsert keyed by the run, so a retried step rewrites the same row.
          await client.query(
            `INSERT INTO sales.reports
               (org_id, report_id, run_id, created_by, report_year, from_month, month_count, status, summary, progress_note)
             VALUES ($1, $2, $3, $4, $5, $6::date, $7, 'awaiting_approval', $8, $9)
             ON CONFLICT (org_id, report_id) DO UPDATE
               SET summary = EXCLUDED.summary, status = 'awaiting_approval',
                   progress_note = EXCLUDED.progress_note, updated_at = now()
               WHERE sales.reports.status IN ('running', 'awaiting_approval')`,
            [
              orgId, params.reportId, params.runId, params.userId,
              Number(params.fromMonth.slice(0, 4)), `${params.fromMonth}-01`, params.months,
              JSON.stringify(summary), "Waiting for an administrator to approve.",
            ],
          );
          return summary;
        });
      });

      let approval: ApprovalPayload | null = null;
      try {
        const event = await step.waitForEvent<ApprovalPayload>("await-approval", {
          type: approvalEventType,
          timeout: approvalTimeout,
        });
        approval = approvalPayloadSchema.parse(event.payload);
      } catch {
        await step.do("expire-approval", async () => {
          await forTenant(connection, params.orgId, async (client, orgId) => {
            await client.query(
              `UPDATE sales.reports SET status = 'refused', failure_reason = $3, updated_at = now()
               WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_approval'`,
              [orgId, params.runId, "No approval arrived within seven days."],
            );
          });
        });
        return { report_id: params.reportId, published: false, reason: "Approval timed out." };
      }

      const outcome = await step.do("publish", retryPolicy, () =>
        publishReport(this.env.AUTH_DB, connection, params, approval.approvedBy),
      );
      return {
        report_id: params.reportId,
        published: outcome.published,
        reason: outcome.reason,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The report job failed.";
      await step.do("record-failure", async () => {
        await markReportFailed(connection, params.orgId, params.runId, reason);
      }).catch(() => undefined);
      throw error;
    }
  }
}
