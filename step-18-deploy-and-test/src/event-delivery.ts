// Webhook delivery for the Events extension.
//
// A scheduled relay sends committed outbox events to the Queue.
// The consumer loads the event from the outbox, finds the company's
// webhook subscriptions in its Durable Object, re-checks each subscriber's
// membership, and POSTs a signed occurrence. Delivery is at least once, so a
// client must key on eventId; that is exactly the extension's dedupe rule.

import { z } from "zod";
import { companyEventObject, loadEvent, webhookSecretBytes, type EventOccurrence } from "./events.ts";
import type { WebhookSubscription } from "./company-events.ts";
import { forTenant, resolveTenantContext } from "./tenant.ts";
import { runSpan } from "./observability.ts";

const messageSchema = z.object({
  version: z.literal(1),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  eventId: z.uuid(),
  name: z.enum(["order.created", "sales.threshold_reached"]),
});

type EventBindings = Pick<Env, "AUTH_DB" | "SALES_DB" | "ENTERPRISE_SALES_DB" | "COMPANY_EVENTS">;

async function databaseBindingFor(database: D1Database, orgId: string) {
  const row = await database.prepare("SELECT database_binding FROM tenants WHERE org_id = ?")
    .bind(orgId).first<{ database_binding: string }>();
  return row?.database_binding === "ENTERPRISE_SALES_DB" ? "ENTERPRISE_SALES_DB" : "SALES_DB";
}

export async function dispatchPendingEvents(bindings: EventBindings & Pick<Env, "EVENT_DELIVERY">) {
  const { results: companies } = await bindings.AUTH_DB.prepare(
    `SELECT o.id, coalesce(t.database_binding, 'SALES_DB') AS binding
     FROM organization o LEFT JOIN tenants t ON t.org_id = o.id ORDER BY o.id`,
  ).all<{ id: string; binding: string }>();

  for (const { id, binding } of companies) {
    if (binding !== "SALES_DB" && binding !== "ENTERPRISE_SALES_DB") continue;
    const connection = bindings[binding]?.connectionString;
    if (!connection) continue;
    try {
      await forTenant(connection, id, async (client, orgId) => {
        const { rows } = await client.query<{
          event_id: string; actor_id: string; name: EventOccurrence["name"];
        }>(
          `SELECT event_id, actor_id, name FROM sales.events
           WHERE org_id = $1 AND queued_at IS NULL AND actor_id IS NOT NULL
           ORDER BY event_seq LIMIT 20 FOR UPDATE SKIP LOCKED`,
          [orgId],
        );
        if (!rows.length) return;
        await runSpan("queue.send sales.events", { "messaging.system": "cloudflare-queues", "tenant.id": orgId, "event.count": rows.length }, () => bindings.EVENT_DELIVERY.sendBatch(rows.map((event) => ({
          body: {
            version: 1,
            orgId,
            userId: event.actor_id,
            requestId: event.event_id,
            eventId: event.event_id,
            name: event.name,
          },
        }))));
        await client.query(
          "UPDATE sales.events SET queued_at = now() WHERE org_id = $1 AND event_id = ANY($2::uuid[])",
          [orgId, rows.map(({ event_id }) => event_id)],
        );
      });
    } catch {
      console.error(JSON.stringify({ event: "event_dispatch_retry", tenant: `org:${id}` }));
    }
  }
}

/** Standard Webhooks: HMAC-SHA256 over "id.timestamp.body", base64 encoded. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = webhookSecretBytes(secret);
  if (!key) throw new Error("The subscription's secret is not a valid whsec_ value.");
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

async function deliverWebhook(
  subscription: WebhookSubscription,
  event: EventOccurrence,
): Promise<"delivered" | "gone"> {
  const body = JSON.stringify({ ...event, cursor: null });
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await fetch(subscription.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Stockroom-MCP-Events/1.0",
      "webhook-id": event.eventId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": await signWebhook(subscription.secret, event.eventId, timestamp, body),
      "X-MCP-Subscription-Id": subscription.id,
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  // A callback that is gone must not be retried forever; a redirect is refused
  // rather than followed, so a public URL cannot bounce the request inward.
  if (response.status === 404 || response.status === 410) return "gone";
  if (!response.ok) throw new Error(`The callback answered ${response.status}.`);
  return "delivered";
}

// The queue handler in one function, so a test can drive it without a Queue.
export async function handleEventMessage(
  bindings: EventBindings,
  body: unknown,
  queueName: string,
): Promise<"ack" | "retry"> {
  const parsed = messageSchema.safeParse(body);
  if (!parsed.success) {
    console.error("Discarding malformed event message.");
    return "ack";
  }
  const message = parsed.data;
  if (queueName.endsWith("-dlq")) {
    console.error(JSON.stringify({ event: "event_dead_letter", tenant: `org:${message.orgId}`, eventId: message.eventId }));
    return "ack";
  }
  try {
    const binding = await databaseBindingFor(bindings.AUTH_DB, message.orgId);
    const connection = bindings[binding]?.connectionString;
    if (!connection) {
      console.error("No database binding for event message.");
      return "retry";
    }
    const event = await loadEvent(connection, message.orgId, message.eventId);
    if (!event || event.name !== message.name) return "ack";

    const state = bindings.COMPANY_EVENTS.getByName(companyEventObject(message.orgId));
    const subscriptions = await state.listSubscriptions(event.name);
    let failed = false;
    for (const subscription of subscriptions) {
      // The subscriber may have left the company since subscribing.
      const member = await resolveTenantContext(bindings.AUTH_DB, {
        sub: subscription.createdBy, org_id: message.orgId,
      });
      if (!member) {
        await state.removeSubscription(subscription.id);
        continue;
      }
      try {
        if ((await deliverWebhook(subscription, event)) === "gone") {
          await state.removeSubscription(subscription.id);
        }
      } catch (error) {
        failed = true;
        await state.noteDeliveryError(subscription.id, error instanceof Error ? error.message : "Delivery failed.");
      }
    }
    return failed ? "retry" : "ack";
  } catch (error) {
    console.error("Event message failed and will be retried.", error);
    return "retry";
  }
}
