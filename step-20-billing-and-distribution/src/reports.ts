import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, resolveTenantContext, type TenantContext } from "./tenant.ts";
import { chargeReport, type BillingService } from "./billing.ts";
import { loadCompanyPlan } from "./billing-db.ts";
import { planChangedAway } from "./billing-plans.ts";
import { runSpan } from "./observability.ts";
import { monthsBetween, type ReportSummary } from "./report-summary.ts";
import { widgets } from "./widget-uris.ts";

export const approvalEventType = "report-approved";
export const approvalTimeout = "7 days";
export const confirmationEventType = "report-confirmed";
export const confirmationTimeout = "1 day";
export const monthsNeedingConfirmation = 12;
export const mostMonths = 24;

export const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
export const inReportYears = (month: string) => Number(month.slice(0, 4)) >= 2000 && Number(month.slice(0, 4)) <= 2100;

export const reportParamsSchema = z.object({
  version: z.literal(1),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  reportId: z.uuid(),
  runId: z.uuid(),
  fromMonth: z.string().regex(monthPattern),
  months: z.number().int().min(1).max(mostMonths),
  databaseBinding: z.enum(["SALES_DB", "ENTERPRISE_SALES_DB"]),
  // The plan the report started on, so a later downgrade or cancellation can
  // stop it at the next run-time check.
  billingPlanId: z.string().min(1).max(20).optional(),
}).strict().refine((params) => inReportYears(params.fromMonth), "The report must start in 2000 or later.");

export type ReportParams = z.infer<typeof reportParamsSchema>;

export const approvalPayloadSchema = z.object({ approvedBy: z.string().min(1).max(200) }).strict();
export type ApprovalPayload = z.infer<typeof approvalPayloadSchema>;

export const confirmationPayloadSchema = z.object({
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  answer: z.enum(["yes", "no", "dismissed"]),
}).strict();
export type ConfirmationPayload = z.infer<typeof confirmationPayloadSchema>;

export type ReportWorkflowBinding = {
  create(options: { id?: string; params: ReportParams }): Promise<unknown>;
  get(id: string): Promise<{
    status(): Promise<{ status: string; error?: { name: string; message: string } }>;
    sendEvent(event: { type: string; payload: unknown }): Promise<void>;
    terminate(): Promise<void>;
  }>;
};

const money = z.string().regex(/^\d+\.\d{2}$/);
export const summarySchema = z.object({
  from_month: z.string(),
  months: z.number().int(),
  date_from: z.string(),
  date_to: z.string(),
  total_revenue: money,
  order_count: z.number().int(),
  units: z.number().int(),
  monthly_revenue: z.array(z.object({ month: z.string(), revenue: money })),
  top_products: z.array(z.object({ product: z.string(), revenue: money })),
  top_customers: z.array(z.object({ customer: z.string(), revenue: money })),
});

export const statuses = ["running", "confirming", "awaiting_approval", "published", "refused", "failed", "cancelled"] as const;
export type ReportStatus = (typeof statuses)[number];

