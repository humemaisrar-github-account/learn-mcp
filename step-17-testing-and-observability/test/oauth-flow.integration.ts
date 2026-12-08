import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

const origin = new URL(process.env.STOCKROOM_LOCAL_ORIGIN ?? "http://localhost:8787").origin;
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname), "Use a local Wrangler Worker.");
const resource = `${origin}/mcp`;
const callback = "https://connector.example.test/callback";
let cookie = "";

async function request<T = unknown>(path: string, expectedStatus: number, data?: Record<string, unknown> | URLSearchParams) {
  const form = data instanceof URLSearchParams;
  const headers = new Headers({ Accept: "application/json", Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  if (data) headers.set("Content-Type", form ? "application/x-www-form-urlencoded" : "application/json");
  const response = await fetch(new URL(path, origin), {
    method: data ? "POST" : "GET", headers, redirect: "manual", signal: AbortSignal.timeout(20_000),
    body: form ? data : data && JSON.stringify(data),
  });
  assert.equal(response.status, expectedStatus, new URL(path, origin).pathname);
  const received = response.headers.getSetCookie();
  if (received.length) cookie = received.map((value) => value.split(";")[0]).join("; ");
  return response.json<T>();
}

const registration = await request<{ client_id: string }>("/api/auth/oauth2/register", 201, {
  client_name: "Synthetic workspace test", redirect_uris: [callback], token_endpoint_auth_method: "none", scope: "mcp:tools",
});
const verifier = `${randomUUID()}${randomUUID()}`;
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomUUID();
const query = new URLSearchParams({
  client_id: registration.client_id, redirect_uri: callback, response_type: "code", scope: "mcp:tools", state,
  code_challenge: challenge, code_challenge_method: "S256", resource,
});
const authorization = await request<{ url: string }>(`/api/auth/oauth2/authorize?${query}`, 200);
const signIn = new URL(authorization.url, origin);
assert.equal(signIn.pathname, "/sign-in");

const signUp = await request<{ url: string }>("/api/auth/sign-up/email", 200, {
  name: "OAuth Test", email: `oauth-${randomUUID()}@example.test`, password: randomUUID(), oauth_query: signIn.search.slice(1),
});
assert.ok(cookie, "Sign-up should establish a session cookie.");
const selection = new URL(signUp.url, origin);
assert.equal(selection.pathname, "/select-company");
const companies = await request<{ companies: { id: string; name: string }[] }>("/connect/companies", 200, {});
assert.equal(companies.companies.length, 1);
assert.equal(companies.companies[0].name, "Personal company");
assert.deepEqual(await request("/connect/companies", 200, {}), companies);

const continuation = await request<{ url: string }>("/api/auth/oauth2/continue", 200, {
  postLogin: true, oauth_query: selection.search.slice(1), organizationId: companies.companies[0].id,
});
const consent = new URL(continuation.url, origin);
assert.equal(consent.pathname, "/consent");
const granted = await request<{ url: string }>("/api/auth/oauth2/consent", 200, { accept: true, oauth_query: consent.search.slice(1) });
const redirect = new URL(granted.url);
assert.equal(redirect.origin + redirect.pathname, callback);
assert.equal(redirect.searchParams.get("state"), state);
const code = redirect.searchParams.get("code");
assert.ok(code);
const token = await request<{ access_token: string }>("/api/auth/oauth2/token", 200, new URLSearchParams({
  grant_type: "authorization_code", client_id: registration.client_id, redirect_uri: callback, code, code_verifier: verifier, resource,
}));

const response = await fetch(resource, {
  method: "POST", signal: AbortSignal.timeout(15_000),
  headers: {
    Authorization: `Bearer ${token.access_token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    "Mcp-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list",
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "stockroom-oauth-test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } } }),
});
assert.equal(response.status, 200);
const tools = await response.text();
for (const name of ["list_orders", "get_sales_summary", "create_order"]) {
  assert.match(tools, new RegExp(`"name"\\s*:\\s*"${name}"`));
}
console.log("OAuth sign-up, personal company selection, consent, PKCE and protected MCP passed.");

for (const [name, file] of Object.entries({
  list_orders: "orders", get_sales_summary: "sales", open_order_form: "order",
})) {
  const uri = `ui://stockroom/${file}.html`;
  const toolList = JSON.parse(tools).result.tools as Array<{
    name: string;
    _meta?: { ui?: { resourceUri?: string } };
  }>;
  assert.equal(toolList.find((tool) => tool.name === name)?._meta?.ui?.resourceUri, uri);
  const widget = await fetch(resource, {
    method: "POST", signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token.access_token}`, Accept: "application/json, text/event-stream",
      "Content-Type": "application/json", "Mcp-Protocol-Version": "2026-07-28",
      "Mcp-Method": "resources/read", "Mcp-Name": uri,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "stockroom-widget-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } }),
  });
  assert.equal(widget.status, 200);
  const { result } = await widget.json() as {
    result: { contents: { uri: string; mimeType: string; text: string }[] };
  };
  const [content] = result.contents;
  assert.equal(content.uri, uri);
  assert.equal(content.mimeType, "text/html;profile=mcp-app");
  assert.match(content.text, /<!doctype html>/);
  assert.doesNotMatch(content.text, /<script[^>]+src\s*=/i);
}
console.log("All three authenticated widget resources are registered and self-contained.");
