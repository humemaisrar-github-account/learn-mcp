import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { playbookSchema, registerPlaybookTools } from "../src/company-playbook.ts";
import { createConfirmationCodec } from "../src/security.ts";
import type { TenantContext } from "../src/tenant.ts";

type Invoke = (name: string) => Promise<{ isError?: boolean; content: { text: string }[] }>;

// Captures the tool handlers exactly as the server registers them, without a database or transport.
function toolsFor(role: "member" | "admin", connection: string | undefined): Invoke {
  const tools = new Map<string, () => Promise<unknown>>();
  const registry = {
    registerTool(name: string, _options: { inputSchema: z.ZodType }, handler: () => Promise<unknown>) {
      tools.set(name, handler);
    },
  } as unknown as McpServer;
  const tenant: TenantContext = { orgId: "org-northwind", userId: "user-1", role, tier: "shared", databaseBinding: "SALES_DB" };
  const confirmation = createConfirmationCodec("playbook-test-key-".padEnd(40, "x"), tenant);
  registerPlaybookTools(registry, tenant, connection, confirmation);
  return async (name: string) => {
    const handler = tools.get(name);
    if (!handler) throw new Error(`Unknown tool ${name}`);
    return (await handler()) as { isError?: boolean; content: { text: string }[] };
  };
}

const playbook = {
  sales_target: "Sell 5,000,000 PKR this quarter.",
  product_terms: "Net 30 for wholesale.",
  sign_off: "Prepared by the Stockroom sales team.",
};

describe("the playbook tool inputs", () => {
  it("rejects a caller-supplied company, extra fields and over-long text", () => {
    expect(playbookSchema.safeParse({ ...playbook, org_id: "org-other" }).success).toBe(false);
    expect(playbookSchema.safeParse({ ...playbook, sales_target: "x".repeat(301) }).success).toBe(false);
    expect(playbookSchema.safeParse({ ...playbook, product_terms: "" }).success).toBe(false);
    expect(playbookSchema.safeParse(playbook).success).toBe(true);
  });
});

describe("the playbook tools", () => {
  it("refuses an update from a member before touching the database", async () => {
    const call = toolsFor("member", undefined);
    const result = await call("update_company_playbook");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
  });

  it("answers with a recoverable error when the company database is unavailable", async () => {
    const call = toolsFor("admin", undefined);
    for (const name of ["get_company_playbook", "update_company_playbook"]) {
      const result = await call(name);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Try again shortly");
    }
  });
});