const stepLabels: Record<ReportStatus, string> = {
  running: "Reading the period's orders and building the summary",
  confirming: "Waiting for the person who asked to confirm the period",
  awaiting_approval: "Waiting for a company administrator to approve",
  published: "Published",
  refused: "Stopped without publishing",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type ReportRow = {
  report_id: string;
  run_id: string;
  created_by: string;
  from_month: string;
  months: number;
  status: ReportStatus;
  summary: ReportSummary | null;
  failure_reason: string | null;
  approved_by: string | null;
  published_at: string | null;
  progress_note: string | null;
  created_at: string;
  updated_at: string;
};

const reportColumns = `report_id, run_id, created_by,
  to_char(from_month, 'YYYY-MM') AS from_month, month_count AS months,
  status, summary, failure_reason, approved_by,
  published_at::text AS published_at, progress_note,
  created_at::text AS created_at, updated_at::text AS updated_at`;

export function periodWords(fromMonth: string, months: number): string {
  if (months === 12 && fromMonth.endsWith("-01")) return `the year ${fromMonth.slice(0, 4)}`;
  return `${fromMonth} to ${addMonthsWords(fromMonth, months)} (${months} months)`;
}

function addMonthsWords(fromMonth: string, months: number): string {
  const [year, number] = fromMonth.split("-").map(Number);
  const date = new Date(Date.UTC(year, number - 1 + months - 1, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function describeReport(row: ReportRow): string {
  return `Report ${row.report_id} of ${periodWords(row.from_month, row.months)} is ${row.status.replaceAll("_", " ")}${row.failure_reason ? `: ${row.failure_reason}` : ""}.`;
}

export async function loadReport(connectionString: string, orgId: string, runId: string): Promise<ReportRow | undefined> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rows } = await client.query<ReportRow>(
      `SELECT ${reportColumns} FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
      [tenant, runId],
    );
    return rows[0];
  });
}

export async function createReport(
  connectionString: string,
  params: Pick<ReportParams, "orgId" | "userId" | "reportId" | "runId" | "fromMonth" | "months">,
  status: "running" | "confirming",
  progressNote: string,
): Promise<void> {
  await forTenant(connectionString, params.orgId, async (client, tenant) => {
    await client.query(
      `INSERT INTO sales.reports
         (org_id, report_id, run_id, created_by, report_year, from_month, month_count, status, progress_note)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)`,
      [
        tenant,
        params.reportId,
        params.runId,
        params.userId,
        Number(params.fromMonth.slice(0, 4)),
        `${params.fromMonth}-01`,
        params.months,
        status,
        progressNote,
      ],
    );
  });
}

export async function setReportProgress(connectionString: string, orgId: string, runId: string, note: string): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      "UPDATE sales.reports SET progress_note = $3, updated_at = now() WHERE org_id = $1 AND run_id = $2",
      [tenant, runId, note],
    );
  });
}

export async function markReportRunning(connectionString: string, orgId: string, runId: string, note: string): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      `UPDATE sales.reports SET status = 'running', progress_note = $3, updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status = 'confirming'`,
      [tenant, runId, note],
    );
  });
}

export async function markReportCancelled(connectionString: string, orgId: string, runId: string, reason: string): Promise<boolean> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rowCount } = await client.query(
      `UPDATE sales.reports SET status = 'cancelled', failure_reason = $3, progress_note = NULL, updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'confirming')`,
      [tenant, runId, reason.slice(0, 500)],
    );
    return Boolean(rowCount);
  });
}

export async function ordersInPeriod(connectionString: string, orgId: string, fromMonth: string, months: number): Promise<number> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rows } = await client.query<{ orders: number }>(
      `SELECT count(*)::int AS orders FROM sales.orders
       WHERE org_id = $1 AND ordered_on >= $2::date AND ordered_on < ($2::date + ($3 || ' months')::interval)`,
      [tenant, `${fromMonth}-01`, months],
    );
    return rows[0]?.orders ?? 0;
  });
}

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
  params: Pick<ReportParams, "orgId" | "userId" | "runId" | "databaseBinding" | "billingPlanId">,
  approvedBy: string,
  apply: typeof applyPublish = applyPublish,
): Promise<PublishOutcome> {
  const decision = await checkPublishAuthority(database, params, approvedBy);
  if (!decision.ok) {
    const applied = await apply(connectionString, params.orgId, params.runId, { refusal: decision.reason });
    return { applied, published: false, reason: decision.reason };
  }
  if (params.billingPlanId) {
    const stopped = planChangedAway(params.billingPlanId, await loadCompanyPlan(connectionString, params.orgId));
    if (stopped) {
      const applied = await apply(connectionString, params.orgId, params.runId, { refusal: stopped });
      return { applied, published: false, reason: stopped };
    }
  }
  const applied = await apply(connectionString, params.orgId, params.runId, { approverId: decision.approverId });
  return { applied, published: applied === "published", reason: null };
}

export async function markReportFailed(connectionString: string, orgId: string, runId: string, reason: string): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      `UPDATE sales.reports SET status = 'failed', failure_reason = $3, progress_note = NULL, updated_at = now()
       WHERE org_id = $1 AND run_id = $2 AND status IN ('running', 'confirming', 'awaiting_approval')`,
      [tenant, runId, reason.slice(0, 500)],
    );
  });
}

export const statusOutput = z.object({
  run_id: z.uuid(),
  report_id: z.uuid(),
  from_month: z.string(),
  months: z.number().int(),
  status: z.enum(statuses),
  step: z.string(),
  workflow_status: z.string(),
  summary: summarySchema.nullable(),
  failure_reason: z.string().nullable(),
  approved_by: z.string().nullable(),
  published_at: z.string().nullable(),
  progress_note: z.string().nullable(),
});

export type StatusView = z.infer<typeof statusOutput>;

export function statusView(row: ReportRow, workflowStatus: string): StatusView {
  return {
    run_id: row.run_id,
    report_id: row.report_id,
    from_month: row.from_month,
    months: row.months,
    status: row.status,
    step: stepLabels[row.status],
    workflow_status: workflowStatus,
    summary: row.summary ? summarySchema.parse(row.summary) : null,
    failure_reason: row.failure_reason,
    approved_by: row.approved_by,
    published_at: row.published_at,
    progress_note: row.progress_note,
  };
}

function describeStatus(view: StatusView): string {
  const head = `Report ${view.report_id} of ${periodWords(view.from_month, view.months)}: ${view.step.toLowerCase()}`;
  const figures = view.summary
    ? ` Revenue ${view.summary.total_revenue}, ${view.summary.order_count} orders, ${view.summary.units} units.`
    : "";
  const failed = view.failure_reason ? ` ${view.failure_reason}` : "";
  return `${head}.${figures}${failed}`;
}

export function registerReportTools(
  server: McpServer,
  identity: Pick<TenantContext, "orgId" | "userId" | "role" | "databaseBinding">,
  connectionString: string | undefined,
  workflow: ReportWorkflowBinding,
  confirmation: ReturnType<typeof createConfirmationCodec>,
  billing: BillingService,
) {
  const succeeded = <T extends Record<string, unknown>>(structuredContent: T, text: string) => ({
    content: [{ type: "text" as const, text }],
    structuredContent,
  });
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  async function startReport(
    fromMonth: string,
    months: number,
    status: "running" | "confirming",
    billingPlanId?: string,
  ): Promise<{ error: string } | { reportId: string; runId: string }> {
    if (!connectionString) return { error: "The sales database is unavailable. Try again shortly." };
    const reportId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    try {
      await createReport(connectionString, { orgId: identity.orgId, userId: identity.userId, reportId, runId, fromMonth, months }, status,
        status === "confirming" ? "Waiting for the person who asked to confirm the period." : "Reading the period's orders.");
      await runSpan("workflow.create sales.report", { "workflow.name": "sales-report", "tenant.id": identity.orgId, "report.id": reportId }, () => workflow.create({
        id: runId,
        params: {
          version: 1,
          orgId: identity.orgId,
          userId: identity.userId,
          requestId: crypto.randomUUID(),
          reportId,
          runId,
          fromMonth,
          months,
          databaseBinding: identity.databaseBinding,
          billingPlanId,
        } satisfies ReportParams,
      }));
    } catch {
      await markReportFailed(connectionString, identity.orgId, runId, "The report job could not be started.").catch(() => undefined);
      return { error: "The report could not be started. Try again shortly." } as const;
    }
    return { reportId, runId } as const;
  }

  server.registerTool("start_sales_report", {
    description:
      "Start a durable year-end sales report for your company and return a run ID straight away. The report reads that year's orders, summarises revenue by month, product and customer, then waits for a company administrator to approve it with approve_report. Call get_report_status with the run ID to follow it. This is the fallback for chat apps without MCP Tasks support. Defaults to last year.",
    inputSchema: z.object({
      year: z.number().int().min(2000).max(2100).optional(),
      confirmation_token: z.string().max(4000).optional(),
    }).strict(),
    outputSchema: z.object({ run_id: z.uuid(), report_id: z.uuid(), year: z.number().int() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
    _meta: { ui: { resourceUri: widgets.task } },
  }, async (input, ctx) => {
    const reportYear = input.year ?? new Date().getUTCFullYear() - 1;
    const charge = await chargeReport(billing, {
      months: 12, ctx, confirmation, tool: "start_sales_report", args: { ...input },
    });
    if ("result" in charge) return charge.result;
    const started = await startReport(`${reportYear}-01`, 12, "running", charge.planId);
    if ("error" in started) return failed(started.error);
    return succeeded(
      { run_id: started.runId, report_id: started.reportId, year: reportYear },
      `Report ${started.reportId} for ${reportYear} started as run ${started.runId}. Call get_report_status with this run_id to follow it; an administrator approves it with approve_report.`,
    );
  });

  server.registerTool("get_report_status", {
    description:
      "Report the progress of one of your company's sales reports: its current step, whether it is waiting for approval, any failure, and the finished summary once published. Use it after generate_sales_report or start_sales_report.",
    inputSchema: z.object({ run_id: z.uuid() }).strict(),
    outputSchema: statusOutput,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.task } },
  }, async ({ run_id }) => {
    if (!connectionString) return failed("The sales database is unavailable. Try again shortly.");
    let report: ReportRow | undefined;
    try {
      report = await loadReport(connectionString, identity.orgId, run_id);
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
    const view = statusView(report, workflowStatus);
    return succeeded(view, describeStatus(view));
  });

  server.registerTool("approve_report", {
    description:
      "Approve one of your company's sales reports that is waiting for approval, which publishes it, after the administrator types the confirmation word. Company administrators only. The server re-checks that you are still an administrator when the report publishes.",
    // No output schema: the confirmation reply is input_required, which carries no structured output.
    inputSchema: z.object({ run_id: z.uuid(), confirmation_token: z.string().max(4000).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    const { run_id } = input;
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
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "approve_report", args: input, word: "PUBLISH REPORT",
      message: `This publishes report run ${run_id} to the company. Type PUBLISH REPORT to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      const instance = await workflow.get(run_id);
      await instance.sendEvent({ type: approvalEventType, payload: { approvedBy: identity.userId } satisfies ApprovalPayload });
    } catch {
      return failed("The approval could not be delivered to the running report. Check its status and try again.");
    }
    return { content: [{ type: "text", text: `Approval sent for run ${run_id}. The report publishes after a final permission check; call get_report_status to confirm.` }], structuredContent: { run_id, sent: true as const } };
  });
}
