import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { URL } from "node:url";
import { handleImportMessage } from "../src/imports.ts";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP12_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 12 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step12_connector");

const orgId = `authority-${randomUUID()}`;
const userId = `user-${randomUUID()}`;
const imported = randomUUID();
const deadLettered = randomUUID();
const demoted = randomUUID();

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
  await client.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Authority Customer', $2, 'Lahore')", [orgId, `${userId}@example.test`]);
  await client.query("INSERT INTO sales.categories (org_id, category) VALUES ($1, 'Pantry')", [orgId]);
  await client.query("INSERT INTO sales.products (org_id, product_id, name, category, current_price) VALUES ($1, 7, 'Tea', 'Pantry', 12.00)", [orgId]);
  await client.query("INSERT INTO sales.imports (org_id, import_id, created_by, total_rows) VALUES ($1, $2, $3, 2), ($1, $4, $3, 1), ($1, $5, $3, 2)", [orgId, imported, userId, deadLettered, demoted]);
  await client.query("INSERT INTO sales.import_rows (org_id, import_id, row_no) VALUES ($1, $2, 1), ($1, $2, 2), ($1, $3, 1), ($1, $4, 1), ($1, $4, 2)", [orgId, imported, deadLettered, demoted]);
});

// The D1 membership lookup is faked here because Node cannot open D1; the real D1 path is
// covered by test/tenancy/tenant-routing.test.ts, which deletes a member and expects null.
let memberPresent = true;
let demoteOnLookup = Infinity;
let membershipLookups = 0;
const database = {
  prepare(sql: string) {
    return {
      bind(..._args: unknown[]) {
        return {
          first: async () => {
            if (sql.includes("FROM member")) {
              return memberPresent ? { role: ++membershipLookups >= demoteOnLookup ? "member" : "admin", tier: "shared", database_binding: "SALES_DB" } : null;
            }
            if (sql.includes("FROM tenants")) return { database_binding: "SALES_DB" };
            return null;
          },
        };
      },
    };
  },
} as unknown as D1Database;
const bindings = {
  AUTH_DB: database,
  SALES_DB: { connectionString: connector },
  ENTERPRISE_SALES_DB: { connectionString: connector },
} as unknown as Parameters<typeof handleImportMessage>[0];

const batch = (importId: string, rowNo: number) => ({
  version: 1, orgId, userId, requestId: randomUUID(), importId,
  rows: [{ row_no: rowNo, customer_id: "1", ordered_on: "2026-12-05", product_id: "7", quantity: "1" }],
});

assert.equal(await handleImportMessage(bindings, batch(imported, 1), "learn-mcp-step-12-order-imports"), "ack");
memberPresent = false;
assert.equal(await handleImportMessage(bindings, batch(imported, 2), "learn-mcp-step-12-order-imports"), "ack");
assert.equal(await handleImportMessage(bindings, batch(deadLettered, 1), "learn-mcp-step-12-order-imports-dlq"), "ack");
memberPresent = true;
membershipLookups = 0;
demoteOnLookup = 3;
const demotionBatch = batch(demoted, 1);
demotionBatch.rows.push(batch(demoted, 2).rows[0]);
assert.equal(await handleImportMessage(bindings, demotionBatch, "learn-mcp-step-12-order-imports"), "ack");

const state = await asTenant(async (client) => {
  const orders = await client.query<{ count: number }>("SELECT count(*)::integer AS count FROM sales.orders WHERE org_id = $1", [orgId]);
  const rows = await client.query<{ import_id: string; row_no: number; status: string; error: string | null }>(
    "SELECT import_id, row_no, status, error FROM sales.import_rows WHERE org_id = $1 ORDER BY import_id, row_no", [orgId],
  );
  const imports = await client.query<{ import_id: string; refused_reason: string | null }>(
    "SELECT import_id, refused_reason FROM sales.imports WHERE org_id = $1 ORDER BY import_id", [orgId],
  );
  return { orders: orders.rows[0].count, rows: rows.rows, imports: imports.rows };
});

assert.equal(state.orders, 2, "Only the rows written before removal or demotion became orders.");
const byImport = (id: string) => state.rows.filter((row) => row.import_id === id).sort((a, b) => a.row_no - b.row_no);
assert.deepEqual(byImport(imported).map((row) => row.status), ["done", "failed"]);
assert.match(byImport(imported)[1].error ?? "", /no longer a member/);
assert.match(state.imports.find((entry) => entry.import_id === imported)?.refused_reason ?? "", /no longer a member/);
assert.deepEqual(byImport(deadLettered).map((row) => row.status), ["failed"]);
assert.match(byImport(deadLettered)[0].error ?? "", /retried too many times/);
assert.deepEqual(byImport(demoted).map((row) => row.status), ["done", "failed"]);
assert.match(byImport(demoted)[1].error ?? "", /no longer a company administrator/);
console.log("Verified removal between batches, demotion within a batch, and dead-letter handling.");
