import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import { EXTENSION_ID } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth.ts";
import { resolveTenantContext, tenantObjectName, type TenantContext } from "./tenant.ts";
import { listMemberCompanies } from "./company.ts";
import { serveConnectionPage } from "./connect.ts";
import { handleCompanyOAuth } from "./oauth-company.ts";
import { registerMemberTools } from "./company-members.ts";
import { registerCatalogTools } from "./catalog.ts";
import { registerPurchaseOrderTools } from "./purchase-orders.ts";
import { registerDraftTools } from "./drafts.ts";
import { registerKpiTools } from "./kpis.ts";
import { registerPlaybookTools } from "./playbook.ts";
import { attachSkills, companySkills, loadCompanyProfile } from "./skills.ts";
import { attachAuditLog, createConfirmationCodec, markUntrusted, registerAuditTool, sanitizeUntrustedText } from "./security.ts";
import { registerWidgets } from "./widgets.ts";
import { attachWriteLimit } from "./write-limit.ts";
import type { InventoryState } from "./inventory-state.ts";

export { InventoryState } from "./inventory-state.ts";

const requestIdentity = new AsyncLocalStorage<{
  identity: TenantContext;
  database: D1Database;
  connectionString: string;
  auth: ReturnType<typeof createAuth>;
  origin: string;
  inventoryState: DurableObjectNamespace<InventoryState>;
}>();

const handleMcp = createMcpHandler(() => {
  const context = requestIdentity.getStore();
  if (!context) throw new Error("MCP request has no verified company context.");
  const { identity, database, connectionString, auth, origin, inventoryState } = context;
  const confirmationSecret = process.env.CONFIRMATION_SECRET;
  if (!confirmationSecret) throw new Error("Confirmation signing is not configured.");
  // The codec is created per request, so its binding is this company and user.
  // A confirmation minted for anyone else fails verification before the handler runs.
  const confirmation = createConfirmationCodec(confirmationSecret, identity);
  const server = new McpServer(
    { name: "learn-mcp-step-21", version: "1.0.0" },
    {
      capabilities: { extensions: { [EXTENSION_ID]: {} } },
      requestState: { verify: confirmation.verify },
      instructions: "This server holds the inventory and purchasing data of the company the user is signed in to, and of no other company. Staff read stock, build purchase orders and record deliveries; only a manager approves an order or changes the playbook. Prefer the screen that matches the request: the stock table for stock questions, the reorder form for building an order on screen, the purchase-order card for one order's status, and the KPI dashboard for an overview.",
    },
  );
  // Every tool without readOnlyHint: true is a write and shares the user's exact limit.
  attachWriteLimit(server, () => inventoryState.getByName(tenantObjectName(identity)).consumeWriteCall());
  // Records every call, and every changing call in the append-only audit log.
  attachAuditLog(server, identity, connectionString);
  registerCatalogTools(server, identity, connectionString);
  registerPurchaseOrderTools(server, identity, connectionString, confirmation);
  registerDraftTools(server, identity, connectionString, inventoryState);
  registerKpiTools(server, identity, connectionString);
  registerPlaybookTools(server, identity, connectionString, confirmation);
  registerWidgets(server);
  registerMemberTools(server, identity, auth, origin, confirmation);
  registerAuditTool(server, identity, connectionString);
  // The catalog is built for this caller's verified company and read lazily, so a tool call pays
  // nothing for it and an edited playbook changes the skill's digest on the next request.
  attachSkills(server, companySkills(() => loadCompanyProfile(database, identity.orgId, connectionString)));
  server.registerTool("list_my_companies", {
    description: "List companies you belong to. Reconnect and select another company to work in it.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ companies: z.array(z.object({ name: z.string(), active: z.boolean() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    const memberships = await listMemberCompanies(database, identity.userId);
    const companies = memberships.map(({ id, name }) => ({ name, active: id === identity.orgId }));
    return {
      content: [{ type: "text", text: `Reconnect to select another company. ${JSON.stringify(companies)}` }],
      structuredContent: { companies },
    };
  });
  server.registerTool("list_company_members", {
    description: "List up to 50 members in your connected company with their role. Requires a manager.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ members: z.array(z.object({ name: z.string(), role: z.string() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    if (identity.role !== "manager") {
      return { content: [{ type: "text", text: "403: Only a manager can list members." }], isError: true };
    }
    const { results: members } = await database.prepare(
      'SELECT u.name, m.role FROM "member" m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = ? ORDER BY u.name, u.id LIMIT 50',
    ).bind(identity.orgId).all<{ name: string; role: string }>();
    const rows = members.map((member) => ({ ...member, name: sanitizeUntrustedText(member.name, 200) }));
    return markUntrusted({
      content: [{ type: "text", text: `Found ${rows.length} company members: ${rows.map((member) => `${member.name} (${member.role})`).join(", ")}` }],
      structuredContent: { members: rows },
    });
  });
  return server;
}, { route: "/mcp" });

export default {
  async fetch(request, bindings, context) {
    const { BETTER_AUTH_URL, BETTER_AUTH_SECRET, CONFIRMATION_SECRET } = process.env;
    if (!BETTER_AUTH_URL || !BETTER_AUTH_SECRET || !CONFIRMATION_SECRET) return new Response("Auth is not configured.", { status: 503 });
    const auth = createAuth(bindings.AUTH_DB, BETTER_AUTH_URL, BETTER_AUTH_SECRET);
    if (new URL(request.url).pathname !== "/mcp") {
      return await serveConnectionPage(request, auth, bindings.AUTH_DB)
        ?? await handleCompanyOAuth(request, auth, bindings.AUTH_DB,
          (company) => createAuth(bindings.AUTH_DB, BETTER_AUTH_URL, BETTER_AUTH_SECRET, company))
        ?? auth.handler(request);
    }
    const resource = new URL("/mcp", BETTER_AUTH_URL).href;
    return requireMcpAuth(auth, async (verifiedRequest, claims) => {
      const identity = await resolveTenantContext(bindings.AUTH_DB, claims);
      if (!identity) return new Response("Company membership is required.", { status: 403 });
      const connectionString = bindings.INVENTORY_DB?.connectionString;
      if (!connectionString) return new Response("Company database is unavailable.", { status: 503 });
      return requestIdentity.run({
        identity, database: bindings.AUTH_DB, connectionString, auth, origin: new URL(BETTER_AUTH_URL).origin,
        inventoryState: bindings.INVENTORY_STATE,
      },
        () => handleMcp(verifiedRequest, bindings, context));
    }, { resource, requiredScopes: ["mcp:tools"] })(request);
  },
} satisfies ExportedHandler<Env>;
