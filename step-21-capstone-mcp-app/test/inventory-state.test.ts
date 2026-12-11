import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { InventoryState } from "../src/inventory-state";

const object = (name: string) => env.INVENTORY_STATE.getByName(name);

it("keeps one draft per company and user, merging repeated lines", async () => {
  await runInDurableObject(object("org:a:user:one"), (state: InventoryState) => {
    expect(state.startDraft(5)).toMatchObject({ ok: true, draft: { supplier_id: 5, lines: [] } });
    expect(state.addLine(11, 2)).toMatchObject({ ok: true });
    expect(state.addLine(11, 3)).toMatchObject({ ok: true, draft: { lines: [{ product_id: 11, quantity: 5 }] } });
    expect(state.addLine(12, 1)).toMatchObject({ ok: true });
    expect(state.viewDraft()?.lines).toHaveLength(2);
    expect(state.startDraft(6)).toMatchObject({ ok: false });
    expect(state.startDraft(5)).toMatchObject({ ok: true });
    expect(state.clearDraft()).toBe(true);
    expect(state.viewDraft()).toBeNull();
    expect(state.clearDraft()).toBe(false);
  });
  await runInDurableObject(object("org:a:user:two"), (state: InventoryState) => {
    expect(state.viewDraft()).toBeNull();
    expect(state.addLine(11, 1)).toMatchObject({ ok: false });
  });
});

it("caps a line at 10,000 units and a draft at 50 lines", async () => {
  await runInDurableObject(object("org:b:user:one"), (state: InventoryState) => {
    state.startDraft(1);
    expect(state.addLine(1, 9_000)).toMatchObject({ ok: true });
    expect(state.addLine(1, 2_000)).toMatchObject({ ok: false });
    for (let product = 2; product <= 50; product += 1) expect(state.addLine(product, 1)).toMatchObject({ ok: true });
    expect(state.addLine(51, 1)).toMatchObject({ ok: false });
  });
});

it("only clears the draft when the submitted revision is still current", async () => {
  await runInDurableObject(object("org:c:user:one"), (state: InventoryState) => {
    state.startDraft(1);
    state.addLine(1, 2);
    const first = state.snapshotDraft();
    expect(first?.draft.lines).toEqual([{ product_id: 1, quantity: 2 }]);
    state.addLine(1, 3);
    state.completeSubmission(first!.revision);
    expect(state.viewDraft()?.lines).toEqual([{ product_id: 1, quantity: 5 }]);
    const second = state.snapshotDraft()!;
    state.completeSubmission(second.revision);
    expect(state.viewDraft()).toBeNull();
  });
});

it("allows 20 write calls per minute per user and refuses the 21st", async () => {
  await runInDurableObject(object("org:d:user:one"), (state: InventoryState) => {
    for (let call = 1; call <= 20; call += 1) expect(state.consumeWriteCall()).toMatchObject({ allowed: true });
    const refused = state.consumeWriteCall();
    expect(refused).toMatchObject({ allowed: false, limit: 20 });
    if (refused.allowed) throw new Error("Expected a refusal.");
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
  });
  await runInDurableObject(object("org:d:user:two"), (state: InventoryState) => {
    expect(state.consumeWriteCall()).toMatchObject({ allowed: true });
  });
});
