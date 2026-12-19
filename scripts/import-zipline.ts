import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../src/import/args";
import { planImport, type ExportFile, type ExportUrl, type PlannedFile } from "../src/import/plan";
import { toSql } from "../src/import/sql";
import { readBackMismatches } from "../src/import/verify";

const OUT_DIR = "dev/out";
const SQL_CHUNK = 50;
const ROBOTS = "User-agent: *\nDisallow: /\n";

function wrangler(args: string[]): void {
  const r = spawnSync(process.execPath, ["x", "wrangler", ...args], { stdio: "inherit" }) // no shell: values contain spaces and quotes;
  if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed (exit ${r.status})`);
}

const sha256Of = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** sha256 of the object as R2 now stores it, or null when it cannot be read back. */
function storedSha256(bucket: string, name: string, where: string): string | null {
  const tmp = join(OUT_DIR, "readback.tmp");
  try {
    wrangler(["r2", "object", "get", `${bucket}/${name}`, "--file", tmp, where]);
    return sha256Of(readFileSync(tmp));
  } catch {
    return null;
  } finally {
    rmSync(tmp, { force: true });
  }
}

function putObject(bucket: string, name: string, file: string, o: { contentType: string; disposition?: string; cacheControl?: string | null }, where: string): void {
  const args = ["r2", "object", "put", `${bucket}/${name}`, "--file", file, "--content-type", o.contentType, where];
  if (o.disposition) args.push("--content-disposition", o.disposition);
  if (o.cacheControl) args.push("--cache-control", o.cacheControl);
  wrangler(args);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const where = args.remote ? "--remote" : "--local";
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
    console.log("dry run: nothing was uploaded or written");
    process.exit(bad.length > 0 ? 1 : 0);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  if (!args.remote) wrangler(["d1", "migrations", "apply", "ss", "--local"]);

  const robots = join(OUT_DIR, "robots.txt");
  writeFileSync(robots, ROBOTS);
  putObject("ss-files", "robots.txt", robots, { contentType: "text/plain; charset=utf-8", cacheControl: "public, max-age=86400" }, where);

  for (const f of good) {
    putObject(f.bucket, f.row.name, join(args.exportDir, "files", f.row.name),
      { contentType: f.contentType, disposition: f.contentDisposition, cacheControl: f.cacheControl }, where);
  }

  // Read every object back from R2 and compare with the export before any row points at it.
  const readBack = readBackMismatches(
    good.map((f) => ({ bucket: f.bucket, name: f.row.name, sha256: bySha.get(f.row.name)! })),
    (bucket, name) => storedSha256(bucket, name, where),
  );
  if (readBack.length > 0) console.error(`read-back check failed: ${JSON.stringify(readBack)}`);
  const broken = new Set(readBack.map((r) => r.name));
  const verified = good.filter((f) => !broken.has(f.row.name));

  const statements = toSql({ ...plan, files: verified });
  for (let i = 0; i < statements.length; i += SQL_CHUNK) {
    const chunk = join(OUT_DIR, `import-${String(i / SQL_CHUNK).padStart(3, "0")}.sql`);
    writeFileSync(chunk, `${statements.slice(i, i + SQL_CHUNK).join("\n")}\n`);
    wrangler(["d1", "execute", "ss", where, "--file", chunk, "-y"]);
  }

  console.log(JSON.stringify({
    uploaded: good.length, verified: verified.length, sqlStatements: statements.length,
    failedHash: bad.length, failedReadBack: readBack.length, rejected: plan.report.rejected.length,
  }));
  process.exit(bad.length > 0 || readBack.length > 0 ? 1 : 0);
}

main();
