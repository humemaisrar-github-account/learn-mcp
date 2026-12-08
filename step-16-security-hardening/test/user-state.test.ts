import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { UserState } from "../src/user-state.ts";

const name = () => `org:test-${crypto.randomUUID()}:user:${crypto.randomUUID()}`;

describe("UserState", () => {
  it("keeps a draft and merges repeated product lines", async () => {
    const state = env.USER_STATE.getByName(name());
    await state.addToDraft({ customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 2 });
    const result = await state.addToDraft({ customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 3 });
    if (!result.ok) throw new Error(result.error);
    expect(result.draft.items).toEqual([{ product_id: 5, quantity: 5 }]);
    expect((await state.viewDraft())?.items).toEqual([{ product_id: 5, quantity: 5 }]);
    expect(await state.clearDraft()).toBe(true);
    expect(await state.viewDraft()).toBeNull();
    expect(await state.clearDraft()).toBe(false);
  });

  it("shares one revision across concurrent submissions and keeps a newer edit", async () => {
    const state = env.USER_STATE.getByName(name());
    const line = { customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 1 };
    await state.addToDraft(line);
    const [first, retry] = await Promise.all([state.submissionSnapshot(), state.submissionSnapshot()]);
    if (!first || !retry) throw new Error("Expected a draft");
    expect(retry.revision).toBe(first.revision);
    await state.addToDraft(line);
    await state.completeSubmission(first.revision);
    const edited = await state.submissionSnapshot();
    expect(edited?.revision).not.toBe(first.revision);
    expect(edited?.draft.items[0].quantity).toBe(2);
    if (!edited) throw new Error("Expected the newer draft");
    await state.completeSubmission(edited.revision);
    expect(await state.viewDraft()).toBeNull();
  });

  it("refuses to mix two customers in one draft", async () => {
    const state = env.USER_STATE.getByName(name());
    await state.addToDraft({ customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 1 });
    const result = await state.addToDraft({ customer_id: 2, ordered_on: "2026-12-01", product_id: 6, quantity: 1 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("clear_draft");
  });

  it("names objects from the company and user, so the same user ID never shares state", async () => {
    const userId = crypto.randomUUID();
    const internal = env.USER_STATE.getByName(`org:alpha-${userId}:user:${userId}`);
    const customer = env.USER_STATE.getByName(`org:beta-${userId}:user:${userId}`);
    await internal.addToDraft({ customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 1 });
    expect(await customer.viewDraft()).toBeNull();
  });

  it("allows exactly 20 write calls a minute even when they arrive together", async () => {
    const state = env.USER_STATE.getByName(name());
    const decisions = await Promise.all(Array.from({ length: 25 }, () => state.consumeWriteCall()));
    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(20);
    const refused = decisions.filter((decision) => !decision.allowed);
    expect(refused).toHaveLength(5);
    for (const decision of refused) {
      if (decision.allowed) continue;
      expect(decision.limit).toBe(20);
      expect(decision.retryAfterSeconds).toBeGreaterThan(0);
      expect(decision.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });

  it("counts sequential write calls against the same minute", async () => {
    const state = env.USER_STATE.getByName(name());
    for (let call = 1; call <= 20; call += 1) {
      expect((await state.consumeWriteCall()).allowed).toBe(true);
    }
    expect((await state.consumeWriteCall()).allowed).toBe(false);
  });

  it("clears a draft the alarm finds untouched for 24 hours", async () => {
    const state = env.USER_STATE.getByName(name());
    await state.addToDraft({ customer_id: 1, ordered_on: "2026-12-01", product_id: 5, quantity: 1 });
    await runInDurableObject(state, async (instance: UserState, storage) => {
      storage.storage.sql.exec("UPDATE draft SET updated_at = ? WHERE id = 1", Date.now() - 25 * 60 * 60 * 1000);
      await instance.alarm();
    });
    expect(await state.viewDraft()).toBeNull();
  });
});
