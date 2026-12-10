import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { URL } from "node:url";
import { consumeImportMessage, importMessageSchema, type ImportMessage } from "../src/imports.ts";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP19_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 19 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step17_connector");

const orgId = `imports-${randomUUID()}`;
const userId = `user-${randomUUID()}`;
const importId = randomUUID();

async function asTenant<T>(operation: (client: Client) => Promise<T>) {
  return withPostgres(owner!, async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    try {
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

await asTenant(async (client) => {
  await client.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Import Customer', $2, 'Karachi')", [orgId, `${userId}@example.test`]);
  await client.query("INSERT INTO sales.categories (org_id, category) VALUES ($1, 'Packaging')", [orgId]);
  await client.query("INSERT INTO sales.products (org_id, product_id, name, category, current_price) VALUES ($1, 5, 'Box', 'Packaging', 30.00)", [orgId]);
  await client.query("INSERT INTO sales.imports (org_id, import_id, created_by, total_rows) VALUES ($1, $2, $3, 4)", [orgId, importId, userId]);
  await client.query("INSERT INTO sales.import_rows (org_id, import_id, row_no) SELECT $1, $2, unnest($3::int[])", [orgId, importId, [1, 2, 3, 4]]);
});

const message: ImportMessage = importMessageSchema.parse({
  version: 1, orgId, userId, requestId: randomUUID(), importId,
  rows: [
    { row_no: 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "2" },
    { row_no: 2, customer_id: "9999", ordered_on: "2026-12-02", product_id: "5", quantity: "1" },
    { row_no: 3, customer_id: "1", ordered_on: "2026-13-40", product_id: "5", quantity: "1" },
    { row_no: 4, customer_id: "1", ordered_on: "2026-12-04", product_id: "5", quantity: "0" },
  ],
});

const first = await consumeImportMessage(connector, message);
assert.deepEqual(first, { done: 1, failed: 3 }, "One row is written and three bad rows are reported.");

// At-least-once delivery: the same batch arrives again and must change nothing.
const duplicate = await consumeImportMessage(connector, message);
assert.deepEqual(duplicate, { done: 0, failed: 0 }, "A repeated delivery wrote nothing.");

const state = await asTenant(async (client) => {
  const orders = await client.query<{ count: number }>("SELECT count(*)::integer AS count FROM sales.orders WHERE org_id = $1", [orgId]);
  const rows = await client.query<{ row_no: number; status: string; order_id: number | null; error: string | null }>(
    "SELECT row_no, status, order_id, error FROM sales.import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_no", [orgId, importId],
  );
  return { orders: orders.rows[0].count, rows: rows.rows };
});

assert.equal(state.orders, 1, "A repeated delivery created no duplicate order.");
assert.deepEqual(state.rows.map((row) => row.status), ["done", "failed", "failed", "failed"]);
assert.equal(state.rows[0].order_id, 1);
assert.match(state.rows[1].error ?? "", /Customer or product not found/);
assert.match(state.rows[2].error ?? "", /ordered_on is invalid/);
assert.match(state.rows[3].error ?? "", /quantity is invalid/);
console.log("Verified row outcomes, per-row errors and idempotent duplicate delivery.");
