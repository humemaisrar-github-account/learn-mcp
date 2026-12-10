import { createHash } from "node:crypto";
import { z } from "zod";
import type { createAuth } from "./auth.ts";

type Auth = ReturnType<typeof createAuth>;
const selection = z.object({
  oauth_query: z.string().min(1).max(12_000),
  organizationId: z.string().min(1).max(200).optional(),
  accept: z.boolean().optional(),
});

export async function handleCompanyOAuth(
  request: Request, auth: Auth, database: D1Database, scopedAuth: (company: string) => Auth,
): Promise<Response | null> {
  const url = new URL(request.url);
  const continuing = url.pathname === "/api/auth/oauth2/continue";
  if (!continuing && url.pathname !== "/api/auth/oauth2/consent") return null;
  const error = (status: number) => Response.json({ error: "company_selection_required" }, {
    status, headers: { "Cache-Control": "no-store" },
  });
  if (request.method !== "POST" || request.headers.get("Origin") !== url.origin) return error(403);
  const parsed = selection.safeParse(await request.clone().json().catch(() => null));
  if (!parsed.success || (continuing && !parsed.data.organizationId)) return error(400);
  const { oauth_query, organizationId } = parsed.data;
  const query = new URLSearchParams(oauth_query);
  const identity = [query.get("client_id"), query.get("redirect_uri"), query.get("code_challenge")];
  if (identity.some((part) => !part) || !query.get("sig")) return error(400);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return error(401);
  // The provider still verifies the signed OAuth query before issuing any code.
  const flow = createHash("sha256").update(JSON.stringify([session.session.id, ...identity, query.get("state")])).digest("hex");
  const now = Date.now();
  if (continuing) {
    await database.batch([
      database.prepare("DELETE FROM oauth_company_selection WHERE expires_at <= ?").bind(now),
      database.prepare(`INSERT INTO oauth_company_selection (flow_key, user_id, org_id, expires_at)
        SELECT ?, ?, m.organizationId, ? FROM member m WHERE m.organizationId = ? AND m.userId = ?
        ON CONFLICT(flow_key) DO NOTHING`).bind(flow, session.user.id, now + 10 * 60_000, organizationId, session.user.id),
    ]);
  }
  const chosen = await database.prepare(`SELECT s.org_id FROM oauth_company_selection s JOIN member m
    ON m.organizationId = s.org_id AND m.userId = s.user_id
    WHERE s.flow_key = ? AND s.user_id = ? AND s.expires_at > ?`).bind(flow, session.user.id, now).first<{ org_id: string }>();
  if (!chosen || (continuing && chosen.org_id !== organizationId)) return error(403);
  return scopedAuth(chosen.org_id).handler(request);
}
