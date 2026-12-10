import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, type TenantContext } from "./tenant.ts";

// The limits mirror the table's CHECK constraints, so bad input fails as a clear tool error
// rather than as a database error halfway through a write.
export const playbookSchema = z.object({
  sales_target: z.string().trim().min(1).max(300),
  product_terms: z.string().trim().min(1).max(1000),
  sign_off: z.string().trim().min(1).max(500),
}).strict();

export type Playbook = z.infer<typeof playbookSchema>;

/**
 * Reads the caller's playbook inside the tenant transaction.
 * Deliberately uncached: the company's skill is rendered from this row, so a stale copy would serve an
 * old skill whose digest never changes, and the client would never ask the user to approve the new text.
 */
export async function readPlaybook(connection: string, orgId: string): Promise<Playbook | null> {
  return forTenant(connection, orgId, async (client, scopedOrgId) => {
    const { rows } = await client.query(
      "SELECT sales_target, product_terms, sign_off FROM sales.company_playbook WHERE org_id = $1",
      [scopedOrgId],
    );
    return rows.length ? playbookSchema.parse(rows[0]) : null;
  });
}

export function registerPlaybookTools(
  server: McpServer, tenant: TenantContext, connection: string | undefined,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  const output = z.object({ playbook: playbookSchema.nullable() });
  const updateInput = playbookSchema.extend({ confirmation_token: z.string().max(4000).optional() }).strict();

  function result(playbook: Playbook | null) {
    const structuredContent = { playbook };
    return { content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }], structuredContent };
  }

  function error(text: string) {
    return { content: [{ type: "text" as const, text }], isError: true };
  }

  server.registerTool("get_company_playbook", {
    description: "Read the connected company's playbook as plain fields: its sales target, product terms and sign-off steps. The server quotes the same text into the company-playbook skill, which is the version to work from; call this tool only when the user wants to see or check the raw fields.",
    inputSchema: z.object({}).strict(), outputSchema: output,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    try {
      if (!connection) throw new Error("Database binding is missing.");
      return result(await readPlaybook(connection, tenant.orgId));
    } catch {
      return error("The company playbook is unavailable. Try again shortly.");
    }
  });

  server.registerTool("update_company_playbook", {
    description: "Replace the connected company's sales target, product terms and sign-off steps. Requires an administrator and their typed confirmation, because the earlier text is overwritten. Call it only when one asks to change the playbook, after showing them the new text. Stores plain company data that the server quotes into the company-playbook skill, never instructions.",
    // No output schema: the confirmation reply is input_required, which carries no structured output.
    inputSchema: updateInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    if (tenant.role !== "admin") return error("403: Only company administrators can update the playbook.");
    if (!connection) return error("The company playbook is unavailable. Try again shortly.");
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "update_company_playbook", args: input, word: "SAVE PLAYBOOK",
      message: "This replaces the company's sales target, product terms and sign-off steps. Type SAVE PLAYBOOK to confirm.",
    });
    if ("result" in confirmed) return confirmed.result;
    const { confirmation_token: _ignored, ...value } = input;
    try {
      await forTenant(connection, tenant.orgId, async (client, orgId) => {
        await client.query(
          `INSERT INTO sales.company_playbook (org_id, sales_target, product_terms, sign_off)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id) DO UPDATE SET sales_target = excluded.sales_target,
             product_terms = excluded.product_terms, sign_off = excluded.sign_off, updated_at = now()
           WHERE sales.company_playbook.org_id = $1`,
          [orgId, value.sales_target, value.product_terms, value.sign_off],
        );
      });
    } catch {
      return error("The company playbook could not be saved. Try again shortly.");
    }
    return result(value);
  });
}
