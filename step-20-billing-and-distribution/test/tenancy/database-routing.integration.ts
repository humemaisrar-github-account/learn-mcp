import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerCompanySettings } from "../../src/company-settings.ts";
import { createConfirmationCodec } from "../../src/security.ts";
import { forTenant, type TenantContext } from "../../src/tenant.ts";
import { tenantConnection } from "../../src/tenant-router.ts";

const shared = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
const enterprise = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_SALES_DB;
assert.ok(shared && enterprise, "Configure both Step 20 test database connections.");
assert.notEqual(new URL(shared).host, new URL(enterprise).host);
const bindings = { SALES_DB: { connectionString: shared }, ENTERPRISE_SALES_DB: { connectionString: enterprise } };

const orgId = `step18-test-${randomUUID()}`;
const person = { orgId, userId: "fixture-user", role: "admin" as const };
const pooled: TenantContext = { ...person, tier: "shared", databaseBinding: "SALES_DB" };
const dedicated: TenantContext = { ...person, tier: "enterprise", databaseBinding: "ENTERPRISE_SALES_DB" };
const response = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional() });
function handlers(context: TenantContext) {
  const connection = tenantConnection(context, bindings);
  assert.ok(connection);
  const confirmation = createConfirmationCodec("routing-test-key-".padEnd(40, "x"), context);
  const ctx = {
    mcpReq: { _meta: {}, inputResponses: undefined, requestState: () => undefined },
  } as never;
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const server = {
    registerTool(name: string, definition: { inputSchema: z.ZodType }, handle: (input: unknown, context: unknown) => Promise<unknown>) {
      handlers.set(name, (input) => handle(definition.inputSchema.parse(input), ctx));
    },
  } as unknown as McpServer;
  registerCompanySettings(server, context, connection, undefined, confirmation);
  return async (name: string, input: unknown = {}) => {
    const tool = handlers.get(name)!;
    const first = response.parse(await tool(input));
    const token = (first.structuredContent as { confirmation_token?: string } | undefined)?.confirmation_token;
    if (!token) return first;
    assert.equal(typeof input, "object");
    return response.parse(await tool({ ...(input as Record<string, unknown>), confirmation_token: token }));
  };
}

const sharedTools = handlers(pooled);
const enterpriseTools = handlers(dedicated);
const memberTools = handlers({ ...pooled, role: "member" });
const otherTools = handlers({ ...pooled, orgId: `other-${orgId}` });
const sharedSettings = { currency: "PKR", fiscal_year_start: 7, sales_threshold: 3000 };
const enterpriseSettings = { currency: "USD", fiscal_year_start: 1, sales_threshold: 1000 };

assert.equal((await memberTools("update_company_settings", sharedSettings)).isError, true);
assert.deepEqual((await sharedTools("update_company_settings", sharedSettings)).structuredContent, { settings: sharedSettings });
assert.deepEqual((await enterpriseTools("get_company_settings")).structuredContent, { settings: null });
assert.deepEqual((await enterpriseTools("update_company_settings", enterpriseSettings)).structuredContent, { settings: enterpriseSettings });
assert.deepEqual((await sharedTools("get_company_settings")).structuredContent, { settings: sharedSettings });
assert.deepEqual((await enterpriseTools("get_company_settings")).structuredContent, { settings: enterpriseSettings });
assert.deepEqual((await otherTools("get_company_settings")).structuredContent, { settings: null });
await assert.rejects(otherTools("get_company_settings", { org_id: orgId }));

// Deliberately omit the company predicate to test the independent database policy.
const hidden = await forTenant(shared, `other-${orgId}`, (client) => client.query("SELECT currency FROM sales.company_settings"));
assert.equal(hidden.rowCount, 0);
console.log("Verified physical routing, settings permissions, and RLS even without a company predicate.");
