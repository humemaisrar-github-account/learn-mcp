import { z } from "zod";

const identityClaims = z.object({ sub: z.string().min(1), org_id: z.string().min(1) });

export type CompanyIdentity = {
  userId: string;
  orgId: string;
  role: "member" | "admin";
};

export async function readCompanyIdentity(database: D1Database, verifiedClaims: unknown): Promise<CompanyIdentity | null> {
  const claims = identityClaims.safeParse(verifiedClaims);
  if (!claims.success) return null;

  const { sub: userId, org_id: orgId } = claims.data;
  const membership = await database.prepare(
    'SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
  ).bind(orgId, userId).first<{ role: string }>();
  if (!membership) return null;

  const roles = membership.role.split(",").map((role) => role.trim());
  if (roles.includes("admin") || roles.includes("owner")) return { userId, orgId, role: "admin" };
  if (roles.includes("member")) return { userId, orgId, role: "member" };
  return null;
}

export function notePrefix({ orgId, userId }: CompanyIdentity): string {
  return `org:${encodeURIComponent(orgId)}:user:${encodeURIComponent(userId)}:note:`;
}

export async function listSignInCompanies(database: D1Database, userId: string) {
  const personalId = `personal-${userId}`;
  // D1 executes the batch atomically. Create the membership only when the company is new.
  await database.batch([
    database.prepare('INSERT INTO "organization" (id, name, slug, "createdAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(id) DO NOTHING')
      .bind(personalId, "Personal company", personalId),
    database.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") SELECT ?, ?, ?, ?, CURRENT_TIMESTAMP WHERE changes() = 1')
      .bind(personalId, personalId, userId, "owner"),
  ]);

  const { results } = await database.prepare(
    'SELECT o.id, o.name FROM "organization" o JOIN "member" m ON m."organizationId" = o.id WHERE m."userId" = ? ORDER BY o.name, o.id',
  ).bind(userId).all<{ id: string; name: string }>();
  return results;
}
