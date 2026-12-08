import { DurableObject } from "cloudflare:workers";
import { maxCompanySubscriptions } from "./events.ts";

/**
 * One object per company, named from the verified company ID. It holds the
 * company's webhook subscriptions, so an event that concerns the whole company
 * has one place to fan out from instead of a search of every member's object.
 */
export class CompanyEventState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS webhook_subscription (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      args TEXT NOT NULL,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      last_error TEXT
    )`);
  }

  private countActive(now: number): number {
    return this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT count(*) AS count FROM webhook_subscription WHERE expires_at IS NULL OR expires_at > ?",
        now,
      )
      .toArray()[0].count;
  }

  /** Idempotent, as the extension requires: a refresh updates the same row. */
  upsertSubscription(subscription: WebhookSubscription): boolean {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM webhook_subscription WHERE expires_at IS NOT NULL AND expires_at <= ?", now,
    );
    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM webhook_subscription WHERE id = ?", subscription.id)
      .toArray()[0];
    if (!existing && this.countActive(now) >= maxCompanySubscriptions) return false;
    this.ctx.storage.sql.exec(
      `INSERT INTO webhook_subscription (id, name, args, url, secret, created_by, created_at, expires_at, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, args = excluded.args, url = excluded.url,
         secret = excluded.secret, created_by = excluded.created_by, expires_at = excluded.expires_at,
         last_error = NULL`,
      subscription.id, subscription.name, subscription.args, subscription.url, subscription.secret,
      subscription.createdBy, subscription.createdAt, subscription.expiresAt,
    );
    return true;
  }

  listSubscriptions(name: string): WebhookSubscription[] {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM webhook_subscription WHERE expires_at IS NOT NULL AND expires_at <= ?", now,
    );
    return this.ctx.storage.sql
      .exec<WebhookSubscription>(
        `SELECT id, name, args, url, secret, created_by AS createdBy, created_at AS createdAt,
           expires_at AS expiresAt
         FROM webhook_subscription WHERE name = ? ORDER BY created_at, id`, name,
      )
      .toArray();
  }

  removeSubscription(id: string): boolean {
    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM webhook_subscription WHERE id = ?", id)
      .toArray()[0];
    this.ctx.storage.sql.exec("DELETE FROM webhook_subscription WHERE id = ?", id);
    return Boolean(existing);
  }

  noteDeliveryError(id: string, message: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE webhook_subscription SET last_error = ? WHERE id = ?", message.slice(0, 500), id,
    );
  }
}

export type WebhookSubscription = {
  id: string;
  name: string;
  args: string;
  url: string;
  secret: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number | null;
};
