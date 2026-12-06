import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, resolveTenantContext, type TenantContext } from "./tenant.ts";
import type { ReportSummary } from "./report-summary.ts";

export const approvalEventType = "report-approved";
export const approvalTimeout = "7 days";

export const reportParamsSchema = z.object({
  version: z.literal(1),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  reportId: z.uuid(),
  runId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  databaseBinding: z.enum(["SALES_DB", "ENTERPRISE_SALES_DB"]),
}).strict();

export type ReportParams = z.infer<typeof reportParamsSchema>;

export const approvalPayloadSchema = z.object({ approvedBy: z.string().min(1).max(200) }).strict();
export type ApprovalPayload = z.infer<typeof approvalPayloadSchema>;

export type ReportWorkflowBinding = {
  create(options: { id?: string; params: ReportParams }): Promise<unknown>;
  get(id: string): Promise<{
    status(): Promise<{ status: string; error?: { name: string; message: string } }>;
    sendEvent(event: { type: string; payload: unknown }): Promise<void>;
  }>;
};

const money = z.string().regex(/^\d+\.\d{2}$/);
export const summarySchema = z.object({
  year: z.number().int(),
  date_from: z.string(),
  date_to: z.string(),
  total_revenue: money,
  order_count: z.number().int(),
  units: z.number().int(),
  monthly_revenue: z.array(z.object({ month: z.string(), revenue: money })),
  top_products: z.array(z.object({ product: z.string(), revenue: money })),
  top_customers: z.array(z.object({ customer: z.string(), revenue: money })),
});

const statuses = ["running", "awaiting_approval", "published", "refused", "failed"] as const;
type ReportStatus = (typeof statuses)[number];

const stepLabels: Record<ReportStatus, string> = {
  running: "Reading the year's orders and building the summary",
  awaiting_approval: "Waiting for a company administrator to approve",
  published: "Published",
  refused: "Stopped without publishing",
  failed: "Failed",
};

export type PublishDecision = { ok: true; approverId: string } | { ok: false; reason: string };

// Read again at publish time: the approval event carries who clicked, but the
// database is the only place that says whether that person still holds the right.
export async function checkPublishAuthority(
  database: D1Database,
  params: Pick<ReportParams, "orgId" | "userId" | "databaseBinding">,
  approvedBy: string,
): Promise<PublishDecision> {
  const approver = await resolveTenantContext(database, { sub: approvedBy, org_id: params.orgId });
  if (!approver) return { ok: false, reason: "The approver is no longer a member of this company." };
  if (approver.role !== "admin") return { ok: false, reason: "The approver is no longer a company administrator." };
  const starter = await resolveTenantContext(database, { sub: params.userId, org_id: params.orgId });
  if (!starter) return { ok: false, reason: "The person who started this report is no longer a member of this company." };
  if (approver.databaseBinding !== params.databaseBinding || starter.databaseBinding !== params.databaseBinding) {
    return { ok: false, reason: "The company's database routing changed while the report waited." };
  }
  return { ok: true, approverId: approver.userId };
}

export async function applyPublish(
  connectionString: string,
  orgId: string,
  runId: string,
  outcome: { approverId: string } | { refusal: string },
): Promise<"published" | "refused" | "skipped"> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    if ("refusal" in outcome) {
      const { rowCount } = await client.query(
        `UPDATE sales.reports SET status = 'refused', failure_reason = $3, updated_at = now()
         WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_approval'`,
        [tenant, runId, outcome.refusal],
      );
      return rowCount ? "refused" : "skipped";
    }
    const { rowCount } = await client.query(
      `UPDATE sales.reports SET status = 'published', approved_by = $3, published_at = now(), updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_approval'`,
      [tenant, runId, outcome.approverId],
    );
    return rowCount ? "published" : "skipped";
  });
}

export type PublishOutcome = {
  applied: "published" | "refused" | "skipped";
  published: boolean;
  reason: string | null;
};

// The publish step's whole decision: authority is checked first, and only a
// still-authorized approval reaches the write that would mark the report published.
export async function publishReport(
  database: D1Database,
  connectionString: string,
  params: Pick<ReportParams, "orgId" | "userId" | "runId" | "databaseBinding">,
  approvedBy: string,
  apply: typeof applyPublish = applyPublish,
): Promise<PublishOutcome> {
  const decision = await checkPublishAuthority(database, params, approvedBy);
  if (!decision.ok) {
    const applied = await apply(connectionString, params.orgId, params.runId, { refusal: decision.reason });
    return { applied, published: false, reason: decision.reason };
  }
  const applied = await apply(connectionString, params.orgId, params.runId, { approverId: decision.approverId });
  return { applied, published: applied === "published", reason: null };
}

export async function markReportFailed(connectionString: string, orgId: string, runId: string, reason: string): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      `UPDATE sales.reports SET status = 'failed', failure_reason = $3, updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'awaiting_approval')`,
      [tenant, runId, reason.slice(0, 500)],
    );
  });
}

const statusOutput = z.object({
  run_id: z.uuid(),
  report_id: z.uuid(),
  year: z.number().int(),
  status: z.enum(statuses),
  step: z.string(),
  workflow_status: z.string(),
  summary: summarySchema.nullable(),
  failure_reason: z.string().nullable(),
  approved_by: z.string().nullable(),
  published_at: z.string().nullable(),
});

