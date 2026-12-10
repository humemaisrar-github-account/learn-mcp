import type { Client } from "pg";
import { z } from "zod";
import { withPostgres } from "./postgres.ts";
import { runSpan } from "./observability.ts";

const claimsSchema = z.object({ sub: z.string().min(1), org_id: z.string().min(1) });

type DatabaseRoute =
  | { tier: "shared"; databaseBinding: "SALES_DB" }
  | { tier: "enterprise"; databaseBinding: "ENTERPRISE_SALES_DB" };

export type TenantContext = DatabaseRoute & {
  orgId: string;
  userId: string;
  role: "member" | "admin";
};

export type TenantEnvelope = Pick<TenantContext, "orgId" | "userId"> & { requestId: string };

export async function resolveTenantContext(database: D1Database, verifiedClaims: unknown): Promise<TenantContext | null> {
  const claims = claimsSchema.safeParse(verifiedClaims);
  if (!claims.success) return null;
  const { sub: userId, org_id: orgId } = claims.data;
  const membership = await database.prepare(
    `SELECT m.role, coalesce(t.tier, 'shared') AS tier,
       coalesce(t.database_binding, 'SALES_DB') AS database_binding
     FROM member m LEFT JOIN tenants t ON t.org_id = m.organizationId
     WHERE m.organizationId = ? AND m.userId = ?`,
  ).bind(orgId, userId).first<{ role: string; tier: string; database_binding: string }>();
  if (!membership) return null;

  const roles = membership.role.split(",").map((role) => role.trim());
  const role = roles.includes("admin") || roles.includes("owner") ? "admin" : roles.includes("member") ? "member" : null;
  if (!role) return null;
  if (membership.tier === "shared" && membership.database_binding === "SALES_DB") {
    return { orgId, userId, role, tier: "shared", databaseBinding: "SALES_DB" };
  }
  if (membership.tier === "enterprise" && membership.database_binding === "ENTERPRISE_SALES_DB") {
    return { orgId, userId, role, tier: "enterprise", databaseBinding: "ENTERPRISE_SALES_DB" };
  }
  return null;
}

export function tenantKey(context: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  return ["org", context.orgId, ...parts].map(encodeURIComponent).join(":");
}

export function tenantObjectName(context: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(context, "user", context.userId);
}

/** One usage counter object per company, shared by every member. */
export function companyBillingObject(context: Pick<TenantContext, "orgId">): string {
  return tenantKey(context, "billing");
}

/**
 * For work with no signed-in company, such as a Stripe webhook. No tenant is set,
 * so row-level security hides every tenant row; only a SECURITY DEFINER function
 * that is handed one known ID can return a row. Callers then finish tenant-scoped
 * writes through forTenant once that function has told them the company.
 */
export async function forGlobalLookup<T>(connectionString: string, operation: (client: Client) => Promise<T>): Promise<T> {
  return runSpan("db.global-lookup", { "db.system": "postgresql" }, () => withPostgres(connectionString, operation));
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
