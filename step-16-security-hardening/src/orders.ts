import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant, type TenantContext } from "./tenant.ts";
import { confirmAction, markUntrusted, sanitizeUntrustedText, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { appendEvent, claimThresholdEvent, type EmittedEvent } from "./events.ts";

import { widgets } from "./widget-uris.ts";

const id = z.number().int().min(1).max(2_147_483_647);
const date = z.iso.date();
const cursor = z.object({ date, id }).strict();
const pagination = z.object({
  from: date.optional(), to: date.optional(), customer_id: id.optional(),
  product_id: id.optional(), cursor: cursor.optional(), limit: z.number().int().min(1).max(25).default(10),
}).strict().refine(({ from, to }) => !from || !to || from <= to, "The start date must precede the end date.");
const order = z.object({
  order_id: id, ordered_on: date, customer_id: id, customer: z.string(), total: z.string(),
});
const summaryRow = z.object({ label: z.string(), orders: z.number().int(), revenue: z.string() });
const grouping = z.enum(["month", "product", "customer"]);
const groupSql = {
  month: { label: "to_char(o.ordered_on, 'YYYY-MM')", distinctKey: "" },
  product: { label: "p.name", distinctKey: ", p.product_id" },
  customer: { label: "c.name", distinctKey: ", c.customer_id" },
} as const;
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export class OrderInputError extends Error {}

const orderLine = z.object({ product_id: id, quantity: z.number().int().min(1).max(1000) }).strict();
export type CreateOrderInput = {
  customer_id: number;
  ordered_on: string;
  items: z.infer<typeof orderLine>[];
};

export async function createOrder(client: Client, orgId: string, input: CreateOrderInput, actorId: string | null = null) {
  const productIds = input.items.map((item) => item.product_id);
  if (new Set(productIds).size !== productIds.length) throw new OrderInputError("Combine repeated products into one line.");
  const customer = await client.query<{ name: string }>("SELECT name FROM sales.customers WHERE org_id = $1 AND customer_id = $2", [orgId, input.customer_id]);
  const products = await client.query("SELECT product_id FROM sales.products WHERE org_id = $1 AND product_id = ANY($2::int[])", [orgId, productIds]);
  if (!customer.rowCount || products.rowCount !== productIds.length) throw new OrderInputError("Customer or product not found in this company.");

  // Serialize ID allocation for this company until the transaction commits.
  await client.query("SELECT pg_advisory_xact_lock(50600, hashtext($1))", [orgId]);
  const inserted = await client.query<{ order_id: number }>(
    `INSERT INTO sales.orders (org_id, order_id, ordered_on, customer_id)
     SELECT $1, coalesce(max(order_id), 0) + 1, $2, $3 FROM sales.orders WHERE org_id = $1
     RETURNING order_id`, [orgId, input.ordered_on, input.customer_id],
  );
  const orderId = inserted.rows[0].order_id;
  const { rows } = await client.query<{ total: string; lines: number }>(
    `WITH inserted AS (
      INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
      SELECT $1, $2, x.ordinality::integer, x.product_id, x.quantity, p.current_price
      FROM unnest($3::int[], $4::int[]) WITH ORDINALITY AS x(product_id, quantity, ordinality)
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = x.product_id
      RETURNING quantity, unit_price
    ) SELECT sum(quantity * unit_price)::text AS total, count(*)::integer AS lines FROM inserted`,
    [orgId, orderId, productIds, input.items.map((item) => item.quantity)],
  );
  if (rows[0].lines !== input.items.length) throw new OrderInputError("Customer or product not found in this company.");
  const order = { order_id: orderId, ...rows[0] };
  // Written in the same transaction as the order: the event exists exactly when the order does.
  const events: EmittedEvent[] = [
    await appendEvent(client, orgId, "order.created", {
      order_id: orderId,
      ordered_on: input.ordered_on,
      customer_name: customer.rows[0].name,
      total: rows[0].total,
    }, actorId),
  ];
  const threshold = await claimThresholdEvent(client, orgId, input.ordered_on, actorId);
  if (threshold) events.push(threshold);
  return { order, events };
}

export function registerOrderTools(
  server: McpServer,
  identity: Pick<TenantContext, "orgId" | "userId">,
  connectionString: string | undefined,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  async function run<T extends Record<string, unknown>>(operation: Parameters<typeof forTenant<T>>[2]) {
    try {
      if (!connectionString) throw new Error("Database binding is missing.");
      const structuredContent = await forTenant<T>(connectionString, identity.orgId, operation);
      return { content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }], structuredContent };
    } catch (error) {
      const message = error instanceof OrderInputError ? error.message : "The order service is unavailable. Try again shortly.";
      return { content: [{ type: "text" as const, text: message }], isError: true };
    }
  }

  server.registerTool("list_orders", {
    description: "Display a table of recent orders for your company. Reuse the returned next_cursor and keep the same filters to get the next page.",
    inputSchema: pagination, outputSchema: z.object({ orders: z.array(order), next_cursor: cursor.nullable() }),
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgets.orders } },
  }, async (input) => markUntrusted(await run(async (client, orgId) => {
    const { rows } = await client.query(
      `SELECT o.order_id, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on, o.customer_id,
              c.name AS customer, coalesce(sum(i.quantity * i.unit_price), 0)::text AS total
       FROM sales.orders o JOIN sales.customers c USING (org_id, customer_id)
       LEFT JOIN sales.order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND ($2::date IS NULL OR o.ordered_on >= $2)
         AND ($3::date IS NULL OR o.ordered_on <= $3) AND ($4::integer IS NULL OR o.customer_id = $4)
         AND ($5::integer IS NULL OR EXISTS (
           SELECT 1 FROM sales.order_items x WHERE x.org_id = $1 AND x.order_id = o.order_id AND x.product_id = $5
         ))
         AND ($6::date IS NULL OR (o.ordered_on, o.order_id) < ($6, $7::integer))
       GROUP BY o.order_id, o.ordered_on, o.customer_id, c.name
       ORDER BY o.ordered_on DESC, o.order_id DESC LIMIT $8`,
      [orgId, input.from, input.to, input.customer_id, input.product_id, input.cursor?.date, input.cursor?.id, input.limit + 1],
    );
    const orders = z.array(order).parse(rows.slice(0, input.limit))
      .map((row) => ({ ...row, customer: sanitizeUntrustedText(row.customer, 200) }));
    const last = orders.at(-1);
    return { orders, next_cursor: rows.length > input.limit && last ? { date: last.ordered_on, id: last.order_id } : null };
  })));

  server.registerTool("get_order", {
    description: "Look up an order by its order number in the company selected at sign-in.",
    inputSchema: z.object({ order_id: id }).strict(), outputSchema: z.object({ order }),
    annotations: readOnly,
  }, async ({ order_id }) => markUntrusted(await run(async (client, orgId) => {
    const { rows } = await client.query(
      `SELECT o.order_id, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on, o.customer_id,
              c.name AS customer, coalesce(sum(i.quantity * i.unit_price), 0)::text AS total
       FROM sales.orders o JOIN sales.customers c USING (org_id, customer_id)
       LEFT JOIN sales.order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND o.order_id = $2
       GROUP BY o.order_id, o.ordered_on, o.customer_id, c.name`, [orgId, order_id],
    );
    if (!rows.length) throw new OrderInputError("Order not found in this company.");
    const found = order.parse(rows[0]);
    return { order: { ...found, customer: sanitizeUntrustedText(found.customer, 200) } };
  })));

  server.registerTool("get_sales_summary", {
    description: "Display a sales chart summarizing company order counts and revenue by month, product or customer, with at most 24 groups.",
    inputSchema: z.object({ group_by: grouping }).strict(),
    outputSchema: z.object({ groups: z.array(summaryRow), truncated: z.boolean() }), annotations: readOnly,
    _meta: { ui: { resourceUri: widgets.sales } },
  }, async ({ group_by }) => markUntrusted(await run(async (client, orgId) => {
    const { label, distinctKey } = groupSql[group_by];
    const { rows } = await client.query(
      `SELECT ${label} AS label, count(DISTINCT o.order_id)::integer AS orders,
              sum(i.quantity * i.unit_price)::text AS revenue
       FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
       JOIN sales.products p USING (org_id, product_id) JOIN sales.customers c USING (org_id, customer_id)
       WHERE o.org_id = $1 GROUP BY 1${distinctKey}
       ORDER BY sum(i.quantity * i.unit_price) DESC, 1${distinctKey} LIMIT 25`, [orgId],
    );
    const groups = z.array(summaryRow).parse(rows.slice(0, 24))
      .map((row) => ({ ...row, label: sanitizeUntrustedText(row.label, 200) }));
    return { groups, truncated: rows.length > 24 };
  })));

  server.registerTool("create_order", {
    description: "Record a new order for your company using current catalog prices. The first call requests confirmation. For the two-call fallback, proceed only after user approval with the same order fields and confirmation token. Do not retry automatically.",
    inputSchema: z.object({ customer_id: id, ordered_on: date, items: z.array(orderLine).min(1).max(25), confirmation_token: z.string().max(4000).optional() }).strict(),
    outputSchema: z.object({
      order_id: id.optional(), lines: z.number().int().optional(), total: z.string().optional(),
      confirmation_required: z.literal(true).optional(), confirmation_token: z.string().optional(), message: z.string().optional(),
    }).strict().refine((result) => result.confirmation_required
      ? result.confirmation_token !== undefined && result.message !== undefined
      : result.order_id !== undefined && result.lines !== undefined && result.total !== undefined),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
    _meta: { ui: { visibility: ["model", "app"] } },
  }, async (input, ctx) => {
    const { confirmation_token: _token, ...orderInput } = input;
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "create_order",
      args: input,
      word: "CREATE ORDER",
      message: `Create an order for customer #${input.customer_id} on ${input.ordered_on} at current catalog prices. Items: ${input.items.map(({ product_id, quantity }) => `#${product_id} × ${quantity}`).join(", ")}. Type CREATE ORDER to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      if (!connectionString) throw new Error("Database binding is missing.");
      const { order: created } = await forTenant(connectionString, identity.orgId, (client, orgId) =>
        createOrder(client, orgId, orderInput, identity.userId));
      return { content: [{ type: "text" as const, text: JSON.stringify(created) }], structuredContent: created };
    } catch (error) {
      const message = error instanceof OrderInputError ? error.message : "The order service is unavailable. Try again shortly.";
      return { content: [{ type: "text" as const, text: message }], isError: true };
    }
  });
}
