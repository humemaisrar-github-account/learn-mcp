import { DurableObject } from "cloudflare:workers";

export type DraftLine = { product_id: number; quantity: number };

export type Draft = {
  customer_id: number;
  ordered_on: string;
  items: DraftLine[];
  updated_at: number;
};

export type RateDecision =
  | { allowed: true; limit: number; remaining: number }
  | { allowed: false; limit: number; retryAfterSeconds: number };

export type DraftResult = { ok: true; draft: Draft } | { ok: false; error: string };

export const draftRateLimit = { limit: 20, windowMs: 60_000 } as const;
export const draftTtlMs = 24 * 60 * 60 * 1000;

type DraftRow = { customer_id: number; ordered_on: string; items: string; updated_at: number };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS draft (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      customer_id INTEGER NOT NULL,
      ordered_on TEXT NOT NULL,
      items TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS draft_revision (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision TEXT NOT NULL
    )`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS write_limit (
      window_start INTEGER PRIMARY KEY,
      count INTEGER NOT NULL
    )`);
  }

  addToDraft(line: DraftLine & { customer_id: number; ordered_on: string }): DraftResult {
    const draft = this.viewDraft();
    if (draft && draft.customer_id !== line.customer_id) {
      return { ok: false, error: "Another customer's draft is open. Run clear_draft before starting a new draft." };
    }
    const items = draft ? [...draft.items] : [];
    const existing = items.find((item) => item.product_id === line.product_id);
    if (existing) {
      existing.quantity += line.quantity;
      if (existing.quantity > 1000) return { ok: false, error: "A draft line cannot exceed 1000 units." };
    } else {
      items.push({ product_id: line.product_id, quantity: line.quantity });
    }
    const saved: Draft = {
      customer_id: line.customer_id,
      ordered_on: line.ordered_on,
      items,
      updated_at: Date.now(),
    };
    this.ctx.storage.sql.exec(
      "INSERT INTO draft (id, customer_id, ordered_on, items, updated_at) VALUES (1, ?, ?, ?, ?) " +
        "ON CONFLICT (id) DO UPDATE SET customer_id = excluded.customer_id, ordered_on = excluded.ordered_on, " +
        "items = excluded.items, updated_at = excluded.updated_at",
      saved.customer_id, saved.ordered_on, JSON.stringify(saved.items), saved.updated_at,
    );
    this.ctx.storage.sql.exec("DELETE FROM draft_revision WHERE id = 1");
    this.ctx.storage.setAlarm(saved.updated_at + draftTtlMs);
    return { ok: true, draft: saved };
  }

  viewDraft(): Draft | null {
    const row = this.ctx.storage.sql
      .exec<DraftRow>("SELECT customer_id, ordered_on, items, updated_at FROM draft WHERE id = 1")
      .toArray()[0];
    if (!row) return null;
    return {
      customer_id: row.customer_id,
      ordered_on: row.ordered_on,
      items: JSON.parse(row.items) as DraftLine[],
      updated_at: row.updated_at,
    };
  }

  submissionSnapshot(): { draft: Draft; revision: string } | null {
    const draft = this.viewDraft();
    if (!draft) return null;
    const existing = this.ctx.storage.sql
      .exec<{ revision: string }>("SELECT revision FROM draft_revision WHERE id = 1").toArray()[0];
    if (existing) return { draft, revision: existing.revision };
    const revision = crypto.randomUUID();
    this.ctx.storage.sql.exec("INSERT INTO draft_revision VALUES (1, ?)", revision);
    return { draft, revision };
  }

  completeSubmission(revision: string): void {
    const current = this.ctx.storage.sql
      .exec<{ revision: string }>("SELECT revision FROM draft_revision WHERE id = 1").toArray()[0];
    if (current?.revision === revision) this.clearDraft();
  }

  clearDraft(): boolean {
    const cleared = this.viewDraft() !== null;
    this.ctx.storage.sql.exec("DELETE FROM draft WHERE id = 1");
    this.ctx.storage.sql.exec("DELETE FROM draft_revision WHERE id = 1");
    this.ctx.storage.deleteAlarm();
    return cleared;
  }

  // One object handles a user's calls in turn, so this count is exact: two parallel
  // calls cannot both read the same stale value.
  consumeWriteCall(): RateDecision {
    const now = Date.now();
    const windowStart = now - (now % draftRateLimit.windowMs);
    this.ctx.storage.sql.exec("DELETE FROM write_limit WHERE window_start <> ?", windowStart);
    const current = this.ctx.storage.sql
      .exec<{ count: number }>("SELECT count FROM write_limit WHERE window_start = ?", windowStart)
      .toArray()[0];
    const used = current?.count ?? 0;
    if (used >= draftRateLimit.limit) {
      return {
        allowed: false,
        limit: draftRateLimit.limit,
        retryAfterSeconds: Math.ceil((windowStart + draftRateLimit.windowMs - now) / 1000),
      };
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO write_limit (window_start, count) VALUES (?, ?) ON CONFLICT (window_start) DO UPDATE SET count = count + 1",
      windowStart, used + 1,
    );
    return { allowed: true, limit: draftRateLimit.limit, remaining: draftRateLimit.limit - used - 1 };
  }

  override async alarm(): Promise<void> {
    const draft = this.viewDraft();
    if (!draft) return;
    if (Date.now() - draft.updated_at >= draftTtlMs) {
      this.clearDraft();
      return;
    }
    this.ctx.storage.setAlarm(draft.updated_at + draftTtlMs);
  }
}
