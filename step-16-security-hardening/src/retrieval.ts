import type { Client } from "pg";
import { z } from "zod";
import { vectorValue, type Embedder } from "./embeddings.ts";

export const similarityFloor = 0.40;
export const queryInput = z.object({ query: z.string().trim().min(1).max(400) }).strict();
export const documentInput = z.object({
  document: z.string().trim().min(1).max(100),
  rules: z.string().trim().min(1).max(12_000),
}).strict();

export const passageSchema = z.object({
  document: z.string(), line: z.number().int(), content: z.string(), similarity: z.number(),
});
export const productSchema = z.object({
  product_id: z.number().int(), name: z.string(), description: z.string(), similarity: z.number().nullable(),
});

export function splitRules(source: string): { line: number; content: string }[] {
  const rules = source.split(/\r?\n/).flatMap((text, index) => {
    const content = text.trim().replace(/^\d+[.)]\s+/, "");
    return content ? [{ line: index + 1, content }] : [];
  });
  if (!rules.length || rules.length > 24 || rules.some(({ content }) => content.length > 500)) {
    throw new Error("Provide 1–24 rules, one per line and at most 500 characters each.");
  }
  return rules;
}

export async function prepareDocument(source: string, embed: Embedder) {
  const rules = splitRules(source);
  const vectors = await embed(rules.map(({ content }) => content));
  return rules.map((rule, index) => ({ ...rule, embedding: vectorValue(vectors[index]) }));
}

export async function storeDocument(client: Client, orgId: string, document: string,
  passages: Awaited<ReturnType<typeof prepareDocument>>) {
  // The upsert locks the document row so concurrent replacements cannot interleave.
  await client.query(`INSERT INTO sales.policy_documents (org_id, document_id) VALUES ($1, $2)
    ON CONFLICT (org_id, document_id) DO UPDATE SET document_id = excluded.document_id`, [orgId, document]);
  await client.query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document]);
  for (const passage of passages) {
    await client.query(`INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
      VALUES ($1, $2, $3, $4, $5::public.vector)`, [orgId, document, passage.line, passage.content, passage.embedding]);
  }
}

export const policyQuery = `SELECT document_id AS document, line, content, 1 - (embedding <=> $2::public.vector) AS similarity
  FROM sales.policy_passages WHERE org_id = $1 ORDER BY embedding <=> $2::public.vector LIMIT 3`;

export async function searchPolicies(client: Client, orgId: string, vector: number[]) {
  const { rows } = await client.query(policyQuery, [orgId, vectorValue(vector)]);
  return z.array(passageSchema).parse(rows).filter(({ similarity }) => similarity >= similarityFloor);
}

export function requestedProductCode(query: string): number | undefined {
  const match = query.trim().match(/^(?:(?:product\s+)?(?:code|id|sku)\s*[:#-]?\s*)?(\d{1,10})$/i);
  if (!match) return undefined;
  const code = Number(match[1]);
  return code <= 2_147_483_647 ? code : undefined;
}

export async function searchProducts(client: Client, orgId: string, vector: number[], code?: number) {
  if (code !== undefined) {
    const { rows } = await client.query(`SELECT product_id, name, coalesce(description, name) AS description,
      NULL AS similarity FROM sales.products WHERE org_id = $1 AND product_id = $2`, [orgId, code]);
    return z.array(productSchema).parse(rows);
  }
  const { rows } = await client.query(`SELECT product_id, name, description,
      1 - (description_embedding <=> $2::public.vector) AS similarity
    FROM sales.products WHERE org_id = $1 AND description_embedding IS NOT NULL
    ORDER BY description_embedding <=> $2::public.vector, product_id LIMIT 3`, [orgId, vectorValue(vector)]);
  return z.array(productSchema).parse(rows).filter(({ similarity }) => similarity !== null && similarity >= similarityFloor);
}
