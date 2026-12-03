import { withPostgres } from "../src/postgres.ts";

const url = process.env.DATABASE_URL;
const orgId = process.argv[2]?.trim();
if (!url || !orgId || orgId === "stockroom-demo" || process.argv.length !== 3) {
  throw new Error("Set DATABASE_URL and supply a single destination company ID.");
}

const columnsByTable = {
  customers: "customer_id, name, email, city",
  categories: "category",
  products: "product_id, name, category",
  orders: "order_id, ordered_on, customer_id",
  order_items: "order_id, line_no, product_id, quantity, unit_price",
};

await withPostgres(url, async (client) => {
  await client.query("BEGIN");
  try {
    const flat = await client.query(
      `INSERT INTO staging.flat_sales (org_id, order_id, line_no, ordered_on, customer_id, customer_name, email, city, items)
       SELECT $1, order_id, line_no, ordered_on, customer_id, customer_name, email, city, items
       FROM staging.flat_sales WHERE org_id = 'stockroom-demo' ON CONFLICT DO NOTHING`,
      [orgId],
    );
    console.log(`flat_sales: ${flat.rowCount} inserted`);
    for (const [table, columns] of Object.entries(columnsByTable)) {
      const result = await client.query(
        `INSERT INTO sales.${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM sales.${table} WHERE org_id = 'stockroom-demo'
         ON CONFLICT DO NOTHING`,
        [orgId],
      );
      console.log(`${table}: ${result.rowCount} inserted`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});
