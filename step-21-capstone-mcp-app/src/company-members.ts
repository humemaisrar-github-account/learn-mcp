import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { createAuth } from "./auth.ts";
import { confirmAction, writeChallenge, type createConfirmationCodec } from "./security.ts";
import type { TenantContext } from "./tenant.ts";

type Auth = ReturnType<typeof createAuth>;
const memberInput = z.object({
  email: z.email().max(254).transform((value) => value.toLowerCase()),
  role: z.enum(["staff", "manager"]).default("staff").describe("staff can change stock and build orders; manager can also approve orders and the playbook."),
}).strict();

export function registerMemberTools(
  server: McpServer, tenant: TenantContext, auth: Auth, origin: string,
  confirmation: ReturnType<typeof createConfirmationCodec>,
) {
  const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  const forbidden = () => failure("403: Only a manager can manage company members.");
  const company = { field: "organizationId", value: tenant.orgId };

  server.registerTool("invite_member", {
    description: "Create an invitation for the signed-in company, as staff or as a manager. Give the link only to the intended recipient. This grants access to company data, so the manager confirms it first. The server sends no email.",
    // No output schema: the confirmation reply is input_required, which carries no structured output.
    inputSchema: memberInput.extend({ confirmation_token: z.string().max(4000).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async ({ email, role, ...rest }, ctx) => {
    if (tenant.role !== "manager") return forbidden();
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "invite_member", args: { email, role, ...rest }, word: "INVITE MEMBER",
      message: `This creates an invitation link that lets ${email} join the company as ${role === "manager" ? "a manager" : "staff"}. Type INVITE MEMBER to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      const { adapter } = await auth.$context;
      const invited = await adapter.findOne<{ id: string }>({
        model: "user", where: [{ field: "email", value: email }],
      });
      if (invited && await adapter.findOne({
        model: "member", where: [company, { field: "userId", value: invited.id }],
      })) return failure("The recipient already belongs to this company.");

      const active = await adapter.findOne<{ id: string }>({
        model: "invitation", where: [
          company, { field: "email", value: email }, { field: "status", value: "pending" },
          { field: "expiresAt", operator: "gt", value: new Date() },
        ],
      });
      const invitation = active ?? await adapter.create<{ id: string }>({
        model: "invitation",
        data: {
          organizationId: tenant.orgId, email, role, status: "pending", inviterId: tenant.userId,
          createdAt: new Date(), expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        },
      });
      const url = new URL("/accept-invitation", origin);
      url.searchParams.set("invitation", invitation.id);
      const structuredContent = { invitation_url: url.href };
      return { content: [{ type: "text", text: `Invitation created. Share privately with the recipient: ${url.href}` }], structuredContent };
    } catch {
      return failure("The invitation could not be created. Try again shortly.");
    }
  });

  server.registerTool("remove_member", {
    description: "Remove an ordinary staff member from the signed-in company by email. Managers and the owner cannot be removed this way. This cannot be undone and needs the manager's confirmation.",
    inputSchema: z.object({ email: z.email().max(254).transform((value) => value.toLowerCase()), confirmation_token: z.string().max(4000).optional() }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    scopeChallenge: writeChallenge,
  }, async ({ email, ...rest }, ctx) => {
    if (tenant.role !== "manager") return forbidden();
    const confirmed = await confirmAction(ctx, confirmation, {
      tool: "remove_member", args: { email, ...rest }, word: "REMOVE MEMBER",
      message: `This removes ${email} from the company. It cannot be undone. Type REMOVE MEMBER to confirm.`,
    });
    if ("result" in confirmed) return confirmed.result;
    try {
      const { adapter } = await auth.$context;
      const target = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
      if (!target || target.id === tenant.userId) return failure("Removable member not found in this company.");
      // "staff" is this app's role; "member" is Better Auth's default, which
      // tenant.ts also treats as staff. Both may be removed; managers never can.
      const membership = await adapter.findOne<{ role: string }>({
        model: "member", where: [company, { field: "userId", value: target.id }],
      });
      const roles = membership?.role.split(",").map((role) => role.trim()) ?? [];
      if (!roles.length || roles.some((role) => ["owner", "admin", "manager"].includes(role))) {
        return failure("Removable member not found in this company.");
      }
      const removed = await adapter.deleteMany({
        model: "member", where: [company, { field: "userId", value: target.id }],
      });
      if (removed === 0) return failure("Removable member not found in this company.");
      return { content: [{ type: "text", text: "Staff member removed from the current company." }], structuredContent: { removed: true } };
    } catch {
      return failure("The member could not be removed. Try again shortly.");
    }
  });
}
