import { describe, expect, it } from "vitest";
import { monthKeys, monthsBetween, summarizeRows, type SummarySourceRow } from "../src/report-summary";
import { reportParamsSchema } from "../src/reports";

const row = (month: string, order_id: number, product: string, customer: string, quantity: number, cents: number): SummarySourceRow =>
  ({ month, order_id, product, customer, quantity, unit_price_cents: cents });

describe("summarizeRows", () => {
  it("sums revenue by month, product and customer with exact cents", () => {
    const summary = summarizeRows([
      row("2025-01", 1, "Box", "Acme", 2, 1000),
      row("2025-01", 1, "Tape", "Acme", 1, 250),
      row("2025-03", 2, "Box", "Beta", 1, 1000),
    ], "2025-01", 12);
    expect(summary.total_revenue).toBe("32.50");
    expect(summary.order_count).toBe(2);
    expect(summary.units).toBe(4);
    expect(summary.from_month).toBe("2025-01");
    expect(summary.months).toBe(12);
    expect(summary.monthly_revenue).toHaveLength(12);
    expect(summary.monthly_revenue[0]).toEqual({ month: "2025-01", revenue: "22.50" });
    expect(summary.monthly_revenue[1]).toEqual({ month: "2025-02", revenue: "0.00" });
    expect(summary.monthly_revenue[2]).toEqual({ month: "2025-03", revenue: "10.00" });
    expect(summary.top_products[0]).toEqual({ product: "Box", revenue: "30.00" });
    expect(summary.top_customers[0]).toEqual({ customer: "Acme", revenue: "22.50" });
  });

  it("covers any run of months across a year boundary", () => {
    const summary = summarizeRows([row("2026-01", 1, "Box", "Acme", 1, 500)], "2025-07", 18);
    expect(summary.monthly_revenue.map(({ month }) => month)).toEqual(monthKeys("2025-07", 18));
    expect(summary.monthly_revenue.at(-1)?.month).toBe("2026-12");
    expect(summary.date_from).toBe("2025-07-01");
    expect(summary.date_to).toBe("2026-12-31");
  });

  it("keeps the five largest groups and sorts ties by name", () => {
    const summary = summarizeRows(
      [600, 500, 400, 300, 200, 100].map((cents, index) => row("2025-05", index + 1, `P${index}`, `C${index}`, 1, cents)),
      "2025-01", 12,
    );
    expect(summary.top_products.map((entry) => entry.product)).toEqual(["P0", "P1", "P2", "P3", "P4"]);
    const tie = summarizeRows([row("2025-05", 1, "Beta", "Zed", 1, 100), row("2025-05", 2, "Alpha", "Ann", 1, 100)], "2025-01", 12);
    expect(tie.top_products.map((entry) => entry.product)).toEqual(["Alpha", "Beta"]);
    expect(tie.top_customers.map((entry) => entry.customer)).toEqual(["Ann", "Zed"]);
  });

  it("reports a period with no orders as zeroes, not an error", () => {
    const summary = summarizeRows([], "2024-01", 12);
    expect(summary.total_revenue).toBe("0.00");
    expect(summary.order_count).toBe(0);
    expect(summary.monthly_revenue.every(({ revenue }) => revenue === "0.00")).toBe(true);
    expect(summary.top_products).toEqual([]);
  });
});

describe("monthsBetween", () => {
  it("counts the months a run covers, both ends included", () => {
    expect(monthsBetween("2025-01", "2025-01")).toBe(1);
    expect(monthsBetween("2025-01", "2025-12")).toBe(12);
    expect(monthsBetween("2025-07", "2026-12")).toBe(18);
  });
});

describe("reportParamsSchema", () => {
  const base = {
    version: 1,
    orgId: "org-a",
    userId: "user-a",
    requestId: "req-a",
    reportId: "0f6f1c1e-77a6-4b3f-9a1e-2f3c5a7b9d11",
    runId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    fromMonth: "2025-01",
    months: 12,
    databaseBinding: "SALES_DB",
  };

  it("accepts the tenant envelope built from the verified company", () => {
    expect(reportParamsSchema.safeParse(base).success).toBe(true);
  });

  it("rejects an unknown database binding or an extra field", () => {
    expect(reportParamsSchema.safeParse({ ...base, databaseBinding: "OTHER_DB" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...base, orgId2: "other" }).success).toBe(false);
  });

  it("rejects a period outside 1 to 24 months or before 2000", () => {
    expect(reportParamsSchema.safeParse({ ...base, months: 0 }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...base, months: 25 }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...base, fromMonth: "1999-12" }).success).toBe(false);
  });
});