export function registerReportTools(
  server: McpServer,
  identity: Pick<TenantContext, "orgId" | "userId" | "role" | "databaseBinding">,
  connectionString: string | undefined,
  workflow: ReportWorkflowBinding,
) {
  const succeeded = <T extends Record<string, unknown>>(structuredContent: T, text: string) => ({
    content: [{ type: "text" as const, text }],
    structuredContent,
  });
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("start_sales_report", {
    description:
      "Start a durable year-end sales report for your company and return a run ID straight away. The report reads that year's orders, summarises revenue by month, product and customer, then waits for a company administrator to approve it with approve_report. Call get_report_status with the run ID to follow it. Defaults to last year.",
    inputSchema: z.object({ year: z.number().int().min(2000).max(2100).optional() }).strict(),
    outputSchema: z.object({ run_id: z.uuid(), report_id: z.uuid(), year: z.number().int() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ year }) => {
    if (!connectionString) return failed("The sales database is unavailable. Try again shortly.");
    const reportYear = year ?? new Date().getUTCFullYear() - 1;
    const reportId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    try {
      await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        await client.query(
          `INSERT INTO sales.reports (org_id, report_id, run_id, created_by, report_year, status)
           VALUES ($1, $2, $3, $4, $5, 'running')`,
          [orgId, reportId, runId, identity.userId, reportYear],
        );
      });
      await workflow.create({
        id: runId,
        params: {
          version: 1,
          orgId: identity.orgId,
          userId: identity.userId,
          requestId: crypto.randomUUID(),
          reportId,
          runId,
          year: reportYear,
          databaseBinding: identity.databaseBinding,
        } satisfies ReportParams,
      });
    } catch {
      await markReportFailed(connectionString, identity.orgId, runId, "The report job could not be started.").catch(() => undefined);
      return failed("The report could not be started. Try again shortly.");
    }
    return succeeded(
      { run_id: runId, report_id: reportId, year: reportYear },
      `Report ${reportId} for ${reportYear} started as run ${runId}. Call get_report_status with this run_id to follow it; an administrator approves it with approve_report.`,
    );
  });

  server.registerTool("get_report_status", {
    description:
      "Report the progress of one of your company's year-end reports: its current step, whether it is waiting for approval, any failure, and the finished summary once published. Use it after start_sales_report.",
    inputSchema: z.object({ run_id: z.uuid() }).strict(),
    outputSchema: statusOutput,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ run_id }) => {
    if (!connectionString) return failed("The sales database is unavailable. Try again shortly.");
    let report: {
      report_id: string; year: number; status: ReportStatus; summary: ReportSummary | null;
      failure_reason: string | null; approved_by: string | null; published_at: string | null;
    } | undefined;
    try {
      report = (await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        const { rows } = await client.query<{
          report_id: string; year: number; status: ReportStatus; summary: ReportSummary | null;
          failure_reason: string | null; approved_by: string | null; published_at: string | null;
        }>(
          `SELECT report_id, report_year AS year, status, summary, failure_reason, approved_by, published_at::text AS published_at
           FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
          [orgId, run_id],
        );
        return rows[0];
      })) as typeof report;
    } catch {
      return failed("The report status is unavailable. Try again shortly.");
    }
    if (!report) return failed("Report not found in this company.");
    let workflowStatus = "unknown";
    try {
      const instance = await workflow.get(run_id);
      workflowStatus = (await instance.status()).status;
    } catch {
      workflowStatus = "unavailable";
    }
    const summary = report.summary ? summarySchema.parse(report.summary) : null;
    const structuredContent = {
      run_id,
      report_id: report.report_id,
      year: report.year,
      status: report.status,
      step: stepLabels[report.status],
      workflow_status: workflowStatus,
      summary: report.status === "published" ? summary : null,
      failure_reason: report.failure_reason,
      approved_by: report.approved_by,
      published_at: report.published_at,
    };
    return succeeded(structuredContent, JSON.stringify(structuredContent));
  });

  server.registerTool("approve_report", {
    description:
      "Approve one of your company's year-end reports that is waiting for approval, which publishes it. Company administrators only. The server re-checks that you are still an administrator when the report publishes.",
    inputSchema: z.object({ run_id: z.uuid() }).strict(),
    outputSchema: z.object({ run_id: z.uuid(), sent: z.literal(true) }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ run_id }) => {
    if (identity.role !== "admin") return failed("403: Only company administrators can approve reports.");
    if (!connectionString) return failed("The sales database is unavailable. Try again shortly.");
    let current: ReportStatus | undefined;
    try {
      current = await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        const { rows } = await client.query<{ status: ReportStatus }>(
          "SELECT status FROM sales.reports WHERE org_id = $1 AND run_id = $2",
          [orgId, run_id],
        );
        return rows[0]?.status;
      });
    } catch {
      return failed("The report could not be read. Try again shortly.");
    }
    if (!current) return failed("Report not found in this company.");
    if (current !== "awaiting_approval") {
      return failed(`This report is not waiting for approval (its status is ${current}).`);
    }
    try {
      const instance = await workflow.get(run_id);
      await instance.sendEvent({ type: approvalEventType, payload: { approvedBy: identity.userId } satisfies ApprovalPayload });
    } catch {
      return failed("The approval could not be delivered to the running report. Check its status and try again.");
    }
    return { content: [{ type: "text", text: `Approval sent for run ${run_id}. The report publishes after a final permission check; call get_report_status to confirm.` }], structuredContent: { run_id, sent: true as const } };
  });
}
