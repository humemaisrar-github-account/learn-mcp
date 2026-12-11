import type { Client } from "pg";
import { withPostgres } from "../src/postgres.ts";

// Seeds two sample companies: give the org IDs of two accounts signed in to
// your deployment. The first gets the wholesaler catalog, the second the
// grocer's. Running it again for a company that already has suppliers changes
// nothing, so it is safe to retry.
//
// Usage: npm run db:seed -- <orgIdA> <orgIdB>

const url = process.env.DATABASE_URL;
const orgIds = process.argv.slice(2).map((value) => value.trim()).filter(Boolean);
if (!url || orgIds.length !== 2 || new Set(orgIds).size !== 2) {
  throw new Error("Set DATABASE_URL, then supply two different company IDs from your sign-in database.");
}

type ProductSeed = {
  sku: string; name: string; priceCents: number; reorderPoint: number; opening: number;
};

type SupplierSeed = {
  name: string; email: string; leadTimeDays: number; paymentTerms: string; products: ProductSeed[];
};

type CompanySeed = {
  label: string;
  playbook: { reorderRules: string; approvers: string };
  suppliers: SupplierSeed[];
  pendingOrder: { supplier: string; lines: [string, number][] };
  approvedOrder: { supplier: string; lines: [string, number][] };
};

const catalogs: CompanySeed[] = [
  {
    label: "Wholesaler",
    playbook: {
      reorderRules: "Reorder when on hand is at or below the reorder point. Order two weeks of cover for fast movers and one month for the rest. Anything over 500 units of one product needs a manager's note.",
      approvers: "A manager in Stockroom approves every purchase order before it is sent.",
    },
    suppliers: [
      {
        name: "Anatolia Foods", email: "orders@anatolia-foods.example", leadTimeDays: 5, paymentTerms: "Net 30",
        products: [
          { sku: "OI-5L", name: "Olive Oil 5L", priceCents: 2450, reorderPoint: 12, opening: 9 },
          { sku: "BR-10", name: "Basmati Rice 10kg", priceCents: 1650, reorderPoint: 20, opening: 18 },
          { sku: "SO-5L", name: "Sunflower Oil 5L", priceCents: 2100, reorderPoint: 10, opening: 40 },
        ],
      },
      {
        name: "Sundara Paper Co.", email: "sales@sundara-paper.example", leadTimeDays: 7, paymentTerms: "Net 15",
        products: [
          { sku: "KB-4030", name: "Kraft Box 40x30", priceCents: 380, reorderPoint: 100, opening: 65 },
          { sku: "PT-R", name: "Paper Towel Roll", priceCents: 220, reorderPoint: 50, opening: 200 },
        ],
      },
    ],
    pendingOrder: { supplier: "Anatolia Foods", lines: [["OI-5L", 20], ["SO-5L", 15]] },
    approvedOrder: { supplier: "Sundara Paper Co.", lines: [["KB-4030", 150]] },
  },
  {
    label: "Grocer",
    playbook: {
      reorderRules: "Order fresh goods every Monday and Thursday. Reorder eggs and milk when fewer than two days of stock remains. Fruit and vegetables are ordered to forecast, not to the reorder point.",
      approvers: "The store manager approves anything over 500 units.",
    },
    suppliers: [
      {
        name: "Fresh Fields Farm", email: "hello@freshfields.example", leadTimeDays: 2, paymentTerms: "On delivery",
        products: [
          { sku: "EG-30", name: "Free-range Eggs x30", priceCents: 890, reorderPoint: 15, opening: 22 },
          { sku: "SD-1", name: "Sourdough Loaf", priceCents: 420, reorderPoint: 10, opening: 6 },
          { sku: "VB-1", name: "Seasonal Veg Box", priceCents: 1250, reorderPoint: 5, opening: 3 },
        ],
      },
      {
        name: "City Dairy", email: "orders@citydairy.example", leadTimeDays: 1, paymentTerms: "Weekly",
        products: [
          { sku: "ML-1", name: "Whole Milk 1L", priceCents: 145, reorderPoint: 40, opening: 18 },
          { sku: "GY-500", name: "Greek Yogurt 500g", priceCents: 310, reorderPoint: 20, opening: 30 },
        ],
      },
    ],
    pendingOrder: { supplier: "City Dairy", lines: [["ML-1", 24], ["GY-500", 12]] },
    approvedOrder: { supplier: "Fresh Fields Farm", lines: [["EG-30", 20]] },
  },
];

