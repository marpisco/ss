import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { call, resetDb, signIn } from "./helpers";

describe("form row above a table", () => {
  beforeEach(resetDb);

  it("has a 1.5em gap rule for a form directly followed by the table wrapper", async () => {
    const css = await (await env.ASSETS.fetch("https://ss.nvld.dev/ss.css")).text();
    expect(css).toMatch(/\.ss-wide form \+ \.ss-scroll\s*\{\s*margin-top:\s*1\.5em;?\s*\}/);
  });

  it.each(["/dashboard", "/dashboard/links", "/dashboard/tokens"])("%s puts the table wrapper right after a form", async (path) => {
    const s = await signIn();
    const res = await call(`https://ss.nvld.dev${path}`, { headers: { cookie: s.cookie } });
    expect(await res.text()).toMatch(/<\/form>\s*<div class="ss-scroll">/);
  });
});
