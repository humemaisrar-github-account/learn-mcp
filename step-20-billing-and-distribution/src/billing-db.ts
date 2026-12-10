import { forGlobalLookup, forTenant } from "./tenant.ts";
import type { BillingStatus, CompanyPlan, Plan, PlanId } from "./billing-plans.ts";

// All billing rows live in Neon's sales schema. Company rows are read and
// written only inside forTenant (so row-level security applies); the webhook's
// lookups go through the SECURITY DEFINER functions in migration 0020 and then
// finish with forTenant once the company is known.

const planColumns = `p.plan_id, p.name, p.price_cents, p.calls_per_month, p.report_units_per_month, p.stripe_price_id`;

type PlanRow = {
  plan_id: PlanId; name: string; price_cents: number;
  calls_per_month: number; report_units_per_month: number; stripe_price_id: string | null;
};

type CompanyPlanRow = PlanRow & {
  status: BillingStatus;
  stripe_subscription_id: string | null;
  last_event_created: string;
};

function toPlan(row: PlanRow): Plan {
  return {
    id: row.plan_id, name: row.name, priceCents: row.price_cents,
    callsPerMonth: row.calls_per_month, reportUnitsPerMonth: row.report_units_per_month,
    stripePriceId: row.stripe_price_id,
  };
}

function toCompanyPlan(row: CompanyPlanRow): CompanyPlan {
  return {
    plan: toPlan(row),
    status: row.status,
    stripeSubscriptionId: row.stripe_subscription_id,
    lastEventCreated: Number(row.last_event_created),
  };
}

export async function loadPlans(connectionString: string): Promise<Plan[]> {
  const { rows } = await forGlobalLookup(connectionString, (client) =>
    client.query<PlanRow>(`SELECT ${planColumns} FROM sales.plans p ORDER BY p.sort_order`));
  return rows.map(toPlan);
}

/** Reads a company's plan, creating the free row on first use. */
export async function loadCompanyPlan(connectionString: string, orgId: string): Promise<CompanyPlan> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      "INSERT INTO sales.company_plans (org_id, plan_id) VALUES ($1, 'free') ON CONFLICT (org_id) DO NOTHING",
      [tenant],
    );
    const { rows } = await client.query<CompanyPlanRow>(
      `SELECT ${planColumns}, c.status, c.stripe_subscription_id, c.last_event_created
       FROM sales.company_plans c JOIN sales.plans p ON p.plan_id = c.plan_id
       WHERE c.org_id = $1`,
      [tenant],
    );
    return toCompanyPlan(rows[0]);
  });
}

export async function recordCheckoutSession(
  connectionString: string,
  orgId: string,
  session: { sessionId: string; planId: PlanId; createdBy: string },
): Promise<void> {
  await forTenant(connectionString, orgId, async (client, tenant) => {
    await client.query(
      `INSERT INTO sales.checkout_sessions (session_id, org_id, plan_id, created_by)
       VALUES ($1, $2, $3, $4) ON CONFLICT (session_id) DO NOTHING`,
      [session.sessionId, tenant, session.planId, session.createdBy],
    );
  });
}

