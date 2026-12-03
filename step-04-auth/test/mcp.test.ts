import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { createAuth } from "../src/auth";

const protocolVersion = "2026-07-28";
let accessToken: string;
let otherAccessToken: string;
let otherCompanyToken: string;
let wrongAudienceToken: string;
let wrongScopeToken: string;

beforeAll(async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.AUTH_DB, TEST_AUTH_MIGRATIONS);
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)')
      .bind("test-user", "Synthetic user", "user@example.test"),
    env.AUTH_DB.prepare('INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("test-company", "Synthetic company", "test-company"),
    env.AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("test-member", "test-company", "test-user", "member"),
    env.AUTH_DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)')
      .bind("other-user", "Other synthetic user", "other@example.test"),
    env.AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("other-member", "test-company", "other-user", "admin"),
    env.AUTH_DB.prepare('INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("second-company", "Second synthetic company", "second-company"),
    env.AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("second-membership", "second-company", "test-user", "member"),
  ]);
  const auth = createAuth(env.AUTH_DB, "http://localhost", process.env.BETTER_AUTH_SECRET!);
  const { baseURL: issuer } = await auth.$context;
  const signFor = (userId: string, { audience = "http://localhost/mcp", scope = "mcp:tools", company = "test-company" } = {}) => auth.api.signJWT({ body: { payload: {
    iss: issuer, aud: audience, sub: userId, org_id: company, azp: "fixture-client", scope,
  } } });
  accessToken = (await signFor("test-user")).token;
  otherAccessToken = (await signFor("other-user")).token;
  otherCompanyToken = (await signFor("test-user", { company: "second-company" })).token;
  wrongAudienceToken = (await signFor("test-user", { audience: "https://another-resource.example.test/mcp" })).token;
  wrongScopeToken = (await signFor("test-user", { scope: "openid" })).token;
});

function postMcp(
  method: string,
  params: { name?: string; uri?: string; arguments?: Record<string, unknown>; notifications?: { resourcesListChanged: boolean } } = {},
  id = 1,
  token = accessToken,
) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    Host: "localhost",
    Authorization: `Bearer ${token}`,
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
          "io.modelcontextprotocol/clientInfo": { name: "step-04-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function requestMcp(method: string, params: Parameters<typeof postMcp>[1] = {}, id = 1, token = accessToken) {
  const response = await postMcp(method, params, id, token);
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

it("rejects a signed token intended for another resource", async () => {
  const response = await postMcp("tools/list", {}, 1, wrongAudienceToken);
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
});

it("challenges a signed token without the required tools scope", async () => {
  const response = await postMcp("tools/list", {}, 1, wrongScopeToken);
  expect(response.status).toBe(403);
  expect(response.headers.get("WWW-Authenticate")).toContain("insufficient_scope");
});

it("advertises the notes tools and the protected company tool with correct side-effect hints", async () => {
  const { tools } = await requestMcp("tools/list");
  expect(tools).toHaveLength(5);
  for (const [name, readOnlyHint, destructiveHint] of [
    ["list_notes", true, false],
    ["get_note", true, false],
    ["create_note", false, false],
    ["delete_note", false, true],
    ["list_company_members", true, false],
  ]) {
    expect(tools).toContainEqual(expect.objectContaining({
      name, annotations: expect.objectContaining({ readOnlyHint, destructiveHint }),
    }));
  }
});

it("denies the company members tool to a member", async () => {
  const reply = await call("list_company_members");
  expect(reply.isError).toBe(true);
  expect(reply.structuredContent.code).toBe("forbidden");
});

it("enforces demotion and membership removal on the next MCP request with the same token", async () => {
  const listMembers = () => requestMcp("tools/call", { name: "list_company_members", arguments: {} }, 1, otherAccessToken);
  const database = env.AUTH_DB;
  expect((await listMembers()).structuredContent.members).toHaveLength(2);

  try {
    await database.prepare('UPDATE "member" SET role = ? WHERE id = ?').bind("member", "other-member").run();
    expect((await listMembers()).structuredContent.code).toBe("forbidden");

    await database.prepare('DELETE FROM "member" WHERE id = ?').bind("other-member").run();
    const response = await postMcp("tools/list", {}, 1, otherAccessToken);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Company membership is required.");
  } finally {
    await database.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET role = excluded.role')
      .bind("other-member", "test-company", "other-user", "admin").run();
  }
});

it("keeps notes private from another member of the same company, even an admin", async () => {
  const created = await call("create_note", { title: "Private supplier note", body: "Synthetic data." });
  const { id } = created.structuredContent.note;
  const asAdmin = (name: string, args: Record<string, unknown> = {}) =>
    requestMcp("tools/call", { name, arguments: args }, 1, otherAccessToken);

  expect((await asAdmin("list_notes")).structuredContent.notes).not.toContainEqual(expect.objectContaining({ id }));
  expect((await asAdmin("get_note", { id })).structuredContent.code).toBe("note_not_found");
  expect((await asAdmin("delete_note", { id })).structuredContent.code).toBe("note_not_found");
  expect((await asAdmin("list_company_members")).structuredContent.members).toHaveLength(2);
  expect((await call("get_note", { id })).structuredContent.note.id).toBe(id);
});

it("separates notes when the same user connects to a different company", async () => {
  const created = await call("create_note", { title: "First company only", body: "Synthetic company-scoped data." });
  const { id } = created.structuredContent.note;
  const callInSecondCompany = (name: string, args: Record<string, unknown> = {}) =>
    requestMcp("tools/call", { name, arguments: args }, 1, otherCompanyToken);

  expect((await callInSecondCompany("list_notes")).structuredContent.notes).not.toContainEqual(expect.objectContaining({ id }));
  expect((await callInSecondCompany("get_note", { id })).structuredContent.code).toBe("note_not_found");
  expect((await callInSecondCompany("delete_note", { id })).structuredContent.code).toBe("note_not_found");
  expect((await call("get_note", { id })).structuredContent.note.id).toBe(id);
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
