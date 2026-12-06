import { spawnSync } from "node:child_process";
import { URL } from "node:url";

const targets = {
  shared: process.env.DATABASE_URL,
  development: process.env.STEP08_DEV_OWNER_URL,
  enterprise: process.env.STEP08_ENTERPRISE_OWNER_URL,
};
const addresses = new Set<string>();
for (const [name, connection] of Object.entries(targets)) {
  if (!connection) throw new Error(`Missing migration owner connection for ${name}.`);
  const url = new URL(connection);
  const address = `${url.hostname.replace("-pooler", "")}:${url.port || "5432"}${url.pathname}`;
  if (addresses.has(address)) throw new Error("Migration targets must be separate databases.");
  addresses.add(address);
}

for (const [name, connection] of Object.entries(targets)) {
  console.log(`Migrating ${name}.`);
  const migration = spawnSync(process.execPath, ["scripts/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: connection },
    stdio: "inherit",
  });
  if (migration.status !== 0) throw new Error(`Migration failed for ${name}.`);
}
