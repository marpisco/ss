import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { parseArgs } from "../src/import/args";
import { importExitCode, planImport, planRerun, type ExistingRows, type ExportFile, type ExportUrl, type PlannedFile } from "../src/import/plan";
import { toSql } from "../src/import/sql";
import { readBackMismatches } from "../src/import/verify";

const OUT_DIR = "dev/out";
const SQL_CHUNK = 50;
/** Room for the names of a large instance on stdout: spawnSync kills the child past its default 1 MiB. */
const QUERY_MAX_BUFFER = 256 * 1024 * 1024;
const ROBOTS = "User-agent: *\nDisallow: /\n";

function wrangler(args: string[]): void {
  const r = spawnSync(process.execPath, ["x", "wrangler", ...args], { stdio: "inherit" }) // no shell: values contain spaces and quotes;
  if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed (exit ${r.status})`);
}

/** Rows of a read-only query on the target D1, through `wrangler d1 execute --json`. */
function query<T>(where: string[], sql: string): T[] {
  const r = spawnSync(process.execPath, ["x", "wrangler", "d1", "execute", "DB", ...where, "--json", "--command", sql],
    { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", maxBuffer: QUERY_MAX_BUFFER });
  if (r.error) throw new Error(`wrangler d1 execute failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`wrangler d1 execute failed (exit ${r.status})`);
  return (JSON.parse(r.stdout) as Array<{ results: T[] }>).flatMap((x) => x.results);
}

/** File names and link codes that already have a row in the target D1. */
function readExisting(where: string[]): ExistingRows {
  return {
    files: new Set(query<{ name: string }>(where, "SELECT name FROM files").map((r) => r.name)),
    links: new Set(query<{ code: string }>(where, "SELECT code FROM links").map((r) => r.code)),
  };
}

const MISSING_HINT = "re-run: names without a row were skipped (deleted in ss, or not imported before); --include-missing imports them";

const sha256Of = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type PutOptions = { contentType: string; disposition?: string; cacheControl?: string | null };
type Bucket = PlannedFile["bucket"];
/** Where the objects go. `sha256` is the object as R2 now stores it, or null when it cannot be read back. */
type Store = {
  put(bucket: Bucket, name: string, file: string, o: PutOptions): Promise<void>;
  sha256(bucket: Bucket, name: string): Promise<string | null>;
  close(): Promise<void>;
};

/**
 * Remote buckets through the wrangler CLI, by name: `ss-files` and `ss-private`, the names a Worker called `ss` gets.
 * `where` is `--remote` plus the target environment, if any.
 */
function remoteStore(where: string[]): Store {
  return {
    async put(bucket, name, file, o) {
      const args = ["r2", "object", "put", `${bucket}/${name}`, "--file", file, "--content-type", o.contentType, ...where];
      if (o.disposition) args.push("--content-disposition", o.disposition);
      if (o.cacheControl) args.push("--cache-control", o.cacheControl);
      wrangler(args);
    },
    async sha256(bucket, name) {
      const tmp = join(OUT_DIR, "readback.tmp");
      try {
        wrangler(["r2", "object", "get", `${bucket}/${name}`, "--file", tmp, ...where]);
        return sha256Of(readFileSync(tmp));
      } catch {
        return null;
      } finally {
        rmSync(tmp, { force: true });
      }
    },
    async close() {},
  };
}

