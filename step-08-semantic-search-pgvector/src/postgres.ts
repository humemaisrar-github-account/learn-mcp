import type { Client } from "pg";

export async function withPostgres<T>(connectionString: string, operation: (client: Client) => Promise<T>): Promise<T> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15_000, statement_timeout: 8_000 });
  client.on("error", () => console.error("Stockroom Postgres connection dropped."));
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}
