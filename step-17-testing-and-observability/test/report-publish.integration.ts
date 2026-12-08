import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { URL } from "node:url";
import { applyPublish } from "../src/reports.ts";
import { forTenant } from "../src/tenant.ts";
import { withPostgres } from "../src/postgres.ts";

const owner = process.env.STEP17_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 17 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step17_connector");

const orgA = `reports-a-${randomUUID()}`;
const orgB = `reports-b-${randomUUID()}`;
const refusedRun = randomUUID();
const publishedRun = randomUUID();
const otherCompanyRun = randomUUID();

async function asOwner(orgId: string, operation: (client: Client) => Promise<void>) {
  return withPostgres(owner!, async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    try {
      await operation(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function insertWaitingReport(orgId: string, runId: string) {
  await asOwner(orgId, async (client) => {
    await client.query(
      `INSERT INTO sales.reports (org_id, report_id, run_id, created_by, report_year, from_month, month_count, status)
       VALUES ($1, $2, $3, 'starter', 2025, make_date(2025, 1, 1), 12, 'awaiting_approval')`,
      [orgId, randomUUID(), runId],
    );
  });
}

await insertWaitingReport(orgA, refusedRun);
await insertWaitingReport(orgA, publishedRun);
await insertWaitingReport(orgB, otherCompanyRun);

const refusal = "The approver is no longer a company administrator.";
assert.equal(await applyPublish(connector, orgA, refusedRun, { refusal }), "refused");
assert.equal(await applyPublish(connector, orgA, refusedRun, { refusal }), "skipped", "A repeated refusal changes nothing.");

assert.equal(await applyPublish(connector, orgA, publishedRun, { approverId: "approver-1" }), "published");
assert.equal(await applyPublish(connector, orgA, publishedRun, { approverId: "approver-1" }), "skipped", "A repeated publish changes nothing.");

const state = await forTenant(connector, orgA, async (client, orgId) => {
  const { rows } = await client.query<{
    run_id: string; status: string; failure_reason: string | null; approved_by: string | null; has_published: boolean;
  }>(
    `SELECT run_id, status, failure_reason, approved_by, published_at IS NOT NULL AS has_published
     FROM sales.reports WHERE org_id = $1 ORDER BY run_id`,
    [orgId],
  );
  return rows;
});
const refusedRow = state.find((entry) => entry.run_id === refusedRun);
const publishedRow = state.find((entry) => entry.run_id === publishedRun);
assert.equal(refusedRow?.status, "refused");
assert.equal(refusedRow?.failure_reason, refusal);
assert.equal(refusedRow?.has_published, false);
assert.equal(publishedRow?.status, "published");
assert.equal(publishedRow?.approved_by, "approver-1");
assert.equal(publishedRow?.has_published, true);

// The connector is forced through row-level security: another company's run is invisible.
const leaked = await forTenant(connector, orgB, async (client) => {
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::integer AS n FROM sales.reports WHERE run_id = $1",
    [refusedRun],
  );
  return rows[0].n;
});
assert.equal(leaked, 0, "A run from another company is not visible.");

console.log("Verified refused and published outcomes, idempotent retries and cross-company invisibility.");
