import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

const protocolVersion = "2026-07-28";

async function requestMcp(
  method: string,
  params: { name?: string; arguments?: Record<string, unknown> } = {},
  id = 1,
) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    Host: "localhost",
    "Mcp-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  });
  if (params.name) headers.set("Mcp-Name", params.name);
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "step-01-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  const body = await response.text();
  expect(response.status, body).toBe(200);
  const payload = response.headers.get("content-type")?.includes("text/event-stream")
    ? body.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5)
    : body;
  expect(payload).toBeDefined();
  const reply = JSON.parse(payload!);
  expect(reply.id).toBe(id);
  expect(reply.error).toBeUndefined();
  return reply.result;
}

it("lists both tools", async () => {
  const result = await requestMcp("tools/list");
  expect(result.tools).toHaveLength(2);
  expect(result.tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "greet" }),
    expect.objectContaining({ name: "get_time" }),
  ]));
});

it("returns a time for UTC and Asia/Karachi and explains invalid zones", async () => {
  for (const timezone of [undefined, "Asia/Karachi"]) {
    const result = await requestMcp("tools/call", { name: "get_time", arguments: { timezone } });
    expect(result.structuredContent).toEqual({
      timezone: timezone ?? "UTC",
      time: expect.any(String),
    });
  }
  const invalid = await requestMcp("tools/call", {
    name: "get_time",
    arguments: { timezone: "Invalid/Zone" },
  });
  expect(invalid.isError).toBe(true);
});

it("keeps twenty concurrent greetings isolated", async () => {
  const names = Array.from({ length: 20 }, (_, index) => `Stockroom ${index + 1}`);
  const greetings = await Promise.all(names.map((name, index) =>
    requestMcp("tools/call", { name: "greet", arguments: { name } }, index + 1),
  ));
  expect(greetings.map((result) => result.structuredContent.greeting))
    .toEqual(names.map((name) => `Hello, ${name}!`));
});
