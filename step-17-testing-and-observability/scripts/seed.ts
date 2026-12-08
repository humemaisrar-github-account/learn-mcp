import { withPostgres } from "../src/postgres.ts";

const url = process.env.DATABASE_URL;
const orgId = process.argv[2]?.trim();
if (!url || !orgId || orgId === "stockroom-demo" || process.argv.length !== 3) {
  throw new Error("Set the migration owner's DATABASE_URL and supply one destination company ID.");
}

const tables = {
  "staging.flat_sales": "order_id, line_no, ordered_on, customer_id, customer_name, email, city, items",
  "sales.customers": "customer_id, name, email, city",
  "sales.categories": "category",
  "sales.products": "product_id, name, category, current_price, description",
  "sales.orders": "order_id, ordered_on, customer_id",
  "sales.order_items": "order_id, line_no, product_id, quantity, unit_price",
};

await withPostgres(url, async (client) => {
  await client.query("BEGIN");
  try {
    const sources = Object.entries(tables);
    await client.query("SELECT set_config('app.tenant_id', 'stockroom-demo', true)");
    for (const [index, [table, columns]] of sources.entries()) {
      await client.query(`CREATE TEMP TABLE seed_${index} ON COMMIT DROP AS
        SELECT ${columns} FROM ${table} WHERE org_id = 'stockroom-demo'`);
    }
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const [index, [table, columns]] of sources.entries()) {
      const result = await client.query(`INSERT INTO ${table} (org_id, ${columns})
        SELECT $1, ${columns} FROM pg_temp.seed_${index} ON CONFLICT DO NOTHING`, [orgId]);
      console.log(`${table}: ${result.rowCount} inserted`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});
