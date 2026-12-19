// Visual review only: a fake OIDC issuer plus a fixture file server. Nothing here ships to Cloudflare.
import { createHash } from "node:crypto";
import { makeFakeIssuer } from "../test-support/fake-issuer";

const PORT = Number(process.env.DEV_PORT ?? 18790);
const ORIGIN = `http://localhost:${PORT}`;
const DEV_SUB = "usr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const FIXTURES: Record<string, { file: string; type: string }> = {
  "Fjwdsg.png": { file: "sample.png", type: "image/png" },
  "Wide01.png": { file: "shot-wide.png", type: "image/png" },
  "Tall02.png": { file: "shot-tall.png", type: "image/png" },
  "Pho003.jpg": { file: "photo.jpg", type: "image/jpeg" },
  "Prot001.png": { file: "sample.png", type: "image/png" },
  "Vid123.webm": { file: "sample.webm", type: "video/webm" },
  "Aud456.mp3": { file: "sample.mp3", type: "audio/mpeg" },
  "Txt789.txt": { file: "notes.txt", type: "text/plain; charset=utf-8" },
  "Big000.zip": { file: "big.bin", type: "application/zip" },
};

const issuer = await makeFakeIssuer({ issuer: ORIGIN, clientId: "ss" });
const codes = new Map<string, { nonce: string; challenge: string; groups: string[] }>();
let mode: "normal" | "nogroup" = "normal";

const b64url = (b: Buffer) => b.toString("base64url");

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    switch (url.pathname) {
      case "/mode": {
        mode = url.searchParams.get("as") === "nogroup" ? "nogroup" : "normal";
        return new Response(`mode=${mode}\n`);
      }
      case "/oauth2/authorize": {
        const p = url.searchParams;
        const code = crypto.randomUUID();
        codes.set(code, { nonce: p.get("nonce")!, challenge: p.get("code_challenge")!, groups: mode === "nogroup" ? ["other"] : ["ss"] });
        const back = new URL(p.get("redirect_uri")!);
        back.searchParams.set("code", code);
        back.searchParams.set("state", p.get("state")!);
        return Response.redirect(back.toString(), 302); // auto-approve, no sign-in page
      }
      case "/oauth2/token": {
        const form = new URLSearchParams(await req.text());
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const challenge = entry && b64url(createHash("sha256").update(form.get("code_verifier") ?? "").digest());
        if (!entry || challenge !== entry.challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
        const idToken = await issuer.sign({ sub: DEV_SUB, nonce: entry.nonce, groups: entry.groups, name: "Marco", email: "marco@example.test" });
        return Response.json({ id_token: idToken, token_type: "Bearer" });
      }
      case "/oauth2/jwks":
        return Response.json({ keys: [issuer.publicJwk] });
      case "/oauth2/logout":
        return Response.redirect(url.searchParams.get("post_logout_redirect_uri") ?? ORIGIN, 302);
    }
    const f = /^\/f\/([^/]+)$/.exec(url.pathname);
    const fixture = f && FIXTURES[decodeURIComponent(f[1]!)];
    if (fixture) {
      const file = Bun.file(new URL(`./fixtures/${fixture.file}`, import.meta.url));
      const headers = { "content-type": fixture.type, "accept-ranges": "bytes", "access-control-allow-origin": "*" };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : file.size - 1;
        return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${file.size}` } });
      }
      return new Response(file, { headers });
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`dev server on ${server.url}`);
