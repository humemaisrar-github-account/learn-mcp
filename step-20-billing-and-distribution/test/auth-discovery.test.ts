import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { requireMcpAuth } from "@better-auth/mcp";
import { beforeAll, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { resolveTenantContext } from "../src/tenant";

const origin = "https://stockroom.example.com";
const resource = `${origin}/mcp`;
const auth = createAuth(env.AUTH_DB, origin, "test-fixture-secret-not-for-deployment");

beforeAll(async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.AUTH_DB, TEST_AUTH_MIGRATIONS);
});

it("advertises the resource, CIMD and the registration fallback", async () => {
  const protectedResource = await auth.handler(new Request(`${origin}/.well-known/oauth-protected-resource/mcp`));
  expect(protectedResource.status).toBe(200);
  const metadata = await protectedResource.json<{ resource: string; authorization_servers: string[] }>();
  expect(metadata.resource).toBe(resource);
  expect(metadata.authorization_servers).toHaveLength(1);

  const issuer = new URL(metadata.authorization_servers[0]);
  const discovery = await auth.handler(new Request(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, "")}`));
  expect(discovery.status).toBe(200);
  expect(await discovery.json()).toMatchObject({
    client_id_metadata_document_supported: true,
    code_challenge_methods_supported: ["S256"],
    registration_endpoint: expect.stringContaining("/oauth2/register"),
  });
});

it("returns a discovery challenge instead of invoking MCP without a token", async () => {
  const handler = requireMcpAuth(auth, () => new Response("authenticated"), { resource });
  const response = await handler(new Request(resource));
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toContain(`${origin}/.well-known/oauth-protected-resource/mcp`);
});

it("checks the current D1 membership for the company bound to the token", async () => {
  const database = env.AUTH_DB;
  await database.batch([
    database.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)')
      .bind("user-a", "Test user", "user-a@example.test"),
    database.prepare('INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("company-a", "Test company", "company-a"),
    database.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
      .bind("member-a", "company-a", "user-a", "admin"),
  ]);

  const claims = { sub: "user-a", org_id: "company-a", role: "admin" };
  expect(await resolveTenantContext(database, claims)).toEqual({
    userId: "user-a", orgId: "company-a", role: "admin", tier: "shared", databaseBinding: "SALES_DB",
  });
  expect(await resolveTenantContext(database, { ...claims, org_id: "company-b" })).toBeNull();
  await database.prepare('UPDATE "member" SET role = ? WHERE id = ?').bind("member", "member-a").run();
  const identity = await resolveTenantContext(database, claims);
  expect(identity?.role).toBe("member");
  await database.prepare('DELETE FROM "member" WHERE id = ?').bind("member-a").run();
  expect(await resolveTenantContext(database, claims)).toBeNull();
});
