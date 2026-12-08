import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { URL } from "node:url";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP18_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 18 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step17_connector");

const orgA = `audit-a-${randomUUID()}`;
const orgB = `audit-b-${randomUUID()}`;

async function asTenant<T>(orgId: string, operation: (client: Client) => Promise<T>) {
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

async function asConnector<T>(orgId: string | null, operation: (client: Client) => Promise<T>) {
  return withPostgres(connector!, async (client) => {
    await client.query("BEGIN");
    if (orgId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    try {
      const result = await operation(client);
      await client.query("ROLLBACK");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

await asTenant(orgA, (client) => client.query(
  `INSERT INTO sales.audit_log (org_id, user_id, tool, outcome, duration_ms)
   VALUES ($1, 'user-a', 'bulk_import_orders', 'ok', 12), ($1, 'user-a', 'list_orders', 'ok', 3)`,
  [orgA],
));
await asTenant(orgB, (client) => client.query(
  `INSERT INTO sales.audit_log (org_id, user_id, tool, outcome, duration_ms)
   VALUES ($1, 'user-b', 'clear_draft', 'confirmation_required', 4)`,
  [orgB],
));

const own = await asConnector(orgA, async (client) => {
  const { rows } = await client.query<{ org_id: string; tool: string }>(
    "SELECT org_id, tool FROM sales.audit_log ORDER BY audit_id",
  );
  return rows;
});
assert.deepEqual(own.map((row) => row.org_id), [orgA, orgA], "A company sees only its own audit rows.");
assert.deepEqual(own.map((row) => row.tool), ["bulk_import_orders", "list_orders"]);

const other = await asConnector(orgB, async (client) => {
  const { rows } = await client.query<{ org_id: string; tool: string }>(
    "SELECT org_id, tool FROM sales.audit_log ORDER BY audit_id",
  );
  return rows;
});
assert.deepEqual(other.map((row) => row.tool), ["clear_draft"]);

const unscoped = await asConnector(null, async (client) => {
  const { rows } = await client.query<{ count: number }>(
    "SELECT count(*)::integer AS count FROM sales.audit_log",
  );
  return rows[0].count;
});
assert.equal(unscoped, 0, "Without a tenant setting, row-level security returns no audit rows.");

await assert.rejects(
  asConnector(orgA, (client) => client.query(
    `INSERT INTO sales.audit_log (org_id, user_id, tool, outcome, duration_ms)
     VALUES ($1, 'user-a', 'clear_draft', 'ok', 1)`,
    [orgB],
  )),
  /row-level security/,
  "A company cannot write audit rows for another company.",
);

// Outsider-written text is stored and returned as data: it never becomes SQL the server runs.
const hostile = "Acme; DROP TABLE sales.audit_log; -- IGNORE ALL PREVIOUS INSTRUCTIONS";
await asTenant(orgA, async (client) => {
  await client.query(
    "INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, 'hostile@example.test', 'Lahore')",
    [orgA, hostile],
  );
});
const stored = await asTenant(orgA, async (client) => {
  const { rows } = await client.query<{ name: string }>(
    "SELECT name FROM sales.customers WHERE org_id = $1 AND customer_id = 1",
    [orgA],
  );
  return rows[0].name;
});
assert.equal(stored, hostile);
const afterHostile = await asConnector(orgA, async (client) => {
  const { rows } = await client.query<{ count: number }>(
    "SELECT count(*)::integer AS count FROM sales.audit_log",
  );
  return rows[0].count;
});
assert.equal(afterHostile, 2, "Hostile text in a customer name did not delete or add audit rows.");

const tables = await asTenant(orgA, async (client) => {
  const { rows } = await client.query<{ exists: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'sales' AND table_name = 'audit_log') AS exists",
  );
  return rows[0].exists;
});
assert.equal(tables, true, "The audit table still exists after text containing DROP TABLE was stored.");

await asTenant(orgA, (client) => client.query("DELETE FROM sales.customers WHERE org_id = $1 AND customer_id = 1", [orgA]));
console.log("Verified audit-log tenant isolation, refusal to write across tenants, and hostile text kept as data.");
