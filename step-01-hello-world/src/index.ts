import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for the supplied name.",
      inputSchema: z.object({ name: z.string().trim().min(1).max(100) }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ name }) => {
      const greeting = `Hello, ${name}!`;
      return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Return the current time in an IANA time zone. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z.string().trim().min(1).max(100).optional(),
      }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ timezone = "UTC" }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        });
        if (/^[+-]/.test(timezone)) throw new RangeError("Expected an IANA time zone");
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [{ type: "text", text: "Use an IANA time zone such as Asia/Karachi or UTC." }],
        };
      }
      const time = formatter.format(new Date());
      return {
        content: [{ type: "text", text: time }],
        structuredContent: { time, timezone: formatter.resolvedOptions().timeZone },
      };
    },
  );

  return server;
}

// The handler is reusable, while each request gets its own server from the factory.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handleMcp(request, env, ctx);
  },
} satisfies ExportedHandler;
