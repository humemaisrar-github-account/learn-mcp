import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { attachPlanCheck, registerBillingTools, type BillingService } from "../src/billing.ts";
import type { ListingMode } from "../src/billing.ts";

type Handler = (input: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>;

function registry() {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool(name: string, definition: { inputSchema: z.ZodType }, handler: Handler) {
      tools.set(name, (input, ctx) => handler(definition.inputSchema.parse(input), ctx));
    },
  } as unknown as McpServer;
  const call = async (name: string, input: unknown = {}) => {
    const handler = tools.get(name);
    if (!handler) throw new Error(`Missing tool ${name}`);
    return await handler(input, {});
  };
  return { server, call };
}

function fakeBilling(options: { role: "admin" | "member"; listingMode?: ListingMode; stripeConfigured?: boolean }) {
  const calls: string[] = [];
  const service = {
    context: {
      identity: { orgId: "shared", userId: "user-1", role: options.role },
      listingMode: options.listingMode ?? "standard",
      stripeConfigured: options.stripeConfigured ?? true,
      origin: "https://server.example",
    },
    reserve: async () => {
      calls.push("reserve");
      return { allowed: true, period: "2026-12", calls: 1, reportUnits: 0, limits: { callsPerMonth: 100, reportUnitsPerMonth: 12, planName: "Starter" } };
    },
    limitText: async () => "LIMIT TEXT",
    plan: async () => { throw new Error("must not be reached"); },
    usage: async () => { throw new Error("must not be reached"); },
    preview: async () => { throw new Error("must not be reached"); },
    reserveReport: async () => { throw new Error("must not be reached"); },
    upgradeUrl: async () => { throw new Error("must not be reached"); },
    nextPlan: () => null,
  };
  return { service: service as unknown as BillingService, calls };
}

describe("upgrade_plan authority", () => {
  it("refuses a member who is not an owner or administrator", async () => {
    const { server, call } = registry();
    const { service, calls } = fakeBilling({ role: "member" });
    registerBillingTools(server, service);
    const result = await call("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Only company administrators");
    expect(calls).toEqual([]);
  });

  it("refuses an upgrade from the ChatGPT directory listing", async () => {
    const { server, call } = registry();
    registerBillingTools(server, fakeBilling({ role: "admin", listingMode: "chatgpt-directory" }).service);
    const result = await call("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not offered from this listing");
  });

  it("does not start a checkout when Stripe is not configured", async () => {
    const { server, call } = registry();
    registerBillingTools(server, fakeBilling({ role: "admin", stripeConfigured: false }).service);
    const result = await call("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not configured");
  });
});

describe("attachPlanCheck", () => {
  it("counts ordinary tools but never the billing tools themselves", async () => {
    const { server, call } = registry();
    const { service, calls } = fakeBilling({ role: "admin" });
    attachPlanCheck(server, service);
    server.registerTool("get_my_plan", { inputSchema: z.object({}).strict() } as never, async () => ({
      content: [{ type: "text" as const, text: "plan" }],
    }));
    server.registerTool("look", { inputSchema: z.object({}).strict() } as never, async () => ({
      content: [{ type: "text" as const, text: "looked" }],
    }));
    await call("get_my_plan");
    await call("get_my_plan");
    await call("look");
    expect(calls).toEqual(["reserve"]);
  });

  it("returns the limit message and does not run the tool after the limit is reached", async () => {
    const { server, call } = registry();
    const { service } = fakeBilling({ role: "admin" });
    (service as unknown as { reserve: () => Promise<unknown> }).reserve = async () => ({
      allowed: false, period: "2026-12", reason: "calls", calls: 100, reportUnits: 0,
      limits: { callsPerMonth: 100, reportUnitsPerMonth: 12, planName: "Starter" }, resetsOn: "2027-01-01",
    });
    attachPlanCheck(server, service);
    let ran = false;
    server.registerTool("look", { inputSchema: z.object({}).strict() } as never, async () => {
      ran = true;
      return { content: [{ type: "text" as const, text: "looked" }] };
    });
    const result = await call("look");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("LIMIT TEXT");
    expect(ran).toBe(false);
  });
});
