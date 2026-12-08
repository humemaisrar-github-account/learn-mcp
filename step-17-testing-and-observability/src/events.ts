// The Events extension (io.modelcontextprotocol/events), delivery by poll and
// webhook.
//
// `order.created` and `sales.threshold_reached` are written to the outbox in
// sales.events in the same transaction as the change that caused them. Poll
// reads that outbox directly, so it needs no server-side subscription. Webhook
// subscriptions live in the company's Durable Object and a Queue message drives
// delivery, so a slow callback never holds up create_order.

import { type McpServer, ProtocolError } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { type TenantContext, forTenant, tenantKey } from "./tenant.ts";
import type { CompanyEventState } from "./company-events.ts";
import { markUntrusted } from "./security.ts";

/** The extension's name, as a chat app and this server say it in their capabilities. */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** One company may keep this many live webhook subscriptions at a time. */
export const maxCompanySubscriptions = 20;

const notFound = (what: "event" | "subscription") =>
  new ProtocolError(-32023, "NotFound", { kind: what });
const invalid = (message: string) => new ProtocolError(-32602, "InvalidParams", { message });
const unsupported = (feature: string, value: string) =>
  new ProtocolError(-32026, "Unsupported", { feature, value });
const exhausted = () =>
  new ProtocolError(-32025, "ResourceExhausted", { limit: "subscriptions", max: maxCompanySubscriptions });

export type EventName = "order.created" | "sales.threshold_reached";

const emptyArgumentsSchema = { type: "object", properties: {}, additionalProperties: false } as const;

/**
 * What a model may do with each event, and what it must never receive: IDs,
 * totals and a customer name, never a customer record or personal data.
 */
export const eventCatalog = [
  {
    name: "order.created",
    description:
      "Fires when an order is recorded in the connected company. The payload carries the order ID, its date, its total and the customer's name; call get_order or list_orders for the lines.",
    delivery: ["poll", "webhook"],
    inputSchema: emptyArgumentsSchema,
    payloadSchema: {
      type: "object",
      properties: {
        order_id: { type: "integer", description: "The company's order number." },
        ordered_on: { type: "string", description: "The order date, YYYY-MM-DD." },
        customer_name: { type: "string", description: "The customer's name, for display only." },
        total: { type: "string", description: "The order total in the company's currency." },
      },
      required: ["order_id", "ordered_on", "customer_name", "total"],
      additionalProperties: false,
    },
  },
  {
    name: "sales.threshold_reached",
    description:
      "Fires at most once in a month, when that month's sales reach the company's configured sales threshold. The payload says which month, the total so far and the threshold.",
    delivery: ["poll", "webhook"],
    inputSchema: emptyArgumentsSchema,
    payloadSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "The month the threshold was reached in, YYYY-MM." },
        total: { type: "string", description: "The month's sales total when the threshold was reached." },
        threshold: { type: "integer", description: "The company's sales threshold, in whole currency units." },
        currency: { type: "string", description: "The company's currency code." },
      },
      required: ["month", "total", "threshold", "currency"],
      additionalProperties: false,
    },
  },
] as const satisfies readonly {
  name: EventName;
  description: string;
  delivery: readonly ["poll", "webhook"];
  inputSchema: typeof emptyArgumentsSchema;
  payloadSchema: Record<string, unknown>;
}[];

export function isEventName(name: string): name is EventName {
  return eventCatalog.some((event) => event.name === name);
}

export type EmittedEvent = { eventSeq: string; eventId: string; name: EventName };

/** Appends one event to the outbox. The caller runs this inside its transaction. */
export async function appendEvent(
  client: Client,
  orgId: string,
  name: EventName,
  payload: Record<string, unknown>,
  actorId: string | null,
): Promise<EmittedEvent> {
  const eventId = crypto.randomUUID();
  const { rows } = await client.query<{ event_seq: string }>(
    `INSERT INTO sales.events (org_id, event_id, name, payload, actor_id)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING event_seq::text`,
    [orgId, eventId, name, JSON.stringify(payload), actorId],
  );
  return { eventSeq: rows[0].event_seq, eventId, name };
}

