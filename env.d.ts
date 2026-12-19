// Secrets and the test-only migrations binding. Everything else comes from `wrangler types`.
declare namespace Cloudflare {
  interface Env {
    OIDC_CLIENT_SECRET: string;
    PURGE_TOKEN: string;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
