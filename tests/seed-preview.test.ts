import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import raw from "../wrangler.jsonc?raw";
import devSql from "../dev/seed.sql?raw";
import { buildSeed, buildSql, DEV_PASS_HASH, parseConfig, previewTargets, putArgs, sourceBytes, type Config } from "../scripts/lib/previewSeed";
import { PAGE_SIZE } from "../src/config";
import { isSealed, listFiles } from "../src/db/files";
import { contentDisposition } from "../src/lib/mime";
import { isReservedName, isValidName, isValidVanity, sanitizeOriginalName } from "../src/lib/names";
import { objectMetadata } from "../src/routes/upload";

const OWNER = "usr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const NOW = 1_800_000_000_000;
const seed = buildSeed(NOW);
const sized = seed.files.map((f) => ({ ...f, size: 10 }));
let n = 0;
const hash = () => (n++).toString(16).padStart(64, "0");

describe("preview seed targets", () => {
  const config = () => parseConfig(raw);
  const previews = (c: Config) => c.env!.production!.previews!;

  it("reads the preview resources from wrangler.jsonc", () => {
    expect(previewTargets(config())).toEqual({
      databaseId: "22c49db9-6420-4df3-9b2c-30ccbceebf6a", files: "ss-files-preview", private: "ss-private-preview",
    });
  });

  it.each<[string, (c: Config) => void]>([
    ["the production D1 id", (c) => {
      const id = c.env!.production!.d1_databases![0]!.database_id;
      previews(c).d1_databases![0]!.database_id = id;
      c.env!.preview!.d1_databases![0]!.database_id = id;
    }],
    ["the production public bucket", (c) => { previews(c).r2_buckets![0]!.bucket_name = "ss-files"; }],
    ["the production private bucket", (c) => { previews(c).r2_buckets![1]!.bucket_name = "ss-private"; }],
    ["a production bucket under the other binding", (c) => { previews(c).r2_buckets![0]!.bucket_name = "ss-private"; }],
    ["env.preview on the production database", (c) => {
      c.env!.preview!.d1_databases![0]!.database_id = c.env!.production!.d1_databases![0]!.database_id;
    }],
    ["no previews block", (c) => { delete c.env!.production!.previews; }],
    ["nothing to compare against", (c) => { delete c.env!.production!.r2_buckets; }],
  ])("refuses %s", (_, change) => {
    const c = config();
    change(c);
    expect(() => previewTargets(c)).toThrow(/refusing to seed/);
  });
});

describe("preview seed data", () => {
  it("has fixed, routable names and more than one page of files", () => {
    expect(seed.files.length).toBeGreaterThan(PAGE_SIZE + 10);
    expect(new Set(seed.files.map((f) => f.name)).size).toBe(seed.files.length);
    for (const f of seed.files) {
      expect(f.name.startsWith("seed-") && isValidName(f.name) && !isReservedName(f.name)).toBe(true);
      expect(sanitizeOriginalName(f.originalName)).toBe(f.originalName);
      expect(f.createdAt).toBeLessThan(NOW);
      if (f.lastViewedAt !== null) expect(f.lastViewedAt >= f.createdAt && f.lastViewedAt <= NOW).toBe(true);
      if (f.passwordHash !== null || f.maxViews !== null) expect(f.private).toBe(true);
    }
    for (const l of seed.links) for (const v of [l.code, l.vanity ?? l.code]) expect(isValidVanity(v)).toBe(true);
    expect(devSql).toContain(DEV_PASS_HASH);
  });

  it("stores objects with the metadata an upload would, and stays under 10 MB", async () => {
    const targets = previewTargets(parseConfig(raw));
    for (const f of seed.files) {
      const meta = objectMetadata(f.type, f.originalName, f.private);
      const args = putArgs(targets, f, "x");
      expect(args[3]).toBe(`${f.private ? targets.private : targets.files}/${f.name}`);
      expect(args[args.indexOf("--content-disposition") + 1]).toBe(contentDisposition(f.originalName));
      expect(args.includes("--cache-control")).toBe(meta.cacheControl !== undefined);
    }
    let total = 0;
    // fixtures stand in at their largest size
    for (const f of seed.files) total += (await sourceBytes(f.source, async () => new Uint8Array(54805))).length;
    expect(total).toBeLessThan(10 * 1024 * 1024);
  });

  it("inserts once, escapes strings and never changes an existing row", async () => {
    const run = async (size: number) => {
      const text = buildSql(OWNER, seed, sized.map((f) => ({ ...f, size })), hash);
      for (const line of text.trim().split("\n")) await env.DB.prepare(line).run();
    };
    await run(10);
    await env.DB.prepare("UPDATE files SET original_name='mine' WHERE name='seed-photo.jpg'").run();
    await run(20);
    const count = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;
    expect(await count("files")).toBe(seed.files.length);
    expect(await count("links")).toBe(seed.links.length);
    expect(await count("upload_tokens")).toBe(seed.tokens.length);
    const { rows, total } = await listFiles(env.DB, OWNER, { page: 2 });
    expect([total, rows.length]).toEqual([seed.files.length, seed.files.length - PAGE_SIZE]);
    const all = await env.DB.prepare("SELECT * FROM files WHERE name IN ('seed-photo.jpg','seed-html.png') ORDER BY name").all();
    expect(all.results.map((r) => [r.original_name, r.size])).toEqual([[`<b>&"' not bold <i>.png`, 10], ["mine", 10]]);
    expect(seed.files.some((f) => isSealed({ ...f, ownerId: OWNER, size: 1, status: "ready", uploadId: null }))).toBe(true);
  });

  it("refuses an owner id that is not one", () => {
    expect(() => buildSql("usr_x' OR 1=1", seed, [], hash)).toThrow();
  });
});
