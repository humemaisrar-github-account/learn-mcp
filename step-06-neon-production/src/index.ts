import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { readCompanyIdentity, type CompanyIdentity } from "./company";
import { serveConnectionPage } from "./connect";
import { registerSalesTools } from "./sales";
import { registerOrderTools } from "./orders";

const requestIdentity = new AsyncLocalStorage<{ identity: CompanyIdentity; database: D1Database; connectionString?: string }>();

const handleMcp = createMcpHandler(() => {
  const context = requestIdentity.getStore();
  if (!context) throw new Error("MCP request has no verified company context.");
  const { identity, database, connectionString } = context;
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
  registerSalesTools(server, identity.orgId, connectionString);
  registerOrderTools(server, identity.orgId, connectionString);
  server.registerTool("list_company_members", {
    description: "List up to 50 members in your connected company. Requires an administrator role.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ members: z.array(z.object({ name: z.string(), role: z.string() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    if (identity.role !== "admin") {
      return { content: [{ type: "text", text: "403: Only company administrators can list members." }], isError: true };
    }
    const { results: members } = await database.prepare(
      'SELECT u.name, m.role FROM "member" m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = ? ORDER BY u.name, u.id LIMIT 50',
    ).bind(identity.orgId).all<{ name: string; role: string }>();
    return { content: [{ type: "text", text: `Found ${members.length} company members.` }], structuredContent: { members } };
  });
  return server;
}, { route: "/mcp" });

export default {
  async fetch(request, bindings, context) {
    const { BETTER_AUTH_URL, BETTER_AUTH_SECRET } = process.env;
    if (!BETTER_AUTH_URL || !BETTER_AUTH_SECRET) return new Response("Auth is not configured.", { status: 503 });
    const auth = createAuth(bindings.AUTH_DB, BETTER_AUTH_URL, BETTER_AUTH_SECRET);
    if (new URL(request.url).pathname !== "/mcp") return await serveConnectionPage(request, auth, bindings.AUTH_DB) ?? auth.handler(request);
    const resource = new URL("/mcp", BETTER_AUTH_URL).href;
    return requireMcpAuth(auth, async (verifiedRequest, claims) => {
      const identity = await readCompanyIdentity(bindings.AUTH_DB, claims);
      if (!identity) return new Response("Company membership is required.", { status: 403 });
      return requestIdentity.run({ identity, database: bindings.AUTH_DB, connectionString: bindings.SALES_DB.connectionString },
        () => handleMcp(verifiedRequest, bindings, context));
    }, { resource, requiredScopes: ["mcp:tools"] })(request);
  },
} satisfies ExportedHandler<Env>;
