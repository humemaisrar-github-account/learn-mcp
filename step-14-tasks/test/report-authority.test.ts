import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { publishReport } from "../src/reports";

type ApplyPublish = (
  connectionString: string,
  orgId: string,
  runId: string,
  outcome: { approverId: string } | { refusal: string },
) => Promise<"published" | "refused" | "skipped">;

beforeAll(async () => {
  const { TEST_AUTH_MIGRATIONS } = env as Env & { TEST_AUTH_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.AUTH_DB, TEST_AUTH_MIGRATIONS);
});

it("re-checks the approver and starter when the report publishes", async () => {
  const db = env.AUTH_DB;
  await db.batch([
    db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('approver','Approver','approver@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('starter','Starter','starter@example.test',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('shared','Shared','shared',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('approver-m','shared','approver','admin',CURRENT_TIMESTAMP), ('starter-m','shared','starter','member',CURRENT_TIMESTAMP)"),
  ]);
  const params = { orgId: "shared", userId: "starter", runId: "run-1", databaseBinding: "SALES_DB" as const };
  const writes: Array<{ approverId: string } | { refusal: string }> = [];
  // The database write is stubbed: this test is about which decision reaches it.
  const apply: ApplyPublish = async (_connection, _orgId, _runId, outcome) => {
    writes.push(outcome);
    return "refusal" in outcome ? "refused" : "published";
  };

  expect(await publishReport(db, "unused", params, "approver", apply)).toEqual({
    applied: "published",
    published: true,
    reason: null,
  });
  expect(writes).toEqual([{ approverId: "approver" }]);

  // The approval arrived, then the approver was demoted before publish. The
  // publish step must refuse, and no "published" write may reach the database.
  await db.prepare("UPDATE member SET role = 'member' WHERE id = 'approver-m'").run();
  expect(await publishReport(db, "unused", params, "approver", apply)).toEqual({
    applied: "refused",
    published: false,
    reason: "The approver is no longer a company administrator.",
  });
  expect(writes.at(-1)).toEqual({ refusal: "The approver is no longer a company administrator." });

  // Back to admin, but the person who started the report has been removed.
  await db.batch([
    db.prepare("UPDATE member SET role = 'admin' WHERE id = 'approver-m'"),
    db.prepare("DELETE FROM member WHERE id = 'starter-m'"),
  ]);
  const removedStarter = await publishReport(db, "unused", params, "approver", apply);
  expect(removedStarter).toMatchObject({
    published: false,
    reason: "The person who started this report is no longer a member of this company.",
  });

  // An approver from outside the company is refused outright.
  expect((await publishReport(db, "unused", { ...params, orgId: "other-company" }, "approver", apply)).published).toBe(false);
});
