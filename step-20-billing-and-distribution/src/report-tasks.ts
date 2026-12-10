// A sales report as an MCP task: the Tasks extension (io.modelcontextprotocol/tasks).
//
// A chat app that says it supports Tasks gets a task handle at once from
// generate_sales_report. The task id is the Workflow run's id, and what
// tasks/get answers is read from the report's row in Neon and the Workflow
// instance, so any copy of this stateless Worker can answer it.
//
//   the report's status                       the task's status
//   running                                   working, with the step's note
//   confirming (more than 12 months)          input_required, with a form, for
//                                             the person who asked; working
//                                             for anybody else
//   awaiting_approval, published              completed: the report is the result
//   refused                                   completed, as a tool error that says why
//   failed                                    failed, with the reason
//   cancelled                                 cancelled, with the reason
//
// Every lookup is scoped to the caller's company, and a task of another
// company answers exactly as an id nobody has: "Task not found".

import {
  ElicitResultV2Schema,
  TASKS_EXTENSION_ID_V2,
  hasTaskClientCapabilityV2,
} from "@modelcontextprotocol/ext-tasks/core/v2";
import { type McpServer, ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { runSpan } from "./observability.ts";
import {
  ASKER_GONE_WHILE_WAITING,
} from "./report-workflow.ts";
import {
  loadReport,
  createReport,
  confirmationEventType,
  inReportYears,
  markReportCancelled,
  markReportFailed,
  monthPattern,
  monthsNeedingConfirmation,
  mostMonths,
  ordersInPeriod,
  periodWords,
  statusView,
  confirmationPayloadSchema,
  type ConfirmationPayload,
  type ReportRow,
  type ReportWorkflowBinding,
} from "./reports.ts";
import { monthsBetween } from "./report-summary.ts";
import { chargeReport, type BillingService } from "./billing.ts";
import type { createConfirmationCodec } from "./security.ts";
import { resolveTenantContext, type TenantContext } from "./tenant.ts";
import { widgets } from "./widget-uris.ts";

/** The extension's name, as a chat app and this server say it in their capabilities. */
export const TASKS_EXTENSION = TASKS_EXTENSION_ID_V2;
/** How often a chat app is asked to look at a report while it is made. */
export const POLL_INTERVAL_MS = 5_000;
/** How often while the task waits for a person to answer, which can take a day. */
export const POLL_WHILE_ASKING_MS = 30_000;
/** The key of the one question a report's task can ask. */
export const CONFIRM_KEY = "confirm-period";
/** The answer to an id that is not one of the caller's tasks: the extension's own words. */
export const TASK_NOT_FOUND = "Failed to retrieve task: Task not found";
/** What a task that waits for somebody else's answer says to everybody but them. */
export const WAITING_FOR_ASKER = "Waiting for the person who asked this report to confirm it.";
/** Why a report is cancelled by tasks/cancel. */
export const CANCELLED_BY_ASKER = "The person who asked for this report cancelled it.";
export const CANCELLED_BY_ADMIN = "An admin of the company cancelled this report.";
/** Why a report was cancelled because its asker left the company while it waited. */
export const ASKER_GONE = ASKER_GONE_WHILE_WAITING;

export type DetailedTask = {
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, { method: "elicitation/create"; params: Record<string, unknown> }>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

/** Whether the chat app said, in this very request, that it supports MCP Tasks. */
export function clientSupportsTasks(ctx: ServerContext | undefined): boolean {
  return hasTaskClientCapabilityV2({ _meta: ctx?.mcpReq.envelope });
}

function missingTaskCapability(): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability, "Missing required client capability", {
    requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
  });
}

function confirmationForm(row: ReportRow, orders: number) {
  return {
    method: "elicitation/create" as const,
    params: {
      mode: "form",
      message: `This sales report covers ${row.months} months, ${periodWords(row.from_month, row.months)}: ${orders.toLocaleString("en-US")} orders to read. A report of more than ${monthsNeedingConfirmation} months takes longer. Make it? If nobody answers within a day, it is cancelled.`,
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Make this report",
            description: `Yes reads all ${row.months} months. No cancels the report.`,
            default: false,
          },
        },
        required: ["confirm"],
      },
    },
  };
}

