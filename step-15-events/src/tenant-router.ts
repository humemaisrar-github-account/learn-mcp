import type { TenantContext } from "./tenant";

type SalesBindings = Partial<Record<TenantContext["databaseBinding"], Pick<Hyperdrive, "connectionString">>>;

export function tenantConnection(context: TenantContext, bindings: SalesBindings): string | undefined {
  return bindings[context.databaseBinding]?.connectionString;
}
