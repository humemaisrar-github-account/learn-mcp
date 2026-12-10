import { describe, expect, it, vi } from "vitest";
import { handleImportMessage, importHeader, importMessageSchema, maxImportRows, parseCsv } from "../src/imports.ts";

describe("handleImportMessage", () => {
  it("acknowledges and drops a malformed message without touching the databases", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const malformed = { version: 2, orgId: "org-a" };
      expect(await handleImportMessage({} as never, malformed, "learn-mcp-step-19-order-imports")).toBe("ack");
      expect(await handleImportMessage({} as never, null, "learn-mcp-step-19-order-imports")).toBe("ack");
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe("parseCsv", () => {
  it("accepts the exact header and returns numbered rows", () => {
    const parsed = parseCsv(`${importHeader}\n1,2026-12-01,5,2\n2,2026-12-02,6,1\n`);
    expect("rows" in parsed && parsed.rows).toEqual([
      { row_no: 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "2" },
      { row_no: 2, customer_id: "2", ordered_on: "2026-12-02", product_id: "6", quantity: "1" },
    ]);
  });

  it("handles a byte-order mark, Windows line endings, spaces and blank lines", () => {
    const parsed = parseCsv(`\uFEFF${importHeader}\r\n 1 , 2026-12-01 , 5 , 2 \r\n\r\n`);
    expect("rows" in parsed && parsed.rows).toEqual([
      { row_no: 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "2" },
    ]);
  });

  it("rejects a wrong header, naming the expected one", () => {
    const parsed = parseCsv("customer,date,product,qty\n1,2026-12-01,5,2\n");
    expect(parsed).toEqual({ error: `The first line must be exactly: ${importHeader}` });
  });

  it("rejects a row with the wrong number of columns and names its row", () => {
    const parsed = parseCsv(`${importHeader}\n1,2026-12-01,5\n`);
    expect(parsed).toMatchObject({ error: expect.stringContaining("Row 1") });
  });

  it("rejects an empty file and a header without rows", () => {
    expect(parseCsv("  ")).toEqual({ error: "The CSV is empty." });
    expect(parseCsv(importHeader)).toEqual({ error: "The CSV has a header but no rows." });
  });

  it("accepts the row limit and refuses one row more", () => {
    const row = "1,2026-12-01,5,2";
    const allowed = [importHeader, ...Array(maxImportRows).fill(row)].join("\n");
    const refused = [importHeader, ...Array(maxImportRows + 1).fill(row)].join("\n");
    const parsedAllowed = parseCsv(allowed);
    expect("rows" in parsedAllowed ? parsedAllowed.rows : []).toHaveLength(maxImportRows);
    expect(parseCsv(refused)).toMatchObject({ error: expect.stringContaining(String(maxImportRows)) });
  });
});

describe("importMessageSchema", () => {
  const message = {
    version: 1, orgId: "org-1", userId: "user-1", requestId: "req-1",
    importId: crypto.randomUUID(),
    rows: [{ row_no: 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "2" }],
  };

  it("accepts a well-formed tenant envelope", () => {
    expect(importMessageSchema.parse(message).rows).toHaveLength(1);
  });

  it("refuses a message without the tenant envelope, a bad import ID or extra fields", () => {
    expect(importMessageSchema.safeParse({ ...message, orgId: "" }).success).toBe(false);
    expect(importMessageSchema.safeParse({ ...message, importId: "not-a-uuid" }).success).toBe(false);
    expect(importMessageSchema.safeParse({ ...message, extra: true }).success).toBe(false);
  });

  it("refuses a message with more than 50 rows", () => {
    const rows = Array.from({ length: 51 }, (_, index) => ({
      row_no: index + 1, customer_id: "1", ordered_on: "2026-12-01", product_id: "5", quantity: "1",
    }));
    expect(importMessageSchema.safeParse({ ...message, rows }).success).toBe(false);
  });
});
