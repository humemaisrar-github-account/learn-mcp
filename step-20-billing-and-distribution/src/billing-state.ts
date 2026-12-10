import { DurableObject } from "cloudflare:workers";
import { decideUsage, usagePeriod, type Cost, type Limit, type LimitDecision, type UsageCounts } from "./billing-plans.ts";

type UsageRow = { period: string; calls: number; report_units: number };

/**
 * One object per company (named org:<orgId>:billing) holds the month's counters.
 * A Durable Object runs its methods one at a time, so concurrent tool calls in
 * the same month are consumed in sequence and cannot both pass the same limit.
 */
export class BillingState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS usage (
      period TEXT PRIMARY KEY,
      calls INTEGER NOT NULL,
      report_units INTEGER NOT NULL
    )`);
  }

  usage(nowMs = Date.now()): UsageCounts {
    const period = usagePeriod(nowMs);
    const row = this.ctx.storage.sql
      .exec<UsageRow>("SELECT period, calls, report_units FROM usage WHERE period = ?", period)
      .toArray()[0];
    return row
      ? { period, calls: row.calls, reportUnits: row.report_units }
      : { period, calls: 0, reportUnits: 0 };
  }

  consume(limits: Limit, cost: Cost, nowMs = Date.now()): LimitDecision {
    const decision = decideUsage(limits, this.usage(nowMs), cost, nowMs);
    if (decision.allowed) {
      this.ctx.storage.sql.exec("DELETE FROM usage WHERE period <> ?", decision.period);
      this.ctx.storage.sql.exec(
        "INSERT INTO usage (period, calls, report_units) VALUES (?, ?, ?) " +
          "ON CONFLICT (period) DO UPDATE SET calls = excluded.calls, report_units = excluded.report_units",
        decision.period, decision.calls, decision.reportUnits,
      );
    }
    return decision;
  }
}
