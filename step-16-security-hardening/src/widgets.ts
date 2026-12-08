import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { widgetHtml } from "./widget-html.generated.ts";
import { widgets } from "./widget-uris.ts";

export function registerWidgets(server: McpServer) {
  for (const [name, uri] of Object.entries(widgets)) {
    registerAppResource(server, name, uri, {}, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml[name] }],
    }));
  }

  registerAppTool(server, "open_order_form", {
    description: "Open the interactive order-entry form when a user asks to enter an order on screen. This tool never creates an order. In a text-only client, ask for the customer ID, date, and product IDs and quantities, then ask for confirmation before using create_order.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ instructions: z.string() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: widgets.order } },
  }, async () => {
    const instructions = "Enter the customer ID, order date, product IDs and quantities. Select Review order, then Confirm order if the details are correct. If no form appears, provide those values in chat and confirm when prompted.";
    return { content: [{ type: "text", text: instructions }], structuredContent: { instructions } };
  });
}
