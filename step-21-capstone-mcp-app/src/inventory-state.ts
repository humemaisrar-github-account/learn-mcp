import { DurableObject } from "cloudflare:workers";

export type DraftLine = { product_id: number; quantity: number };

export type Draft = {
  supplier_id: number;
  lines: DraftLine[];
  updated_at: number;
};

export type RateDecision =
  | { allowed: true; limit: number; remaining: number }
  | { allowed: false; limit: number; retryAfterSeconds: number };

export type DraftResult = { ok: true; draft: Draft } | { ok: false; error: string };

export const writeRateLimit = { limit: 20, windowMs: 60_000 } as const;
export const draftTtlMs = 24 * 60 * 60 * 1000;

type DraftRow = { supplier_id: number; lines: string; updated_at: number };

/**
 * One object per company and user (`org:<orgId>:user:<userId>`). It keeps the
 * purchase-order draft that is built over several messages, and an exact write
 * rate count, because one object handles a user's calls in turn.
 */
export class InventoryState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS draft (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      supplier_id INTEGER NOT NULL,
      lines TEXT NOT NULL,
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

  startDraft(supplierId: number): DraftResult {
    const current = this.viewDraft();
    if (current && current.supplier_id !== supplierId && current.lines.length > 0) {
      return { ok: false, error: "A draft for another supplier is open. Run clear_po_draft before starting a new draft." };
    }
    const draft: Draft = { supplier_id: supplierId, lines: current?.lines ?? [], updated_at: Date.now() };
    this.saveDraft(draft);
    return { ok: true, draft };
  }

  addLine(productId: number, quantity: number): DraftResult {
    const draft = this.viewDraft();
    if (!draft) return { ok: false, error: "No purchase-order draft is open. Run start_po_draft with a supplier first." };
    const lines = draft.lines.map((line) => ({ ...line }));
    const existing = lines.find((line) => line.product_id === productId);
    if (existing) {
      existing.quantity += quantity;
      if (existing.quantity > 10_000) return { ok: false, error: "A draft line cannot exceed 10,000 units." };
    } else {
      if (lines.length >= 50) return { ok: false, error: "A draft holds at most 50 lines." };
      lines.push({ product_id: productId, quantity });
    }
    const saved: Draft = { ...draft, lines, updated_at: Date.now() };
    this.saveDraft(saved);
    return { ok: true, draft: saved };
  }

  viewDraft(): Draft | null {
    const row = this.ctx.storage.sql
      .exec<DraftRow>("SELECT supplier_id, lines, updated_at FROM draft WHERE id = 1")
      .toArray()[0];
    if (!row) return null;
    return { supplier_id: row.supplier_id, lines: JSON.parse(row.lines) as DraftLine[], updated_at: row.updated_at };
  }

  snapshotDraft(): { draft: Draft; revision: string } | null {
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

  consumeWriteCall(): RateDecision {
    const now = Date.now();
    const windowStart = now - (now % writeRateLimit.windowMs);
    this.ctx.storage.sql.exec("DELETE FROM write_limit WHERE window_start <> ?", windowStart);
    const current = this.ctx.storage.sql
      .exec<{ count: number }>("SELECT count FROM write_limit WHERE window_start = ?", windowStart)
      .toArray()[0];
    const used = current?.count ?? 0;
    if (used >= writeRateLimit.limit) {
      return {
        allowed: false,
        limit: writeRateLimit.limit,
        retryAfterSeconds: Math.ceil((windowStart + writeRateLimit.windowMs - now) / 1000),
      };
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO write_limit (window_start, count) VALUES (?, ?) ON CONFLICT (window_start) DO UPDATE SET count = count + 1",
      windowStart, used + 1,
    );
    return { allowed: true, limit: writeRateLimit.limit, remaining: writeRateLimit.limit - used - 1 };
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

  private saveDraft(draft: Draft): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO draft (id, supplier_id, lines, updated_at) VALUES (1, ?, ?, ?) " +
        "ON CONFLICT (id) DO UPDATE SET supplier_id = excluded.supplier_id, lines = excluded.lines, updated_at = excluded.updated_at",
      draft.supplier_id, JSON.stringify(draft.lines), draft.updated_at,
    );
    this.ctx.storage.sql.exec("DELETE FROM draft_revision WHERE id = 1");
    this.ctx.storage.setAlarm(draft.updated_at + draftTtlMs);
  }
}
