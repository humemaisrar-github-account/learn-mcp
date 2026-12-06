import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { URL } from 'node:url';
import { z } from "zod";
import { companyKeys, retrievalTarget, scriptEmbedder } from "./retrieval-config.ts";
import { policyQuery, requestedProductCode, searchPolicies, searchProducts, similarityFloor } from "../src/retrieval.ts";
import { vectorValue } from "../src/embeddings.ts";
import { forTenant } from "../src/tenant.ts";
import { policies } from "../evals/policies.ts";

const questions = z.array(z.object({
  company: z.enum(companyKeys), query: z.string(),
  expected: z.union([z.literal("abstain"), z.object({ document: z.string(), line: z.number().int() })]),
})).length(12).parse(JSON.parse(await readFile(new URL("../evals/retrieval.json", import.meta.url), "utf8")));
const embed = scriptEmbedder();
const vectors = await embed(questions.map(({ query }) => query));
const productCodes = [18, 99, 99999];
const productVectors = await embed(productCodes.map((id) => `Product code ${id}`));
let found = 0;
let abstained = 0;

for (const company of companyKeys) {
  const { connection, orgId } = retrievalTarget(company);
  await forTenant(connection, orgId, async (client, id) => {
    const actual = await client.query<{ content: string }>(
      "SELECT content FROM sales.policy_passages WHERE document_id = 'Sales rules' ORDER BY line",
    );
    // No company filter here. RLS must hide the other tenant's fixture even on a shared database.
    assert.deepEqual(actual.rows.map(({ content }) => content), policies[company]);
    const other = retrievalTarget(company === "shared" ? "enterprise" : "shared").orgId;
    const hidden = await client.query("SELECT 1 FROM sales.policy_passages WHERE org_id = $1", [other]);
    assert.equal(hidden.rowCount, 0);
    await client.query("SAVEPOINT verify_rls");
    try {
      await assert.rejects(client.query(
        "INSERT INTO sales.policy_documents (org_id, document_id) VALUES ($1, 'Foreign company test')", [other],
      ), { code: "42501" });
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT verify_rls");
      await client.query("RELEASE SAVEPOINT verify_rls");
    }
    const plan = await client.query<{ "QUERY PLAN": string }>(
      "EXPLAIN (COSTS OFF) " + policyQuery, [id, vectorValue(vectors[0])],
    );
    console.log(company, plan.rows.map((row) => row["QUERY PLAN"].replace(/'\[[^\]]*\]'::vector/g, '<query vector>')).join("\n"));

    for (const [index, productId] of productCodes.entries()) {
      const lexical = await client.query(
        "SELECT product_id FROM sales.products WHERE org_id = $1 AND product_id = $2", [id, productId],
      );
      const semantic = await searchProducts(client, id, productVectors[index]);
      const exact = await searchProducts(client, id, [], requestedProductCode(`Product code ${productId}`));
      assert.deepEqual(exact.map((row) => row.product_id), lexical.rows.map((row) => row.product_id));
      console.log(`Code ${productId}: exact match ${lexical.rowCount}, semantic match ${semantic.some((row) => row.product_id === productId)}`);
    }
    for (const [index, question] of questions.entries()) {
      if (question.company !== company) continue;
      const expected = question.expected;
      const results = await searchPolicies(client, id, vectors[index]);
      if (expected === "abstain") {
        abstained += Number(results.length === 0);
      } else {
        found += Number(results.some((row) => row.document === expected.document && row.line === expected.line));
      }
    }
  });
}

console.log(`Threshold ${similarityFloor}; found in top three: ${found}/10; correct abstentions: ${abstained}/2.`);
assert.equal(found, 10, "Retrieval recall regressed");
assert.equal(abstained, 2, "Abstention regressed");
