import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import { EXTENSION_ID } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth.ts";
import { resolveTenantContext, tenantObjectName, type TenantContext } from "./tenant.ts";
import { listMemberCompanies } from "./company.ts";
import { tenantConnection } from "./tenant-router.ts";
import { serveConnectionPage } from "./connect.ts";
import { registerSalesTools } from "./sales.ts";
import { registerKpiTools } from "./kpis.ts";
import { attachAuditLog, createConfirmationCodec, markUntrusted, registerAuditTool, sanitizeUntrustedText } from "./security.ts";
import { registerOrderTools } from "./orders.ts";
import { registerDraftTools } from "./draft-orders.ts";
import { attachWriteLimit } from "./write-limit.ts";
import { registerCompanySettings } from "./company-settings.ts";
import { registerPlaybookTools } from "./company-playbook.ts";
import { attachSkills, companySkills, loadCompanyProfile } from "./skills.ts";
import { registerMemberTools } from "./company-members.ts";
import { handleCompanyOAuth } from "./oauth-company.ts";
import { handleImportMessage, registerImportTools } from "./imports.ts";
import { registerReportTools } from "./reports.ts";
import { TASKS_EXTENSION, registerReportTasks } from "./report-tasks.ts";
import { EVENTS_EXTENSION, registerEvents } from "./events.ts";
import { dispatchPendingEvents, handleEventMessage } from "./event-delivery.ts";

import { workerEmbedder } from './embeddings';
import { registerRetrievalTools } from './retrieval-tools';

import { registerWidgets } from "./widgets.ts";
import { attachPlanCheck, createBilling, handleBillingRequest, listingModeOf, registerBillingTools } from "./billing.ts";

import type { UserState } from "./user-state.ts";
import type { CompanyEventState } from "./company-events.ts";
import type { BillingState } from "./billing-state.ts";

export { UserState } from "./user-state.ts";
export { CompanyEventState } from "./company-events.ts";
export { BillingState } from "./billing-state.ts";
export { SalesReportWorkflow } from "./report-workflow.ts";

const requestIdentity = new AsyncLocalStorage<{
  identity: TenantContext;
  database: D1Database;
  connectionString: string;
  auth: ReturnType<typeof createAuth>;
  origin: string;
  settingsCache?: KVNamespace;
  ai: Ai;
  userState: DurableObjectNamespace<UserState>;
  companyEvents: DurableObjectNamespace<CompanyEventState>;
  billingState: DurableObjectNamespace<BillingState>;
  orderImports: Queue;
  reportWorkflow: Env["REPORT_WORKFLOW"];
  listingMode: "standard" | "chatgpt-directory";
  stripeConfigured: boolean;
}>();

