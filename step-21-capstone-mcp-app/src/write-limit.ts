import type { McpServer } from "@modelcontextprotocol/server";
import type { RateDecision } from "./inventory-state.ts";

type AnyRegister = (...args: unknown[]) => unknown;

// The MCP SDK's registerTool is generic over each tool's schemas, so a wrapper that keeps
// every tool's types would need a cast per overload. One documented cast here keeps the
// limit central instead of repeating it in every write tool.
export function attachWriteLimit(server: McpServer, consume: () => Promise<RateDecision>) {
  const register = server.registerTool.bind(server) as AnyRegister;
  (server as unknown as { registerTool: AnyRegister }).registerTool = (name, definition, handler) => {
    const readOnly = (definition as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true;
    if (readOnly) return register(name, definition, handler);
    return register(name, definition, async (...args: unknown[]) => {
      const decision = await consume();
      if (!decision.allowed) {
        return {
          content: [{
            type: "text" as const,
            text: `Rate limit reached: at most ${decision.limit} write calls per user per minute. Try again in ${decision.retryAfterSeconds} seconds; retrying sooner will also be refused.`,
          }],
          isError: true,
        };
      }
      return (handler as AnyRegister)(...args);
    });
  };
}
