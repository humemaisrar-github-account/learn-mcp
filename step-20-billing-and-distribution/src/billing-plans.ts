// Plan and usage rules for billing (step 20). These functions are pure, so the
// tool middleware, the Durable Object, the webhook and the tests all share one
// definition of a limit, a period and a plan change.

export const planIds = ["free", "pro", "team"] as const;
export type PlanId = (typeof planIds)[number];

export type Plan = {
  id: PlanId;
  name: string;
  priceCents: number;
  callsPerMonth: number;
  reportUnitsPerMonth: number;
  stripePriceId: string | null;
};

export type BillingStatus = "active" | "past_due" | "canceled";

export type CompanyPlan = {
  plan: Plan;
  status: BillingStatus;
  stripeSubscriptionId: string | null;
  lastEventCreated: number;
};

export type UsageCounts = { period: string; calls: number; reportUnits: number };

export type Limit = Pick<Plan, "callsPerMonth" | "reportUnitsPerMonth"> & { planName: string };

export type Cost = { calls: number; reportUnits: number };

export type LimitDecision =
  | { allowed: true; period: string; calls: number; reportUnits: number; limits: Limit }
  | {
      allowed: false;
      period: string;
      reason: "calls" | "report_units";
      calls: number;
      reportUnits: number;
      limits: Limit;
      resetsOn: string;
    };

/** The UTC month a call belongs to, such as 2026-12. */
export function usagePeriod(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/** The day the current month's counters reset, as YYYY-MM-DD. */
export function periodResetsOn(nowMs = Date.now()): string {
  const now = new Date(nowMs);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export function limitsOf(plan: Plan): Limit {
  return {
    callsPerMonth: plan.callsPerMonth,
    reportUnitsPerMonth: plan.reportUnitsPerMonth,
    planName: plan.name,
  };
}

/**
 * Decides one call. The Durable Object calls this while handling calls one at a
 * time, so two calls can never both read the same remaining count.
 */
export function decideUsage(limits: Limit, usage: UsageCounts, cost: Cost, nowMs = Date.now()): LimitDecision {
  const period = usagePeriod(nowMs);
  const current = usage.period === period ? usage : { period, calls: 0, reportUnits: 0 };
  if (current.calls + cost.calls > limits.callsPerMonth) {
    return {
      allowed: false, period, reason: "calls",
      calls: current.calls, reportUnits: current.reportUnits,
      limits, resetsOn: periodResetsOn(nowMs),
    };
  }
  if (current.reportUnits + cost.reportUnits > limits.reportUnitsPerMonth) {
    return {
      allowed: false, period, reason: "report_units",
      calls: current.calls, reportUnits: current.reportUnits,
      limits, resetsOn: periodResetsOn(nowMs),
    };
  }
  return {
    allowed: true, period,
    calls: current.calls + cost.calls,
    reportUnits: current.reportUnits + cost.reportUnits,
    limits,
  };
}

/** One report unit is one month of report data; the call itself is counted by the middleware. */
export function reportCost(months: number): Cost {
  return { calls: 0, reportUnits: months };
}

export const largeShare = 0.25;

/** A report that uses a quarter or more of the month's units is confirmed first. */
export function needsCostConfirmation(plan: Plan, months: number): boolean {
  return months >= plan.reportUnitsPerMonth * largeShare;
}

export function costShareWords(plan: Plan, months: number): string {
  const share = Math.min(100, Math.round((months / plan.reportUnitsPerMonth) * 100));
  return `${months} of your ${plan.reportUnitsPerMonth} monthly report units (${share}%)`;
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/**
 * The stop rule for work that was queued earlier. A report or import captures
 * the plan it started on; when that company is later downgraded or canceled,
 * the next run-time check stops the work instead of finishing at the old level.
 */
export function planChangedAway(startedPlanId: string | undefined, current: CompanyPlan): string | null {
  if (current.status === "canceled") {
    return "The company's subscription was canceled, so this queued work stopped instead of finishing on a plan the company no longer has.";
  }
  if (startedPlanId && startedPlanId !== current.plan.id) {
    return `The company's plan changed from ${startedPlanId} to ${current.plan.id} while this work waited, so it stopped instead of finishing at the old level.`;
  }
  return null;
}

/** The message a denied call returns to the model and the user. */
export function limitMessage(decision: Extract<LimitDecision, { allowed: false }>, options: {
  upgradeUrl?: string | null;
  listingMode: "standard" | "chatgpt-directory";
}): string {
  const what = decision.reason === "calls"
    ? `tool calls (${decision.calls} of ${decision.limits.callsPerMonth} used)`
    : `report units (${decision.reportUnits} of ${decision.limits.reportUnitsPerMonth} used)`;
  const head = `The ${decision.limits.planName} plan's monthly limit for ${what} is reached. It resets on ${decision.resetsOn}.`;
  if (options.listingMode === "chatgpt-directory") {
    return `${head} Ask your company administrator to change the plan.`;
  }
  return options.upgradeUrl
    ? `${head} The company administrator can upgrade here, outside the chat: ${options.upgradeUrl}`
    : `${head} The company administrator can change the plan.`;
}
