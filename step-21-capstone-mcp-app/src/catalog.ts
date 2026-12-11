import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { markUntrusted, sanitizeUntrustedText } from "./security.ts";
import { forTenant, type TenantContext } from "./tenant.ts";
import { widgets } from "./widget-uris.ts";

const page = { limit: z.number().int().min(1).max(50).default(10), offset: z.number().int().min(0).max(10_000).default(0) };

const stockRow = z.object({
  product_id: z.number().int(),
  sku: z.string(),
  name: z.string(),
  supplier_id: z.number().int(),
  supplier_name: z.string(),
  unit_price_cents: z.number().int(),
  reorder_point: z.number().int(),
  on_hand: z.number().int(),
  low_stock: z.boolean(),
});

type StockRow = z.infer<typeof stockRow>;

const stockPage = z.object({ products: z.array(stockRow), total: z.number().int() });

const searchInput = z.object({
  query: z.string().max(80).optional().describe("Words from the product name or SKU, for example \"olive oil\" or \"OI-5L\"."),
  supplier_id: z.number().int().positive().optional(),
  low_stock_only: z.boolean().default(false).describe("Return only products at or below their reorder point."),
  ...page,
}).strict();

const levelsInput = z.object({
  product_ids: z.array(z.number().int().positive()).max(50).optional(),
  low_stock_only: z.boolean().default(false),
  ...page,
}).strict();

const supplier = z.object({
  supplier_id: z.number().int(),
  name: z.string(),
  email: z.string().nullable(),
  lead_time_days: z.number().int(),
  payment_terms: z.string().nullable(),
});

async function stockPageFor(
  connection: string, orgId: string,
  options: { query?: string; supplierId?: number; productIds?: number[]; lowStockOnly: boolean; limit: number; offset: number },
): Promise<{ products: StockRow[]; total: number }> {
  return forTenant(connection, orgId, async (client, tenant) => {
    const { rows } = await client.query(
      `SELECT p.product_id, p.sku, p.name, p.supplier_id, s.name AS supplier_name,
         p.unit_price_cents, p.reorder_point,
         COALESCE(SUM(m.delta), 0)::int AS on_hand,
         COUNT(*) OVER()::int AS total
       FROM inventory.products p
       JOIN inventory.suppliers s ON s.supplier_id = p.supplier_id AND s.org_id = p.org_id
       LEFT JOIN inventory.stock_movements m ON m.product_id = p.product_id AND m.org_id = p.org_id
       WHERE p.org_id = $1 AND p.active
         AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.sku ILIKE '%' || $2 || '%')
         AND ($3::int IS NULL OR p.supplier_id = $3)
         AND ($4::int[] IS NULL OR p.product_id = ANY($4))
       GROUP BY p.org_id, p.product_id, s.org_id, s.supplier_id
       HAVING NOT $5::boolean OR COALESCE(SUM(m.delta), 0) <= p.reorder_point
       ORDER BY p.name, p.product_id
       LIMIT $6 OFFSET $7`,
      [tenant, options.query ?? null, options.supplierId ?? null, options.productIds ?? null, options.lowStockOnly, options.limit, options.offset],
    );
    const total = rows.length ? Number(rows[0].total) : 0;
    const products = rows.map((row) => stockRow.parse({
      product_id: row.product_id,
      sku: sanitizeUntrustedText(row.sku, 40),
      name: sanitizeUntrustedText(row.name, 120),
      supplier_id: row.supplier_id,
      supplier_name: sanitizeUntrustedText(row.supplier_name, 120),
      unit_price_cents: row.unit_price_cents,
      reorder_point: row.reorder_point,
      on_hand: row.on_hand,
      low_stock: row.on_hand <= row.reorder_point,
    }));
    return { products, total };
  });
}

function summary(products: StockRow[]): string {
  if (!products.length) return "No products matched.";
  const lines = products.map((product) =>
    `${product.name} (${product.sku}, product id ${product.product_id}): ${product.on_hand} on hand, reorder at ${product.reorder_point}${product.low_stock ? " — LOW" : ""}, ${(product.unit_price_cents / 100).toFixed(2)} each, from ${product.supplier_name}`);
  return lines.join("\n");
}

