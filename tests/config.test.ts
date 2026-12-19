import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";

// wrangler.jsonc only has whole-line comments, so dropping them leaves plain JSON
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;

describe("wrangler.jsonc", () => {
  it("serves the Worker on exactly the two custom domains", () => {
    expect(config.routes).toEqual([
      { pattern: "ss.nvld.dev", custom_domain: true },
      { pattern: "cdn.marcopisco.com", custom_domain: true },
    ]);
  });

  it("has no workers.dev or preview URLs", () => {
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
  });
});
