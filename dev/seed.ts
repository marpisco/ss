// Seeds the local D1 and R2 for the visual review. Local only: it never passes --remote.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";

function wrangler(args: string[]): void {
  const r = spawnSync(process.execPath, ["x", "wrangler", ...args], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed`);
}

type Bucket = { put(key: string, value: Uint8Array, o: { httpMetadata: { contentType: string } }): Promise<unknown> };

// Local D1 and R2 are named after their bindings (the template config names no resources). The CLI takes a binding for
// D1, but not for R2 (it only accepts real bucket names), so the objects go in through the local bindings.
wrangler(["d1", "migrations", "apply", "DB", "--local"]);
wrangler(["d1", "execute", "DB", "--local", "--file", "dev/seed.sql", "-y"]);
const { env, dispose } = await getPlatformProxy<{ FILES: Bucket; PRIVATE: Bucket }>();
const put = (bucket: Bucket, name: string, file: string, contentType: string) =>
  bucket.put(name, readFileSync(`dev/fixtures/${file}`), { httpMetadata: { contentType } });
await put(env.FILES, "Txt789.txt", "notes.txt", "text/plain; charset=utf-8");
await put(env.FILES, "Fjwdsg.png", "sample.png", "image/png");
await put(env.FILES, "Wide01.png", "shot-wide.png", "image/png");
await put(env.FILES, "Tall02.png", "shot-tall.png", "image/png");
await put(env.FILES, "Pho003.jpg", "photo.jpg", "image/jpeg");
await put(env.PRIVATE, "Prot001.png", "sample.png", "image/png");
await put(env.PRIVATE, "Lim002.png", "sample.png", "image/png");
await put(env.PRIVATE, "Sec004.jpg", "photo.jpg", "image/jpeg");
await dispose();
console.log("seeded local D1 and R2");
