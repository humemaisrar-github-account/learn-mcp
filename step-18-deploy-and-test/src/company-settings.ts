import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, tenantKey, type TenantContext } from "./tenant.ts";

const settings = z.object({
  currency: z.enum(["USD", "PKR", "EUR", "GBP", "AED", "SAR"]),
  fiscal_year_start: z.number().int().min(1).max(12),
  sales_threshold: z.number().int().min(0).max(1_000_000_000),
}).strict();

const updateInput = settings.extend({ confirmation_token: z.string().max(4000).optional() }).strict();

const output = z.object({ settings: settings.nullable() });

export function registerCompanySettings(
  server: McpServer, tenant: TenantContext, connection: string, cache: KVNamespace | undefined,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  const key = tenantKey(tenant, "settings");

  function result(value: z.infer<typeof settings> | null) {
    const structuredContent = { settings: value };
    return { content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }], structuredContent };
  }

  function error(message: string) {
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }

  server.registerTool("get_company_settings", {
    description: "Read settings for the company selected at sign-in. An administrator can configure them if empty.",
    inputSchema: z.object({}).strict(), outputSchema: output,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    try {
      const cached = settings.safeParse(await cache?.get(key, "json").catch(() => null));
      if (cached.success) return result(cached.data);
      const value = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const { rows } = await client.query(
          "SELECT currency, fiscal_year_start, sales_threshold FROM sales.company_settings WHERE org_id = $1", [orgId],
        );
        return rows.length ? settings.parse(rows[0]) : null;
      });
      if (value) await cache?.put(key, JSON.stringify(value), { expirationTtl: 60 }).catch(() => undefined);
      return result(value);
    } catch {
      return error("Company settings are unavailable. Try again shortly.");
    }
  });

  server.registerTool("update_company_settings", {
    description: "Replace the connected company's settings. Requires an administrator and their typed confirmation, because the earlier values are overwritten. Fiscal year start is a month from 1 to 12; sales threshold is in whole currency units.",
    // No output schema: the confirmation reply is input_required, which carries no structured output.
    inputSchema: updateInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    if (tenant.role !== "admin") return error("403: Only company administrators can update settings.");
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "update_company_settings", args: input, word: "SAVE SETTINGS",
      message: `This replaces the company's settings with ${input.currency}, fiscal year starting in month ${input.fiscal_year_start}, and a sales threshold of ${input.sales_threshold}. Type SAVE SETTINGS to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    const { confirmation_token: _ignored, ...value } = input;
    try {
      await forTenant(connection, tenant.orgId, async (client, orgId) => {
        await client.query(
          `INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start, sales_threshold)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id) DO UPDATE SET currency = excluded.currency,
             fiscal_year_start = excluded.fiscal_year_start, sales_threshold = excluded.sales_threshold
           WHERE sales.company_settings.org_id = $1`,
          [orgId, value.currency, value.fiscal_year_start, value.sales_threshold],
        );
      });
    } catch {
      return error("Company settings could not be saved. Try again shortly.");
    }
    await cache?.delete(key).catch(() => undefined);
    return result(value);
  });
}
