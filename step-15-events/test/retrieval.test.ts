import { describe, expect, it } from "vitest";
import { embeddingDimensions, readEmbeddings, testEmbedder } from "../src/embeddings";
import { documentInput, prepareDocument, queryInput, splitRules } from "../src/retrieval";

describe("retrieval input and embeddings", () => {
  it("rejects caller-supplied company IDs", () => {
    expect(queryInput.safeParse({ query: "Returns", orgId: "other" }).success).toBe(false);
    expect(documentInput.safeParse({ document: "Rules", rules: "First rule", orgId: "other" }).success).toBe(false);
  });

  it("keeps original source line numbers and rejects oversized rules", async () => {
    const source = "1. Credit terms apply.\n\n2. Returns need a receipt.";
    expect(splitRules(source)).toEqual([
      { line: 1, content: "Credit terms apply." },
      { line: 3, content: "Returns need a receipt." },
    ]);
    expect(() => splitRules("a".repeat(501))).toThrow();
    const passages = await prepareDocument(source, testEmbedder);
    expect(JSON.parse(passages[0].embedding)).toHaveLength(embeddingDimensions);
  });

  it("rejects zero, nonfinite, wrong-sized and missing embeddings", () => {
    const valid = Array<number>(embeddingDimensions).fill(1);
    expect(readEmbeddings({ data: [valid] }, 1)).toEqual([valid]);
    for (const bad of [[0], valid.map(() => 0), [Infinity, ...valid.slice(1)]]) {
      expect(() => readEmbeddings({ data: [bad] }, 1)).toThrow();
    }
    expect(() => readEmbeddings({ data: [valid] }, 2)).toThrow();
  });
});
