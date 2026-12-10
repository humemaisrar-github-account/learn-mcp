import { describe, expect, it } from "vitest";
import {
  costShareWords, decideUsage, limitMessage, limitsOf, money, needsCostConfirmation,
  periodResetsOn, planChangedAway, reportCost, usagePeriod, type CompanyPlan, type Plan,
} from "../src/billing-plans.ts";

const plan: Plan = {
  id: "free", name: "Starter", priceCents: 0,
  callsPerMonth: 100, reportUnitsPerMonth: 12, stripePriceId: null,
};
const limits = limitsOf(plan);
const empty = { period: "2026-12", calls: 0, reportUnits: 0 };
const december = Date.UTC(2026, 11, 10, 12);

describe("usage period", () => {
  it("uses the UTC month and resets on the first of the next month", () => {
    expect(usagePeriod(december)).toBe("2026-12");
    expect(usagePeriod(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe("2026-12");
    expect(periodResetsOn(december)).toBe("2027-01-01");
    expect(periodResetsOn(Date.UTC(2026, 0, 15))).toBe("2026-02-01");
  });
});

describe("decideUsage", () => {
  it("allows a call at the limit and refuses the one after it", () => {
    const atLimit = decideUsage(limits, { ...empty, calls: 100 }, { calls: 1, reportUnits: 0 }, december);
    expect(atLimit.allowed).toBe(false);
    if (atLimit.allowed) throw new Error("unreachable");
    expect(atLimit.reason).toBe("calls");
    expect(atLimit.resetsOn).toBe("2027-01-01");

    const lastOne = decideUsage(limits, { ...empty, calls: 99 }, { calls: 1, reportUnits: 0 }, december);
    expect(lastOne).toEqual({ allowed: true, period: "2026-12", calls: 100, reportUnits: 0, limits });
  });

  it("refuses report units separately from calls", () => {
    const denied = decideUsage(limits, { ...empty, calls: 5, reportUnits: 12 }, reportCost(1), december);
    expect(denied.allowed).toBe(false);
    if (denied.allowed) throw new Error("unreachable");
    expect(denied.reason).toBe("report_units");
    expect(denied.calls).toBe(5);
  });

  it("starts the count again in a new month", () => {
    const used = { period: "2026-11", calls: 100, reportUnits: 12 };
    const fresh = decideUsage(limits, used, { calls: 1, reportUnits: 0 }, december);
    expect(fresh).toEqual({ allowed: true, period: "2026-12", calls: 1, reportUnits: 0, limits });
  });

  it("never reserves report units for the call itself", () => {
    expect(reportCost(12)).toEqual({ calls: 0, reportUnits: 12 });
  });
});

describe("cost confirmation", () => {
  it("asks only when a report uses a quarter or more of the month's units", () => {
    expect(needsCostConfirmation(plan, 2)).toBe(false);
    expect(needsCostConfirmation(plan, 3)).toBe(true);
    expect(costShareWords(plan, 3)).toBe("3 of your 12 monthly report units (25%)");
  });
});

describe("planChangedAway", () => {
  const current = (patch: Partial<CompanyPlan> = {}): CompanyPlan => ({
    plan, status: "active", stripeSubscriptionId: null, lastEventCreated: 0, ...patch,
  });

  it("stops queued work when the subscription was canceled", () => {
    expect(planChangedAway("free", current({ status: "canceled" }))).toContain("canceled");
  });

  it("stops queued work when the plan changed, and lets unchanged work continue", () => {
    const pro = { ...plan, id: "pro" as const, name: "Pro", callsPerMonth: 2000, reportUnitsPerMonth: 240 };
    expect(planChangedAway("pro", current({ plan: pro }))).toBeNull();
    expect(planChangedAway("pro", current())).toContain("pro to free");
    expect(planChangedAway(undefined, current())).toBeNull();
  });
});

describe("limitMessage", () => {
  const decision = decideUsage(limits, { ...empty, calls: 100 }, { calls: 1, reportUnits: 0 }, december);
  if (decision.allowed) throw new Error("expected a refusal");

  it("gives the upgrade link in the standard listing", () => {
    const text = limitMessage(decision, { upgradeUrl: "https://server.example/billing/checkout?plan=pro", listingMode: "standard" });
    expect(text).toContain("https://server.example/billing/checkout?plan=pro");
    expect(text).toContain("resets on 2027-01-01");
  });

  it("drops the link and any promotion in the ChatGPT directory listing", () => {
    const text = limitMessage(decision, { upgradeUrl: "https://server.example/billing/checkout?plan=pro", listingMode: "chatgpt-directory" });
    expect(text).not.toContain("http");
    expect(text).toContain("Ask your company administrator");
  });
});

describe("money", () => {
  it("prints whole and fractional dollars", () => {
    expect(money(2900)).toBe("$29");
    expect(money(2950)).toBe("$29.50");
    expect(money(0)).toBe("$0");
  });
});