export function registerCatalogTools(server: McpServer, tenant: TenantContext, connection: string) {
  const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("search_products", {
    description: "Find products in the connected company's catalog by name or SKU, optionally for one supplier or only those at or below their reorder point. Returns each product's id, which the draft and order tools need. Shows the stock table. Use when someone asks what a product costs, who supplies it, or which products are running low.",
    inputSchema: searchInput, outputSchema: stockPage,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.stock } },
  }, async ({ query, supplier_id, low_stock_only, limit, offset }) => {
    try {
      const result = await stockPageFor(connection, tenant.orgId, {
        query: query?.trim() || undefined, supplierId: supplier_id, lowStockOnly: low_stock_only, limit, offset,
      });
      return markUntrusted({
        content: [{ type: "text" as const, text: `${result.total} product${result.total === 1 ? "" : "s"} matched.\n${summary(result.products)}` }],
        structuredContent: result,
      });
    } catch {
      return failure("The product catalog is unavailable. Try again shortly.");
    }
  });

  server.registerTool("get_stock_levels", {
    description: "Read current stock levels for named products, or the products at or below their reorder point. On-hand is the sum of every stock movement, and each product's id is returned for the draft and order tools. Shows the stock table. Use when someone asks how much is left, what needs reordering, or whether a product will run out.",
    inputSchema: levelsInput, outputSchema: stockPage,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.stock } },
  }, async ({ product_ids, low_stock_only, limit, offset }) => {
    try {
      const result = await stockPageFor(connection, tenant.orgId, {
        productIds: product_ids, lowStockOnly: low_stock_only, limit, offset,
      });
      const heading = low_stock_only ? `${result.total} product${result.total === 1 ? "" : "s"} at or below the reorder point.` : `${result.total} product${result.total === 1 ? "" : "s"} found.`;
      return markUntrusted({
        content: [{ type: "text" as const, text: `${heading}\n${summary(result.products)}` }],
        structuredContent: result,
      });
    } catch {
      return failure("Stock levels are unavailable. Try again shortly.");
    }
  });

  server.registerTool("list_suppliers", {
    description: "List the connected company's suppliers with their id, contact email, lead time and payment terms. Use when someone asks who supplies a product, how long a delivery takes, or on what terms the company buys; the order tools need the supplier id this returns.",
    inputSchema: z.object({ ...page }).strict(),
    outputSchema: z.object({ suppliers: z.array(supplier), total: z.number().int() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ limit, offset }) => {
    try {
      const result = await forTenant(connection, tenant.orgId, async (client, tenantId) => {
        const { rows } = await client.query(
          `SELECT supplier_id, name, email, lead_time_days, payment_terms, COUNT(*) OVER()::int AS total
           FROM inventory.suppliers WHERE org_id = $1 ORDER BY name, supplier_id LIMIT $2 OFFSET $3`,
          [tenantId, limit, offset],
        );
        const total = rows.length ? Number(rows[0].total) : 0;
        const suppliers = rows.map((row) => supplier.parse({
          supplier_id: row.supplier_id,
          name: sanitizeUntrustedText(row.name, 120),
          email: row.email ? sanitizeUntrustedText(row.email, 254) : null,
          lead_time_days: row.lead_time_days,
          payment_terms: row.payment_terms ? sanitizeUntrustedText(row.payment_terms, 200) : null,
        }));
        return { suppliers, total };
      });
      const text = result.suppliers.length
        ? result.suppliers.map((item) => `${item.name} (supplier id ${item.supplier_id}): ${item.lead_time_days}-day lead time, ${item.payment_terms ?? "no terms recorded"}${item.email ? `, ${item.email}` : ""}`).join("\n")
        : "No suppliers recorded.";
      return markUntrusted({ content: [{ type: "text" as const, text }], structuredContent: result });
    } catch {
      return failure("Suppliers are unavailable. Try again shortly.");
    }
  });
}

/** Reads the rows a purchase-order tool needs to price or receive an order. */
export async function productRows(client: Client, orgId: string, ids: number[]) {
  const { rows } = await client.query<{ product_id: number; name: string; supplier_id: number; unit_price_cents: number }>(
    "SELECT product_id, name, supplier_id, unit_price_cents FROM inventory.products WHERE org_id = $1 AND product_id = ANY($2) AND active",
    [orgId, ids],
  );
  return rows;
}
