import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Limit } from "../src/billing-plans.ts";

const limits: Limit = { callsPerMonth: 10, reportUnitsPerMonth: 12, planName: "Starter" };
const name = () => `org:billing-${crypto.randomUUID()}:billing`;

describe("BillingState", () => {
  it("lets exactly the limit pass when twenty calls arrive at once", async () => {
    const state = env.BILLING.getByName(name());
    const decisions = await Promise.all(
      Array.from({ length: 20 }, () => state.consume(limits, { calls: 1, reportUnits: 0 })),
    );
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(10);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(10);
    expect((await state.usage()).calls).toBe(10);
  });

  it("keeps each company's counters in its own object", async () => {
    const alpha = env.BILLING.getByName(`org:alpha-${crypto.randomUUID()}:billing`);
    const beta = env.BILLING.getByName(`org:beta-${crypto.randomUUID()}:billing`);
    for (let call = 0; call < 10; call += 1) expect((await alpha.consume(limits, { calls: 1, reportUnits: 0 })).allowed).toBe(true);
    expect((await alpha.consume(limits, { calls: 1, reportUnits: 0 })).allowed).toBe(false);
    expect((await beta.consume(limits, { calls: 1, reportUnits: 0 })).allowed).toBe(true);
    expect((await beta.usage()).calls).toBe(1);
  });

  it("starts the counters again in a new month", async () => {
    const state = env.BILLING.getByName(name());
    const november = Date.UTC(2026, 10, 20);
    const december = Date.UTC(2026, 11, 5);
    for (let call = 0; call < 10; call += 1) await state.consume(limits, { calls: 1, reportUnits: 0 }, november);
    expect((await state.consume(limits, { calls: 1, reportUnits: 0 }, november)).allowed).toBe(false);
    expect(await state.usage(november)).toEqual({ period: "2026-11", calls: 10, reportUnits: 0 });
    expect(await state.usage(december)).toEqual({ period: "2026-12", calls: 0, reportUnits: 0 });
    expect((await state.consume(limits, { calls: 1, reportUnits: 0 }, december)).allowed).toBe(true);
  });

  it("counts report units and calls against the same month", async () => {
    const state = env.BILLING.getByName(name());
    expect((await state.consume(limits, { calls: 1, reportUnits: 12 })).allowed).toBe(true);
    const denied = await state.consume(limits, { calls: 1, reportUnits: 1 });
    expect(denied.allowed).toBe(false);
    if (denied.allowed) throw new Error("unreachable");
    expect(denied.reason).toBe("report_units");
    expect(await state.usage()).toMatchObject({ calls: 1, reportUnits: 12 });
  });
});
