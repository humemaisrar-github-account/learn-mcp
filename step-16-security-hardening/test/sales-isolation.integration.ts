import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerOrderTools } from "../src/orders.ts";
import { registerSalesTools } from "../src/sales.ts";
import { confirmAction, createConfirmationCodec } from "../src/security.ts";

const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(connector, "Configure the Step 16 shared connector before testing.");
assert.equal(new URL(connector).username, "stockroom_step16_connector");

const response = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  content: z.array(z.object({ text: z.string() })),
});

function toolsFor(company: string) {
  const identity = { orgId: company, userId: `user-${company}` };
  const confirmation = createConfirmationCodec("test-confirmation-key-0123456789abcdef", identity);
  const context = { mcpReq: { _meta: {}, requestState: () => undefined } } as unknown as Parameters<typeof confirmAction>[0];
  const tools = new Map<string, (input: unknown) => Promise<unknown>>();
  // Capture the registered handlers while keeping the database driver and role real.
  const registry = {
    registerTool(name: string, options: { inputSchema: z.ZodType; outputSchema?: z.ZodType }, handler: (input: unknown, ctx: typeof context) => Promise<unknown>) {
      tools.set(name, async (input) => {
        const result = response.parse(await handler(options.inputSchema.parse(input), context));
        if (!result.isError) options.outputSchema?.parse(result.structuredContent);
        return result;
      });
    },
  } as unknown as McpServer;
  registerSalesTools(registry, company, connector);
  registerOrderTools(registry, identity, connector, confirmation);
  return async (name: string, input: unknown = {}) => {
    const handler = tools.get(name);
    assert.ok(handler, name);
    return response.parse(await handler(input));
  };
}

const demo = toolsFor("stockroom-demo");
const empty = toolsFor(`matrix-${randomUUID()}`);
for (const [name, input, field] of [
  ["list_orders", { limit: 1 }, "orders"],
  ["get_sales_summary", { group_by: "month" }, "groups"],
  ["answer_business_question", { question: "monthly_order_count" }, "rows"],
  ["compare_designs", { question: "customer_city_conflicts" }, "flat"],
] as const) {
  const present = await demo(name, input);
  const absent = await empty(name, input);
  assert.ok(Array.isArray(present.structuredContent?.[field]) && present.structuredContent[field].length > 0, name);
  assert.deepEqual(absent.structuredContent?.[field], [], name);
  if (name === "compare_designs") assert.deepEqual(absent.structuredContent?.normalized, []);
}
const publicSchema = await demo("describe_schema");
assert.ok(publicSchema.structuredContent?.columns);
assert.deepEqual(await empty("describe_schema"), publicSchema);

assert.ok((await demo("get_order", { order_id: 1 })).structuredContent?.order);
const foreignOrder = await empty("get_order", { order_id: 1 });
const missingOrder = await demo("get_order", { order_id: 2147483647 });
assert.equal(foreignOrder.isError, true);
assert.deepEqual(foreignOrder, missingOrder);

const request = { customer_id: 1, ordered_on: "2025-01-01", items: [{ product_id: 1, quantity: 1 }] };
const beforeReview = await demo("list_orders", { limit: 25 });
const prompt = await demo("create_order", request);
assert.equal(prompt.structuredContent?.confirmation_required, true);
const token = z.string().parse(prompt.structuredContent?.confirmation_token);
const forwarded = await empty("create_order", { ...request, confirmation_token: token });
assert.equal(forwarded.isError, true);
assert.match(forwarded.content[0].text, /confirmation token is invalid/);
const changed = await demo("create_order", { ...request, ordered_on: "2025-01-02", confirmation_token: token });
assert.equal(changed.isError, true);
assert.match(changed.content[0].text, /does not match this action/);
assert.deepEqual(await demo("list_orders", { limit: 25 }), beforeReview);

async function confirmOrder(call: typeof demo, input: typeof request) {
  const review = await call("create_order", input);
  const confirmation_token = z.string().parse(review.structuredContent?.confirmation_token);
  return call("create_order", { ...input, confirmation_token });
}
const crossCompany = await confirmOrder(empty, request);
const missing = await confirmOrder(demo, { ...request, customer_id: 2147483647 });
assert.equal(crossCompany.isError, true);
assert.equal(missing.isError, true);
assert.deepEqual(crossCompany.content, missing.content);
assert.deepEqual((await empty("list_orders")).structuredContent?.orders, []);
console.log("Sales tool isolation checks passed with the Neon dev connector.");
