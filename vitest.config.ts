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
            // pinned so a developer's local .dev.vars (dev issuer, localhost URLs) cannot change test results
            PUBLIC_BASE_URL: "https://ss.nvld.dev",
            SHARE_BASE_URL: "https://nvld.dev",
            FILES_BASE_URL: "https://nvld.dev",
            OIDC_ISSUER: "https://auth.marcopisco.com",
            OIDC_REDIRECT_URI: "https://ss.nvld.dev/auth/callback",
            OIDC_CLIENT_SECRET: "test-client-secret",
            UNLOCK_SECRET: "test-unlock-secret",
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
