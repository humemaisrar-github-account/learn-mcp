import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantContext } from "./tenant.ts";
import { widgets } from "./widget-uris.ts";

const kpiResult = z.object({
  active_products: z.number().int(),
  low_stock_products: z.number().int(),
  stock_value_cents: z.number().int(),
  pending_approvals: z.number().int(),
  awaiting_delivery: z.number().int(),
});

export function registerKpiTools(server: McpServer, tenant: TenantContext, connection: string) {
  server.registerTool("get_inventory_kpis", {
    description: "Show the connected company's stockroom key numbers: active products, products at or below their reorder point, the value of stock on hand, orders waiting for approval and approved orders awaiting delivery. Shows the KPI dashboard. Use for a quick overview, a morning check or a weekly review.",
    inputSchema: z.object({}).strict(),
    outputSchema: kpiResult,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.kpis } },
  }, async () => {
    try {
      const kpis = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const { rows } = await client.query(
          `WITH stock AS (
             SELECT p.product_id, p.unit_price_cents, p.reorder_point, COALESCE(SUM(m.delta), 0)::int AS on_hand
             FROM inventory.products p
             LEFT JOIN inventory.stock_movements m ON m.product_id = p.product_id AND m.org_id = p.org_id
             WHERE p.org_id = $1 AND p.active
             GROUP BY p.org_id, p.product_id
           )
           SELECT
             (SELECT COUNT(*)::int FROM stock) AS active_products,
             (SELECT COUNT(*)::int FROM stock WHERE on_hand <= reorder_point) AS low_stock_products,
             (SELECT COALESCE(SUM(GREATEST(on_hand, 0) * unit_price_cents), 0)::int FROM stock) AS stock_value_cents,
             (SELECT COUNT(*)::int FROM inventory.purchase_orders WHERE org_id = $1 AND status = 'pending_approval') AS pending_approvals,
             (SELECT COUNT(*)::int FROM inventory.purchase_orders WHERE org_id = $1 AND status = 'approved') AS awaiting_delivery`,
          [orgId],
        );
        return kpiResult.parse(rows[0]);
      });
      const text = `${kpis.active_products} active products; ${kpis.low_stock_products} at or below the reorder point; stock value ${(kpis.stock_value_cents / 100).toFixed(2)}; ${kpis.pending_approvals} order(s) waiting for approval; ${kpis.awaiting_delivery} awaiting delivery.`;
      return { content: [{ type: "text" as const, text }], structuredContent: kpis };
    } catch {
      return { content: [{ type: "text" as const, text: "Inventory figures are unavailable. Try again shortly." }], isError: true };
    }
  });
}
