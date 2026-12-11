import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, confirmationPending, sanitizeUntrustedText, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, type TenantContext } from "./tenant.ts";

const playbook = z.object({
  reorder_rules: z.string(),
  approvers: z.string(),
  updated_at: z.string(),
});

export type Playbook = { reorder_rules: string; approvers: string };

export async function readPlaybook(connection: string, orgId: string): Promise<Playbook | null> {
  return forTenant(connection, orgId, async (client, tenant) => {
    const { rows } = await client.query<Playbook>(
      "SELECT reorder_rules, approvers FROM inventory.company_playbook WHERE org_id = $1", [tenant],
    );
    return rows.length ? { reorder_rules: rows[0].reorder_rules, approvers: rows[0].approvers } : null;
  });
}

export function registerPlaybookTools(
  server: McpServer, tenant: TenantContext, connection: string,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("get_company_playbook", {
    description: "Read the connected company's stockroom playbook: its reorder rules and who may approve purchase orders. Use before proposing an order or explaining how the company decides what to reorder.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ playbook: playbook.nullable() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    try {
      const value = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        const { rows } = await client.query(
          `SELECT reorder_rules, approvers, to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
           FROM inventory.company_playbook WHERE org_id = $1`, [orgId],
        );
        if (!rows.length) return null;
        return playbook.parse({
          reorder_rules: sanitizeUntrustedText(rows[0].reorder_rules, 2000),
          approvers: sanitizeUntrustedText(rows[0].approvers, 200),
          updated_at: rows[0].updated_at,
        });
      });
      const text = value
        ? `Reorder rules: ${value.reorder_rules}\nApprovers: ${value.approvers}`
        : "This company has not written a playbook yet.";
      return { content: [{ type: "text" as const, text }], structuredContent: { playbook: value } };
    } catch {
      return failure("The playbook is unavailable. Try again shortly.");
    }
  });

  server.registerTool("update_company_playbook", {
    description: "Replace the connected company's stockroom playbook. Only a manager can do it, and it overwrites the earlier text, so the manager confirms first. Use when a manager gives new reorder rules or names the people who may approve orders.",
    inputSchema: z.object({
      reorder_rules: z.string().min(1).max(2000),
      approvers: z.string().min(1).max(200),
      confirmation_token: z.string().max(4000).optional(),
    }).strict(),
    outputSchema: z.union([z.object({ playbook: playbook.nullable() }), confirmationPending]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    if (tenant.role !== "manager") return failure("403: Only a manager can change the playbook.");
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "update_company_playbook", args: input, word: "SAVE PLAYBOOK",
      message: `This replaces the company's reorder rules and approvers with the new text. Type SAVE PLAYBOOK to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      const saved = await forTenant(connection, tenant.orgId, async (client, orgId) => {
        await client.query(
          `INSERT INTO inventory.company_playbook (org_id, reorder_rules, approvers, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (org_id) DO UPDATE SET reorder_rules = excluded.reorder_rules,
             approvers = excluded.approvers, updated_at = now()`,
          [orgId, input.reorder_rules.trim(), input.approvers.trim()],
        );
        const { rows } = await client.query(
          `SELECT reorder_rules, approvers, to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
           FROM inventory.company_playbook WHERE org_id = $1`, [orgId],
        );
        return playbook.parse(rows[0]);
      });
      return { content: [{ type: "text" as const, text: "Playbook saved." }], structuredContent: { playbook: saved } };
    } catch {
      return failure("The playbook could not be saved. Try again shortly.");
    }
  });
}
