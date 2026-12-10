import type { CallToolResult, InputRequiredResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { createAuth } from "./auth.ts";
import {
  companyBillingObject, resolveTenantContext, type TenantContext,
} from "./tenant.ts";
import {
  costShareWords, decideUsage, limitsOf, limitMessage, money, needsCostConfirmation, reportCost,
  planIds, type CompanyPlan, type Cost, type LimitDecision, type PlanId, type UsageCounts, type Plan,
} from "./billing-plans.ts";
import type { BillingState } from "./billing-state.ts";
import {
  applyCheckoutCompleted, applySubscriptionEvent, billingStatus, claimStripeEvent, finishStripeEvent,
  loadCompanyPlan, loadPlans, planIdForPrice, recordCheckoutSession, releaseStripeEvent,
} from "./billing-db.ts";
import { createCheckoutSession, parseStripeEvent, stringField, verifyStripeSignature } from "./billing-stripe.ts";
import { argsFingerprint, confirmAction, createConfirmationCodec, type ConfirmationPayload } from "./security.ts";
import { widgets } from "./widget-uris.ts";

export type ListingMode = "standard" | "chatgpt-directory";

export function listingModeOf(value: string | undefined): ListingMode {
  return value === "chatgpt-directory" ? "chatgpt-directory" : "standard";
}

export type BillingContext = {
  identity: Pick<TenantContext, "orgId" | "userId" | "role">;
  connectionString: string;
  billing: DurableObjectNamespace<BillingState>;
  confirmation: ReturnType<typeof createConfirmationCodec>;
  origin: string;
  listingMode: ListingMode;
  stripeConfigured: boolean;
};

export type BillingService = ReturnType<typeof createBilling>;

const upgradePlanSchema = z.object({ plan: z.enum(["pro", "team"]) }).strict();

/**
 * One object per request. The plan is read from Neon on every use, so a
 * downgrade or cancellation takes effect on the next call; the counters live in
 * the company's BillingState object, which hands out usage one call at a time.
 */
export function createBilling(context: BillingContext) {
  const state = () => context.billing.getByName(companyBillingObject({ orgId: context.identity.orgId }));

  const plan = () => loadCompanyPlan(context.connectionString, context.identity.orgId);
  const usage = () => state().usage();
  const preview = async (cost: Cost): Promise<LimitDecision> => decideUsage(limitsOf((await plan()).plan), await usage(), cost);
  const reserve = async (cost: Cost) => state().consume(limitsOf((await plan()).plan), cost);

  const nextPlan = (current: PlanId): "pro" | "team" | null =>
    current === "free" ? "pro" : current === "pro" ? "team" : null;

  /** A personal, sealed link to this server's checkout page, for admins only. */
  async function upgradeUrl(ctx: ServerContext, target: PlanId): Promise<string | null> {
    if (context.listingMode !== "standard" || context.identity.role !== "admin") return null;
    const state = await context.confirmation.mint({ tool: "upgrade_plan", args: await argsFingerprint({ plan: target }) }, ctx);
    const params = new URLSearchParams({ plan: target, org: context.identity.orgId, state });
    return `${context.origin}/billing/checkout?${params.toString()}`;
  }

  async function limitText(decision: Extract<LimitDecision, { allowed: false }>, ctx: ServerContext): Promise<string> {
    const current = await plan().catch(() => null);
    const target = current ? nextPlan(current.plan.id) : null;
    const url = target ? await upgradeUrl(ctx, target).catch(() => null) : null;
    return limitMessage(decision, { upgradeUrl: url, listingMode: context.listingMode });
  }

  async function reserveReport(months: number, ctx: ServerContext): Promise<{ ok: true } | { ok: false; text: string }> {
    const decision = await reserve(reportCost(months));
    if (decision.allowed) return { ok: true };
    return { ok: false, text: await limitText(decision, ctx) };
  }

  return { context, plan, usage, preview, reserve, reserveReport, upgradeUrl, limitText, nextPlan };
}

/** True when a report of this size should be confirmed before it uses plan units. */
export async function reportNeedsConfirmation(billing: BillingService, months: number): Promise<{
  plan: CompanyPlan; needed: boolean; message: string;
}> {
  const current = await billing.plan();
  return {
    plan: current,
    needed: needsCostConfirmation(current.plan, months),
    message: `This report uses ${costShareWords(current.plan, months)} on the ${current.plan.name} plan.`,
  };
}

type AnyRegister = (...args: unknown[]) => unknown;
const billingTools = new Set(["get_my_plan", "upgrade_plan"]);

/**
 * Counts every tool call (billing's own tools excepted) against the company's
 * monthly plan. Report units are reserved separately, after the costly-action
 * confirmation, so a declined confirmation costs no units.
 */
export function attachPlanCheck(server: McpServer, billing: BillingService) {
  const register = server.registerTool.bind(server) as AnyRegister;
  (server as unknown as { registerTool: AnyRegister }).registerTool = (name, definition, handler) => {
    if (billingTools.has(String(name))) return register(name, definition, handler);
    return register(name, definition, async (...args: unknown[]) => {
      const ctx = args[args.length - 1] as ServerContext;
      const decision = await billing.reserve({ calls: 1, reportUnits: 0 }).catch(() => null);
      if (!decision || !decision.allowed) {
        const text = decision
          ? await billing.limitText(decision, ctx)
          : "The plan and its usage could not be checked just now, so nothing was run. Try again shortly.";
        return { content: [{ type: "text" as const, text }], isError: true };
      }
      return (handler as AnyRegister)(...args);
    });
  };
}

const planOutput = z.object({
  plan: z.object({
    id: z.enum(planIds),
    name: z.string(),
    price: z.string(),
    status: z.enum(["active", "past_due", "canceled"]),
  }),
  usage: z.object({
    period: z.string(),
    calls_used: z.number().int(),
    calls_limit: z.number().int(),
    report_units_used: z.number().int(),
    report_units_limit: z.number().int(),
    resets_on: z.string(),
  }),
  upgrade: z.object({
    allowed: z.boolean(),
    url: z.string().nullable(),
    plans: z.array(z.object({ id: z.enum(planIds), name: z.string(), price: z.string(), calls_limit: z.number().int(), report_units_limit: z.number().int() })),
  }),
  listing_mode: z.enum(["standard", "chatgpt-directory"]),
});

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export type ReportCharge = { planId: PlanId } | { result: CallToolResult | InputRequiredResult };

/**
 * Checks a report against the plan, asks for the step-16 sealed confirmation
 * when it uses a quarter or more of the month's units, then reserves the units.
 * Nothing is reserved when the person declines, and the returned plan id
 * travels with the job so a later cancellation stops queued work.
 */
export async function chargeReport(billing: BillingService, options: {
  months: number;
  ctx: ServerContext;
  confirmation: ReturnType<typeof createConfirmationCodec>;
  tool: string;
  args: Record<string, unknown>;
}): Promise<ReportCharge> {
  const current = await billing.plan().catch(() => null);
  if (!current) return { result: { content: [{ type: "text" as const, text: "The plan could not be read, so the report was not started. Try again shortly." }], isError: true } };
  const cost = reportCost(options.months);
  const decision = decideUsage(limitsOf(current.plan), await billing.usage(), cost);
  if (!decision.allowed) {
    return { result: { content: [{ type: "text" as const, text: await billing.limitText(decision, options.ctx) }], isError: true } };
  }
  if (needsCostConfirmation(current.plan, options.months)) {
    const confirmed = await confirmAction(options.ctx, options.confirmation, {
      tool: options.tool, args: options.args, word: "CONFIRM REPORT",
      message: `This report uses ${costShareWords(current.plan, options.months)} on the ${current.plan.name} plan. Type CONFIRM REPORT to start it.`,
    });
    if ("result" in confirmed) return { result: confirmed.result };
  }
  const reservation = await billing.reserve(cost);
  if (!reservation.allowed) {
    return { result: { content: [{ type: "text" as const, text: await billing.limitText(reservation, options.ctx) }], isError: true } };
  }
  return { planId: current.plan.id };
}

export function registerBillingTools(server: McpServer, billing: BillingService) {
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("get_my_plan", {
    description:
      "Show the company's current plan, its monthly limits, how much of this month's tool calls and report units are used, when they reset, and the plans available. Shows an upgrade link to company administrators in the standard listing. Use it when the user asks about their plan, limits or usage, or after an upgrade.",
    inputSchema: z.object({}).strict(),
    outputSchema: planOutput,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgets.plan } },
  }, async (_input, ctx) => {
    let current: CompanyPlan;
    let used: UsageCounts;
    let catalog: Plan[];
    try {
      [current, used, catalog] = await Promise.all([billing.plan(), billing.usage(), loadPlans(billing.context.connectionString)]);
    } catch {
      return failed("The plan and its usage could not be read. Try again shortly.");
    }
    const limits = limitsOf(current.plan);
    const target = billing.nextPlan(current.plan.id);
    const url = target ? await billing.upgradeUrl(ctx, target).catch(() => null) : null;
    const structuredContent = {
      plan: { id: current.plan.id, name: current.plan.name, price: `${money(current.plan.priceCents)}/month`, status: current.status },
      usage: {
        period: used.period, calls_used: used.calls, calls_limit: limits.callsPerMonth,
        report_units_used: used.reportUnits, report_units_limit: limits.reportUnitsPerMonth,
        resets_on: new Date(Date.UTC(Number(used.period.slice(0, 4)), Number(used.period.slice(5, 7)), 1)).toISOString().slice(0, 10),
      },
      upgrade: {
        allowed: billing.context.listingMode === "standard",
        url,
        plans: catalog.map((entry) => ({
          id: entry.id, name: entry.name, price: `${money(entry.priceCents)}/month`,
          calls_limit: entry.callsPerMonth, report_units_limit: entry.reportUnitsPerMonth,
        })),
      },
      listing_mode: billing.context.listingMode,
    };
    const text = `Plan: ${structuredContent.plan.name} (${structuredContent.plan.price}, ${current.status}). ` +
      `This month (${used.period}): ${used.calls} of ${limits.callsPerMonth} tool calls, ${used.reportUnits} of ${limits.reportUnitsPerMonth} report units. ` +
      `It resets on ${structuredContent.usage.resets_on}.`;
    return { content: [{ type: "text" as const, text: `${text}\n${JSON.stringify(structuredContent)}` }], structuredContent };
  });

  server.registerTool("upgrade_plan", {
    description:
      "Start an upgrade of the company's plan by opening the Stripe test-mode checkout page outside the chat, which needs the company administrator's approval. Company administrators only. The plan changes only after Stripe confirms the payment through its webhook; call get_my_plan after paying.",
    inputSchema: upgradePlanSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (input, ctx) => {
    if (billing.context.identity.role !== "admin") return failed("403: Only company administrators can change the plan.");
    if (billing.context.listingMode !== "standard") {
      return failed("Plan changes are not offered from this listing. Ask your company administrator to change the plan.");
    }
    if (!billing.context.stripeConfigured) return failed("Billing is not configured on this server yet.");
    const current = await billing.plan().catch(() => null);
    if (!current) return failed("The current plan could not be read. Try again shortly.");
    if (current.plan.id === input.plan) {
      return { content: [{ type: "text" as const, text: `The company is already on the ${current.plan.name} plan.` }] };
    }

    // A retry after the URL elicitation carries the sealed state minted below.
    const sealed = ctx.mcpReq.requestState<ConfirmationPayload>();
    if (sealed) {
      if (sealed.tool !== "upgrade_plan" || sealed.args !== await argsFingerprint({ plan: input.plan })) {
        return failed("The upgrade does not match this request, so nothing was changed. Start it again.");
      }
      const answer = inputResponse(ctx.mcpReq.inputResponses, "upgrade");
      if (answer.kind === "elicit" && answer.action === "accept") {
        const now = await billing.plan().catch(() => null);
        const text = now && now.plan.id !== current.plan.id
          ? `The company is now on the ${now.plan.name} plan.`
          : "The checkout page was opened outside the chat. After the test payment completes, the plan changes through Stripe's webhook; call get_my_plan to confirm.";
        return { content: [{ type: "text" as const, text }] };
      }
      return { content: [{ type: "text" as const, text: "The upgrade was not opened, so the plan is unchanged." }] };
    }

    const url = await billing.upgradeUrl(ctx, input.plan);
    if (!url) return failed("The upgrade link could not be created. Try again shortly.");

    return inputRequired({
      requestState: await billing.context.confirmation.mint({ tool: "upgrade_plan", args: await argsFingerprint({ plan: input.plan }) }, ctx),
      inputRequests: {
        upgrade: inputRequired.elicitUrl({
          message: `Open the Stripe test-mode checkout page for the ${input.plan === "pro" ? "Pro" : "Team"} plan in your browser, outside this chat.`,
          url,
        }),
      },
    });
  });
}

