import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerOrderTools } from "../src/orders.ts";
import { registerSalesTools } from "../src/sales.ts";

const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(connector, "Configure the Step 15 shared connector before testing.");
assert.equal(new URL(connector).username, "stockroom_step15_connector");

const response = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  content: z.array(z.object({ text: z.string() })),
});

function toolsFor(company: string) {
  const tools = new Map<string, (input: unknown) => Promise<unknown>>();
  // Capture the registered handlers while keeping the database driver and role real.
  const registry = {
    registerTool(name: string, options: { inputSchema: z.ZodType }, handler: (input: unknown) => Promise<unknown>) {
      tools.set(name, (input) => handler(options.inputSchema.parse(input)));
    },
  } as unknown as McpServer;
  registerSalesTools(registry, company, connector);
  registerOrderTools(registry, { orgId: company, userId: `user-${company}` }, connector);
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
const crossCompany = await empty("create_order", request);
const missing = await demo("create_order", { ...request, customer_id: 2147483647 });
assert.equal(crossCompany.isError, true);
assert.equal(missing.isError, true);
assert.deepEqual(crossCompany.content, missing.content);
assert.deepEqual((await empty("list_orders")).structuredContent?.orders, []);
console.log("Sales tool isolation checks passed with the Neon dev connector.");
