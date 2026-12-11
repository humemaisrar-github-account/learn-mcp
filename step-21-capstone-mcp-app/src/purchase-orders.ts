import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { productRows } from "./catalog.ts";
import { confirmAction, confirmationPending, markUntrusted, sanitizeUntrustedText, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, type TenantContext } from "./tenant.ts";
import { widgets } from "./widget-uris.ts";

export const poStatus = z.enum(["draft", "pending_approval", "approved", "received", "cancelled"]);

const poLine = z.object({
  product_id: z.number().int(),
  name: z.string(),
  quantity: z.number().int(),
  unit_price_cents: z.number().int(),
});

export const poDetail = z.object({
  po_id: z.number().int(),
  status: poStatus,
  supplier_id: z.number().int(),
  supplier_name: z.string(),
  note: z.string().nullable(),
  total_cents: z.number().int(),
  lines: z.array(poLine),
  created_by: z.string(),
  approved_by: z.string().nullable(),
  created_at: z.string(),
  approved_at: z.string().nullable(),
  received_at: z.string().nullable(),
});

export type PoDetail = z.infer<typeof poDetail>;

const lineInput = z.object({
  product_id: z.number().int().positive(),
  quantity: z.number().int().min(1).max(10_000),
});

export type OrderLineInput = z.infer<typeof lineInput>;

