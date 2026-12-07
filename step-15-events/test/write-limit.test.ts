import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { attachWriteLimit } from "../src/write-limit.ts";

type Handler = (input: unknown) => Promise<unknown>;

function registry() {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool(name: string, definition: { inputSchema: z.ZodType }, handler: Handler) {
      tools.set(name, (input) => handler(definition.inputSchema.parse(input)));
    },
  } as unknown as McpServer;
  const call = async (name: string) => {
    const handler = tools.get(name);
    if (!handler) throw new Error(`Missing tool ${name}`);
    return await handler({}) as { isError?: boolean; content: { text: string }[] };
  };
  return { server, call };
}

describe("attachWriteLimit", () => {
  it("blocks the 21st write call with a recoverable error and never limits a read-only tool", async () => {
    const { server, call } = registry();
    let consumed = 0;
    attachWriteLimit(server, async () => {
      consumed += 1;
      return consumed <= 20
        ? { allowed: true, limit: 20, remaining: 20 - consumed }
        : { allowed: false, limit: 20, retryAfterSeconds: 42 };
    });
    const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
    const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
    server.registerTool("look", { inputSchema: z.object({}).strict(), annotations: readOnly } as never, async () => ({
      content: [{ type: "text" as const, text: "looked" }],
    }));
    server.registerTool("change", { inputSchema: z.object({}).strict(), annotations: write } as never, async () => ({
      content: [{ type: "text" as const, text: "changed" }],
    }));
    for (let callIndex = 1; callIndex <= 20; callIndex += 1) {
      expect((await call("change")).isError).toBeUndefined();
    }
    const refused = await call("change");
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("20 write calls");
    expect(refused.content[0].text).toContain("42 seconds");
    for (let look = 0; look < 5; look += 1) expect((await call("look")).isError).toBeUndefined();
    expect(consumed).toBe(21);
  });

  it("treats a tool without annotations as a write", async () => {
    const { server, call } = registry();
    let consumed = 0;
    attachWriteLimit(server, async () => {
      consumed += 1;
      return { allowed: false, limit: 20, retryAfterSeconds: 10 };
    });
    server.registerTool("bare", { inputSchema: z.object({}).strict() } as never, async () => ({
      content: [{ type: "text" as const, text: "ran" }],
    }));
    expect((await call("bare")).isError).toBe(true);
    expect(consumed).toBe(1);
  });
});
