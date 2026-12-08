import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Auth unit tests do not open a database connection.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SALES_DB =
  "postgresql://test:test@127.0.0.1:5432/stockroom_test";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_ENTERPRISE_SALES_DB =
  "postgresql://test:test@127.0.0.1:5432/stockroom_enterprise_test";

export default defineConfig(async () => ({
  plugins: [cloudflareTest({
    remoteBindings: false, wrangler: { configPath: "./wrangler.jsonc" },
    // The pinned local workerd supports compatibility dates through December 4.
    miniflare: { compatibilityDate: "2026-12-04", bindings: {
      RETRIEVAL_TEST_EMBEDDER: "1",
      TEST_AUTH_MIGRATIONS: await readD1Migrations("./migrations"),
      BETTER_AUTH_URL: "http://localhost",
      BETTER_AUTH_SECRET: "test-fixture-secret-not-for-deployment",
    } },
  })],
  test: { testTimeout: 15_000 },
}));