/** The task for one report, as tasks/get gives it to one viewer. */
export function taskOf(row: ReportRow, viewer: string, orders = 0): DetailedTask {
  const base = {
    taskId: row.run_id,
    createdAt: row.created_at,
    lastUpdatedAt: row.updated_at,
    ttlMs: null,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
  if (row.summary && (row.status === "awaiting_approval" || row.status === "published")) {
    const view = statusView(row, "done");
    const text = [
      `Sales report ${row.report_id} of ${periodWords(row.from_month, row.months)} is made. An admin publishes it with approve_report; get_report_status shows whether it is published.`,
      `Revenue ${row.summary.total_revenue}, ${row.summary.order_count} orders, ${row.summary.units} units.`,
    ].join("\n");
    return {
      ...base,
      status: "completed",
      statusMessage: "The report is made.",
      result: { resultType: "complete", content: [{ type: "text", text }], structuredContent: view },
    };
  }
  if (row.status === "refused") {
    const text = row.failure_reason ?? "The report was stopped without publishing.";
    return {
      ...base,
      status: "completed",
      statusMessage: text,
      result: { resultType: "complete", content: [{ type: "text", text }], structuredContent: statusView(row, "done"), isError: true },
    };
  }
  if (row.status === "failed") {
    return {
      ...base,
      status: "failed",
      statusMessage: row.failure_reason ?? "The report job failed.",
      error: { code: -32603, message: row.failure_reason ?? "The report job failed." },
    };
  }
  if (row.status === "cancelled") {
    return { ...base, status: "cancelled", statusMessage: row.failure_reason ?? "Cancelled." };
  }
  if (row.status === "confirming") {
    if (viewer !== row.created_by) {
      return { ...base, status: "working", statusMessage: WAITING_FOR_ASKER, pollIntervalMs: POLL_WHILE_ASKING_MS };
    }
    return {
      ...base,
      status: "input_required",
      statusMessage: "Waiting for you to confirm this report.",
      pollIntervalMs: POLL_WHILE_ASKING_MS,
      inputRequests: { [CONFIRM_KEY]: confirmationForm(row, orders) },
    };
  }
  return { ...base, status: "working", statusMessage: row.progress_note ?? "Reading the period's orders." };
}

/** The answer of tools/call when it makes a task: the task as it starts, without a result. */
export function createTaskResult(task: DetailedTask) {
  const { inputRequests: _questions, result: _result, error: _error, ...created } = task;
  return { resultType: "task" as const, ...created };
}

export type TaskAccess = {
  load(orgId: string, taskId: string): Promise<ReportRow | undefined>;
  isMember(orgId: string, userId: string): Promise<boolean>;
  markCancelled(orgId: string, runId: string, reason: string): Promise<boolean>;
  stopWorkflow(runId: string): Promise<void>;
  workflowStatus(runId: string): Promise<string>;
  ordersIn(orgId: string, fromMonth: string, months: number): Promise<number>;
  confirm(runId: string, payload: ConfirmationPayload): Promise<void>;
};

export function taskAccess(connectionString: string, database: D1Database, workflow: ReportWorkflowBinding): TaskAccess {
  return {
    load: (orgId, taskId) => loadReport(connectionString, orgId, taskId),
    isMember: async (orgId, userId) => Boolean(await resolveTenantContext(database, { sub: userId, org_id: orgId })),
    markCancelled: (orgId, runId, reason) => markReportCancelled(connectionString, orgId, runId, reason),
    stopWorkflow: async (runId) => {
      const instance = await workflow.get(runId);
      await instance.terminate();
    },
    workflowStatus: async (runId) => {
      try {
        const instance = await workflow.get(runId);
        return (await instance.status()).status;
      } catch {
        return "unavailable";
      }
    },
    ordersIn: (orgId, fromMonth, months) => ordersInPeriod(connectionString, orgId, fromMonth, months),
    confirm: async (runId, payload) => {
      const instance = await workflow.get(runId);
      await instance.sendEvent({ type: confirmationEventType, payload });
    },
  };
}

/** The caller's report behind a task id, or "Task not found" for anything else. */
export async function taskReport(tenant: TenantContext, taskId: string, access: Pick<TaskAccess, "load">): Promise<ReportRow> {
  const row = await access.load(tenant.orgId, taskId);
  if (!row) throw new ProtocolError(ProtocolErrorCode.InvalidParams, TASK_NOT_FOUND);
  return row;
}

async function cancelAndStop(tenant: TenantContext, row: ReportRow, access: TaskAccess, reason: string): Promise<boolean> {
  const cancelled = await access.markCancelled(tenant.orgId, row.run_id, reason);
  if (cancelled) await access.stopWorkflow(row.run_id).catch(() => undefined);
  return cancelled;
}

/**
 * The task as tasks/get gives it, as things stand now. A report waiting for a
 * person who has since left the company is cancelled there and then, so that
 * the task ends instead of waiting for an answer that can never come.
 */
export async function currentTask(tenant: TenantContext, found: ReportRow, access: TaskAccess): Promise<DetailedTask> {
  let row = found;
  if (row.status === "confirming" && !(await access.isMember(tenant.orgId, row.created_by))) {
    await cancelAndStop(tenant, row, access, ASKER_GONE);
    row = (await access.load(tenant.orgId, row.run_id)) ?? {
      ...row,
      status: "cancelled",
      failure_reason: ASKER_GONE,
      progress_note: null,
    };
  }
  const workflowStatus = row.status === "running" || row.status === "confirming"
    ? await access.workflowStatus(row.run_id)
    : "done";
  const orders = row.status === "confirming" && row.created_by === tenant.userId
    ? await access.ordersIn(tenant.orgId, row.from_month, row.months)
    : 0;
  return taskOf(row, tenant.userId, orders);
}

const taskIdParams = z.object({ taskId: z.string().min(1).max(200) });

/** Runs one tasks/* method for the caller, refusing a chat app without the extension. */
async function taskMethod<T>(method: string, tenant: TenantContext, ctx: ServerContext, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  let outcome = "ok";
  try {
    if (!clientSupportsTasks(ctx)) {
      outcome = "refused";
      throw missingTaskCapability();
    }
    return await work();
  } catch (error) {
    if (error instanceof ProtocolError) {
      if (outcome === "ok") outcome = "refused";
      throw error;
    }
    outcome = "failed";
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The task could not be answered just now.");
  } finally {
    console.log(JSON.stringify({ event: "task_call", tenant: `org:${tenant.orgId}`, user: tenant.userId, method, outcome, ms: Date.now() - started }));
  }
}

/** What an answer to the task's question says: yes, no, or the form closed without an answer. */
function answerOf(response: z.infer<typeof ElicitResultV2Schema>): ConfirmationPayload["answer"] {
  if (response.action === "cancel") return "dismissed";
  return response.action === "accept" && response.content?.confirm === true ? "yes" : "no";
}

/**
 * Registers generate_sales_report and the Tasks methods on a server, for the
 * caller a request was verified for. The step 13 tools stay on the server as
 * the fallback for chat apps without Tasks.
 */
export function registerReportTasks(
  server: McpServer,
  tenant: TenantContext,
  connectionString: string,
  workflow: ReportWorkflowBinding,
  database: D1Database,
  billing: BillingService,
  confirmation: ReturnType<typeof createConfirmationCodec>,
): void {
  const access = taskAccess(connectionString, database, workflow);
  const thisMonth = new Date().toISOString().slice(0, 7);

  server.registerTool("generate_sales_report", {
    title: "Generate a sales report of any months",
    description:
      `Make a sales report of a run of whole months, from from_month to to_month (YYYY-MM, at most ${mostMonths} months), for the signed-in user's company: its totals, each month, and the 5 best products and customers. The report is made in the background. A chat app that supports MCP Tasks gets a task to follow, which ends with the report; a report of more than ${monthsNeedingConfirmation} months first asks the user to confirm it. Any other chat app gets a run_id at once: call get_report_status with it to follow the report. Without Tasks a report covers at most ${monthsNeedingConfirmation} months (start_sales_report makes a calendar year). A finished report waits for an admin to approve it with approve_report.`,
    inputSchema: z
      .strictObject({
        from_month: z.string().regex(monthPattern, "from_month must be a month such as 2025-07, in 2000 or later.").describe("The first month of the report, such as 2025-07."),
        to_month: z.string().regex(monthPattern, "to_month must be a month such as 2026-12, in 2000 or later.").describe("The last month of the report, such as 2026-12. It may be the current month."),
        confirmation_token: z.string().max(4000).optional(),
      })
      .refine((input) => input.from_month <= input.to_month, "from_month must not come after to_month.")
      .refine((input) => inReportYears(input.from_month), "from_month must be in 2000 or later.")
      .refine((input) => monthsBetween(input.from_month, input.to_month) <= mostMonths, `A report covers at most ${mostMonths} months.`)
      .refine((input) => input.to_month <= thisMonth, "to_month cannot be in the future."),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.task } },
  }, async (input, ctx) => {
    const months = monthsBetween(input.from_month, input.to_month);
    const supportsTasks = clientSupportsTasks(ctx);
    if (!supportsTasks && months > monthsNeedingConfirmation) {
      return {
        content: [{
          type: "text" as const,
          text: `A report of more than ${monthsNeedingConfirmation} months is made only for a chat app that supports MCP Tasks, which asks the user to confirm it first. Ask for at most ${monthsNeedingConfirmation} months, or a calendar year with start_sales_report.`,
        }],
        isError: true,
      };
    }

    const charge = await chargeReport(billing, {
      months, ctx, confirmation, tool: "generate_sales_report",
      args: { from_month: input.from_month, to_month: input.to_month, confirmation_token: input.confirmation_token },
    });
    if ("result" in charge) return charge.result as unknown as { content: { type: "text"; text: string }[]; isError?: true };

    const status = months > monthsNeedingConfirmation ? "confirming" : "running";
    const reportId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    try {
      await createReport(connectionString, {
        orgId: tenant.orgId, userId: tenant.userId, reportId, runId, fromMonth: input.from_month, months,
      }, status, status === "confirming" ? "Waiting for the person who asked to confirm the period." : "Reading the period's orders.");
      await runSpan("workflow.create sales.report", { "workflow.name": "sales-report", "tenant.id": tenant.orgId, "report.id": reportId }, () => workflow.create({
        id: runId,
        params: {
          version: 1,
          orgId: tenant.orgId,
          userId: tenant.userId,
          requestId: crypto.randomUUID(),
          reportId,
          runId,
          fromMonth: input.from_month,
          months,
          databaseBinding: tenant.databaseBinding,
          billingPlanId: charge.planId,
        },
      }));
    } catch {
      await markReportFailed(connectionString, tenant.orgId, runId, "The report job could not be started.").catch(() => undefined);
      return { content: [{ type: "text" as const, text: "The report could not be started. Try again shortly." }], isError: true };
    }

    if (supportsTasks) {
      const row = await access.load(tenant.orgId, runId);
      if (!row) return { content: [{ type: "text" as const, text: "The report was started but could not be read back. Try get_report_status with its run id." }], isError: true };
      return createTaskResult(await currentTask(tenant, row, access)) as unknown as {
        content: { type: "text"; text: string }[];
        structuredContent?: Record<string, unknown>;
      };
    }

    return {
      content: [{
        type: "text" as const,
        text: `Started report ${reportId} of ${periodWords(input.from_month, months)} as run ${runId}. Call get_report_status with this run_id to see how far it has got, and read it when it is finished. An administrator approves it with approve_report.`,
      }],
      structuredContent: { run_id: runId, report_id: reportId },
    };
  });

  server.server.setRequestHandler("tasks/get", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/get", tenant, ctx, async () => currentTask(tenant, await taskReport(tenant, params.taskId, access), access)),
  );

  server.server.setRequestHandler("tasks/update", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/update", tenant, ctx, async () => {
      const responses: unknown = ctx.mcpReq.inputResponses;
      if (responses === null || typeof responses !== "object" || Array.isArray(responses)) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid params for tasks/update: inputResponses must map each question's key to its answer.");
      }
      const row = await taskReport(tenant, params.taskId, access);
      if (row.created_by !== tenant.userId) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who asked for this report can answer its question.");
      }
      const ours = (responses as Record<string, unknown>)[CONFIRM_KEY];
      if (row.status !== "confirming" || ours === undefined) return {};
      const response = ElicitResultV2Schema.safeParse(ours);
      if (!response.success) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Invalid params for tasks/update: the answer to ${CONFIRM_KEY} is not a form's answer.`);
      }
      const payload = confirmationPayloadSchema.parse({
        orgId: tenant.orgId,
        userId: tenant.userId,
        answer: answerOf(response.data),
      });
      try {
        await access.confirm(row.run_id, payload);
      } catch {
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer could not be handed to the report's job just now. Try again in a moment.");
      }
      return {};
    }),
  );

  server.server.setRequestHandler("tasks/cancel", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/cancel", tenant, ctx, async () => {
      const row = await taskReport(tenant, params.taskId, access);
      const askedForIt = row.created_by === tenant.userId;
      if (!askedForIt && tenant.role !== "admin") {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who asked for this report, or an admin of the company, can cancel it.");
      }
      if (row.status !== "running" && row.status !== "confirming") return {};
      await cancelAndStop(tenant, row, access, askedForIt ? CANCELLED_BY_ASKER : CANCELLED_BY_ADMIN);
      return {};
    }),
  );
}
