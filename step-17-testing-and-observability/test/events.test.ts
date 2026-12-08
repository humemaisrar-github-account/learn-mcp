import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  companyEventObject, eventCatalog, isEventName, isPublicHttpsUrl, maxCompanySubscriptions,
  webhookSecretBytes, webhookSubscriptionId,
} from "../src/events.ts";
import { signWebhook } from "../src/event-delivery.ts";

const secret = `whsec_${btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index)))}`;

describe("event design", () => {
  it("offers exactly the two events the README promises, by poll and webhook", () => {
    expect(eventCatalog.map((event) => event.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of eventCatalog) {
      expect(isEventName(event.name)).toBe(true);
      expect(event.delivery).toEqual(["poll", "webhook"]);
    }
    expect(isEventName("order.deleted")).toBe(false);
  });

  it("keeps personal data out of payloads and closes them to extra fields", () => {
    const text = JSON.stringify(eventCatalog);
    expect(text).not.toMatch(/email|phone|address|password/i);
    for (const event of eventCatalog) {
      expect(event.payloadSchema.additionalProperties).toBe(false);
      expect(event.inputSchema.additionalProperties).toBe(false);
    }
  });
});

describe("webhook callbacks", () => {
  it("accepts only public https URLs", () => {
    expect(isPublicHttpsUrl("https://hooks.example.com/stockroom")).toBe(true);
    expect(isPublicHttpsUrl("http://hooks.example.com/stockroom")).toBe(false);
    expect(isPublicHttpsUrl("https://user:pass@hooks.example.com/")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://10.1.2.3/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://172.20.0.1/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://192.168.1.10/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://169.254.169.254/latest")).toBe(false);
    expect(isPublicHttpsUrl("https://[::1]/hook")).toBe(false);
    expect(isPublicHttpsUrl("not a url")).toBe(false);
  });

  it("accepts a whsec_ secret only when it is the base64 of 24 to 64 bytes", () => {
    expect(webhookSecretBytes(secret)).not.toBeNull();
    expect(webhookSecretBytes(secret)).toHaveLength(32);
    const short = btoa(String.fromCharCode(...Array.from({ length: 23 }, () => 1)));
    const long = btoa(String.fromCharCode(...Array.from({ length: 65 }, () => 1)));
    expect(webhookSecretBytes(`whsec_${short}`)).toBeNull();
    expect(webhookSecretBytes(`whsec_${long}`)).toBeNull();
    expect(webhookSecretBytes(`nope_${short}`)).toBeNull();
    expect(webhookSecretBytes("whsec_***")).toBeNull();
  });

  it("derives the same subscription id from the same principal, URL and event", async () => {
    const tenant = { orgId: "org-a", userId: "user-1" };
    const first = await webhookSubscriptionId(tenant, "https://hooks.example.com/a", "order.created", {});
    const again = await webhookSubscriptionId(tenant, "https://hooks.example.com/a", "order.created", {});
    expect(again).toBe(first);
    expect(first).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(await webhookSubscriptionId(tenant, "https://hooks.example.com/b", "order.created", {})).not.toBe(first);
    expect(await webhookSubscriptionId({ ...tenant, userId: "user-2" }, "https://hooks.example.com/a", "order.created", {})).not.toBe(first);
  });

  it("signs the id, timestamp and body with the subscription secret", async () => {
    const signature = await signWebhook(secret, "evt_1", 1_700_000_000, '{"hello":"world"}');
    expect(signature).toMatch(/^v1,[A-Za-z0-9+/]+={0,2}$/);
    expect(await signWebhook(secret, "evt_1", 1_700_000_000, '{"hello":"there"}')).not.toBe(signature);
    await expect(signWebhook("whsec_bad", "evt_1", 1_700_000_000, "{}")).rejects.toThrow(/whsec_/);
  });
});

describe("CompanyEventState", () => {
  const objectName = () => `org:events-${crypto.randomUUID()}:events`;
  const subscription = (id: string, overrides: Record<string, unknown> = {}) => ({
    id, name: "order.created", args: "{}", url: "https://hooks.example.com/a",
    secret, createdBy: "user-1", createdAt: Date.now(), expiresAt: null, lastError: null,
    ...overrides,
  });

  it("keeps one row per subscription when the same callback is refreshed", async () => {
    const state = env.COMPANY_EVENTS.getByName(objectName());
    expect(await state.upsertSubscription(subscription("sub_a"))).toBe(true);
    expect(await state.upsertSubscription(subscription("sub_a", { url: "https://hooks.example.com/b" }))).toBe(true);
    const stored = await state.listSubscriptions("order.created");
    expect(stored).toHaveLength(1);
    expect(stored[0].url).toBe("https://hooks.example.com/b");
  });

  it("refuses the subscription after the company reaches its limit", async () => {
    const state = env.COMPANY_EVENTS.getByName(objectName());
    for (let index = 0; index < maxCompanySubscriptions; index += 1) {
      expect(await state.upsertSubscription(subscription(`sub_${index}`))).toBe(true);
    }
    expect(await state.upsertSubscription(subscription("sub_over"))).toBe(false);
    expect(await state.listSubscriptions("order.created")).toHaveLength(maxCompanySubscriptions);
  });

  it("drops expired subscriptions and only lists the requested event", async () => {
    const state = env.COMPANY_EVENTS.getByName(objectName());
    await state.upsertSubscription(subscription("sub_old", { expiresAt: Date.now() - 1_000 }));
    await state.upsertSubscription(subscription("sub_live"));
    await state.upsertSubscription(subscription("sub_other", { name: "sales.threshold_reached" }));
    expect((await state.listSubscriptions("order.created")).map(({ id }) => id)).toEqual(["sub_live"]);
    expect(await state.removeSubscription("sub_live")).toBe(true);
    expect(await state.removeSubscription("sub_live")).toBe(false);
  });

  it("never shares subscriptions between two companies", async () => {
    const alpha = env.COMPANY_EVENTS.getByName(objectName());
    const beta = env.COMPANY_EVENTS.getByName(objectName());
    await alpha.upsertSubscription(subscription("sub_a"));
    expect(await beta.listSubscriptions("order.created")).toEqual([]);
    expect(companyEventObject("org-a")).toBe("org:org-a:events");
  });
});
