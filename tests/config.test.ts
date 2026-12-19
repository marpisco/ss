import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";
import headers from "../public/_headers?raw";

// wrangler.jsonc only has whole-line comments, so dropping them leaves plain JSON
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;

describe("wrangler.jsonc", () => {
  it("routes the app custom domain plus only the share paths and the page assets on the nvld.dev apex", () => {
    expect(config.routes).toEqual([
      { pattern: "ss.nvld.dev", custom_domain: true },
      { pattern: "nvld.dev/u/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/view/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/go/*", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/ss.css", zone_name: "nvld.dev" },
      { pattern: "nvld.dev/_design/*", zone_name: "nvld.dev" },
    ]);
  });

  it("serves the page assets as static assets, without running the Worker", () => {
    const assets = config.assets as { run_worker_first: string[] };
    expect(assets.run_worker_first).toEqual(["/*", "!/_design/*", "!/ss.css", "!/ss-upload.js"]);
  });

  it("caches the versioned design forever and revalidates ss.css after a short time", () => {
    const rules = headers.replace(/\r\n/g, "\n").split(/\n(?=\S)/).map((block) => block.trim());
    expect(rules).toContain("/_design/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(rules).toContain("/ss.css\n  Cache-Control: public, max-age=300");
    expect(rules).toContain("/ss-upload.js\n  Cache-Control: public, max-age=300");
  });

  it("has no trace of the retired cdn host", () => {
    expect(raw).not.toContain("cdn.marcopisco.com");
    expect(raw).not.toContain("CDN_HOST");
  });

  it("builds share links on nvld.dev and keeps the app on ss.nvld.dev", () => {
    const vars = config.vars as Record<string, string>;
    expect(vars.SHARE_BASE_URL).toBe("https://nvld.dev");
    expect(vars.PUBLIC_BASE_URL).toBe("https://ss.nvld.dev");
    expect(vars.PURGE_ZONES).toBe("nvld.dev=f3b5a69975691ca2f049061c94a5c0ac");
  });

  it("has no workers.dev or preview URLs", () => {
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
  });
});
