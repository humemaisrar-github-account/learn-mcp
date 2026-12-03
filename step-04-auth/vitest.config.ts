import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: { bindings: {
      TEST_AUTH_MIGRATIONS: await readD1Migrations("./migrations"),
      BETTER_AUTH_URL: "http://localhost",
      BETTER_AUTH_SECRET: "test-fixture-secret-not-for-deployment",
    } },
  })],
  test: { testTimeout: 15_000 },
}));
