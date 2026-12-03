import { z } from "zod";

// Teaching example. The Worker never imports or registers this definition.
export const badCreateNote = {
  name: "do",
  inputSchema: z.object({ a: z.string().optional(), b: z.string().optional() }).passthrough(),
};
