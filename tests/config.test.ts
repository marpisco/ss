import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";
import headers from "../public/_headers?raw";
import devVarsExample from "../.dev.vars.example?raw";
import pkg from "../package.json";

// wrangler.jsonc only has whole-line comments, so dropping them leaves plain JSON
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;

type Section = Record<string, unknown> & { vars: Record<string, string> };
const template = config as Section;
const production = (config.env as Record<string, Section>).production!;

describe("wrangler.jsonc template (top level, what the Deploy button deploys)", () => {
  it("has no routes and answers on workers.dev", () => {
    expect(template.routes).toBeUndefined();
    expect(template.workers_dev).toBe(true);
  });

  it("names no D1 database or R2 bucket and holds no resource ID, so the first deploy creates them", () => {
    expect(template.d1_databases).toEqual([{ binding: "DB", migrations_dir: "migrations" }]);
    expect(template.r2_buckets).toEqual([{ binding: "FILES" }, { binding: "PRIVATE" }]);
    expect(raw.split("\"env\"")[0]).not.toMatch(/database_id|bucket_name|nvld\.dev|marcopisco/);
  });

  it("leaves every URL, the files host and the purge zones empty (defaults come from the request)", () => {
    expect(template.vars).toEqual({
      PUBLIC_BASE_URL: "", SHARE_BASE_URL: "", FILES_BASE_URL: "", OIDC_ISSUER: "", OIDC_CLIENT_ID: "ss",
      OIDC_REDIRECT_URI: "", PURGE_ZONES: "",
    });
  });

  it("sets the password limiters to 5 per IP and file and 20 per file, per 60 s (the share tests stub these values)", () => {
    expect(template.ratelimits).toEqual([
      { name: "PASSWORD_LIMITER", namespace_id: "1001", simple: { limit: 5, period: 60 } },
      { name: "PASSWORD_TARGET_LIMITER", namespace_id: "1002", simple: { limit: 20, period: 60 } },
    ]);
  });

  it("applies the D1 migrations by binding after the deploy that creates the database", () => {
    expect(pkg.scripts.deploy).toBe("wrangler deploy && wrangler d1 migrations apply DB --remote");
  });

  it("lists the secrets by name only for the Deploy button", () => {
    expect(devVarsExample.trim().split(/\r?\n/)).toEqual(["OIDC_CLIENT_SECRET=", "UNLOCK_SECRET=", "PURGE_TOKEN="]);
  });
});

describe("wrangler.jsonc env.production (the live instance)", () => {
  it("keeps the Worker name ss", () => expect(production.name).toBe("ss"));

  it("routes the app custom domain plus only the share paths and the page assets on the nvld.dev apex", () => {
    expect(production.routes).toEqual([
      { pattern: "ss.nvld.dev", custom_domain: true },
      { pattern: "nvld.dev/u/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/view/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/go/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/ss.css", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/_design/*", zone_name: "nvld.dev" },
      { pattern: "ss-preview.nvld.dev", custom_domain: true, enabled: false, previews_enabled: true },
    ]);
  });

  it("binds the same D1 database and R2 buckets, and repeats the rate limiters", () => {
    expect(production.d1_databases).toEqual([
      { binding: "DB", database_name: "ss", database_id: "1fbc3bd8-984e-4d57-bd85-f059cb7b4706", migrations_dir: "migrations" },
    ]);
    expect(production.r2_buckets).toEqual([
      { binding: "FILES", bucket_name: "ss-files" },
      { binding: "PRIVATE", bucket_name: "ss-private" },
    ]);
    expect(production.ratelimits).toEqual(template.ratelimits);
  });

  it("builds share links on nvld.dev and keeps the app on ss.nvld.dev", () => {
    expect(production.vars).toEqual({
      PUBLIC_BASE_URL: "https://ss.nvld.dev",
      SHARE_BASE_URL: "https://nvld.dev",
      FILES_BASE_URL: "https://nvld.dev",
      OIDC_ISSUER: "https://auth.marcopisco.com",
      OIDC_CLIENT_ID: "ss",
      OIDC_REDIRECT_URI: "https://ss.nvld.dev/auth/callback",
      PURGE_ZONES: "nvld.dev=f3b5a69975691ca2f049061c94a5c0ac",
    });
  });

  it("has no workers.dev or preview URLs", () => {
    expect(production.workers_dev).toBe(false);
    expect(production.preview_urls).toBe(false);
  });
});

describe("wrangler.jsonc previews (branch previews of the live instance, on test data)", () => {
  type Bound = { binding?: string; name?: string };
  const names = (list: unknown) => (list as Bound[]).map((b) => b.binding ?? b.name).sort();
  const previews = production.previews as Section;
  const previewEnv = (config.env as Record<string, Section>).preview!;

  it("binds the same D1, R2, rate limiter and var names as production", () => {
    for (const key of ["d1_databases", "r2_buckets", "ratelimits"]) {
      expect(names(previews[key])).toEqual(names(production[key]));
    }
    expect(Object.keys(previews.vars).sort()).toEqual(Object.keys(production.vars).sort());
  });

  it("uses only test data, its own limiter namespaces and its own sign-in client", () => {
    expect(previews.d1_databases).toEqual([
      { binding: "DB", database_name: "ss-preview", database_id: "22c49db9-6420-4df3-9b2c-30ccbceebf6a", migrations_dir: "migrations" },
    ]);
    expect(previews.r2_buckets).toEqual([
      { binding: "FILES", bucket_name: "ss-files-preview" },
      { binding: "PRIVATE", bucket_name: "ss-private-preview" },
    ]);
    expect(previews.ratelimits).toEqual([
      { name: "PASSWORD_LIMITER", namespace_id: "1101", simple: { limit: 5, period: 60 } },
      { name: "PASSWORD_TARGET_LIMITER", namespace_id: "1102", simple: { limit: 20, period: 60 } },
    ]);
    expect(previews.vars).toEqual({ ...template.vars, OIDC_ISSUER: "https://auth.marcopisco.com", OIDC_CLIENT_ID: "ss-preview" });
    expect(previews.limits).toEqual({ cpu_ms: 1000 });
    expect(JSON.stringify([previews, previewEnv])).not.toMatch(/1fbc3bd8|"ss-files"|"ss-private"|nvld\.dev/);
  });

  it("points env.preview, for migrations and scripts, at the previews database", () => {
    expect(previewEnv.d1_databases).toEqual(previews.d1_databases);
  });
});

describe("static assets", () => {
  it("serves the page assets as static assets, without running the Worker", () => {
    const assets = config.assets as { run_worker_first: string[] };
    expect(assets.run_worker_first).toEqual(["/*", "!/_design/*", "!/ss.css", "!/ss-upload.js"]);
  });

  it("caches the versioned design forever and revalidates ss.css and the theme after a short time", () => {
    const rules = headers.replace(/\r\n/g, "\n").split(/\n(?=\S)/).map((block) => block.trim());
    expect(rules).toContain("/_design/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(rules).toContain("/_design/theme.css\n  ! Cache-Control\n  Cache-Control: public, max-age=300");
    expect(rules).toContain("/ss.css\n  Cache-Control: public, max-age=300");
    expect(rules).toContain("/ss-upload.js\n  Cache-Control: public, max-age=300");
  });

  it("has no trace of the retired cdn host", () => {
    expect(raw).not.toContain("cdn.marcopisco.com");
    expect(raw).not.toContain("CDN_HOST");
  });
});
