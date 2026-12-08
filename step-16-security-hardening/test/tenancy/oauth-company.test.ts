import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import type { createAuth } from "../../src/auth";
import { handleCompanyOAuth } from "../../src/oauth-company";

it("binds overlapping OAuth sequences to their own company in a shared browser session", async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  const db = env.AUTH_DB;
  await applyD1Migrations(db, TEST_AUTH_MIGRATIONS);
  await db.batch([
    db.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('u','Fixture','oauth@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES ('a','A','a',CURRENT_TIMESTAMP),('b','B','b',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES ('a-u','a','u','owner',CURRENT_TIMESTAMP),('b-u','b','u','member',CURRENT_TIMESTAMP)"),
  ]);
  const auth = {
    api: { getSession: async () => ({ session: { id: "same-browser-session" }, user: { id: "u" } }) },
  } as unknown as ReturnType<typeof createAuth>;
  const origin = "https://stockroom.example.com";
  const call = (action: string, flow: string, organizationId?: string) => handleCompanyOAuth(
    new Request(`${origin}/api/auth/oauth2/${action}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, oauth_query: new URLSearchParams({
        client_id: "fixture", redirect_uri: "https://fixture.example/callback", code_challenge: flow, state: flow, sig: "fixture",
      }).toString() }),
    }), auth, db, (company) => ({ handler: async () => Response.json({ company }) }) as unknown as ReturnType<typeof createAuth>,
  );
  const [first, second] = await Promise.all([call("continue", "flow-a", "a"), call("continue", "flow-b", "b")]);
  expect(await first?.json()).toEqual({ company: "a" });
  expect(await second?.json()).toEqual({ company: "b" });
  expect((await call("continue", "flow-a", "b"))?.status).toBe(403);
  expect(await (await call("consent", "flow-b"))?.json()).toEqual({ company: "b" });
  expect(await (await call("consent", "flow-a"))?.json()).toEqual({ company: "a" });
  await db.prepare("DELETE FROM member WHERE id='b-u'").run();
  expect((await call("consent", "flow-b"))?.status).toBe(403);
});
