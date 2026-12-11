import { bindings, defineConfig, defineWorker } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    ...defineWorker({
      name: "learn-mcp-step-07",
      compatibilityDate: "2026-12-05",
      entrypoint,
    }),
    env: {
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-07.tikhumitok.workers.dev"),
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-07-auth",
        id: "bb74f2a4-7001-4dce-b52d-1022b98aad26",
      }),
      COMPANY_CACHE: bindings.kv({ id: "fd2a8cc0883c498fada2c04e50f99b3f" }),
      SALES_DB: bindings.hyperdrive({ id: "a34ab7f0bee842d389174a3510eb4a1e" }),
      ENTERPRISE_SALES_DB: bindings.hyperdrive({ id: "50ec2e7a26284ac08c0b6dfca4fa1801" }),
    },
  },
});
