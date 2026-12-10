import { describe, expect, it } from "vitest";
import { parseStripeEvent, verifyStripeSignature } from "../src/billing-stripe.ts";

const encoder = new TextEncoder();
const secret = "whsec_test_fixture";

async function sign(rawBody: string, timestamp: number, key = secret): Promise<string> {
  const imported = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(`${timestamp}.${rawBody}`)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", created: 1_800_000_000, data: { object: { id: "cs_1" } } });

describe("verifyStripeSignature", () => {
  it("accepts the signature Stripe would send", async () => {
    const timestamp = 1_800_000_000;
    const header = `t=${timestamp},v1=${await sign(body, timestamp)}`;
    expect(await verifyStripeSignature(body, header, secret, { nowSeconds: timestamp + 10 })).toBe(true);
  });

  it("rejects a body changed after signing", async () => {
    const timestamp = 1_800_000_000;
    const header = `t=${timestamp},v1=${await sign(body, timestamp)}`;
    expect(await verifyStripeSignature(body.replace("cs_1", "cs_2"), header, secret, { nowSeconds: timestamp + 10 })).toBe(false);
  });

  it("rejects a signature made with another secret", async () => {
    const timestamp = 1_800_000_000;
    const header = `t=${timestamp},v1=${await sign(body, timestamp, "whsec_someone_else")}`;
    expect(await verifyStripeSignature(body, header, secret, { nowSeconds: timestamp + 10 })).toBe(false);
  });

  it("rejects a timestamp outside the tolerance, a missing header and a missing secret", async () => {
    const timestamp = 1_800_000_000;
    const header = `t=${timestamp},v1=${await sign(body, timestamp)}`;
    expect(await verifyStripeSignature(body, header, secret, { nowSeconds: timestamp + 301 })).toBe(false);
    expect(await verifyStripeSignature(body, `t=${timestamp},v1=${await sign(body, timestamp)}`, secret, { nowSeconds: timestamp - 301 })).toBe(false);
    expect(await verifyStripeSignature(body, null, secret)).toBe(false);
    expect(await verifyStripeSignature(body, header, "")).toBe(false);
  });

  it("accepts any one of several offered v1 signatures", async () => {
    const timestamp = 1_800_000_000;
    const header = `t=${timestamp},v1=${"0".repeat(64)},v1=${await sign(body, timestamp)}`;
    expect(await verifyStripeSignature(body, header, secret, { nowSeconds: timestamp })).toBe(true);
  });
});

describe("parseStripeEvent", () => {
  it("reads the fields the webhook uses", () => {
    expect(parseStripeEvent(body)).toEqual({
      id: "evt_1", type: "checkout.session.completed", created: 1_800_000_000,
      object: { id: "cs_1" },
    });
  });

  it("returns null for anything unexpected", () => {
    expect(parseStripeEvent("not json")).toBeNull();
    expect(parseStripeEvent("null")).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1" }))).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1", type: "x", created: "now", data: { object: {} } }))).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1", type: "x", created: 1 }))).toBeNull();
  });
});
