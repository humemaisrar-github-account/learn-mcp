import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readPlaybook } from "../src/company-playbook.ts";
import { companySkillPath, companySkills, sharedSkillPath } from "../src/skills.ts";
import { forTenant } from "../src/tenant.ts";

const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(connector, "Configure the Step 10 development connector before testing.");
assert.equal(new URL(connector).username, "stockroom_step10_connector");

const companyUri = `skill://${companySkillPath}/SKILL.md`;
const sharedUri = `skill://${sharedSkillPath}/SKILL.md`;
// Fresh company IDs keep the check away from the demo data. The connector role has no DELETE grant,
// so these rows stay behind; they are invisible to every other company through row-level security.
const tenantA = `skills-${randomUUID()}`;
const tenantB = `skills-${randomUUID()}`;
const empty = `skills-${randomUUID()}`;

const targets = {
  [tenantA]: "Tenant A: sell 5,000,000 PKR this quarter.",
  [tenantB]: "Tenant B: sell 900,000 AED in Q3.",
};

for (const [orgId, salesTarget] of Object.entries(targets)) {
  await forTenant(connector, orgId, async (client, scopedOrgId) => {
    await client.query(
      `INSERT INTO sales.company_playbook (org_id, sales_target, product_terms, sign_off)
       VALUES ($1, $2, $3, $4)`,
      [scopedOrgId, salesTarget, "Net 30 for wholesale.", "Prepared by the Stockroom sales team."],
    );
  });
}

const catalogFor = (orgId: string) => companySkills(async () => ({
  name: `Skills test ${orgId.slice(-4)}`,
  playbook: await readPlaybook(connector, orgId),
}));

const a = catalogFor(tenantA);
const b = catalogFor(tenantB);
const none = catalogFor(empty);

// Each company's list carries the shared skill and its own playbook only.
const listed = async (source: ReturnType<typeof catalogFor>) => (await source.list()).skills.map((skill) => skill.uri);
assert.deepEqual(await listed(a), [sharedUri, companyUri]);
assert.deepEqual(await listed(b), [sharedUri, companyUri]);
assert.deepEqual(await listed(none), [sharedUri], "a company without a playbook sees only the shared skill");

// skills/get: one entry, and its digest is that company's own.
const entryA = await a.get(companyUri);
const entryB = await b.get(companyUri);
assert.ok(entryA && entryB);
assert.notDeepEqual(entryA.resources, entryB.resources, "each company's file digests differ");
assert.equal(await none.get(companyUri), undefined);

// resources/read: only that company's bytes, and they match the digest skills/list published.
const textA = await a.read(companyUri);
const textB = await b.read(companyUri);
assert.ok(textA && "text" in textA && textB && "text" in textB);
assert.ok(textA.text.includes(targets[tenantA]));
assert.ok(!textA.text.includes(targets[tenantB]), "tenant A's skill must not carry tenant B's target");
assert.ok(textB.text.includes(targets[tenantB]));
assert.ok(!textB.text.includes(targets[tenantA]));
assert.equal(await none.read(companyUri), undefined);

// The bytes resources/read returns hash to the digest skills/list published. A client compares the
// two before it trusts the text, so the two must come from the same row.
assert.ok(Array.isArray(entryA.resources));
const digest = entryA.resources.find((resource) => resource.uri === companyUri)?.digest;
assert.equal(digest, `sha256:${createHash("sha256").update(textA.text, "utf8").digest("hex")}`);

// An admin's edit changes the text and therefore the digest, so the client asks for approval again.
await forTenant(connector, tenantA, async (client, scopedOrgId) => {
  await client.query("UPDATE sales.company_playbook SET sales_target = $1, updated_at = now() WHERE org_id = $2",
    ["Tenant A: sell 7,000,000 PKR this quarter.", scopedOrgId]);
});
const edited = await catalogFor(tenantA).get(companyUri);
assert.notDeepEqual(edited?.resources, entryA.resources, "an edited playbook changes the file digest");
const editedText = await catalogFor(tenantA).read(companyUri);
assert.ok(editedText && "text" in editedText && editedText.text.includes("7,000,000 PKR"));

// The shared skill is byte-identical for both companies, so it can leak nothing.
const sharedA = await a.read(`skill://${sharedSkillPath}/references/review-shape.md`);
const sharedB = await b.read(`skill://${sharedSkillPath}/references/review-shape.md`);
assert.deepEqual(sharedA, sharedB);

// Proof that the database, not just the code, keeps the tenants apart: with tenant A's context set,
// a query for tenant B's row returns nothing.
const crossTenant = await forTenant(connector, tenantA, async (client) =>
  (await client.query("SELECT org_id FROM sales.company_playbook WHERE org_id = $1", [tenantB])).rows);
assert.deepEqual(crossTenant, []);

console.log("Skills isolation checks passed with the Neon dev connector.");
