// The small parts of Stripe this server needs: signature-verified webhooks and
// test-mode Checkout Sessions, called over the REST API with fetch. No SDK, so
// the Worker stays small and the learner can read the whole exchange.

const apiBase = "https://api.stripe.com/v1";

export type CheckoutRequest = {
  secretKey: string;
  priceId: string;
  planId: string;
  orgId: string;
  userId: string;
  successUrl: string;
  cancelUrl: string;
};

export type CheckoutSession = { id: string; url: string };

export class StripeError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "StripeError";
  }
}

export async function createCheckoutSession(request: CheckoutRequest): Promise<CheckoutSession> {
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": request.priceId,
    "line_items[0][quantity]": "1",
    success_url: request.successUrl,
    cancel_url: request.cancelUrl,
    client_reference_id: request.orgId,
    "metadata[plan_id]": request.planId,
    "subscription_data[metadata][org_id]": request.orgId,
    "subscription_data[metadata][plan_id]": request.planId,
  });
  const response = await fetch(`${apiBase}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${request.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const body = await response.json<{ id?: string; url?: string; error?: { message?: string } }>();
  if (!response.ok || !body.id || !body.url) {
    throw new StripeError(body.error?.message ?? `Stripe returned HTTP ${response.status}.`, response.status);
  }
  return { id: body.id, url: body.url };
}

export type ParsedStripeEvent = {
  id: string;
  type: string;
  created: number;
  object: Record<string, unknown>;
};

/** Parses a verified webhook body. Anything unexpected is an invalid request. */
export function parseStripeEvent(rawBody: string): ParsedStripeEvent | null {
  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof event !== "object" || event === null) return null;
  const candidate = event as { id?: unknown; type?: unknown; created?: unknown; data?: { object?: unknown } };
  if (typeof candidate.id !== "string" || !candidate.id || typeof candidate.type !== "string") return null;
  if (typeof candidate.created !== "number" || !Number.isFinite(candidate.created)) return null;
  const object = candidate.data?.object;
  if (typeof object !== "object" || object === null) return null;
  return { id: candidate.id, type: candidate.type, created: Math.floor(candidate.created), object: object as Record<string, unknown> };
}

const encoder = new TextEncoder();

/**
 * Checks the Stripe-Signature header: t=<timestamp>,v1=<hmac>[,v1=<hmac>...].
 * The HMAC covers "<timestamp>.<raw body>", and the raw body must never be
 * re-serialized first, or the signature will not match.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {},
): Promise<boolean> {
  if (!header || !secret) return false;
  const timestamp = header.split(",").map((part) => part.trim()).find((part) => part.startsWith("t="))?.slice(2);
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  const offered = header.split(",").map((part) => part.trim())
    .filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  if (!offered.length) return false;

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > (options.toleranceSeconds ?? 300)) return false;

  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`)));
  const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return offered.some((candidate) => constantTimeEqual(candidate.toLowerCase(), expected));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/** Fields this server reads from Stripe objects, kept as narrow string picks. */
export function stringField(object: Record<string, unknown>, key: string): string | null {
  const value = object[key];
  return typeof value === "string" && value ? value : null;
}
