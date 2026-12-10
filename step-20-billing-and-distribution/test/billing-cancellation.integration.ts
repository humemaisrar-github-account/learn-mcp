// Proves the step-20 cancellation rule end to end: a company that was canceled
// after an import was queued has the import refused at its next run-time check,
// before any order is written. Run after `npm run db:migrate`:
//
//   npm run test:billing-cancellation
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { handleImportMessage } from "../src/imports.ts";
import { loadCompanyPlan } from "../src/billing-db.ts";
import { planChangedAway } from "../src/billing-plans.ts";
import { publishReport } from "../src/reports.ts";
import { forTenant } from "../src/tenant.ts";

const owner = process.env.STEP20_SHARED_OWNER_URL ?? "";
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB ?? "";
if (!owner || !connector) throw new Error("Set the Step 20 owner and connector connection strings.");

// D1 is replaced by the two rows resolveTenantContext reads; the company is
// shared tier, and the importing user is an admin.
function authDb(role: string) {
  return {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ role, tier: "shared", database_binding: "SALES_DB" }),
      }),
    }),
  } as unknown as D1Database;
}

async function seedCompany(planId: "free" | "pro", status: "active" | "canceled") {
  const orgId = `cancel-${randomUUID()}`;
  const userId = `user-${randomUUID()}`;
  const importId = randomUUID();
  await loadCompanyPlan(connector, orgId);
  // Seeding writes customers, categories and products, which the connector
  // can only read, so the owner applies the fixture data.
  await forTenant(owner, orgId, async (client, tenant) => {
    await client.query("UPDATE sales.company_plans SET plan_id = $2, status = $3 WHERE org_id = $1", [tenant, planId, status]);
    await client.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Cancel Customer', $2, 'Karachi')", [tenant, `${userId}@example.test`]);
    await client.query("INSERT INTO sales.categories (org_id, category) VALUES ($1, 'Packaging')", [tenant]);
    await client.query("INSERT INTO sales.products (org_id, product_id, name, category, current_price) VALUES ($1, 5, 'Box', 'Packaging', 30.00)", [tenant]);
    await client.query("INSERT INTO sales.imports (org_id, import_id, created_by, total_rows) VALUES ($1, $2, $3, 2)", [tenant, importId, userId]);
    await client.query("INSERT INTO sales.import_rows (org_id, import_id, row_no) SELECT $1, $2, unnest($3::int[])", [tenant, importId, [1, 2]]);
  });
  return {
    orgId, userId, importId,
    message: {
      version: 1 as const, orgId, userId, requestId: randomUUID(), importId,
      billingPlanId: "pro",
      rows: [
        { row_no: 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "2" },
        { row_no: 2, customer_id: "1", ordered_on: "2026-12-02", product_id: "5", quantity: "1" },
      ],
    },
  };
}

async function runImport(message: unknown) {
  return handleImportMessage(
    { AUTH_DB: authDb("admin"), SALES_DB: { connectionString: connector }, ENTERPRISE_SALES_DB: undefined } as unknown as Pick<Env, "AUTH_DB" | "SALES_DB" | "ENTERPRISE_SALES_DB">,
    message,
    "learn-mcp-step-20-order-imports",
  );
}

async function importState(orgId: string, importId: string) {
  return forTenant(connector, orgId, async (client, tenant) => {
    const head = await client.query<{ refused_reason: string | null }>(
      "SELECT refused_reason FROM sales.imports WHERE org_id = $1 AND import_id = $2", [tenant, importId]);
    const rows = await client.query<{ status: string; count: number }>(
      "SELECT status, count(*)::integer AS count FROM sales.import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY status",
      [tenant, importId]);
    const orders = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM sales.orders WHERE org_id = $1", [tenant]);
    return { refusedReason: head.rows[0]?.refused_reason ?? null, rows: rows.rows, orders: orders.rows[0].count };
  });
}

// A canceled company's queued import stops at the run-time check.
{
  const company = await seedCompany("free", "canceled");
  const stopped = planChangedAway(company.message.billingPlanId, await loadCompanyPlan(connector, company.orgId));
  assert.ok(stopped && stopped.includes("canceled"), "the report's check-plan step would stop here too");

  assert.equal(await runImport(company.message), "ack");
  const state = await importState(company.orgId, company.importId);
  assert.ok(state.refusedReason?.includes("canceled"), "the import records why it stopped");
  assert.deepEqual(state.rows, [{ status: "failed", count: 2 }]);
  assert.equal(state.orders, 0, "no order was written");
  console.log("ok - a canceled company's queued import stops before writing any order");
}

// The same message on an active Pro company still runs, so the check only
// stops work whose plan went away.
{
  const company = await seedCompany("pro", "active");
  assert.equal(planChangedAway(company.message.billingPlanId, await loadCompanyPlan(connector, company.orgId)), null);
  assert.equal(await runImport(company.message), "ack");
  const state = await importState(company.orgId, company.importId);
  assert.equal(state.refusedReason, null);
  assert.deepEqual(state.rows, [{ status: "done", count: 2 }]);
  assert.equal(state.orders, 2);
  console.log("ok - an unchanged Pro company's queued import still completes");
}

// A valid approval cannot publish a report after its plan was canceled.
{
  const company = await seedCompany("pro", "active");
  const runId = randomUUID();
  await forTenant(owner, company.orgId, async (client, tenant) => {
    await client.query(
      `INSERT INTO sales.reports
         (org_id, report_id, run_id, created_by, report_year, from_month, month_count, status)
       VALUES ($1, $2, $3, $4, 2026, '2026-12-01', 1, 'awaiting_approval')`,
      [tenant, randomUUID(), runId, company.userId],
    );
    await client.query("UPDATE sales.company_plans SET plan_id = 'free', status = 'canceled' WHERE org_id = $1", [tenant]);
  });
  const outcome = await publishReport(authDb("admin"), connector, {
    orgId: company.orgId, userId: company.userId, runId, databaseBinding: "SALES_DB", billingPlanId: "pro",
  }, company.userId);
  assert.equal(outcome.applied, "refused");
  assert.equal(outcome.published, false);
  assert.match(outcome.reason ?? "", /canceled/);
  console.log("ok - a canceled company cannot publish a report after approval");
}

console.log("\nbilling cancellation tests passed.");
