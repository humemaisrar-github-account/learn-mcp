import type { Client } from "pg";
import { withPostgres } from "./postgres.ts";

export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  operation: (client: Client, orgId: string) => Promise<T>,
): Promise<T> {
  if (!orgId) throw new Error("A verified company is required.");
  return withPostgres(connectionString, async (client) => {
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
  });
}