export async function hasPendingCheckout(connectionString: string, orgId: string): Promise<boolean> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rows } = await client.query<{ pending: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM sales.checkout_sessions
         WHERE org_id = $1 AND consumed_at IS NULL AND created_at > now() - interval '1 day'
       ) AS pending`,
      [tenant],
    );
    return rows[0]?.pending ?? false;
  });
}

export type CheckoutOutcome = "applied" | "stale" | "unknown_session";

/**
 * Applies checkout.session.completed. The company and plan come from the row
 * this server recorded when it created the session, never from the event's
 * metadata, so a session recorded for company A cannot change company B.
 */
export async function applyCheckoutCompleted(connectionString: string, checked: {
  sessionId: string; customerId: string | null; subscriptionId: string | null; eventCreated: number;
}): Promise<CheckoutOutcome> {
  const lookup = await forGlobalLookup(connectionString, (client) =>
    client.query<{ org_id: string; plan_id: PlanId }>(
      "SELECT org_id, plan_id FROM sales.company_for_checkout_session($1)", [checked.sessionId]));
  const found = lookup.rows[0];
  if (!found) return "unknown_session";

  return forTenant(connectionString, found.org_id, async (client, tenant) => {
    const { rowCount } = await client.query(
      `INSERT INTO sales.company_plans (org_id, plan_id, status, stripe_customer_id, stripe_subscription_id, last_event_created)
       VALUES ($1, $2, 'active', $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = excluded.plan_id,
         status = 'active',
         stripe_customer_id = coalesce(excluded.stripe_customer_id, sales.company_plans.stripe_customer_id),
         stripe_subscription_id = coalesce(excluded.stripe_subscription_id, sales.company_plans.stripe_subscription_id),
         last_event_created = excluded.last_event_created,
         updated_at = now()
       WHERE sales.company_plans.last_event_created <= excluded.last_event_created`,
      [tenant, found.plan_id, checked.customerId, checked.subscriptionId, checked.eventCreated],
    );
    if (!rowCount) return "stale";
    await client.query(
      "UPDATE sales.checkout_sessions SET consumed_at = now() WHERE org_id = $1 AND session_id = $2",
      [tenant, checked.sessionId],
    );
    return "applied";
  });
}

const statusMap: Record<string, BillingStatus> = {
  active: "active", trialing: "active",
  past_due: "past_due", unpaid: "past_due",
  canceled: "canceled", incomplete_expired: "canceled",
};

/** Maps a Stripe subscription status to the three states this server checks. */
export function billingStatus(stripeStatus: string | null): BillingStatus | null {
  return stripeStatus ? statusMap[stripeStatus] ?? null : null;
}

export type SubscriptionOutcome = "applied" | "stale" | "unknown_subscription";

/**
 * Applies customer.subscription.updated / .deleted. A canceled subscription
 * moves the company to the free plan, so queued work stops at its next check.
 */
export async function applySubscriptionEvent(connectionString: string, checked: {
  subscriptionId: string; status: BillingStatus; planId: PlanId | null; customerId: string | null; eventCreated: number;
}): Promise<SubscriptionOutcome> {
  const lookup = await forGlobalLookup(connectionString, (client) =>
    client.query<{ company_for_stripe_subscription: string | null }>(
      "SELECT sales.company_for_stripe_subscription($1) AS company_for_stripe_subscription", [checked.subscriptionId]));
  const orgId = lookup.rows[0]?.company_for_stripe_subscription ?? null;
  if (!orgId) return "unknown_subscription";

  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rowCount } = await client.query(
      `UPDATE sales.company_plans SET
         plan_id = coalesce($2, plan_id),
         status = $3,
         stripe_customer_id = coalesce($4, stripe_customer_id),
         last_event_created = $5,
         updated_at = now()
       WHERE org_id = $1 AND last_event_created <= $5`,
      [tenant, checked.status === "canceled" ? "free" : checked.planId, checked.status, checked.customerId, checked.eventCreated],
    );
    return rowCount ? "applied" : "stale";
  });
}

/** The plan whose Stripe price a subscription is on, if any. */
export async function planIdForPrice(connectionString: string, priceId: string | null): Promise<PlanId | null> {
  if (!priceId) return null;
  const { rows } = await forGlobalLookup(connectionString, (client) =>
    client.query<{ plan_id: PlanId }>("SELECT plan_id FROM sales.plans WHERE stripe_price_id = $1", [priceId]));
  return rows[0]?.plan_id ?? null;
}

export async function claimStripeEvent(connectionString: string, event: {
  id: string; type: string; created: number;
}): Promise<boolean> {
  const { rows } = await forGlobalLookup(connectionString, (client) =>
    client.query<{ claimed: boolean }>(
      "SELECT sales.claim_stripe_event($1, $2, $3) AS claimed", [event.id, event.type, event.created]));
  return rows[0]?.claimed === true;
}

export async function finishStripeEvent(connectionString: string, eventId: string, outcome: string): Promise<void> {
  await forGlobalLookup(connectionString, (client) =>
    client.query("SELECT sales.finish_stripe_event($1, $2)", [eventId, outcome]));
}

export async function releaseStripeEvent(connectionString: string, eventId: string): Promise<void> {
  await forGlobalLookup(connectionString, (client) =>
    client.query("SELECT sales.release_stripe_event($1)", [eventId]));
}
