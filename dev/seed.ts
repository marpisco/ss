// Seeds the local D1 and R2 for the visual review. Local only: it never passes --remote.
import { spawnSync } from "node:child_process";

function wrangler(args: string[]): void {
  const r = spawnSync(process.execPath, ["x", "wrangler", ...args], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed`);
}

wrangler(["d1", "migrations", "apply", "ss", "--local"]);
wrangler(["d1", "execute", "ss", "--local", "--file", "dev/seed.sql", "-y"]);
const put = (bucket: string, name: string, file: string, type: string) =>
  wrangler(["r2", "object", "put", `${bucket}/${name}`, "--file", `dev/fixtures/${file}`, "--content-type", type, "--local"]);
put("ss-files", "Txt789.txt", "notes.txt", "text/plain; charset=utf-8");
put("ss-private", "Prot001.png", "sample.png", "image/png");
put("ss-private", "Lim002.png", "sample.png", "image/png");
