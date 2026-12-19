import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            OIDC_CLIENT_SECRET: "test-client-secret",
            PURGE_TOKEN: "test-purge",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./tests/setup.ts"],
      testTimeout: 30000,
    },
  };
});
