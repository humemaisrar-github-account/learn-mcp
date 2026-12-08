import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { URL } from "node:url";
import { buildYearSummary } from "../src/report-summary.ts";
import { forTenant } from "../src/tenant.ts";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP17_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 17 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step17_connector");

const orgId = `summary-${randomUUID()}`;
const rowCount = 230;

await withPostgres(owner!, async (client: Client) => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  try {
    await client.query(
      "INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Summary Customer', $2, 'Lahore')",
      [orgId, `${orgId}@example.test`],
    );
    await client.query("INSERT INTO sales.categories (org_id, category) VALUES ($1, 'Packaging')", [orgId]);
    await client.query(
      "INSERT INTO sales.products (org_id, product_id, name, category, current_price) VALUES ($1, 1, 'Box', 'Packaging', 1.50)",
      [orgId],
    );
    await client.query(
      `INSERT INTO sales.orders (org_id, order_id, ordered_on, customer_id)
       SELECT $1, g, DATE '2025-01-01' + (g % 365), 1 FROM generate_series(1, ${rowCount}) AS g`,
      [orgId],
    );
    await client.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, g, 1, 1, 1, 1.50 FROM generate_series(1, ${rowCount}) AS g`,
      [orgId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});

// 230 rows cross the 200-row page boundary, so the keyset paging runs twice.
const summary = await forTenant(connector, orgId, (client, tenant) => buildYearSummary(client, tenant, 2025));

assert.equal(summary.total_revenue, "345.00");
assert.equal(summary.order_count, rowCount);
assert.equal(summary.units, rowCount);
assert.equal(summary.monthly_revenue.length, 12);
const monthly = summary.monthly_revenue.reduce((total, entry) => total + Math.round(Number(entry.revenue) * 100), 0);
assert.equal(monthly, 34_500, "Every month's revenue adds up to the year total.");
assert.deepEqual(summary.top_products[0], { product: "Box", revenue: "345.00" });
assert.deepEqual(summary.top_customers[0], { customer: "Summary Customer", revenue: "345.00" });

const empty = await forTenant(connector, orgId, (client, tenant) => buildYearSummary(client, tenant, 2023));
assert.equal(empty.total_revenue, "0.00", "A year with no orders is an empty report, not an error.");

console.log(`Verified ${rowCount} rows across two pages, monthly totals and an empty year.`);
