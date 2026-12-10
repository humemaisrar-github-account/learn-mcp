import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import {
  ASKER_GONE,
  CONFIRM_KEY,
  TASK_NOT_FOUND,
  createTaskResult,
  currentTask,
  taskOf,
  taskReport,
  type TaskAccess,
} from "../src/report-tasks";
import type { ReportRow } from "../src/reports";
import type { TenantContext } from "../src/tenant";

const tenant: TenantContext = { orgId: "org-a", userId: "user-a", role: "member", tier: "shared", databaseBinding: "SALES_DB" };

function report(overrides: Partial<ReportRow> = {}): ReportRow {
  return {
    report_id: "0f6f1c1e-77a6-4b3f-9a1e-2f3c5a7b9d11",
    run_id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    created_by: "user-a",
    from_month: "2025-07",
    months: 18,
    status: "confirming",
    summary: null,
    failure_reason: null,
    approved_by: null,
    published_at: null,
    progress_note: "Waiting for the person who asked to confirm the period.",
    created_at: "2026-12-06T10:00:00.000Z",
    updated_at: "2026-12-06T10:00:05.000Z",
    ...overrides,
  };
}

function access(overrides: Partial<TaskAccess> = {}): TaskAccess {
  return {
    load: vi.fn(async () => report()),
    isMember: vi.fn(async () => true),
    markCancelled: vi.fn(async () => true),
    stopWorkflow: vi.fn(async () => undefined),
    workflowStatus: vi.fn(async () => "waiting"),
    ordersIn: vi.fn(async () => 1234),
    confirm: vi.fn(async () => undefined),
    ...overrides,
  };
}

const summary = {
  from_month: "2025-07",
  months: 18,
  date_from: "2025-07-01",
  date_to: "2026-12-31",
  total_revenue: "93166.00",
  order_count: 365,
  units: 1298,
  monthly_revenue: [{ month: "2025-07", revenue: "100.00" }],
  top_products: [{ product: "Box", revenue: "100.00" }],
  top_customers: [{ customer: "Acme", revenue: "100.00" }],
};

describe("the task for a report", () => {
  it("asks only the person who asked to confirm a long period", async () => {
    const asked = taskOf(report(), "user-a", 1234);
    expect(asked).toMatchObject({ status: "input_required", taskId: report().run_id, ttlMs: null });
    expect(asked.inputRequests?.[CONFIRM_KEY]?.method).toBe("elicitation/create");
    expect(JSON.stringify(asked.inputRequests)).toContain("1,234 orders");

    const other = taskOf(report(), "user-b", 0);
    expect(other.status).toBe("working");
    expect(other.statusMessage).toContain("Waiting for the person who asked");
  });

  it("gives a made report as the completed task's result", () => {
    const made = taskOf(report({ status: "awaiting_approval", summary }), "user-a");
    expect(made.status).toBe("completed");
    expect(made.result).toMatchObject({ resultType: "complete" });
    expect((made.result?.structuredContent as { summary: typeof summary }).summary.total_revenue).toBe("93166.00");
  });

  it("ends a failed job as a failed task, and a cancelled one as cancelled", () => {
    expect(taskOf(report({ status: "failed", failure_reason: "The job failed." }), "user-a")).toMatchObject({
      status: "failed",
      error: { code: -32603, message: "The job failed." },
    });
    expect(taskOf(report({ status: "cancelled", failure_reason: "Cancelled by its asker." }), "user-a")).toMatchObject({
      status: "cancelled",
      statusMessage: "Cancelled by its asker.",
    });
  });

  it("returns the task handle without its question or result", () => {
    const created = createTaskResult(taskOf(report(), "user-a", 10));
    expect(created).toMatchObject({ resultType: "task", status: "input_required", taskId: report().run_id });
    expect("inputRequests" in created).toBe(false);
    expect("result" in created).toBe(false);
  });
});

describe("a task id from another company", () => {
  it("looks exactly like an id nobody has, for tasks/get and tasks/cancel", async () => {
    const missing = access({ load: vi.fn(async () => undefined) });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(taskReport(tenant, "foreign-task-id", missing)).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams,
        message: TASK_NOT_FOUND,
      });
    }
    expect(await taskReport(tenant, "foreign-task-id", missing).catch((error: ProtocolError) => error.message)).toBe(TASK_NOT_FOUND);
  });
});

describe("a person removed while their task waits", () => {
  it("cancels the task and stops its Workflow run instead of continuing", async () => {
    const deps = access({
      isMember: vi.fn(async () => false),
      load: vi.fn(async () => report({ status: "cancelled", failure_reason: ASKER_GONE })),
    });
    const task = await currentTask(tenant, report(), deps);
    expect(task).toMatchObject({ status: "cancelled", statusMessage: ASKER_GONE });
    expect(deps.markCancelled).toHaveBeenCalledWith(tenant.orgId, report().run_id, ASKER_GONE);
    expect(deps.stopWorkflow).toHaveBeenCalledWith(report().run_id);
  });

  it("does not cancel a task whose asker is still a member", async () => {
    const deps = access();
    const task = await currentTask(tenant, report(), deps);
    expect(task.status).toBe("input_required");
    expect(deps.markCancelled).not.toHaveBeenCalled();
  });
});
