import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { buildYearSummary } from "./report-summary.ts";
import { forTenant } from "./tenant.ts";
import {
  approvalEventType,
  approvalPayloadSchema,
  approvalTimeout,
  markReportFailed,
  publishReport,
  reportParamsSchema,
  type ApprovalPayload,
  type ReportParams,
} from "./reports.ts";

export type ReportWorkflowOutput = {
  report_id: string;
  published: boolean;
  reason: string | null;
};

const retryPolicy = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } } as const;

// Durable execution: each step's result is saved, so a retry or redeploy resumes
// here instead of reading the year again or re-publishing a report.
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportWorkflowOutput> {
    const params = reportParamsSchema.parse(event.payload);
    const connection = params.databaseBinding === "ENTERPRISE_SALES_DB"
      ? this.env.ENTERPRISE_SALES_DB?.connectionString
      : this.env.SALES_DB?.connectionString;
    if (!connection) throw new Error("The company database is unavailable.");

    try {
      await step.do("read-and-summarize", retryPolicy, async () => {
        await forTenant(connection, params.orgId, async (client, orgId) => {
          const summary = await buildYearSummary(client, orgId, params.year);
          // Upsert keyed by the run, so a retried step rewrites the same row.
          await client.query(
            `INSERT INTO sales.reports (org_id, report_id, run_id, created_by, report_year, status, summary)
             VALUES ($1, $2, $3, $4, $5, 'awaiting_approval', $6)
             ON CONFLICT (org_id, report_id) DO UPDATE
               SET summary = EXCLUDED.summary, status = 'awaiting_approval', updated_at = now()
               WHERE sales.reports.status IN ('running', 'awaiting_approval')`,
            [orgId, params.reportId, params.runId, params.userId, params.year, JSON.stringify(summary)],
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