function failure(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

async function readOrder(client: Client, orgId: string, poId: number): Promise<PoDetail | null> {
  const { rows } = await client.query(
    `SELECT o.po_id, o.status, o.supplier_id, s.name AS supplier_name, o.note, o.created_by, o.approved_by,
       to_char(o.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
       to_char(o.approved_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at,
       to_char(o.received_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS received_at
     FROM inventory.purchase_orders o
     JOIN inventory.suppliers s ON s.supplier_id = o.supplier_id AND s.org_id = o.org_id
     WHERE o.org_id = $1 AND o.po_id = $2`,
    [orgId, poId],
  );
  if (!rows.length) return null;
  const order = rows[0];
  const { rows: lines } = await client.query(
    `SELECT l.product_id, p.name, l.quantity, l.unit_price_cents
     FROM inventory.purchase_order_lines l
     JOIN inventory.products p ON p.product_id = l.product_id AND p.org_id = l.org_id
     WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.name, l.product_id`,
    [orgId, poId],
  );
  return poDetail.parse({
    ...order,
    supplier_name: sanitizeUntrustedText(order.supplier_name, 120),
    note: order.note ? sanitizeUntrustedText(order.note, 500) : null,
    lines: lines.map((line) => ({ ...line, name: sanitizeUntrustedText(line.name, 120) })),
    total_cents: lines.reduce((sum, line) => sum + line.quantity * line.unit_price_cents, 0),
  });
}

/**
 * Checks the supplier and products against the tenant's own rows, prices every
 * line from the catalog (never from the caller), and writes the order and its
 * lines in the tenant transaction. Shared by the chat tool and the draft tool.
 */
export async function createOrder(
  client: Client, orgId: string, userId: string,
  supplierId: number, lines: OrderLineInput[], note: string | undefined,
): Promise<{ ok: true; order: PoDetail } | { ok: false; error: string }> {
  const supplier = await client.query<{ supplier_id: number }>(
    "SELECT supplier_id FROM inventory.suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, supplierId],
  );
  if (!supplier.rowCount) return { ok: false, error: "That supplier is not in the connected company's records." };

  const ids = [...new Set(lines.map((line) => line.product_id))];
  const products = await productRows(client, orgId, ids);
  if (products.length !== ids.length) return { ok: false, error: "One or more products are not in the connected company's catalog." };
  const wrongSupplier = products.filter((product) => product.supplier_id !== supplierId);
  if (wrongSupplier.length) return { ok: false, error: `${wrongSupplier.map((product) => product.name).join(", ")} ${wrongSupplier.length === 1 ? "is" : "are"} not supplied by that supplier.` };

  const price = new Map(products.map((product) => [product.product_id, product.unit_price_cents]));
  const { rows } = await client.query<{ po_id: number }>(
    `INSERT INTO inventory.purchase_orders (org_id, supplier_id, status, note, created_by)
     VALUES ($1, $2, 'pending_approval', $3, $4) RETURNING po_id`,
    [orgId, supplierId, note?.trim() || null, userId],
  );
  const poId = rows[0].po_id;
  for (const line of lines) {
    await client.query(
      `INSERT INTO inventory.purchase_order_lines (org_id, po_id, product_id, quantity, unit_price_cents)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (po_id, product_id) DO UPDATE SET quantity = purchase_order_lines.quantity + excluded.quantity`,
      [orgId, poId, line.product_id, line.quantity, price.get(line.product_id)],
    );
  }
  return { ok: true, order: (await readOrder(client, orgId, poId))! };
}

export function registerPurchaseOrderTools(
  server: McpServer, tenant: TenantContext, connection: string,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  server.registerTool("create_purchase_order", {
    description: "Create a purchase order for one supplier from named products and quantities. Find the supplier id with list_suppliers and each product id with search_products first, then pass those ids here. The server prices every line from the connected company's catalog, and the order waits for a manager to approve it. Use when someone asks to order, reorder or restock products.",
    inputSchema: z.object({
      supplier_id: z.number().int().positive(),
      lines: z.array(lineInput).min(1).max(50),
      note: z.string().max(500).optional(),
    }).strict(),
    outputSchema: z.object({ order: poDetail }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
    _meta: { ui: { resourceUri: widgets.purchaseOrder } },
  }, async ({ supplier_id, lines, note }) => {
    try {
      const result = await forTenant(connection, tenant.orgId, (client, orgId) =>
        createOrder(client, orgId, tenant.userId, supplier_id, lines, note));
      if (!result.ok) return failure(result.error);
      const total = (result.order.total_cents / 100).toFixed(2);
      return {
        content: [{ type: "text" as const, text: `Purchase order #${result.order.po_id} created for ${result.order.supplier_name}, ${total} in total. It waits for a manager to approve it.` }],
        structuredContent: { order: result.order },
      };
    } catch {
      return failure("The purchase order could not be created. Nothing was saved; try again shortly.");
    }
  });

  server.registerTool("approve_purchase_order", {
    description: "Approve a purchase order that is waiting for a manager. Approving is what lets the company place the order, so only a manager can do it and the manager confirms it first. Use when a manager asks to approve a named order.",
    inputSchema: z.object({
      po_id: z.number().int().positive(),
      confirmation_token: z.string().max(4000).optional(),
    }).strict(),
    outputSchema: z.union([z.object({ order: poDetail }), confirmationPending]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
    _meta: { ui: { resourceUri: widgets.purchaseOrder } },
  }, async ({ po_id, ...rest }, ctx) => {
    if (tenant.role !== "manager") return failure("403: Only a manager can approve a purchase order.");
    try {
      const current = await forTenant(connection, tenant.orgId, (client, orgId) => readOrder(client, orgId, po_id));
      if (!current) return failure("That purchase order is not in the connected company's records.");
      if (current.status !== "pending_approval") return failure(`Purchase order #${po_id} is ${current.status}, not waiting for approval.`);
      const confirmed = await confirmAction(ctx, confirmation, {
        tool: "approve_purchase_order", args: { po_id, ...rest }, word: "APPROVE ORDER",
        message: `This approves purchase order #${po_id} for ${current.supplier_name}, ${(current.total_cents / 100).toFixed(2)} in total. Type APPROVE ORDER to confirm.`,
      });
      if ("result" in confirmed) return confirmed.result;
      const order = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const updated = await client.query(
          `UPDATE inventory.purchase_orders SET status = 'approved', approved_by = $3, approved_at = now()
           WHERE org_id = $1 AND po_id = $2 AND status = 'pending_approval'`,
          [orgId, po_id, tenant.userId],
        );
        if (!updated.rowCount) return null;
        return readOrder(client, orgId, po_id);
      });
      if (!order) return failure("The order changed before it could be approved. Check its status and try again.");
      return {
        content: [{ type: "text" as const, text: `Purchase order #${po_id} approved. It can now be sent to ${order.supplier_name}.` }],
        structuredContent: { order },
      };
    } catch {
      return failure("The approval could not be saved. Try again shortly.");
    }
  });

  server.registerTool("receive_delivery", {
    description: "Record that a delivery for an approved purchase order arrived. Every line adds a received stock movement, so on-hand rises once. Use when someone says an order arrived or the stockroom received a delivery.",
    inputSchema: z.object({ po_id: z.number().int().positive() }).strict(),
    outputSchema: z.object({ order: poDetail }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scopeChallenge: writeChallenge,
    _meta: { ui: { resourceUri: widgets.purchaseOrder } },
  }, async ({ po_id }) => {
    try {
      const order = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const updated = await client.query(
          `UPDATE inventory.purchase_orders SET status = 'received', received_at = now()
           WHERE org_id = $1 AND po_id = $2 AND status = 'approved'`,
          [orgId, po_id],
        );
        if (!updated.rowCount) return null;
        await client.query(
          `INSERT INTO inventory.stock_movements (org_id, product_id, delta, reason, purchase_order_id, created_by)
           SELECT org_id, product_id, quantity, 'received', po_id, $3
           FROM inventory.purchase_order_lines WHERE org_id = $1 AND po_id = $2`,
          [orgId, po_id, tenant.userId],
        );
        return readOrder(client, orgId, po_id);
      });
      if (!order) return failure(`Purchase order #${po_id} is not approved, or its delivery is already recorded.`);
      return {
        content: [{ type: "text" as const, text: `Delivery recorded for purchase order #${po_id}; stock levels are updated.` }],
        structuredContent: { order },
      };
    } catch {
      return failure("The delivery could not be recorded. Nothing changed; try again shortly.");
    }
  });

  server.registerTool("get_purchase_order", {
    description: "Read one purchase order with its lines, status and total. Shows the purchase-order card. Use when someone asks about a named order, whether it was approved, or what is in it.",
    inputSchema: z.object({ po_id: z.number().int().positive() }).strict(),
    outputSchema: z.object({ order: poDetail.nullable() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.purchaseOrder } },
  }, async ({ po_id }) => {
    try {
      const order = await forTenant(connection, tenant.orgId, (client, orgId) => readOrder(client, orgId, po_id));
      if (!order) return failure("That purchase order is not in the connected company's records.");
      const lines = order.lines.map((line) => `${line.name} x${line.quantity}`).join(", ");
      return markUntrusted({
        content: [{ type: "text" as const, text: `Order #${order.po_id} for ${order.supplier_name}: ${order.status}, ${(order.total_cents / 100).toFixed(2)} total.${lines ? ` Lines: ${lines}.` : " No lines."}` }],
        structuredContent: { order },
      });
    } catch {
      return failure("The purchase order is unavailable. Try again shortly.");
    }
  });

  server.registerTool("list_purchase_orders", {
    description: "List recent purchase orders, optionally for one status such as pending_approval or approved. Use when someone asks what is waiting for approval, what was ordered, or what has been received.",
    inputSchema: z.object({
      status: poStatus.optional(),
      limit: z.number().int().min(1).max(50).default(10),
      offset: z.number().int().min(0).max(10_000).default(0),
    }).strict(),
    outputSchema: z.object({
      orders: z.array(z.object({
        po_id: z.number().int(), supplier_name: z.string(), status: poStatus,
        total_cents: z.number().int(), created_at: z.string(),
      })),
      total: z.number().int(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ status, limit, offset }) => {
    try {
      const result = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const { rows } = await client.query(
          `SELECT o.po_id, s.name AS supplier_name, o.status,
             COALESCE(SUM(l.quantity * l.unit_price_cents), 0)::int AS total_cents,
             to_char(o.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
             COUNT(*) OVER()::int AS total
           FROM inventory.purchase_orders o
           JOIN inventory.suppliers s ON s.supplier_id = o.supplier_id AND s.org_id = o.org_id
           LEFT JOIN inventory.purchase_order_lines l ON l.po_id = o.po_id AND l.org_id = o.org_id
           WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2)
           GROUP BY o.org_id, o.po_id, s.org_id, s.supplier_id
           ORDER BY o.created_at DESC, o.po_id DESC LIMIT $3 OFFSET $4`,
          [orgId, status ?? null, limit, offset],
        );
        const total = rows.length ? Number(rows[0].total) : 0;
        const orders = rows.map((row) => ({
          po_id: row.po_id, supplier_name: sanitizeUntrustedText(row.supplier_name, 120),
          status: row.status as z.infer<typeof poStatus>, total_cents: row.total_cents, created_at: row.created_at,
        }));
        return { orders, total };
      });
      const text = result.orders.length
        ? result.orders.map((order) => `#${order.po_id} ${order.supplier_name}: ${order.status}, ${(order.total_cents / 100).toFixed(2)}`).join("\n")
        : "No purchase orders matched.";
      return markUntrusted({ content: [{ type: "text" as const, text }], structuredContent: result });
    } catch {
      return failure("Purchase orders are unavailable. Try again shortly.");
    }
  });
}
