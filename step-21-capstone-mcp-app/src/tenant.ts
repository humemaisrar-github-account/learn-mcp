import type { Client } from "pg";
import { z } from "zod";
import { withPostgres } from "./postgres.ts";
import { runSpan } from "./observability.ts";

const claimsSchema = z.object({ sub: z.string().min(1), org_id: z.string().min(1) });

export type TenantContext = {
  orgId: string;
  userId: string;
  /** "manager" covers owner, admin and manager memberships; everyone else is staff. */
  role: "staff" | "manager";
};

export async function resolveTenantContext(database: D1Database, verifiedClaims: unknown): Promise<TenantContext | null> {
  const claims = claimsSchema.safeParse(verifiedClaims);
  if (!claims.success) return null;
  const { sub: userId, org_id: orgId } = claims.data;
  // The company comes only from the verified token. Membership and role are
  // re-read on every request, so a removal or demotion applies on the next call.
  const membership = await database.prepare(
    'SELECT role FROM member WHERE "organizationId" = ? AND "userId" = ?',
  ).bind(orgId, userId).first<{ role: string }>();
  if (!membership) return null;

  const roles = membership.role.split(",").map((role) => role.trim());
  const role = roles.some((value) => value === "owner" || value === "admin" || value === "manager") ? "manager"
    : roles.some((value) => value === "member" || value === "staff") ? "staff" : null;
  if (!role) return null;
  return { orgId, userId, role };
}

export function tenantKey(context: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  return ["org", context.orgId, ...parts].map(encodeURIComponent).join(":");
}

export function tenantObjectName(context: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(context, "user", context.userId);
}

export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  operation: (client: Client, orgId: string) => Promise<T>,
): Promise<T> {
  if (!orgId) throw new Error("A verified company is required.");
  return runSpan("db.transaction", { "db.system": "postgresql", "tenant.id": orgId }, () => withPostgres(connectionString, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await operation(client, orgId);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }));
}
