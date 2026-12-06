import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { beforeAll, expect, it } from "vitest";
import type { z } from "zod";
import { createAuth } from "../../src/auth";
import { registerMemberTools } from "../../src/company-members";
import { resolveTenantContext, type TenantContext } from "../../src/tenant";

const origin = "https://stockroom.example.com";
const auth = createAuth(env.AUTH_DB, origin, "synthetic-test-secret-for-members");

beforeAll(async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.AUTH_DB, TEST_AUTH_MIGRATIONS);
});

function handlers(tenant: TenantContext) {
  const tools = new Map<string, (input: unknown) => Promise<unknown>>();
  const server = {
    registerTool(name: string, options: { inputSchema: z.ZodType }, handler: (input: unknown) => Promise<unknown>) {
      tools.set(name, (input) => handler(options.inputSchema.parse(input)));
    },
  } as unknown as McpServer;
  registerMemberTools(server, tenant, auth, origin);
  return tools;
}

it("scopes invitation and removal to the active company and rejects member writes", async () => {
  const db = env.AUTH_DB;
  await db.batch([
    db.prepare(`INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES
      ('admin','Admin','admin@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
      ('staff','Staff','staff@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`),
    db.prepare(`INSERT INTO organization (id,name,slug,createdAt) VALUES
      ('a','Company A','company-a',CURRENT_TIMESTAMP),('b','Company B','company-b',CURRENT_TIMESTAMP)`),
    db.prepare(`INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES
      ('a-admin','a','admin','owner',CURRENT_TIMESTAMP),
      ('a-staff','a','staff','member',CURRENT_TIMESTAMP),
      ('b-staff','b','staff','member',CURRENT_TIMESTAMP)`),
  ]);
  const admin = await resolveTenantContext(db, { sub: "admin", org_id: "a" });
  const member = await resolveTenantContext(db, { sub: "staff", org_id: "a" });
  if (!admin || !member) throw new Error("Fixture membership did not resolve.");
  const invite = handlers(admin).get("invite_member")!;
  const remove = handlers(admin).get("remove_member")!;
  expect(await handlers(member).get("invite_member")!({ email: "guest@example.test" })).toMatchObject({ isError: true });
  expect(await handlers(member).get("remove_member")!({ email: "staff@example.test" })).toMatchObject({ isError: true });
  expect(() => invite({ org_id: "b", email: "guest@example.test" })).toThrow();
  const created = await invite({ email: "guest@example.test" });
  expect(created).toMatchObject({ structuredContent: { invitation_url: expect.stringContaining("/accept-invitation?invitation=") } });
  expect(await invite({ email: "guest@example.test" })).toEqual(created);
  expect(await db.prepare("SELECT organizationId, role FROM invitation").all()).toMatchObject({
    results: [{ organizationId: "a", role: "member" }],
  });
  const invitation = await db.prepare("SELECT id FROM invitation WHERE email = ?").bind("guest@example.test").first<{ id: string }>();
  if (!invitation) throw new Error("Fixture invitation was not created.");
  async function authPost(path: string, body: object, cookie?: string) {
    const headers = new Headers({ Origin: origin, "Content-Type": "application/json" });
    if (cookie) headers.set("Cookie", cookie);
    return auth.handler(new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
  }
  const guest = await authPost("/sign-up/email", { email: "guest@example.test", name: "Guest", password: "fixture-guest-password" });
  expect(guest.status).toBe(200);
  const cookie = guest.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  expect(cookie).toBeTruthy();
  const unverified = await authPost("/organization/accept-invitation", { invitationId: invitation.id }, cookie);
  expect(unverified.status).toBe(403);
  await db.prepare("UPDATE user SET emailVerified = 1 WHERE email = ?").bind("guest@example.test").run();
  const accepted = await authPost("/organization/accept-invitation", { invitationId: invitation.id }, cookie);
  expect(accepted.status).toBe(200);
  const newMember = await db.prepare(`SELECT m.role FROM member m JOIN user u ON u.id=m.userId
    WHERE u.email = ? AND m.organizationId = 'a'`).bind("guest@example.test").first<{ role: string }>();
  expect(newMember?.role).toBe("member");
  expect(await remove({ email: "admin@example.test" })).toMatchObject({ isError: true });
  expect(await remove({ email: "staff@example.test" })).toMatchObject({ structuredContent: { removed: true } });
  expect(await resolveTenantContext(db, { sub: "staff", org_id: "a" })).toBeNull();
  expect(await resolveTenantContext(db, { sub: "staff", org_id: "b" })).toMatchObject({ role: "member" });
});
