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
          "io.modelcontextprotocol/clientInfo": { name: "step-02-tests", version: "1.0.0" },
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

const call = (name: string, args: Record<string, unknown> = {}) =>
  requestMcp("tools/call", { name, arguments: args });

it("advertises only the four notes tools with correct side-effect hints", async () => {
  const { tools } = await requestMcp("tools/list");
  expect(tools).toHaveLength(4);
  for (const [name, readOnlyHint, destructiveHint] of [
    ["list_notes", true, false],
    ["get_note", true, false],
    ["create_note", false, false],
    ["delete_note", false, true],
  ]) {
    expect(tools).toContainEqual(expect.objectContaining({
      name, annotations: expect.objectContaining({ readOnlyHint, destructiveHint }),
    }));
  }
});

it("creates, lists, reads and deletes a note across separate requests", async () => {
  const created = await call("create_note", { title: "Supplier hours", body: "Call before 4 pm." });
  const note = created.structuredContent.note;
  expect(note).toEqual({ id: expect.any(String), title: "Supplier hours", body: "Call before 4 pm." });
  expect(created.content[0].text).toContain(note.id);

  const listed = await call("list_notes");
  expect(listed.structuredContent.notes).toContainEqual({ id: note.id, title: note.title });
  expect(listed.content[0].text).toContain(note.id);
  const read = await call("get_note", { id: note.id });
  expect(read.structuredContent).toEqual({ note });
  expect(read.content[0].text).toContain(note.body);
  expect((await call("delete_note", { id: note.id })).structuredContent).toEqual({
    id: note.id, deleted: true,
  });
  for (const name of ["get_note", "delete_note"]) {
    const missing = await call(name, { id: note.id });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent.code).toBe("note_not_found");
  }
});

it("uses a cursor to list distinct pages", async () => {
  await call("create_note", { title: "Receiving", body: "Check the packing list." });
  await call("create_note", { title: "Returns", body: "Keep the carton." });
  const first = (await call("list_notes", { limit: 1 })).structuredContent;
  expect(first.notes).toHaveLength(1);
  expect(first.nextCursor).toEqual(expect.any(String));
  const second = (await call("list_notes", { limit: 1, cursor: first.nextCursor })).structuredContent;
  expect(second.notes).toHaveLength(1);
  expect(second.notes[0].id).not.toBe(first.notes[0].id);
});

it("rejects malformed IDs and blank or oversized notes", async () => {
  for (const [tool, input] of [
    ["get_note", { id: "not-a-note-id" }],
    ["create_note", { title: " ", body: "Valid body." }],
    ["create_note", { title: "Returns", body: "x".repeat(4001) }],
  ] as const) {
    const invalid = await call(tool, input);
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0].text).toEqual(expect.any(String));
  }
});
