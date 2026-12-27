// Fills the PREVIEW database and buckets with test data (`bun run seed:preview`). Only adds what is missing.
//   --local [--persist-to <dir>]  the local D1 and R2 instead    --dry-run  print the SQL and objects, run nothing
// SEED_OWNER_ID names who owns the data; without it, whoever signed in to the preview last.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { buildSeed, buildSql, isOwnerId, parseConfig, previewTargets, putArgs, sourceBytes } from "./lib/previewSeed";

const CONCURRENCY = 6;
const root = fileURLToPath(new URL("..", import.meta.url));
const run = promisify(execFile);

// strict: a mistyped flag must not fall through to a remote run
const { values: flags } = parseArgs({
  options: { local: { type: "boolean" }, "dry-run": { type: "boolean" }, "persist-to": { type: "string" } },
});
const targets = previewTargets(parseConfig(await readFile(join(root, "wrangler.jsonc"), "utf8")));
const where = flags.local
  ? ["--local", ...(flags["persist-to"] ? ["--persist-to", resolve(flags["persist-to"])] : [])]
  : ["--remote"];

async function wrangler(args: string[]): Promise<string> {
  // node, not bunx: in the Workers Builds image bunx splits arguments at their spaces
  const all = ["node_modules/wrangler/bin/wrangler.js", ...args, ...where, "--env", "preview", "--config", "wrangler.jsonc"];
  try {
    return (await run("node", all, { cwd: root, maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: string; stderr?: string };
    throw new Error(`wrangler ${args.slice(0, 4).join(" ")} failed\n${stdout ?? ""}${stderr ?? ""}`);
  }
}

const envOwner = process.env.SEED_OWNER_ID;
if (envOwner && !isOwnerId(envOwner)) throw new Error("SEED_OWNER_ID is not a usr_... id");
const seed = buildSeed(Date.now());
const randomHash = () => randomBytes(32).toString("hex");
const fixtures = (file: string) => readFile(join(root, "dev/fixtures", file));
const withSize = () => Promise.all(seed.files.map(async (f) => ({ ...f, size: (await sourceBytes(f.source, fixtures)).length })));

if (flags["dry-run"]) {
  const files = await withSize();
  console.log(buildSql(envOwner || "usr_DRYRUN", seed, files, randomHash));
  for (const f of files) console.log(`${f.private ? targets.private : targets.files}/${f.name} ${f.size} ${f.type}`);
  console.log(`dry run: ${files.length} objects, ${files.reduce((n, f) => n + f.size, 0)} bytes, nothing was run`);
  process.exit(0);
}

const started = Date.now();
const found = JSON.parse(
  await wrangler([
    "d1", "execute", "DB", "--json", "--command",
    "SELECT name FROM files WHERE name LIKE 'seed-%'; SELECT owner_id FROM sessions ORDER BY created_at DESC LIMIT 1",
  ]),
) as [{ results: { name: string }[] }, { results: { owner_id: string }[] }];
const owner = envOwner || found[1].results[0]?.owner_id;
if (!owner || !isOwnerId(owner)) {
  console.log("seed:preview skipped: nobody has signed in to the preview yet. Sign in and build again, or set SEED_OWNER_ID.");
  process.exit(0);
}

const existing = new Set(found[0].results.map((r) => r.name));
const missing = seed.files.filter((f) => !existing.has(f.name));
const tmp = await mkdtemp(join(tmpdir(), "ss-seed-"));
try {
  // objects first: a ready row must never be without its object
  const uploaded: ((typeof missing)[number] & { size: number })[] = [];
  const queue = [...missing];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const bytes = await sourceBytes(f.source, fixtures);
      const path = join(tmp, f.name);
      await writeFile(path, bytes);
      const args = putArgs(targets, f, path);
      await wrangler(args).catch(() => wrangler(args)); // one retry
      uploaded.push({ ...f, size: bytes.length });
    }
  };
  // every worker settles before the temp directory goes away
  const failed = (await Promise.allSettled(Array.from({ length: CONCURRENCY }, worker))).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;

  const file = join(tmp, "seed.sql");
  await writeFile(file, buildSql(owner, seed, uploaded, randomHash));
  await wrangler(["d1", "execute", "DB", "--file", file, "-y"]);
  console.log(
    `seed:preview: added ${uploaded.length} files (${existing.size} already there), links and tokens as needed, ${Math.round((Date.now() - started) / 1000)} s`,
  );
} finally {
  await rm(tmp, { recursive: true, force: true });
}
