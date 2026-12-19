import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createToken } from "../src/db/tokens";
import { sha256Hex } from "../src/lib/crypto";
import { validateDestination } from "../src/routes/shorten";
import { call, OWNER, resetDb } from "./helpers";

const URL_ = "https://ss.nvld.dev/api/user/urls";
const post = (body: string, headers: Record<string, string> = { authorization: "ssu_test" }, url = URL_) =>
  call(url, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

beforeEach(async () => {
  await resetDb();
  await createToken(env.DB, { id: "t", ownerId: OWNER, label: "t", tokenHash: await sha256Hex("ssu_test"), now: 1 });
});

describe("shorten", () => {
  it("returns {url} and the link resolves through /go", async () => {
    const res = await post(JSON.stringify({ destination: "https://example.com/a?b=1" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/ss\.nvld\.dev\/go\/[A-Za-z0-9]{6}$/);
    const go = await call(url, { redirect: "manual" });
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe("https://example.com/a?b=1");
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "example.com/no-scheme", "ftp://x.test/", "https://" + "a".repeat(2050)])(
    "rejects destination %s", async (dest) => {
      const res = await post(JSON.stringify({ destination: dest }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_destination" });
    });

  it("rejects non-JSON with invalid_json", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_json" });
  });

  it("needs the token", async () => {
    expect((await post(JSON.stringify({ destination: "https://x.test" }), {})).status).toBe(401);
  });

  it("validateDestination accepts http and https only", () => {
    expect(validateDestination("http://x.test/")).toBe("http://x.test/");
    expect(validateDestination(5)).toBeNull();
    expect(validateDestination("javascript:alert(1)")).toBeNull();
  });

  it("cdn host answers 404 for /api/user/urls", async () => {
    const res = await post(JSON.stringify({ destination: "https://x.test" }), { authorization: "ssu_test" }, "https://cdn.marcopisco.com/api/user/urls");
    expect(res.status).toBe(404);
  });
});