async function order(
  client: Client, orgId: string, status: "pending_approval" | "approved",
  supplierId: number, lines: [string, number][], prices: Map<string, { productId: number; priceCents: number }>,
): Promise<void> {
  const { rows } = await client.query<{ po_id: number }>(
    `INSERT INTO inventory.purchase_orders (org_id, supplier_id, status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, 'seed', ${status === "approved" ? "'seed'" : "NULL"}, ${status === "approved" ? "now()" : "NULL"})
     RETURNING po_id`,
    [orgId, supplierId, status],
  );
  for (const [sku, quantity] of lines) {
    const product = prices.get(sku);
    if (!product) throw new Error(`Seed order names unknown product ${sku}`);
    await client.query(
      `INSERT INTO inventory.purchase_order_lines (org_id, po_id, product_id, quantity, unit_price_cents)
       VALUES ($1, $2, $3, $4, $5)`,
      [orgId, rows[0].po_id, product.productId, quantity, product.priceCents],
    );
  }
}

async function seedCompany(client: Client, orgId: string, seed: CompanySeed): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const existing = await client.query("SELECT 1 FROM inventory.suppliers WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      console.log(`${orgId}: already seeded, skipped`);
      return;
    }

    const supplierIds = new Map<string, number>();
    const prices = new Map<string, { productId: number; priceCents: number }>();
    for (const supplier of seed.suppliers) {
      const inserted = await client.query<{ supplier_id: number }>(
        `INSERT INTO inventory.suppliers (org_id, name, email, lead_time_days, payment_terms)
         VALUES ($1, $2, $3, $4, $5) RETURNING supplier_id`,
        [orgId, supplier.name, supplier.email, supplier.leadTimeDays, supplier.paymentTerms],
      );
      const supplierId = inserted.rows[0].supplier_id;
      supplierIds.set(supplier.name, supplierId);
      for (const product of supplier.products) {
        const row = await client.query<{ product_id: number }>(
          `INSERT INTO inventory.products (org_id, sku, name, supplier_id, unit_price_cents, reorder_point)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING product_id`,
          [orgId, product.sku, product.name, supplierId, product.priceCents, product.reorderPoint],
        );
        prices.set(product.sku, { productId: row.rows[0].product_id, priceCents: product.priceCents });
        await client.query(
          `INSERT INTO inventory.stock_movements (org_id, product_id, delta, reason, created_by)
           VALUES ($1, $2, $3, 'opening', 'seed')`,
          [orgId, row.rows[0].product_id, product.opening],
        );
      }
    }

    await client.query(
      `INSERT INTO inventory.company_playbook (org_id, reorder_rules, approvers) VALUES ($1, $2, $3)`,
      [orgId, seed.playbook.reorderRules, seed.playbook.approvers],
    );

    for (const [status, sample] of [["pending_approval", seed.pendingOrder], ["approved", seed.approvedOrder]] as const) {
      const supplierId = supplierIds.get(sample.supplier);
      if (!supplierId) throw new Error(`Seed order names unknown supplier ${sample.supplier}`);
      await order(client, orgId, status, supplierId, sample.lines as [string, number][], prices);
    }

    await client.query("COMMIT");
    console.log(`${orgId}: seeded the ${seed.label.toLowerCase()} catalog`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

await withPostgres(url, async (client) => {
  for (const [index, orgId] of orgIds.entries()) await seedCompany(client, orgId, catalogs[index]);
});
