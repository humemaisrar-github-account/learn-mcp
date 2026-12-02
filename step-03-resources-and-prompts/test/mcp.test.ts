import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

const protocolVersion = "2026-07-28";

function postMcp(
  method: string,
  params: { name?: string; uri?: string; arguments?: Record<string, unknown>; notifications?: { resourcesListChanged: boolean } } = {},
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
  if (params.uri) headers.set("Mcp-Name", params.uri);
  return exports.default.fetch("http://localhost/mcp", {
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
          "io.modelcontextprotocol/clientInfo": { name: "step-03-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function requestMcp(method: string, params: Parameters<typeof postMcp>[1] = {}, id = 1) {
  const response = await postMcp(method, params, id);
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

it("lists and reads notes as resources, then removes the deleted note from the list", async () => {
  const created = await call("create_note", { title: "Warehouse hours", body: "Close at 4 pm." });
  const { id } = created.structuredContent.note;
  const uri = `note://${id}`;
  expect((await requestMcp("resources/templates/list")).resourceTemplates)
    .toContainEqual(expect.objectContaining({ uriTemplate: "note://{id}" }));
  expect((await requestMcp("resources/list")).resources)
    .toContainEqual(expect.objectContaining({ uri, name: "Warehouse hours" }));
  expect((await requestMcp("resources/read", { uri })).contents)
    .toEqual([{ uri, mimeType: "text/plain", text: "Close at 4 pm." }]);
  await call("delete_note", { id });
  expect((await requestMcp("resources/list")).resources)
    .not.toContainEqual(expect.objectContaining({ uri }));
});

it("lists the summary prompt and returns instructions with or without a tag", async () => {
  expect((await requestMcp("prompts/list")).prompts)
    .toContainEqual(expect.objectContaining({ name: "summarize_notes" }));
  const name = "summarize_notes";
  const all = await requestMcp("prompts/get", { name });
  expect(all.messages[0].content.text).toContain("Consider all saved notes");
  const tagged = await requestMcp("prompts/get", { name, arguments: { tag: "shipping" } });
  expect(tagged.messages[0].content.text).toContain('"shipping"');
});

it("notifies a subscribed client after a note is created and deleted", async () => {
  const stream = await postMcp("subscriptions/listen", { notifications: { resourcesListChanged: true } });
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  async function readUntil(expected: string) {
    let text = "";
    while (!text.includes(expected)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`Subscription closed before ${expected}: ${text}`);
      text += chunk.value;
    }
  }
  try {
    await readUntil("notifications/subscriptions/acknowledged");
    const created = await call("create_note", { title: "Packing", body: "Label each carton." });
    await readUntil("notifications/resources/list_changed");
    await call("delete_note", { id: created.structuredContent.note.id });
    await readUntil("notifications/resources/list_changed");
  } finally {
    await reader.cancel();
  }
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