// ---- Browser pages and the Stripe webhook ----

type Auth = ReturnType<typeof createAuth>;

export type BillingHttpOptions = {
  auth: Auth;
  database: D1Database;
  bindings: Pick<Env, "SALES_DB" | "ENTERPRISE_SALES_DB">;
  stripeSecretKey: string | undefined;
  stripeWebhookSecret: string | undefined;
  origin: string;
  confirmationKey: string;
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>body{font:16px/1.55 system-ui,sans-serif;color:#152c28;background:#edf3ee;margin:0;display:grid;place-items:center;min-height:100svh}` +
    `main{width:min(100%,30rem);box-sizing:border-box;padding:2.5rem;background:#fff;border:1px solid #ccd9d0;border-radius:1rem}` +
    `button{background:#135548;color:#fff;border:0;border-radius:.5rem;padding:.7rem 1rem;font:inherit;font-weight:600;cursor:pointer}</style></head>` +
    `<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
    { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

/** The signed-in member's role in a company, or null. */
async function memberRole(database: D1Database, orgId: string, userId: string): Promise<string | null> {
  const row = await database.prepare('SELECT role FROM "member" WHERE "organizationId" = ? AND "userId" = ?')
    .bind(orgId, userId).first<{ role: string }>();
  if (!row) return null;
  return row.role.split(",").map((role) => role.trim()).some((role) => role === "admin" || role === "owner") ? "admin" : "member";
}

async function checkoutPage(request: Request, options: BillingHttpOptions): Promise<Response> {
  const url = new URL(request.url);
  const plan = z.enum(["pro", "team"]).safeParse(url.searchParams.get("plan"));
  const orgId = url.searchParams.get("org");
  const sealed = url.searchParams.get("state");
  if (!plan.success || !orgId || !sealed) return page("Upgrade Stockroom", "<p>This upgrade link is incomplete. Ask again from chat.</p>", 400);

  const session = await options.auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page("Sign in first", `<p>Sign in to Stockroom in this browser, then open the upgrade link again.</p>` +
      `<p><a href="/sign-in">Sign in</a></p>`, 401);
  }
  if (await memberRole(options.database, orgId, session.user.id) !== "admin") {
    return page("Upgrade Stockroom", "<p>Only a company administrator can change the plan.</p>", 403);
  }

  const codec = createConfirmationCodec(options.confirmationKey, { orgId, userId: session.user.id });
  try {
    // The codec's binding ignores the context, so the page needs no MCP request.
    const payload = await codec.verify(sealed, {} as unknown as ServerContext);
    if (payload.tool !== "upgrade_plan" || payload.args !== await argsFingerprint({ plan: plan.data })) throw new Error("mismatch");
  } catch {
    return page("Upgrade Stockroom", "<p>This upgrade link has expired or was meant for another person. Ask again from chat.</p>", 403);
  }

  const identity = await resolveTenantContext(options.database, { sub: session.user.id, org_id: orgId });
  const connectionString = identity
    ? (identity.databaseBinding === "ENTERPRISE_SALES_DB" ? options.bindings.ENTERPRISE_SALES_DB : options.bindings.SALES_DB)?.connectionString
    : undefined;
  if (!identity || !connectionString) return page("Upgrade Stockroom", "<p>Company membership is required.</p>", 403);

  const catalog = await loadPlans(connectionString);
  const chosen = catalog.find((entry) => entry.id === plan.data);
  if (!chosen) return page("Upgrade Stockroom", "<p>That plan does not exist.</p>", 404);

  if (request.method === "POST") {
    return startCheckout(request, options, { connectionString, orgId, userId: session.user.id, planId: chosen.id, chosen });
  }

  const company = await options.database.prepare('SELECT name FROM "organization" WHERE id = ?').bind(orgId).first<{ name: string }>();
  return page("Upgrade Stockroom", `<p>Company: <strong>${escapeHtml(company?.name ?? orgId)}</strong></p>` +
    `<p>Plan: <strong>${escapeHtml(chosen.name)}</strong>, ${escapeHtml(money(chosen.priceCents))}/month, ` +
    `${chosen.callsPerMonth.toLocaleString("en-US")} tool calls and ${chosen.reportUnitsPerMonth.toLocaleString("en-US")} report units a month.</p>` +
    `<p>This is Stripe test mode. Use test card 4242 4242 4242 4242 and any future date.</p>` +
    `<form method="post"><input type="hidden" name="plan" value="${chosen.id}"><input type="hidden" name="org" value="${escapeHtml(orgId)}">` +
    `<input type="hidden" name="state" value="${escapeHtml(sealed)}"><button>Continue to Stripe</button></form>`);
}

async function startCheckout(
  request: Request,
  options: BillingHttpOptions,
  checkout: { connectionString: string; orgId: string; userId: string; planId: PlanId; chosen: { id: PlanId; stripePriceId: string | null } },
): Promise<Response> {
  if (!options.stripeSecretKey) return page("Upgrade Stockroom", "<p>Stripe is not configured on this server.</p>", 503);
  if (!checkout.chosen.stripePriceId) return page("Upgrade Stockroom", "<p>This plan is not linked to a Stripe price yet.</p>", 503);
  const form = await request.formData();
  if (form.get("plan") !== checkout.planId || form.get("org") !== checkout.orgId) {
    return page("Upgrade Stockroom", "<p>The form did not match this upgrade. Start again from chat.</p>", 400);
  }
  try {
    const session = await createCheckoutSession({
      secretKey: options.stripeSecretKey,
      priceId: checkout.chosen.stripePriceId,
      planId: checkout.planId,
      orgId: checkout.orgId,
      userId: checkout.userId,
      successUrl: `${options.origin}/billing/return?status=success`,
      cancelUrl: `${options.origin}/billing/return?status=cancelled`,
    });
    await recordCheckoutSession(checkout.connectionString, checkout.orgId, {
      sessionId: session.id, planId: checkout.planId, createdBy: checkout.userId,
    });
    return redirect(session.url);
  } catch {
    return page("Upgrade Stockroom", "<p>Stripe could not start the checkout. Try again shortly.</p>", 502);
  }
}

async function stripeWebhook(request: Request, options: BillingHttpOptions): Promise<Response> {
  if (!options.stripeWebhookSecret) return new Response("Billing webhook is not configured.", { status: 503 });
  const rawBody = await request.text();
  if (!await verifyStripeSignature(rawBody, request.headers.get("stripe-signature"), options.stripeWebhookSecret)) {
    return new Response("Invalid signature.", { status: 400 });
  }
  const event = parseStripeEvent(rawBody);
  if (!event) return new Response("Invalid event.", { status: 400 });

  const connections = [
    options.bindings.SALES_DB?.connectionString,
    options.bindings.ENTERPRISE_SALES_DB?.connectionString,
  ].filter((value): value is string => Boolean(value));

  for (const connection of connections) {
    // The same event reaches each company database; each keeps its own claim,
    // so a retry is processed once per database no matter how often Stripe sends it.
    let claimed = false;
    try {
      claimed = await claimStripeEvent(connection, event);
    } catch {
      return new Response("Could not record the event.", { status: 500 });
    }
    if (!claimed) continue;
    let outcome = "ignored";
    try {
      if (event.type === "checkout.session.completed") {
        outcome = await applyCheckoutCompleted(connection, {
          sessionId: stringField(event.object, "id") ?? "",
          customerId: stringField(event.object, "customer"),
          subscriptionId: stringField(event.object, "subscription"),
          eventCreated: event.created,
        });
      } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
        const status = event.type.endsWith("deleted") ? "canceled" : billingStatus(stringField(event.object, "status"));
        const items = (event.object.items as { data?: { price?: { id?: unknown } }[] } | undefined)?.data;
        const priceId = typeof items?.[0]?.price?.id === "string" ? items[0].price.id : null;
        const mapped = status ? await planIdForPrice(connection, priceId) : null;
        outcome = status
          ? await applySubscriptionEvent(connection, {
              subscriptionId: stringField(event.object, "id") ?? "",
              status, planId: mapped,
              customerId: stringField(event.object, "customer"),
              eventCreated: event.created,
            })
          : "ignored";
      }
      await finishStripeEvent(connection, event.id, outcome);
    } catch {
      await releaseStripeEvent(connection, event.id).catch(() => undefined);
      return new Response("Could not apply the event.", { status: 500 });
    }
  }
  return Response.json({ received: true });
}

export async function handleBillingRequest(request: Request, options: BillingHttpOptions): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/stripe/webhook") {
    return request.method === "POST" ? stripeWebhook(request, options) : new Response(null, { status: 405 });
  }
  if (pathname === "/billing/checkout") {
    if (request.method === "GET" || request.method === "POST") return checkoutPage(request, options);
    return new Response(null, { status: 405 });
  }
  if (pathname === "/billing/return" && request.method === "GET") {
    const status = new URL(request.url).searchParams.get("status");
    return status === "success"
      ? page("Payment received", "<p>Stripe is confirming the payment. Return to your chat app and call get_my_plan in a moment to see the new plan.</p>")
      : page("Checkout cancelled", "<p>No payment was taken and the plan is unchanged. You can close this tab.</p>");
  }
  return null;
}
