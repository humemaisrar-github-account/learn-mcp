import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { widgetHtml } from "./widget-html.generated.ts";
import { widgets } from "./widget-uris.ts";

export function registerWidgets(server: McpServer) {
  for (const [name, uri] of Object.entries(widgets)) {
    // The bundle keys ("purchase-order") come from the file name, not the
    // widgets property ("purchaseOrder"), so derive the kind from the URI.
    const kind = uri.slice(uri.lastIndexOf("/") + 1).replace(/\.html$/, "");
    registerAppResource(server, name, uri, {}, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml[kind] }],
    }));
  }

  registerAppTool(server, "open_reorder_form", {
    description: "Open the interactive reorder form when a user asks to build a purchase order on screen. The form adds the draft's lines and submits them as a real order that waits for a manager. This tool itself changes nothing. In a text-only client, read the low stock with get_stock_levels and build the order in chat with the draft tools.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ instructions: z.string() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.reorder } },
  }, async () => {
    const instructions = "Pick a supplier, add products and quantities, review them, then submit the order. It waits for a manager to approve it. If no form appears, ask for the supplier and lines in chat.";
    return { content: [{ type: "text", text: instructions }], structuredContent: { instructions } };
  });
}