/**
 * Claims this month's threshold event if the month's total just passed the
 * configured threshold. The primary key of sales.threshold_events is what makes
 * this fire once: a later order in the same month gets no row back.
 */
export async function claimThresholdEvent(
  client: Client,
  orgId: string,
  orderedOn: string,
  actorId: string | null,
): Promise<EmittedEvent | null> {
  const month = orderedOn.slice(0, 7);
  const { rows } = await client.query<{ total: string; threshold: number; currency: string }>(
    `WITH totals AS (
       SELECT coalesce(sum(i.quantity * i.unit_price), 0) AS total
       FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND to_char(o.ordered_on, 'YYYY-MM') = $2
     ), setting AS (
       SELECT sales_threshold, currency FROM sales.company_settings WHERE org_id = $1
     ), claimed AS (
       INSERT INTO sales.threshold_events (org_id, month, total, threshold)
       SELECT $1, $2, totals.total, setting.sales_threshold
       FROM totals, setting
       WHERE setting.sales_threshold > 0 AND totals.total >= setting.sales_threshold
       ON CONFLICT (org_id, month) DO NOTHING
       RETURNING total, threshold
     )
     SELECT claimed.total::text AS total, claimed.threshold, setting.currency
     FROM claimed, setting`,
    [orgId, month],
  );
  if (!rows.length) return null;
  return appendEvent(client, orgId, "sales.threshold_reached", {
    month,
    total: rows[0].total,
    threshold: rows[0].threshold,
    currency: rows[0].currency,
  }, actorId);
}

export async function loadEvent(
  connectionString: string,
  orgId: string,
  eventId: string,
): Promise<EventOccurrence | null> {
  return forTenant(connectionString, orgId, async (client, tenant) => {
    const { rows } = await client.query(
      `SELECT event_id::text AS "eventId", name,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp, payload AS data
       FROM sales.events WHERE org_id = $1 AND event_id = $2`,
      [tenant, eventId],
    );
    return (rows[0] as EventOccurrence | undefined) ?? null;
  });
}

export type EventOccurrence = {
  eventId: string;
  name: EventName;
  timestamp: string;
  data: Record<string, unknown>;
};

export type PollResult = {
  resultType: "complete";
  events: EventOccurrence[];
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
};

export const pollIntervalMs = 15_000;
const maxEventBatch = 50;

/**
 * Polls the outbox from a cursor. A null cursor starts now and returns no
 * events; every later call returns what arrived since, once each.
 */
export async function pollEvents(
  connectionString: string,
  orgId: string,
  input: { name: EventName; cursor: string | null | undefined; maxAgeMs?: number; maxEvents?: number },
): Promise<PollResult> {
  const maxEvents = Math.min(input.maxEvents ?? 20, maxEventBatch);
  return forTenant(connectionString, orgId, async (client, tenant) => {
    if (input.cursor === null || input.cursor === undefined) {
      const { rows } = await client.query<{ cursor: string }>(
        "SELECT coalesce(max(event_seq), 0)::text AS cursor FROM sales.events WHERE org_id = $1", [tenant],
      );
      return {
        resultType: "complete" as const,
        events: [],
        cursor: rows[0].cursor,
        truncated: false,
        hasMore: false,
        nextPollMs: pollIntervalMs,
      };
    }
    if (!/^\d{1,19}$/.test(input.cursor)) throw invalid("cursor must be the value a poll returned.");
    const since = input.maxAgeMs ? new Date(Date.now() - input.maxAgeMs).toISOString() : null;
    const { rows } = await client.query<EventOccurrence & { seq: string }>(
      `SELECT event_seq::text AS seq, event_id::text AS "eventId", name,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp, payload AS data
       FROM sales.events
       WHERE org_id = $1 AND name = $2 AND event_seq > $3
         AND ($4::timestamptz IS NULL OR created_at >= $4)
       ORDER BY event_seq LIMIT $5`,
      [tenant, input.name, input.cursor, since, maxEvents + 1],
    );
    const events = rows.slice(0, maxEvents).map(({ seq: _seq, ...event }) => event);
    const cursor = events.length ? rows[events.length - 1].seq : input.cursor;
    let truncated = false;
    if (since) {
      const { rows: skipped } = await client.query<{ skipped: string }>(
        `SELECT count(*) AS skipped FROM sales.events
         WHERE org_id = $1 AND name = $2 AND event_seq > $3 AND created_at < $4`,
        [tenant, input.name, input.cursor, since],
      );
      truncated = Number(skipped[0].skipped) > 0;
    }
    return {
      resultType: "complete" as const,
      events,
      cursor,
      truncated,
      hasMore: rows.length > maxEvents,
      nextPollMs: pollIntervalMs,
    };
  });
}

