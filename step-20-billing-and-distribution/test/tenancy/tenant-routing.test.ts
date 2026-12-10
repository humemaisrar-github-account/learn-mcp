import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { resolveTenantContext, tenantKey, tenantObjectName } from "../../src/tenant";
import { tenantConnection } from "../../src/tenant-router";

beforeAll(async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.AUTH_DB, TEST_AUTH_MIGRATIONS);
});

it("rechecks membership and routes each company using the token, with no dedicated fallback", async () => {
  const db = env.AUTH_DB;
  await db.batch([
    db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('a','Fixture','a@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('shared','Shared','shared',CURRENT_TIMESTAMP), ('dedicated','Dedicated','dedicated',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('shared-a','shared','a','admin',CURRENT_TIMESTAMP), ('dedicated-a','dedicated','a','member',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO tenants VALUES ('dedicated','enterprise','ENTERPRISE_SALES_DB')"),
  ]);
  const shared = await resolveTenantContext(db, { sub: "a", org_id: "shared", tier: "enterprise" });
  const dedicated = await resolveTenantContext(db, { sub: "a", org_id: "dedicated", role: "admin" });
  expect(shared).toMatchObject({ tier: "shared", role: "admin" });
  expect(dedicated).toMatchObject({ tier: "enterprise", role: "member" });
  if (!shared || !dedicated) throw new Error("Test tenant context was not resolved.");
  const strings = {
    SALES_DB: { connectionString: "shared-fixture" },
    ENTERPRISE_SALES_DB: { connectionString: "dedicated-fixture" },
  };
  expect(tenantConnection(shared, strings)).toBe("shared-fixture");
  expect(tenantConnection(dedicated, strings)).toBe("dedicated-fixture");
  expect(tenantConnection(dedicated, { SALES_DB: strings.SALES_DB })).toBeUndefined();
  await db.prepare("DELETE FROM member WHERE id = 'dedicated-a'").run();
  expect(await resolveTenantContext(db, { sub: "a", org_id: "dedicated" })).toBeNull();
});

it("keeps KV and object names separate, even with separators inside a component", () => {
  expect(tenantKey({ orgId: "shared" }, "settings")).toBe("org:shared:settings");
  expect(tenantKey({ orgId: "a:b" }, "c")).not.toBe(tenantKey({ orgId: "a" }, "b", "c"));
  expect(tenantObjectName({ orgId: "shared", userId: "a" })).not.toBe(tenantObjectName({ orgId: "dedicated", userId: "a" }));
});
