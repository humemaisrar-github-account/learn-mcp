import { embeddingModel, readEmbeddings, testEmbedder, type Embedder } from "../src/embeddings.ts";

export function scriptEmbedder(): Embedder {
  if (process.env.RETRIEVAL_TEST_EMBEDDER === "1") return testEmbedder;
  const account = process.env.WORKERS_AI_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!account || !token) throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .env.retrieval.");
  return async (texts) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${embeddingModel}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    if (!response.ok) throw new Error(`Workers AI returned HTTP ${response.status}.`);
    const body: { result?: unknown } = await response.json();
    return readEmbeddings(body.result, texts.length);
  };
}

export const companyKeys = ["shared", "enterprise"] as const;
export function retrievalTarget(company: typeof companyKeys[number], owner = false) {
  const prefix = `RETRIEVAL_${company.toUpperCase()}`;
  const orgId = process.env[`${prefix}_ORG`];
  const connection = process.env[`${prefix}_${owner ? "OWNER" : "CONNECTOR"}_URL`];
  if (!orgId || !connection) throw new Error(`Missing organization or connection for ${company}.`);
  if (!owner && new URL(connection).username !== "stockroom_step11_connector") {
    throw new Error("Retrieval checks require the Step 11 least-privilege connector role.");
  }
  return { orgId, connection };
}
