import { z } from "zod";

export const embeddingModel = "@cf/baai/bge-m3";
export const embeddingDimensions = 1024;
export type Embedder = (texts: string[]) => Promise<number[][]>;

const responseSchema = z.object({
  data: z.array(z.array(z.number().finite()).length(embeddingDimensions)),
});

export function readEmbeddings(response: unknown, count: number): number[][] {
  const { data } = responseSchema.parse(response);
  if (data.length !== count || data.some((vector) => !vector.some((value) => value !== 0))) {
    throw new Error("Expected one non-zero 1,024-dimensional embedding per input.");
  }
  return data;
}

export function testEmbedder(texts: string[]): Promise<number[][]> {
  return Promise.resolve(texts.map((text) => {
    const vector = Array<number>(embeddingDimensions).fill(0);
    for (const word of new Set(text.toLowerCase().match(/[a-z0-9]+/g))) {
      if (word.length < 4) continue;
      let hash = 0;
      for (const character of word) hash = Math.imul(hash, 31) + character.charCodeAt(0) | 0;
      vector[(hash >>> 0) % embeddingDimensions] = 1;
    }
    if (!vector.some((value) => value !== 0)) vector[0] = 1;
    return vector;
  }));
}

export function workerEmbedder(ai: Ai): Embedder {
  if (process.env.RETRIEVAL_TEST_EMBEDDER === "1") return testEmbedder;
  return async (texts) => readEmbeddings(await ai.run(embeddingModel, { text: texts }), texts.length);
}

export function vectorValue(vector: number[]): string {
  return JSON.stringify(vector);
}
