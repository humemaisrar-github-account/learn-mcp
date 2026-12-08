import { companyKeys, retrievalTarget, scriptEmbedder } from "./retrieval-config.ts";
import { policies } from "../evals/policies.ts";
import { prepareDocument, storeDocument } from "../src/retrieval.ts";
import { vectorValue } from "../src/embeddings.ts";
import { forTenant } from "../src/tenant.ts";

const embed = scriptEmbedder();
const targets = companyKeys.map((company) => ({ company, ...retrievalTarget(company, true) }));
if (targets[0].orgId === targets[1].orgId) throw new Error("Use two distinct organizations.");
for (const { company, orgId, connection } of targets) {
  const passages = await prepareDocument(policies[company].join("\n"), embed);
  const products = await forTenant(connection, orgId, async (client, id) => {
    const { rows } = await client.query<{product_id: number; description: string}>(
      `SELECT product_id, coalesce(description, format('%s is a catalog item in the %s category.', name, category)) AS description
       FROM sales.products WHERE org_id = $1 ORDER BY product_id`, [id],
    );
    return rows;
  });
  const embeddedProducts: Array<(typeof products)[number] & { vector: string }> = [];
  for (let start = 0; start < products.length; start += 24) {
    const batch = products.slice(start, start + 24);
    const vectors = await embed(batch.map(({ description }) => description));
    embeddedProducts.push(...batch.map((product, i) => ({ ...product, vector: vectorValue(vectors[i]) })));
  }
  await forTenant(connection, orgId, async (client, id) => {
    await storeDocument(client, id, "Sales rules", passages);
    for (const product of embeddedProducts) {
      await client.query(`UPDATE sales.products SET description = $3, description_embedding = $4::public.vector
        WHERE org_id = $1 AND product_id = $2`, [id, product.product_id, product.description, product.vector]);
    }
  });
  console.log(`${company}: ${passages.length} policy passages and ${products.length} products embedded.`);
}
