import { describe, expect, it } from "vitest";
import { widgetHtml } from "../src/widget-html.generated.ts";
import { widgets } from "../src/widget-uris.ts";

describe("widget resources", () => {
  it("has bundled HTML for every widget URI", () => {
    for (const uri of Object.values(widgets)) {
      const kind = uri.slice(uri.lastIndexOf("/") + 1).replace(/\.html$/, "");
      expect(widgetHtml[kind], uri).toEqual(expect.stringContaining("<!doctype html>"));
    }
  });
});
