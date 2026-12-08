import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { URL } from "node:url";
import type { Client } from "pg";
import { withPostgres } from "../src/postgres.ts";
import { forTenant } from "../src/tenant.ts";
import { createOrder } from "../src/orders.ts";
import { loadEvent, pollEvents } from "../src/events.ts";
import { dispatchPendingEvents, handleEventMessage } from "../src/event-delivery.ts";

const owner = process.env.STEP18_SHARED_OWNER_URL;
const connector = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB;
assert.ok(owner && connector, "Set the Step 18 owner and connector connection strings.");
assert.equal(new URL(connector).username, "stockroom_step17_connector");

async function asOwner<T>(orgId: string, operation: (client: Client) => Promise<T>): Promise<T> {
  return withPostgres(owner!, async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    try {
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

const alpha = `events-a-${randomUUID()}`;
const beta = `events-b-${randomUUID()}`;
const userId = `user-${randomUUID()}`;

for (const orgId of [alpha, beta]) {
  await asOwner(orgId, async (client) => {
    await client.query(
      "INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Event Customer', $2, 'Karachi')",
      [orgId, `${orgId}@example.test`],
    );
    await client.query("INSERT INTO sales.categories (org_id, category) VALUES ($1, 'Packaging')", [orgId]);
    await client.query(
      "INSERT INTO sales.products (org_id, product_id, name, category, current_price) VALUES ($1, 1, 'Box', 'Packaging', 50.00)",
      [orgId],
    );
    await client.query(
      "INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start, sales_threshold) VALUES ($1, 'USD', 1, 100)",
      [orgId],
    );
  });
}

const orderInput = { customer_id: 1, ordered_on: "2026-11-10", items: [{ product_id: 1, quantity: 2 }] };

// A null cursor means "start from now", so each client takes one before the writes.
const alphaStart = await pollEvents(connector, alpha, { name: "order.created", cursor: null });
const betaStart = await pollEvents(connector, beta, { name: "order.created", cursor: null });
const alphaThresholdStart = await pollEvents(connector, alpha, { name: "sales.threshold_reached", cursor: null });
assert.deepEqual(alphaStart.events, []);

const orderAlpha = await forTenant(connector, alpha, (client, orgId) => createOrder(client, orgId, orderInput, userId));
const orderBeta = await forTenant(connector, beta, (client, orgId) => createOrder(client, orgId, orderInput));

assert.deepEqual(orderAlpha.events.map(({ name }) => name), ["order.created", "sales.threshold_reached"]);
assert.deepEqual(orderBeta.events.map(({ name }) => name), ["order.created", "sales.threshold_reached"]);

const alphaOrders = await pollEvents(connector, alpha, { name: "order.created", cursor: alphaStart.cursor });
assert.equal(alphaOrders.events.length, 1, "The company sees exactly its own order event.");
assert.equal(alphaOrders.events[0].eventId, orderAlpha.events[0].eventId);
assert.equal(alphaOrders.events[0].data.order_id, orderAlpha.order.order_id);

// Polling from the returned cursor never repeats an occurrence.
const alphaAgain = await pollEvents(connector, alpha, { name: "order.created", cursor: alphaOrders.cursor });
assert.deepEqual(alphaAgain.events, [], "A cursor returns each event once.");

const betaEvent = await pollEvents(connector, beta, { name: "order.created", cursor: betaStart.cursor });
assert.equal(betaEvent.events.length, 1);
assert.equal(betaEvent.events[0].eventId, orderBeta.events[0].eventId);
assert.notEqual(betaEvent.events[0].eventId, orderAlpha.events[0].eventId);

// Reading the other company's event under this company's context finds nothing.
assert.equal(await loadEvent(connector, alpha, orderBeta.events[0].eventId), null, "Events do not cross companies.");
assert.equal((await loadEvent(connector, alpha, orderAlpha.events[0].eventId))?.eventId, orderAlpha.events[0].eventId);

// The threshold fires once per month: a second order sends only order.created.
const secondAlpha = await forTenant(connector, alpha, (client, orgId) => createOrder(client, orgId, orderInput));
assert.deepEqual(secondAlpha.events.map(({ name }) => name), ["order.created"]);

const alphaThresholds = await pollEvents(connector, alpha, {
  name: "sales.threshold_reached", cursor: alphaThresholdStart.cursor,
});
assert.equal(alphaThresholds.events.length, 1);
assert.equal(alphaThresholds.events[0].data.month, "2026-11");
assert.deepEqual(
  (await pollEvents(connector, alpha, { name: "sales.threshold_reached", cursor: alphaThresholds.cursor })).events,
  [],
);

// A failed queue send preserves the outbox rows for the next scheduled run.
const published: unknown[] = [];
let failSend = true;
const relay = {
  AUTH_DB: {
    prepare: () => ({ all: async () => ({ results: [{ id: alpha, binding: "SALES_DB" }] }) }),
  },
  SALES_DB: { connectionString: connector },
  EVENT_DELIVERY: {
    sendBatch: async (messages: { body: unknown }[]) => {
      if (failSend) throw new Error("Queue unavailable");
      published.push(...messages.map(({ body }) => body));
    },
  },
} as unknown as Parameters<typeof dispatchPendingEvents>[0];
await dispatchPendingEvents(relay);
assert.equal(published.length, 0);
failSend = false;
await dispatchPendingEvents(relay);
await dispatchPendingEvents(relay);
assert.equal(published.length, 2);
for (const body of published as { orgId: string; userId: string; eventId: string }[]) {
  assert.equal(body.orgId, alpha);
  assert.equal(body.userId, userId);
  assert.ok(body.eventId);
}

// Webhook delivery: a signed POST per occurrence, addressed by eventId so a
// client that receives the same event twice can ignore the copy.
const secret = `whsec_${randomUUID().replaceAll("-", "")}`;
assert.equal(Buffer.from(secret.slice(6), "base64").length, 24);
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
const waiters: (() => void)[] = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    received.push({ headers: request.headers, body });
    response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    waiters.splice(0).forEach((wake) => wake());
  });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;
async function waitForRequests(count: number) {
  while (received.length < count) await new Promise<void>((resolve) => waiters.push(resolve));
}

const subscription = {
  id: "sub_test", name: "order.created", args: "{}", url: `http://127.0.0.1:${port}/hooks/stockroom`,
  secret, createdBy: userId, createdAt: Date.now(), expiresAt: null,
};
let memberPresent = true;
const authDatabase = {
  prepare(sql: string) {
    return {
      bind() {
        return {
          first: async () => {
            if (sql.includes("FROM member")) {
              return memberPresent ? { role: "admin", tier: "shared", database_binding: "SALES_DB" } : null;
            }
            return null;
          },
        };
      },
    };
  },
} as unknown as D1Database;
const companyEvents = {
  getByName: () => ({
    listSubscriptions: async (name: string) => (name === "order.created" ? [subscription] : []),
    removeSubscription: async () => true,
    noteDeliveryError: async () => undefined,
  }),
} as unknown as DurableObjectNamespace;
const bindings = {
  AUTH_DB: authDatabase,
  SALES_DB: { connectionString: connector },
  ENTERPRISE_SALES_DB: { connectionString: connector },
  COMPANY_EVENTS: companyEvents,
} as unknown as Parameters<typeof handleEventMessage>[0];

const message = {
  version: 1, orgId: alpha, userId, requestId: randomUUID(),
  eventId: orderAlpha.events[0].eventId, name: "order.created",
};
assert.equal(await handleEventMessage(bindings, message, "learn-mcp-step-18-events"), "ack");
await waitForRequests(1);
assert.equal(await handleEventMessage(bindings, message, "learn-mcp-step-18-events"), "ack");
await waitForRequests(2);

const [first, duplicate] = received;
assert.equal(first.headers["webhook-id"], orderAlpha.events[0].eventId);
assert.equal(duplicate.headers["webhook-id"], first.headers["webhook-id"], "A duplicate carries the same eventId.");
assert.equal(first.headers["x-mcp-subscription-id"], "sub_test");
const payload = JSON.parse(first.body);
assert.equal(payload.eventId, orderAlpha.events[0].eventId);
assert.equal(payload.cursor, null);
assert.equal(payload.data.order_id, orderAlpha.order.order_id);
const timestamp = String(first.headers["webhook-timestamp"]);
const expected = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
  .update(`${first.headers["webhook-id"]}.${timestamp}.${first.body}`).digest("base64")}`;
assert.equal(first.headers["webhook-signature"], expected, "The callback can verify the signature.");

// An event that belongs to another company is never delivered here.
assert.equal(await handleEventMessage(bindings, { ...message, eventId: orderBeta.events[0].eventId }, "learn-mcp-step-18-events"), "ack");
assert.equal(received.length, 2, "Another company's event produced no callback.");

// A subscriber who has left the company is removed instead of called.
memberPresent = false;
assert.equal(await handleEventMessage(bindings, message, "learn-mcp-step-18-events"), "ack");
assert.equal(received.length, 2, "A removed member is not called back.");

await new Promise<void>((resolve) => server.close(() => resolve()));
console.log("Event isolation, dedupe and webhook checks passed with the Neon dev connector.");
