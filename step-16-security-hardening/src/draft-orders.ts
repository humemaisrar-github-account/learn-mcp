import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder, OrderInputError } from "./orders.ts";
import { confirmAction, writeChallenge, type createConfirmationCodec } from "./security.ts";
import { forTenant, tenantObjectName, type TenantContext } from "./tenant.ts";
import type { UserState } from "./user-state.ts";
import type { EmittedEvent } from "./events.ts";

const id = z.number().int().min(1).max(2_147_483_647);
const date = z.iso.date();
const line = z.object({ product_id: id, quantity: z.number().int().min(1).max(1000) }).strict();
const draft = z.object({
  customer_id: id,
  ordered_on: date,
  items: z.array(line),
  updated_at: z.number().int(),
});

export function registerDraftTools(
  server: McpServer,
  identity: Pick<TenantContext, "orgId" | "userId">,
  connectionString: string | undefined,
  userState: DurableObjectNamespace<UserState>,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  const object = () => userState.getByName(tenantObjectName(identity));
  const succeeded = <T extends Record<string, unknown>>(structuredContent: T) => ({
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
  });
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  server.registerTool("add_to_draft", {
    description: "Add one product line to the customer's draft order. The draft persists between messages for this signed-in user. Re-adding the same product adds to its quantity. Start a new draft only after clear_draft or submit_draft.",
    inputSchema: z.object({ customer_id: id, ordered_on: date, product_id: id, quantity: z.number().int().min(1).max(1000) }).strict(),
    outputSchema: z.object({ draft }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input) => {
    try {
      if (!connectionString) return failed("The order service is unavailable. Try again shortly.");
      const found = await forTenant(connectionString, identity.orgId, (client) => client.query(
        `SELECT
           EXISTS (SELECT 1 FROM sales.customers WHERE org_id = $1 AND customer_id = $2) AS customer,
           EXISTS (SELECT 1 FROM sales.products WHERE org_id = $1 AND product_id = $3) AS product`,
        [identity.orgId, input.customer_id, input.product_id],
      ));
      if (!found.rows[0]?.customer || !found.rows[0]?.product) return failed("Customer or product not found in this company.");
      const result = await object().addToDraft(input);
      return result.ok ? succeeded({ draft: result.draft }) : failed(result.error);
    } catch (error) {
      return failed(error instanceof Error ? error.message : "The draft service is unavailable. Try again shortly.");
    }
  });

  server.registerTool("view_draft", {
    description: "Show the current draft order for this signed-in user, including its updated time. Returns an empty draft when there is none.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ draft: draft.nullable() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => succeeded({ draft: await object().viewDraft() }));

  server.registerTool("clear_draft", {
    description: "Discard the current draft order for this signed-in user without saving it. Use when the user abandons a draft. This cannot be undone and needs the user's confirmation.",
    inputSchema: z.object({ confirmation_token: z.string().max(4000).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "clear_draft", args: input, word: "CLEAR DRAFT",
      message: "This discards the current draft order for you. It cannot be undone. Type CLEAR DRAFT to confirm.",
    });
    if ("result" in confirmed) return confirmed.result;
    return succeeded({ cleared: await object().clearDraft() });
  });

  server.registerTool("submit_draft", {
    description: "Save the current draft order to the company's orders using current catalog prices, then clear the draft. This creates an order and needs the user's confirmation. Do not retry automatically.",
    inputSchema: z.object({ confirmation_token: z.string().max(4000).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async (input, ctx) => {
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "submit_draft", args: input, word: "SUBMIT DRAFT",
      message: "This saves the draft as a real order using current prices and clears the draft. Type SUBMIT DRAFT to confirm.",
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      if (!connectionString) return failed("The order service is unavailable. Try again shortly.");
      const state = object();
      const current = await state.submissionSnapshot();
      if (!current) return failed("There is no draft order to submit. Add a line with add_to_draft first.");
      const order = await forTenant(connectionString, identity.orgId, async (client, orgId) => {
        // A receipt and its order commit together, even if the Worker loses the response.
        await client.query("SELECT pg_advisory_xact_lock(50601, hashtext($1))", [current.revision]);
        const { rows: [saved] } = await client.query<{ order_id: number; lines: number; total: string }>(
          "SELECT order_id, lines, total::text FROM sales.draft_submissions WHERE org_id = $1 AND draft_id = $2",
          [orgId, current.revision],
        );
        if (saved) return { order: saved, events: [] as EmittedEvent[] };
        const created = await createOrder(client, orgId, current.draft, identity.userId);
        const { order, events } = created;
        await client.query(
          "INSERT INTO sales.draft_submissions (org_id, draft_id, order_id, lines, total) VALUES ($1, $2, $3, $4, $5)",
          [orgId, current.revision, order.order_id, order.lines, order.total],
        );
        return { order, events };
      });
      await state.completeSubmission(current.revision);
      return succeeded(order.order);
    } catch (error) {
      return failed(error instanceof OrderInputError ? error.message : "The order service is unavailable. Try again shortly.");
    }
  });
}
