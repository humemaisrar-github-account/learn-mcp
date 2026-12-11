import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder, poDetail } from "./purchase-orders.ts";
import { sanitizeUntrustedText, writeChallenge } from "./security.ts";
import { forTenant, tenantObjectName, type TenantContext } from "./tenant.ts";
import type { InventoryState } from "./inventory-state.ts";

const draftView = z.object({
  supplier_id: z.number().int().nullable(),
  supplier_name: z.string().nullable(),
  lines: z.array(z.object({
    product_id: z.number().int(), name: z.string(), quantity: z.number().int(), unit_price_cents: z.number().int(),
  })),
  updated_at: z.number().int().nullable(),
});

export function registerDraftTools(
  server: McpServer, tenant: TenantContext, connection: string, state: DurableObjectNamespace<InventoryState>,
) {
  const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  const object = () => state.getByName(tenantObjectName(tenant));

  async function view(): Promise<z.infer<typeof draftView>> {
    const draft = await object().viewDraft();
    if (!draft) return { supplier_id: null, supplier_name: null, lines: [], updated_at: null };
    const detail = await forTenant(connection, tenant.orgId, async (client, orgId) => {
      const supplier = await client.query<{ name: string }>(
        "SELECT name FROM inventory.suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, draft.supplier_id],
      );
      const ids = draft.lines.map((line) => line.product_id);
      const { rows: products } = ids.length
        ? await client.query<{ product_id: number; name: string; unit_price_cents: number }>(
          "SELECT product_id, name, unit_price_cents FROM inventory.products WHERE org_id = $1 AND product_id = ANY($2)",
          [orgId, ids],
        )
        : { rows: [] };
      return { supplierName: supplier.rows[0]?.name ?? null, products };
    });
    const products = new Map(detail.products.map((product) => [product.product_id, product]));
    return {
      supplier_id: draft.supplier_id,
      supplier_name: detail.supplierName ? sanitizeUntrustedText(detail.supplierName, 120) : null,
      lines: draft.lines.map((line) => ({
        product_id: line.product_id,
        name: sanitizeUntrustedText(products.get(line.product_id)?.name ?? "Unknown product", 120),
        quantity: line.quantity,
        unit_price_cents: products.get(line.product_id)?.unit_price_cents ?? 0,
      })),
      updated_at: draft.updated_at,
    };
  }

  server.registerTool("start_po_draft", {
    description: "Start a purchase-order draft for one supplier. Find the supplier id with list_suppliers first. The draft is kept for this user across messages, so lines can be added one at a time before it is submitted. Use when someone wants to build an order step by step.",
    inputSchema: z.object({ supplier_id: z.number().int().positive() }).strict(),
    outputSchema: draftView,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async ({ supplier_id }) => {
    try {
      const exists = await forTenant(connection, tenant.orgId, (client, orgId) =>
        client.query("SELECT 1 FROM inventory.suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, supplier_id]));
      if (!exists.rowCount) return failure("That supplier is not in the connected company's records.");
      const result = await object().startDraft(supplier_id);
      if (!result.ok) return failure(result.error);
      return { content: [{ type: "text" as const, text: `Draft started for supplier ${supplier_id}. Add lines with add_po_draft_line.` }], structuredContent: await view() };
    } catch {
      return failure("The draft could not be started. Try again shortly.");
    }
  });

  server.registerTool("add_po_draft_line", {
    description: "Add a product and quantity to the open purchase-order draft. Find the product id with search_products first. Adding the same product again adds to its quantity. Use when someone is building a draft order line by line.",
    inputSchema: z.object({
      product_id: z.number().int().positive(),
      quantity: z.number().int().min(1).max(10_000),
    }).strict(),
    outputSchema: draftView,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async ({ product_id, quantity }) => {
    try {
      const draft = await object().viewDraft();
      if (!draft) return failure("No purchase-order draft is open. Run start_po_draft with a supplier first.");
      const product = await forTenant(connection, tenant.orgId, (client, orgId) =>
        client.query("SELECT supplier_id FROM inventory.products WHERE org_id = $1 AND product_id = $2 AND active", [orgId, product_id]));
      if (!product.rowCount) return failure("That product is not in the connected company's catalog.");
      if (product.rows[0].supplier_id !== draft.supplier_id) return failure("That product is not supplied by the draft's supplier. Clear the draft to start one for another supplier.");
      const result = await object().addLine(product_id, quantity);
      if (!result.ok) return failure(result.error);
      return { content: [{ type: "text" as const, text: `Line saved. The draft now has ${result.draft.lines.length} line${result.draft.lines.length === 1 ? "" : "s"}.` }], structuredContent: await view() };
    } catch {
      return failure("The line could not be added. Try again shortly.");
    }
  });

  server.registerTool("view_po_draft", {
    description: "Show the open purchase-order draft with its supplier, lines and updated time. Use when someone asks what is in the current draft.",
    inputSchema: z.object({}).strict(),
    outputSchema: draftView,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    try {
      const content = await view();
      const text = content.lines.length
        ? `Draft for ${content.supplier_name}: ${content.lines.map((line) => `${line.name} x${line.quantity}`).join(", ")}`
        : "No purchase-order draft is open.";
      return { content: [{ type: "text" as const, text }], structuredContent: content };
    } catch {
      return failure("The draft is unavailable. Try again shortly.");
    }
  });

  server.registerTool("clear_po_draft", {
    description: "Discard the open purchase-order draft for this user. Nothing in the company's records changes. Use when someone wants to start the draft again or abandon it.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ cleared: z.boolean() }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async () => {
    const cleared = await object().clearDraft();
    return { content: [{ type: "text" as const, text: cleared ? "Draft discarded." : "There was no draft to discard." }], structuredContent: { cleared } };
  });

  server.registerTool("submit_po_draft", {
    description: "Turn the open draft into a real purchase order that waits for a manager's approval. The server prices every line from the catalog. Use when someone says the draft is ready to order.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ order: poDetail }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async () => {
    const snapshot = await object().snapshotDraft();
    if (!snapshot || !snapshot.draft.lines.length) return failure("The draft is empty. Add lines before submitting it.");
    try {
      const result = await forTenant(connection, tenant.orgId, (client, orgId) =>
        createOrder(client, orgId, tenant.userId, snapshot.draft.supplier_id, snapshot.draft.lines, undefined));
      if (!result.ok) return failure(result.error);
      await object().completeSubmission(snapshot.revision);
      return {
        content: [{ type: "text" as const, text: `Purchase order #${result.order.po_id} created from the draft and waiting for a manager's approval.` }],
        structuredContent: { order: result.order },
      };
    } catch {
      return failure("The draft could not be submitted. Nothing changed; try again shortly.");
    }
  });
}
