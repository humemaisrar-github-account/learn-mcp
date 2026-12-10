// Creates the Stripe test-mode products, prices and webhook endpoint for this
// server, records each plan's price ID in Neon, and writes the webhook signing
// secret to .env.stripe (git-ignored). It never prints a secret.
//
// Run by the learner in their own terminal, with STRIPE_SECRET_KEY and the
// Step 20 owner URL present:
//
//   npm run stripe:setup
//
// The script refuses a live key: this server is a test-mode teaching build.
import { writeFile } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { withPostgres } from "../src/postgres.ts";

const secretKey = process.env.STRIPE_SECRET_KEY ?? "";
const origin = process.env.BETTER_AUTH_URL ?? "";
const owners = [process.env.STEP20_SHARED_OWNER_URL, process.env.STEP20_ENTERPRISE_OWNER_URL]
  .filter((value): value is string => Boolean(value));

if (!secretKey) throw new Error("Set STRIPE_SECRET_KEY in .dev.vars (test mode: it starts sk_test_).");
if (!secretKey.startsWith("sk_test_")) throw new Error("Use a Stripe test-mode secret key (sk_test_...); live keys are not allowed here.");
if (!origin) throw new Error("Set BETTER_AUTH_URL in .dev.vars.");
if (!owners.length) throw new Error("Set STEP20_SHARED_OWNER_URL in .env.migrations so the plan catalog can be updated.");

const api = "https://api.stripe.com/v1";
const webhookUrl = `${origin.replace(/\/$/, "")}/stripe/webhook`;

async function stripe<T>(path: string, form?: Record<string, string>): Promise<T> {
  const response = await fetch(`${api}${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const body = await response.json<{ error?: { message?: string } } & Record<string, unknown>>();
  if (!response.ok) throw new Error(`Stripe ${path} failed: ${body.error?.message ?? `HTTP ${response.status}`}`);
  return body as T;
}

type Product = { id: string; name: string; metadata?: Record<string, string> };
type Price = { id: string; lookup_key?: string | null; unit_amount?: number | null; product: string };
type Endpoint = { id: string; url: string; secret?: string };

const wanted = [
  { planId: "pro", name: "Stockroom Pro", amount: 2900, lookupKey: "stockroom_pro_monthly" },
  { planId: "team", name: "Stockroom Team", amount: 9900, lookupKey: "stockroom_team_monthly" },
] as const;

const products = (await stripe<{ data: Product[] }>("/products?limit=100&active=true")).data;
const prices = (await stripe<{ data: Price[] }>(`/prices?limit=100&active=true&lookup_keys[]=${wanted.map((plan) => plan.lookupKey).join("&lookup_keys[]=")}`)).data;

const priceIds = new Map<string, string>();
for (const plan of wanted) {
  const product = products.find((entry) => entry.metadata?.plan_id === plan.planId)
    ?? await stripe<Product>("/products", {
      name: plan.name,
      description: `Stockroom ${plan.name.replace("Stockroom ", "")} plan, billed monthly.`,
      "metadata[plan_id]": plan.planId,
    });
  const price = prices.find((entry) => entry.lookup_key === plan.lookupKey)
    ?? await stripe<Price>("/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: String(plan.amount),
      "recurring[interval]": "month",
      lookup_key: plan.lookupKey,
      "metadata[plan_id]": plan.planId,
    });
  if (price.unit_amount !== plan.amount) {
    throw new Error(`The existing ${plan.name} price (${price.id}) is ${price.unit_amount} cents, not ${plan.amount}. Archive it in Stripe and rerun.`);
  }
  priceIds.set(plan.planId, price.id);
  console.log(`${plan.name}: product ${product.id}, monthly price ${price.id}`);
}

for (const owner of owners) {
  await withPostgres(owner, async (client) => {
    for (const [planId, priceId] of priceIds) {
      await client.query("UPDATE sales.plans SET stripe_price_id = $2 WHERE plan_id = $1", [planId, priceId]);
    }
  });
}
console.log(`Recorded the two price IDs in sales.plans for ${owners.length} database(s).`);

const endpointUrl = webhookUrl;
const existing = (await stripe<{ data: Endpoint[] }>("/webhook_endpoints?limit=100")).data.find((entry) => entry.url === endpointUrl);
let signingSecret = existing?.secret;
if (!existing) {
  const created = await stripe<Endpoint>("/webhook_endpoints", {
    url: endpointUrl,
    description: "Stockroom MCP server (step 20, test mode)",
    "enabled_events[0]": "checkout.session.completed",
    "enabled_events[1]": "customer.subscription.updated",
    "enabled_events[2]": "customer.subscription.deleted",
  });
  signingSecret = created.secret;
  console.log(`Created webhook endpoint ${created.id} for ${endpointUrl}`);
} else {
  console.log(`Webhook endpoint ${existing.id} already listens on ${endpointUrl}.`);
}

if (signingSecret) {
  let vars = "";
  try { vars = await readFile(".dev.vars", "utf8"); } catch { /* new project */ }
  const line = `STRIPE_WEBHOOK_SECRET=${signingSecret}`;
  vars = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(vars)
    ? vars.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, line)
    : `${vars.trimEnd()}\n${line}\n`;
  await writeFile(".dev.vars", vars);
  await writeFile(".env.stripe", `${line}\n`);
  console.log("Wrote STRIPE_WEBHOOK_SECRET to .dev.vars and .env.stripe (both git-ignored).");
  console.log("Now put it on the deployed Worker from your own terminal: npx wrangler secret put STRIPE_WEBHOOK_SECRET");
  console.log("and, once, the API key: npx wrangler secret put STRIPE_SECRET_KEY");
} else {
  console.log("The endpoint already existed, so its signing secret cannot be fetched again.");
  console.log("Reveal it in the Stripe dashboard (Developers > Webhooks) and add STRIPE_WEBHOOK_SECRET to .dev.vars, .env.stripe and the Worker secret.");
}
