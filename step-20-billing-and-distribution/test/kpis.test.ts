import { describe, expect, it } from "vitest";
import { composeKpiCards, formatChange, kpiPeriods } from "../src/kpis";
import { widgets } from "../src/widget-uris";

describe("formatChange", () => {
  it("reports a signed percentage against the previous period", () => {
    expect(formatChange(120, 100)).toBe("+20%");
    expect(formatChange(80, 100)).toBe("-20%");
    expect(formatChange(100, 100)).toBe("0%");
  });

  it("says new when the previous period was empty, and nothing when both are", () => {
    expect(formatChange(50, 0)).toBe("new");
    expect(formatChange(0, 0)).toBeNull();
  });

  it("rounds to one decimal place", () => {
    expect(formatChange(100.04, 100)).toBe("0%");
    expect(formatChange(133.3, 100)).toBe("+33.3%");
  });
});

describe("composeKpiCards", () => {
  const cards = composeKpiCards(
    { revenue: 1234.5, orders: 10, units: 25 },
    { revenue: 1000, orders: 8, units: 20 },
    { label: "Blue widget", revenue: 800 },
    { label: "Acme", revenue: 600 },
  );

  it("always returns the six dashboard cards in order", () => {
    expect(cards.map((entry) => entry.id)).toEqual([
      "revenue", "orders", "average_order_value", "units", "top_product", "top_customer",
    ]);
  });

  it("formats money, counts and the average order value", () => {
    expect(cards[0].value).toBe("1,234.50");
    expect(cards[1].value).toBe("10");
    expect(cards[2].value).toBe("123.45");
    expect(cards[3].value).toBe("25");
    expect(cards[4].value).toBe("Blue widget");
    expect(cards[4].detail).toBe("800.00");
    expect(cards[5].value).toBe("Acme");
  });

  it("carries the change only on the figures that have a comparable period", () => {
    expect(cards[0].change).toBe("+23.5%");
    expect(cards[1].change).toBe("+25%");
    expect(cards[2].change).toBeNull();
    expect(cards[4].change).toBeNull();
  });

  it("shows an empty average and dashes when there is no data", () => {
    const empty = composeKpiCards({ revenue: 0, orders: 0, units: 0 }, { revenue: 0, orders: 0, units: 0 }, null, null);
    expect(empty[2].value).toBe("—");
    expect(empty[4].value).toBe("—");
    expect(empty[5].value).toBe("—");
  });
});

describe("kpi widget wiring", () => {
  it("exposes six named periods and a UI resource for the cards", () => {
    expect(kpiPeriods).toHaveLength(6);
    expect(widgets.kpis).toBe("ui://stockroom/kpis.html");
  });
});
