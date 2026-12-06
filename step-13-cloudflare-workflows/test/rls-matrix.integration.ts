import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP13_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 13 shared owner and connector connection strings.");
const ownerUrl = new URL(owner);
const connectorUrl = new URL(connector);
assert.equal(ownerUrl.host, connectorUrl.host);
assert.equal(ownerUrl.pathname, connectorUrl.pathname);
assert.notEqual(ownerUrl.username, connectorUrl.username);
assert.equal(connectorUrl.username, "stockroom_step13_connector");

const sql = await readFile(new URL("./rls-matrix.sql", import.meta.url), "utf8");
const [ownerCheck, connectorCheck] = sql.split("-- CONNECTOR SECTION");
await withPostgres(owner, async (client) => { await client.query(ownerCheck); });
await withPostgres(connector, async (client) => {
  await client.query(connectorCheck);
  const orderCount = async () => {
    const { rows } = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM sales.orders WHERE org_id = $1", ["stockroom-demo"],
    );
    return rows[0].count;
  };
  const expectDemoRows = async () => assert.ok(await orderCount() > 0, "Expected company rows; the query may be outside forTenant.");
  await assert.rejects(expectDemoRows, /outside forTenant/);
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", ["stockroom-demo"]);
  await expectDemoRows();
  await client.query("ROLLBACK");
  await assert.rejects(expectDemoRows, /outside forTenant/);
});
console.log("RLS matrix passed with separate owner and connector logins.");
