import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("smoke", () => {
  it("answers 404 for an unknown path on the ss host", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://ss.nvld.dev/nope"), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });
});
