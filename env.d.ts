// Secrets and the test-only migrations binding. Everything else comes from `wrangler types`.
interface SsExtraEnv {
  OIDC_CLIENT_SECRET: string;
  UNLOCK_SECRET: string;
  PURGE_TOKEN: string;
  TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
}
interface Env extends SsExtraEnv {}
declare namespace Cloudflare {
  interface Env extends SsExtraEnv {}
}
