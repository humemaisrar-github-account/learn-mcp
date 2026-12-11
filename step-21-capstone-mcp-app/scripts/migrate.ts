import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { URL } from "node:url";
import { withPostgres } from "../src/postgres.ts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL for the Step 21 database.");

const directory = new URL("../db/migrations/", import.meta.url);
const files = (await readdir(directory)).filter((file) => /^\d{4}_[a-z_]+\.sql$/.test(file)).sort();
await withPostgres(url, async (client) => {
  await client.query("SELECT pg_advisory_lock(50521)");
  await client.query(`CREATE TABLE IF NOT EXISTS public.stockroom_inventory_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  for (const file of files) {
    const sql = await readFile(new URL(file, directory), "utf8");
    const checksum = createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
    const previous = await client.query<{checksum: string}>(
      "SELECT checksum FROM public.stockroom_inventory_migrations WHERE name = $1", [file],
    );
    if (previous.rowCount) {
      if (previous.rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${file}`);
      continue;
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO public.stockroom_inventory_migrations (name, checksum) VALUES ($1, $2)", [file, checksum]);
      await client.query("COMMIT");
      console.log(`Applied ${file}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
});