export const companyEventObject = (orgId: string) => tenantKey({ orgId }, "events");

export async function webhookSubscriptionId(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  url: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const identity = JSON.stringify([tenant.orgId, tenant.userId, url, name, args]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const hex = [...new Uint8Array(digest)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `sub_${hex}`;
}

/** Standard Webhooks secrets are `whsec_` plus the base64 of 24 to 64 bytes. */
export function webhookSecretBytes(secret: string): Uint8Array<ArrayBuffer> | null {
  if (!secret.startsWith("whsec_")) return null;
  const encoded = secret.slice("whsec_".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}

/**
 * A callback must be https and must not point inside a private or local
 * network. Redirects are not followed, so this check cannot be bypassed by one.
 */
export function isPublicHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return false;
    }
  }
  if (host.startsWith("[")) {
    const inner = host.slice(1, -1);
    if (inner === "::1" || inner.startsWith("fc") || inner.startsWith("fd") || inner.startsWith("fe80")) return false;
  }
  return true;
}

const listParams = z.object({ cursor: z.string().max(200).optional() }).strict().nullish()
  .transform((params) => params ?? {});

const pollParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().max(40).nullable().optional(),
  maxAgeMs: z.number().int().positive().max(30 * 24 * 60 * 60 * 1000).optional(),
  maxEvents: z.number().int().positive().max(maxEventBatch).optional(),
}).strict();

const webhookDelivery = z.object({
  mode: z.literal("webhook"),
  url: z.string().min(1).max(2000),
  secret: z.string().min(1).max(200),
});

const subscribeParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).nullish().transform((args) => args ?? {}),
  delivery: webhookDelivery,
  cursor: z.string().max(40).nullable().optional(),
  maxAgeMs: z.number().int().positive().optional(),
  ttlMs: z.number().int().positive().nullable().optional(),
}).strict();

const unsubscribeParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).nullish().transform((args) => args ?? {}),
  delivery: z.object({ url: z.string().min(1).max(2000) }).strict(),
}).strict();

function checkArguments(args: Record<string, unknown>): void {
  if (Object.keys(args).length) throw invalid("These events take no arguments.");
}

const defaultTtlMs = 60 * 60 * 1000;
const maxTtlMs = 24 * 60 * 60 * 1000;

