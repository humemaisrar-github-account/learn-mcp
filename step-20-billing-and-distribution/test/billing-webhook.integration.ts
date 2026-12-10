// Billing attack tests against a real Neon branch (step 20). Run after
// `npm run db:migrate` with .env.migrations and .dev.vars present:
//
//   npm run test:billing
//
// Set the Step 20 owner and connector connection strings before running.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { handleBillingRequest, type BillingHttpOptions } from "../src/billing.ts";
import { loadCompanyPlan, recordCheckoutSession } from "../src/billing-db.ts";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP20_SHARED_OWNER_URL ?? "";
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB ?? "";
if (!owner || !connector) throw new Error("Set the Step 20 owner and connector connection strings.");

const webhookSecret = "whsec_step20_attack_test";
const run = randomUUID().slice(0, 8);
const customerId = `cus_test_${run}`;
const subscriptionId = `sub_test_${run}`;

const options = {
  auth: {} as BillingHttpOptions["auth"],
  database: {} as BillingHttpOptions["database"],
  bindings: { SALES_DB: { connectionString: connector }, ENTERPRISE_SALES_DB: undefined } as unknown as BillingHttpOptions["bindings"],
  stripeSecretKey: undefined,
  stripeWebhookSecret: webhookSecret,
  origin: "https://learn-mcp-step-20.example",
  confirmationKey: "test-confirmation-key",
} as BillingHttpOptions;

function signature(raw: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const digest = createHmac("sha256", webhookSecret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

async function deliver(event: Record<string, unknown>, optionsOverride: Partial<BillingHttpOptions> = {}) {
  const raw = JSON.stringify(event);
  const request = new Request("https://learn-mcp-step-20.example/stripe/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature(raw) },
    body: raw,
  });
  const response = await handleBillingRequest(request, { ...options, ...optionsOverride });
  assert.ok(response, "the webhook route must answer");
  return response;
}

function checkoutEvent(id: string, created: number, sessionId: string, metadata: Record<string, unknown>) {
  return {
    id, type: "checkout.session.completed", created,
    data: { object: { id: sessionId, customer: customerId, subscription: subscriptionId, metadata } },
  };
}

function subscriptionEvent(id: string, created: number, type: string, price: string, status = "active") {
  return {
    id, type, created,
    data: { object: { id: subscriptionId, customer: customerId, status, items: { data: [{ price: { id: price } }] } } },
  };
}

async function ownerQuery(sql: string, params: unknown[] = []) {
  return withPostgres(owner!, (client) => client.query(sql, params));
}

// Distinct company IDs per run; both start on the free plan.
const orgA = `billing-a-${randomUUID()}`;
const orgB = `billing-b-${randomUUID()}`;
const sessionA = `cs_test_a_${randomUUID()}`;
const userId = `user-${randomUUID()}`;

await loadCompanyPlan(connector, orgA);
await loadCompanyPlan(connector, orgB);
const catalog = await ownerQuery("SELECT plan_id, stripe_price_id FROM sales.plans WHERE plan_id IN ('pro', 'team')");
const proPrice = catalog.rows.find((row) => row.plan_id === "pro")?.stripe_price_id;
const teamPrice = catalog.rows.find((row) => row.plan_id === "team")?.stripe_price_id;
assert.ok(proPrice && teamPrice && proPrice !== teamPrice, "Configure the Step 20 Stripe test prices before running billing integration tests.");
await recordCheckoutSession(connector, orgA, { sessionId: sessionA, planId: "pro", createdBy: userId });

// 1. A body changed after signing is refused outright.
{
  const raw = JSON.stringify(checkoutEvent(`evt_tamper_${run}`, 1_000, sessionA, {}));
  const request = new Request("https://learn-mcp-step-20.example/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": signature(raw) },
    body: raw.replace(customerId, "cus_tampered"),
  });
  const response = await handleBillingRequest(request, options);
  assert.equal(response?.status, 400);
  assert.equal((await loadCompanyPlan(connector, orgA)).plan.id, "free");
  console.log("ok - an unsigned or altered webhook body is refused");
}

// 2. A session recorded for company A cannot change company B, even when the
// event metadata names B. The company comes only from the stored session row.
{
  const response = await deliver(checkoutEvent(`evt_checkout_${run}`, 2_000, sessionA, {
    org_id: orgB, plan_id: "team",
  }));
  assert.equal(response.status, 200);
  const planA = await loadCompanyPlan(connector, orgA);
  const planB = await loadCompanyPlan(connector, orgB);
  assert.equal(planA.plan.id, "pro", "company A gets the plan its session recorded");
  assert.equal(planA.status, "active");
  assert.equal(planA.stripeSubscriptionId, subscriptionId);
  assert.equal(planB.plan.id, "free", "company B is untouched by metadata naming it");
  console.log("ok - a session for company A cannot change company B through metadata");
}

// 3. The same event delivered twice is applied once.
{
  const event = checkoutEvent(`evt_duplicate_${run}`, 2_100, sessionA, {});
  assert.equal((await deliver(event)).status, 200);
  assert.equal((await deliver(event)).status, 200);
  const rows = await ownerQuery("SELECT outcome FROM sales.stripe_events WHERE event_id = $1", [event.id]);
  assert.equal(rows.rowCount, 1, "one stored claim for one event id");
  const plan = await loadCompanyPlan(connector, orgA);
  assert.equal(plan.lastEventCreated, 2_000, "the duplicate never applied a second change");
  console.log("ok - a duplicate event id is claimed once and never reapplied");
}

// 4. An older event that arrives late does not undo a newer one.
{
  assert.equal((await deliver(subscriptionEvent(`evt_newer_${run}`, 2_500, "customer.subscription.updated", teamPrice))).status, 200);
  assert.equal((await loadCompanyPlan(connector, orgA)).plan.id, "team");

  assert.equal((await deliver(subscriptionEvent(`evt_older_${run}`, 2_400, "customer.subscription.updated", proPrice))).status, 200);
  const plan = await loadCompanyPlan(connector, orgA);
  assert.equal(plan.plan.id, "team", "the late, older event changed nothing");
  assert.equal(plan.lastEventCreated, 2_500);
  const stale = await ownerQuery("SELECT outcome FROM sales.stripe_events WHERE event_id = $1", [`evt_older_${run}`]);
  assert.equal(stale.rows[0]?.outcome, "stale");
  console.log("ok - an older event arriving after a newer one does not undo it");
}

// 5. An event for a session this server never recorded changes nothing.
{
  const response = await deliver(checkoutEvent(`evt_unknown_${run}`, 2_600, `cs_never_recorded_${run}`, {}));
  assert.equal(response.status, 200);
  assert.equal((await loadCompanyPlan(connector, orgA)).plan.id, "team");
  console.log("ok - a checkout event for an unrecorded session changes no plan");
}

// 6. A cancellation moves the company to the free plan, so queued work stops
// at its next run-time check (proved end to end in test/billing-cancellation).
{
  assert.equal((await deliver(subscriptionEvent(`evt_cancel_${run}`, 2_700, "customer.subscription.deleted", teamPrice, "canceled"))).status, 200);
  const plan = await loadCompanyPlan(connector, orgA);
  assert.equal(plan.status, "canceled");
  assert.equal(plan.plan.id, "free");
  console.log("ok - a canceled subscription returns the company to the free plan");
}

console.log(`\nbilling webhook attack tests passed for ${orgA} and ${orgB}.`);