type LocalBucket = {
  put(key: string, value: Uint8Array, o: { httpMetadata: { contentType: string; contentDisposition?: string; cacheControl?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
};

/**
 * Local buckets are named after their bindings, which the CLI refuses as bucket names: they are reached through the
 * local bindings instead (the same storage `wrangler dev` uses).
 */
async function localStore(envName?: string): Promise<Store> {
  const { env, dispose } = await getPlatformProxy<{ FILES: LocalBucket; PRIVATE: LocalBucket }>({ environment: envName });
  const of = (bucket: Bucket) => (bucket === "ss-files" ? env.FILES : env.PRIVATE);
  return {
    async put(bucket, name, file, o) {
      await of(bucket).put(name, readFileSync(file), {
        httpMetadata: {
          contentType: o.contentType,
          ...(o.disposition ? { contentDisposition: o.disposition } : {}),
          ...(o.cacheControl ? { cacheControl: o.cacheControl } : {}),
        },
      });
    },
    async sha256(bucket, name) {
      const obj = await of(bucket).get(name);
      return obj ? sha256Of(Buffer.from(await obj.arrayBuffer())) : null;
    },
    close: dispose,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // `where` follows every wrangler command: local or remote, plus the target environment's config.
  const where = [args.remote ? "--remote" : "--local", ...(args.env ? ["--env", args.env] : [])];
  const files = JSON.parse(readFileSync(join(args.exportDir, "files.json"), "utf8")) as ExportFile[];
  const urls = JSON.parse(readFileSync(join(args.exportDir, "urls.json"), "utf8")) as ExportUrl[];
  const plan = planImport(files, urls, args.owner, Date.now());

  console.log(JSON.stringify({ target: args.remote ? "remote" : "local", exported: { files: files.length, urls: urls.length }, report: plan.report }, null, 2));

  // Every byte is checked against the export's sha256 before anything is uploaded.
  const bySha = new Map(files.map((f) => [f.name, f.sha256]));
  const good: PlannedFile[] = [];
  const bad: string[] = [];
  for (const f of plan.files) {
    const bytes = readFileSync(join(args.exportDir, "files", f.row.name));
    if (sha256Of(bytes) === bySha.get(f.row.name)) good.push(f);
    else bad.push(f.row.name);
  }
  if (bad.length > 0) console.error(`sha256 mismatch, not imported: ${bad.join(", ")}`);
  if (args.dryRun) {
    // Preview what a re-run would skip. A local database that was never migrated has no rows to read: nothing skipped.
    let missing = 0;
    try {
      const { skipped } = planRerun(plan, readExisting(where), args.includeMissing);
      console.log(JSON.stringify({ skipped }));
      missing = skipped.missingFiles.length + skipped.missingLinks.length;
      if (missing > 0) console.error(MISSING_HINT);
    } catch (e) {
      console.error(`dry run: could not read the target's rows, no re-run preview (${(e as Error).message})`);
    }
    console.log("dry run: nothing was uploaded or written");
    process.exit(importExitCode({ failedHash: bad.length, failedReadBack: 0, skippedMissing: missing }));
  }

  mkdirSync(OUT_DIR, { recursive: true });
  if (!args.remote) wrangler(["d1", "migrations", "apply", "DB", ...where]);

  // The target's rows decide, not the export: a name with a row is left as ss has it now (it may be protected since),
  // and on a re-run a name without one is skipped unless --include-missing (it may have been deleted since).
  const { plan: rerun, skipped } = planRerun(plan, readExisting(where), args.includeMissing);
  const todo = { ...rerun, files: rerun.files.filter((f) => good.includes(f)) };
  console.log(JSON.stringify({ skipped }));
  const missing = skipped.missingFiles.length + skipped.missingLinks.length;
  if (missing > 0) console.error(MISSING_HINT);

  const store = args.remote ? remoteStore(where) : await localStore(args.env);

  const robots = join(OUT_DIR, "robots.txt");
  writeFileSync(robots, ROBOTS);
  await store.put("ss-files", "robots.txt", robots, { contentType: "text/plain; charset=utf-8", cacheControl: "public, max-age=86400" });

  for (const f of todo.files) {
    await store.put(f.bucket, f.row.name, join(args.exportDir, "files", f.row.name),
      { contentType: f.contentType, disposition: f.contentDisposition, cacheControl: f.cacheControl });
  }

  // Read every object back from R2 and compare with the export before any row points at it.
  const stored = new Map<string, string | null>();
  for (const f of todo.files) stored.set(`${f.bucket}/${f.row.name}`, await store.sha256(f.bucket, f.row.name));
  await store.close();
  const readBack = readBackMismatches(
    todo.files.map((f) => ({ bucket: f.bucket, name: f.row.name, sha256: bySha.get(f.row.name)! })),
    (bucket, name) => stored.get(`${bucket}/${name}`) ?? null,
  );
  if (readBack.length > 0) console.error(`read-back check failed: ${JSON.stringify(readBack)}`);
  const broken = new Set(readBack.map((r) => r.name));
  const verified = todo.files.filter((f) => !broken.has(f.row.name));

  const statements = toSql({ ...todo, files: verified });
  for (let i = 0; i < statements.length; i += SQL_CHUNK) {
    const chunk = join(OUT_DIR, `import-${String(i / SQL_CHUNK).padStart(3, "0")}.sql`);
    writeFileSync(chunk, `${statements.slice(i, i + SQL_CHUNK).join("\n")}\n`);
    wrangler(["d1", "execute", "DB", ...where, "--file", chunk, "-y"]);
  }

  console.log(JSON.stringify({
    uploaded: todo.files.length, verified: verified.length, sqlStatements: statements.length,
    failedHash: bad.length, failedReadBack: readBack.length, skippedMissing: missing, rejected: plan.report.rejected.length,
  }));
  process.exit(importExitCode({ failedHash: bad.length, failedReadBack: readBack.length, skippedMissing: missing }));
}

await main();