export function registerEvents(
  server: McpServer,
  tenant: TenantContext,
  connectionString: string | undefined,
  companyEvents: DurableObjectNamespace<CompanyEventState>,
): void {
  const eventObject = () => companyEvents.getByName(companyEventObject(tenant.orgId));

  server.server.setRequestHandler("events/list", { params: listParams }, () => ({
    resultType: "complete" as const,
    events: eventCatalog.map((event) => ({
      name: event.name,
      description: event.description,
      delivery: [...event.delivery],
      inputSchema: event.inputSchema,
      payloadSchema: event.payloadSchema,
    })),
  }));

  server.server.setRequestHandler("events/poll", { params: pollParams }, async (params) => {
    if (!isEventName(params.name)) throw notFound("event");
    checkArguments(params.arguments ?? {});
    if (!connectionString) throw new ProtocolError(-32603, "The event store is unavailable.");
    try {
      return await pollEvents(connectionString, tenant.orgId, {
        name: params.name, cursor: params.cursor, maxAgeMs: params.maxAgeMs, maxEvents: params.maxEvents,
      });
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      console.error(JSON.stringify({ event: "event_poll_failed", tenant: `org:${tenant.orgId}`, user: tenant.userId }));
      throw new ProtocolError(-32603, "The event store is unavailable.");
    }
  });

  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params) => {
    if (!isEventName(params.name)) throw notFound("event");
    checkArguments(params.arguments);
    if (!eventCatalog.find((event) => event.name === params.name)?.delivery.includes("webhook")) {
      throw unsupported("deliveryMode", "webhook");
    }
    if (!isPublicHttpsUrl(params.delivery.url)) {
      throw invalid("delivery.url must be a public https URL; private and local addresses are refused.");
    }
    if (!webhookSecretBytes(params.delivery.secret)) {
      throw invalid("delivery.secret must be whsec_ followed by the base64 of 24 to 64 random bytes.");
    }
    const ttlMs = Math.min(params.ttlMs ?? defaultTtlMs, maxTtlMs);
    const now = Date.now();
    const id = await webhookSubscriptionId(tenant, params.delivery.url, params.name, params.arguments);
    const stored = await eventObject().upsertSubscription({
      id,
      name: params.name,
      args: JSON.stringify(params.arguments),
      url: params.delivery.url,
      secret: params.delivery.secret,
      createdBy: tenant.userId,
      createdAt: now,
      expiresAt: now + ttlMs,
    });
    if (!stored) throw exhausted();
    return {
      resultType: "complete" as const,
      id,
      refreshBefore: new Date(now + ttlMs).toISOString(),
      cursor: null,
      truncated: false,
    };
  });

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    if (!isEventName(params.name)) throw notFound("event");
    checkArguments(params.arguments);
    const id = await webhookSubscriptionId(tenant, params.delivery.url, params.name, params.arguments);
    if (!(await eventObject().removeSubscription(id))) throw notFound("subscription");
    return { resultType: "complete" as const };
  });

  server.registerTool("list_recent_events", {
    description:
      "List the most recent events of the connected company, newest first: order.created and sales.threshold_reached. This is the fallback for chat apps that do not support the MCP Events extension; a client with Events polls events/poll instead.",
    inputSchema: z.object({
      limit: z.number().int().min(1).max(20).default(10),
      name: z.enum(["order.created", "sales.threshold_reached"]).optional(),
    }).strict(),
    outputSchema: z.object({
      events: z.array(z.object({
        event_id: z.string(),
        name: z.string(),
        timestamp: z.string(),
        data: z.record(z.string(), z.unknown()),
      })),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ limit, name }) => {
    if (!connectionString) {
      return { content: [{ type: "text" as const, text: "The event store is unavailable. Try again shortly." }], isError: true };
    }
    try {
      const events = await forTenant(connectionString, tenant.orgId, async (client, orgId) => {
        const { rows } = await client.query(
          `SELECT event_id::text AS event_id, name,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp, payload AS data
           FROM sales.events
           WHERE org_id = $1 AND ($2::text IS NULL OR name = $2)
           ORDER BY event_seq DESC LIMIT $3`,
          [orgId, name ?? null, limit],
        );
        return rows as { event_id: string; name: string; timestamp: string; data: Record<string, unknown> }[];
      });
      return markUntrusted({
        content: [{ type: "text" as const, text: events.length ? `${events.length} recent events. ${JSON.stringify(events)}` : "No events yet." }],
        structuredContent: { events },
      });
    } catch {
      return { content: [{ type: "text" as const, text: "The event store is unavailable. Try again shortly." }], isError: true };
    }
  });
}