const handleMcp = createMcpHandler(() => {
  const context = requestIdentity.getStore();
  if (!context) throw new Error("MCP request has no verified company context.");
  const { identity, database, connectionString, auth, origin, settingsCache, ai, userState, companyEvents, billingState, orderImports, reportWorkflow, listingMode, stripeConfigured } = context;
  const confirmationSecret = process.env.CONFIRMATION_SECRET;
  if (!confirmationSecret) throw new Error("Confirmation signing is not configured.");
  // The codec is created per request, so its binding is this company and user.
  // A confirmation minted for anyone else fails verification before the handler runs.
  const confirmation = createConfirmationCodec(confirmationSecret, identity);
  const billing = createBilling({
    identity, connectionString, billing: billingState, confirmation, origin, listingMode, stripeConfigured,
  });
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "1.0.0" },
    {
      capabilities: {
        extensions: {
          [EXTENSION_ID]: {},
          [TASKS_EXTENSION]: {},
          [EVENTS_EXTENSION]: {},
        },
      },
      requestState: { verify: confirmation.verify },
      instructions: "This server holds the sales data of the company the user is signed in to, and of no other company. A long report is a standard MCP task: follow it with tasks/get, answer its question with tasks/update, and stop it with tasks/cancel. start_sales_report and get_report_status remain the fallback for chat apps without Tasks support. Business events are offered through the Events extension: events/list names them, events/poll reads them, and events/subscribe registers a webhook; list_recent_events is the fallback for chat apps without Events.",
    },
  );
  // Every tool without readOnlyHint: true is a write and shares the user's exact limit.
  attachWriteLimit(server, () => userState.getByName(tenantObjectName(identity)).consumeWriteCall());
  // Every tool call except billing's own two counts against the company's plan.
  attachPlanCheck(server, billing);
  // Records every call, and every changing call in the append-only audit log.
  attachAuditLog(server, identity, connectionString);
  registerBillingTools(server, billing);
  registerSalesTools(server, identity.orgId, connectionString);
  registerKpiTools(server, identity.orgId, connectionString);
  registerOrderTools(server, identity, connectionString);
  registerDraftTools(server, identity, connectionString, userState, confirmation);
  registerWidgets(server);
  registerCompanySettings(server, identity, connectionString, settingsCache, confirmation);
  registerPlaybookTools(server, identity, connectionString, confirmation);
  registerMemberTools(server, identity, auth, origin, confirmation);
  registerRetrievalTools(server, identity, connectionString, workerEmbedder(ai), confirmation);
  registerImportTools(server, identity, connectionString, orderImports, confirmation, billing);
  registerReportTools(server, identity, connectionString, reportWorkflow, confirmation, billing);
  registerReportTasks(server, identity, connectionString, reportWorkflow, database, billing, confirmation);
  registerEvents(server, identity, connectionString, companyEvents);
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
    const { BETTER_AUTH_URL, BETTER_AUTH_SECRET, CONFIRMATION_SECRET, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, LISTING_MODE } = process.env;
    if (!BETTER_AUTH_URL || !BETTER_AUTH_SECRET || !CONFIRMATION_SECRET) return new Response("Auth is not configured.", { status: 503 });
    const auth = createAuth(bindings.AUTH_DB, BETTER_AUTH_URL, BETTER_AUTH_SECRET);
    const listingMode = listingModeOf(LISTING_MODE);
    if (new URL(request.url).pathname !== "/mcp") {
      return await handleBillingRequest(request, {
        auth, database: bindings.AUTH_DB, bindings, origin: new URL(BETTER_AUTH_URL).origin,
        stripeSecretKey: STRIPE_SECRET_KEY, stripeWebhookSecret: STRIPE_WEBHOOK_SECRET,
        confirmationKey: CONFIRMATION_SECRET,
      })
        ?? await serveConnectionPage(request, auth, bindings.AUTH_DB)
        ?? await handleCompanyOAuth(request, auth, bindings.AUTH_DB,
          (company) => createAuth(bindings.AUTH_DB, BETTER_AUTH_URL, BETTER_AUTH_SECRET, company))
        ?? auth.handler(request);
    }
    const resource = new URL("/mcp", BETTER_AUTH_URL).href;
    return requireMcpAuth(auth, async (verifiedRequest, claims) => {
      const identity = await resolveTenantContext(bindings.AUTH_DB, claims);
      if (!identity) return new Response("Company membership is required.", { status: 403 });
      const connectionString = tenantConnection(identity, bindings);
      if (!connectionString) return new Response("Company database is unavailable.", { status: 503 });
      return requestIdentity.run({
        identity, database: bindings.AUTH_DB, connectionString, auth, origin: new URL(BETTER_AUTH_URL).origin,
        settingsCache: bindings.COMPANY_CACHE, ai: bindings.AI, userState: bindings.USER_STATE,
        companyEvents: bindings.COMPANY_EVENTS, billingState: bindings.BILLING, orderImports: bindings.ORDER_IMPORTS,
        reportWorkflow: bindings.REPORT_WORKFLOW, listingMode,
        stripeConfigured: Boolean(STRIPE_SECRET_KEY && STRIPE_WEBHOOK_SECRET),
      },
        () => handleMcp(verifiedRequest, bindings, context));
    }, { resource, requiredScopes: ["mcp:tools"] })(request);
  },
  async scheduled(_controller, env) {
    await dispatchPendingEvents(env);
  },
  async queue(batch, env) {
    for (const message of batch.messages) {
      const outcome = batch.queue.includes("-events")
        ? await handleEventMessage(env, message.body, batch.queue)
        : await handleImportMessage(env, message.body, batch.queue);
      if (outcome === "retry") message.retry();
      else message.ack();
    }
  },
} satisfies ExportedHandler<Env>;
