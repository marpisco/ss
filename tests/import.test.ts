import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import files from "./fixtures/export/files.json";
import urls from "./fixtures/export/urls.json";
import { importExitCode, planImport, planRerun, type ExportFile, type ExportUrl } from "../src/import/plan";
import { sqlString, toSql } from "../src/import/sql";
import { parseArgs } from "../src/import/args";
import { readBackMismatches } from "../src/import/verify";
import { findAny } from "../src/db/files";
import { applyFileProtection } from "../src/lib/protection";
import { deleteFile } from "../src/lib/deleteFile";
import { call, resetDb } from "./helpers";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const OWNER = "usr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const plan = () => planImport(files as ExportFile[], urls as ExportUrl[], OWNER, NOW);
const sqlText = () => toSql(plan()).join("\n");
const exec = async (stmts: string[]) => { for (const s of stmts) await env.DB.prepare(s).run(); };
const PHC = "$argon2id$v=19$m=65536,t=3,p=4$dTa5NzHGVMUNfneDlTPp7A$9RJPRKnR4L/l7DdizEQwyDCADWzeslb5dymj3RZMNU8";

beforeEach(resetDb);

describe("planImport", () => {
  it("skips files whose deletesAt is past and keeps a future deletesAt", () => {
    const p = plan();
    expect(p.files.map((f) => f.row.name)).not.toContain("Exp6.png");
    const fut = p.files.find((f) => f.row.name === "Fut7.png")!;
    expect(fut.row.deletesAt).toBe(Date.parse((files as ExportFile[]).find((f) => f.name === "Fut7.png")!.deletesAt!));
    expect(p.report.skippedExpired).toBe(1);
  });

  it("sends password files and view-limit files to ss-private and keeps hash, limit and views", () => {
    const p = plan();
    const pw = p.files.find((f) => f.row.name === "Pw4.png")!;
    expect(pw).toMatchObject({ bucket: "ss-private" });
    expect(pw.row).toMatchObject({ private: true, passwordHash: PHC, maxViews: null, views: 1 });
    const lim = p.files.find((f) => f.row.name === "Lim5.png")!;
    expect(lim.bucket).toBe("ss-private");
    expect(lim.row).toMatchObject({ private: true, passwordHash: null, maxViews: 5, views: 2 });
    expect(p.files.find((f) => f.row.name === "Pub1.png")).toMatchObject({ bucket: "ss-files" });
  });

  it("skips files already at their view limit", () => {
    expect(plan().files.map((f) => f.row.name)).not.toContain("Full9.png");
    expect(plan().report.skippedViewLimit).toBe(1);
  });

  it("skips .thumbnail and other invalid names, counted in the report", () => {
    expect(plan().files.map((f) => f.row.name)).not.toContain(".thumbnail.Pub1.jpg");
    expect(plan().report.skippedInvalidName).toBe(1);
  });

  it("normalizes content types: text gets a charset, html becomes text/plain", () => {
    const p = plan();
    expect(p.files.find((f) => f.row.name === "Txt2.txt")!.contentType).toBe("text/plain; charset=utf-8");
    expect(p.files.find((f) => f.row.name === "Html3.html")!.contentType).toBe("text/plain; charset=utf-8");
    expect(p.files.find((f) => f.row.name === "Pub1.png")!.contentDisposition).toBe(`inline; filename="Screenshot 1.png"; filename*=UTF-8''Screenshot%201.png`);
  });

  it("types come from the extension through the same table as uploads, not from Zipline", () => {
    const base = (files as ExportFile[])[0]!;
    const typeOf = (name: string, type: string) =>
      planImport([{ ...base, name, type }], [], OWNER, NOW).files[0]!;
    expect(typeOf("Svg1.svg", "text/html").contentType).toBe("image/svg+xml");
    expect(typeOf("Xml1.xml", "text/xml").contentType).toBe("text/plain; charset=utf-8");
    expect(typeOf("Png1.png", "image/svg+xml").contentType).toBe("image/png");
    const odd = typeOf("Odd1.heic", "text/html");
    expect(odd.contentType).toBe("application/octet-stream");
    expect(odd.row.type).toBe("application/octet-stream");
  });

  it("link rules: protected stays protected, disabled stays disabled, vanity kept, limit reached and bad schemes skipped", () => {
    const p = plan();
    const byCode = Object.fromEntries(p.links.map((l) => [l.code, l]));
    expect(byCode.abc123).toMatchObject({ vanity: "docs", private: false, enabled: true, views: 7 });
    expect(byCode.pw0001).toMatchObject({ private: true, passwordHash: PHC });
    expect(byCode.off001).toMatchObject({ enabled: false, private: false });
    expect(byCode.lim001).toBeUndefined();
    expect(byCode.bad001).toBeUndefined();
    expect(p.report).toMatchObject({ publicLinks: 2, privateLinks: 1, disabledLinks: 1, skippedLinks: 2 });
  });

  it("rejects link codes and vanities the router cannot serve, and collisions, and reports each", () => {
    const base = (urls as ExportUrl[])[1]!; // a valid link
    const link = (code: string, vanity: string | null): ExportUrl => ({ ...base, code, vanity, passwordHash: null });
    const p = planImport([], [
      link("good01", "docs"),
      link("../x", null),
      link("good02", "a b"),
      link("docs", null), // its code is the first link's vanity: /go/docs would be ambiguous
      link("good01", null), // duplicate code
      link("good03", "good01"), // vanity equals another link's code
      link("good04", "good04"), // its own code as vanity is fine
    ], OWNER, NOW);
    expect(p.links.map((l) => l.code)).toEqual(["good01", "good04"]);
    expect(p.report.rejected).toEqual([
      { kind: "link", id: "../x", reason: "invalid_code" },
      { kind: "link", id: "good02", reason: "invalid_vanity" },
      { kind: "link", id: "docs", reason: "collision" },
      { kind: "link", id: "good01", reason: "collision" },
      { kind: "link", id: "good03", reason: "collision" },
    ]);
    expect(p.report.skippedLinks).toBe(5);
  });

  it("accepts only argon2 PHC hashes with m <= 65536, t <= 10, p <= 4; other rows are rejected and reported", () => {
    const f0 = (files as ExportFile[])[0]!;
    const u0 = (urls as ExportUrl[])[1]!;
    const tail = "$dTa5NzHGVMUNfneDlTPp7A$9RJPRKnR4L/l7DdizEQwyDCADWzeslb5dymj3RZMNU8";
    const ok = [`$argon2id$v=19$m=65536,t=3,p=4${tail}`, `$argon2i$v=19$m=4096,t=10,p=1${tail}`, `$argon2d$v=19$m=65536,t=1,p=4${tail}`];
    const bad = [
      `$argon2id$v=19$m=65537,t=3,p=4${tail}`, `$argon2id$v=19$m=65536,t=11,p=4${tail}`, `$argon2id$v=19$m=65536,t=3,p=5${tail}`,
      `$2b$10$abcdefghijklmnopqrstuv`, "plaintext", `$argon2id$v=19$m=65536,t=3,p=4`,
    ];
    const hashes = [...ok, ...bad];
    const p = planImport(
      hashes.map((h, i) => ({ ...f0, name: `H${i}.png`, passwordHash: h })),
      hashes.map((h, i) => ({ ...u0, code: `link${i}`, vanity: null, passwordHash: h })),
      OWNER, NOW,
    );
    expect(p.files.map((f) => f.row.name)).toEqual(["H0.png", "H1.png", "H2.png"]);
    expect(p.links.map((l) => l.code)).toEqual(["link0", "link1", "link2"]);
    expect(p.report.skippedBadHash).toBe(bad.length);
    expect(p.report.rejected).toEqual([
      ...bad.map((_, i) => ({ kind: "file", id: `H${i + ok.length}.png`, reason: "unsupported_hash" })),
      ...bad.map((_, i) => ({ kind: "link", id: `link${i + ok.length}`, reason: "unsupported_hash" })),
    ]);
  });

  it("report counts add up to the export length", () => {
    const r = plan().report;
    expect(r.publicFiles + r.privateFiles + r.skippedExpired + r.skippedInvalidName + r.skippedViewLimit + r.skippedBadHash).toBe(files.length);
    expect(r).toMatchObject({ publicFiles: 4, privateFiles: 2, protectedByPassword: 1, protectedByLimit: 1 });
  });
});

describe("toSql", () => {
  it("sqlString escapes quotes, newlines, NUL and emoji", () => {
    expect(sqlString("it's")).toBe("'it''s'");
    expect(sqlString("a\nb")).toBe("'a'||char(10)||'b'");
    expect(sqlString("a\u0000b")).toBe("'ab'");
    expect(sqlString("\u{1F600}")).toBe("'\u{1F600}'");
  });

  it("stores a hostile destination byte-identical", async () => {
    const p = plan();
    const hostile = (urls as ExportUrl[])[0]!.destination; // quote, double quote, newline, emoji
    p.links[0]!.destination = hostile; // bypass URL normalization to test the SQL escaping itself
    await exec(toSql(p));
    const row = await env.DB.prepare("SELECT destination FROM links WHERE code='abc123'").first<{ destination: string }>();
    expect(row!.destination).toBe(hostile);
    expect(row!.destination).toContain("' OR 1=1 --");
  });

  it("stores the original name with quotes and keeps hashes exact", async () => {
    const hostile: ExportFile = { ...(files as ExportFile[])[0]!, name: "Q1.png", originalName: `a'b"c ✓ 😀.png` };
    await exec(toSql(planImport([hostile], [], OWNER, NOW)));
    const row = await env.DB.prepare("SELECT original_name FROM files WHERE name='Q1.png'").first<{ original_name: string }>();
    expect(row!.original_name).toBe(`a'b"c ✓ 😀.png`);
    await exec(toSql(plan()));
    expect((await env.DB.prepare("SELECT password_hash FROM files WHERE name='Pw4.png'").first<{ password_hash: string }>())!.password_hash).toBe(PHC);
  });

  it("running toSql twice does not duplicate rows", async () => {
    await exec(toSql(plan()));
    await exec(toSql(plan()));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM files").first<{ n: number }>())!.n).toBe(6);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM links").first<{ n: number }>())!.n).toBe(3);
  });

  it("emits no raw sql with values outside string literals", () => {
    expect(sqlText()).not.toMatch(/Exp6\.png|Full9\.png|thumbnail/);
  });

  it("imported rows work through the real routes", async () => {
    await exec(toSql(plan()));
    expect((await call("https://nvld.dev/u/Pub1.png", { redirect: "manual" })).status).toBe(302);
    expect((await call("https://ss.nvld.dev/raw/Pw4.png", { redirect: "manual" })).status).toBe(404);
    const form = await call("https://nvld.dev/view/Pw4.png");
    expect(await form.text()).toContain('type="password"');
    expect((await call("https://nvld.dev/u/Exp6.png", { redirect: "manual" })).status).toBe(404);
    const go = await call("https://nvld.dev/go/docs", { redirect: "manual" });
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toContain("example.com");
    expect(go.headers.get("location")).not.toMatch(/[\r\n]/);
  });
});

describe("readBackMismatches", () => {
  it("reports objects that read back missing or with another sha256, and nothing for good ones", () => {
    const expected = [
      { bucket: "ss-files", name: "Good1.png", sha256: "aa" },
      { bucket: "ss-private", name: "Gone1.png", sha256: "bb" },
      { bucket: "ss-files", name: "Bad1.png", sha256: "cc" },
    ];
    const stored: Record<string, string | null> = { "ss-files/Good1.png": "aa", "ss-private/Gone1.png": null, "ss-files/Bad1.png": "dd" };
    const reads: string[] = [];
    const out = readBackMismatches(expected, (bucket, name) => {
      reads.push(`${bucket}/${name}`);
      return stored[`${bucket}/${name}`] ?? null;
    });
    expect(reads).toEqual(["ss-files/Good1.png", "ss-private/Gone1.png", "ss-files/Bad1.png"]);
    expect(out).toEqual([
      { bucket: "ss-private", name: "Gone1.png", reason: "missing" },
      { bucket: "ss-files", name: "Bad1.png", reason: "sha256_mismatch" },
    ]);
  });
});

describe("parseArgs", () => {
  it("accepts a valid command line", () => {
    expect(parseArgs(["--export", "dir", "--owner", OWNER, "--dry-run"])).toEqual({ exportDir: "dir", owner: OWNER, remote: false, dryRun: true, includeMissing: false });
    expect(parseArgs(["--export", "dir", "--owner", OWNER, "--include-missing"]).includeMissing).toBe(true);
    expect(parseArgs(["--export", "dir", "--owner", OWNER, "--remote"]).remote).toBe(true);
  });
  it("passes the target environment through (an instance in a named wrangler environment)", () => {
    expect(parseArgs(["--export", "dir", "--owner", OWNER, "--remote", "--env", "production"]).env).toBe("production");
    expect(parseArgs(["--export", "dir", "--owner", OWNER]).env).toBeUndefined();
    expect(() => parseArgs(["--export", "dir", "--owner", OWNER, "--env"])).toThrow(/--env/);
  });
  it("rejects an invalid owner id and missing flags", () => {
    expect(() => parseArgs(["--export", "d", "--owner", "usr_nope"])).toThrow(/owner/);
    expect(() => parseArgs(["--owner", OWNER])).toThrow(/--export/);
    expect(() => parseArgs(["--export", "d"])).toThrow(/--owner/);
  });
});

describe("re-running the import", () => {
  const noPurge = { ...env, PURGE_ZONES: "" } as Env;
  const names = async (sql: string) => new Set((await env.DB.prepare(sql).all<{ n: string }>()).results.map((r) => r.n));
  // what scripts/import-zipline.ts main() does, against the test D1 and R2: read the rows, put, insert
  async function runImport(includeMissing = false) {
    const existing = { files: await names("SELECT name AS n FROM files"), links: await names("SELECT code AS n FROM links") };
    const { plan: p, skipped } = planRerun(plan(), existing, includeMissing);
    for (const f of p.files) {
      await (f.bucket === "ss-files" ? env.FILES : env.PRIVATE).put(f.row.name, `bytes-of-${f.row.name}`);
    }
    await exec(toSql(p));
    return skipped;
  }

  it("keeps a file protected since the first run out of the public bucket", async () => {
    await runImport();
    const row = (await findAny(env.DB, "Pub1.png"))!;
    expect(await applyFileProtection(noPurge, row, { passwordHash: PHC, maxViews: null }, NOW)).toBe("done");
    await runImport();
    expect((await findAny(env.DB, "Pub1.png"))!.private).toBe(true);
    expect(await env.FILES.head("Pub1.png")).toBeNull();
    expect(await env.PRIVATE.head("Pub1.png")).not.toBeNull();
  });

  it("does not bring back a file or link deleted since the first run, unless --include-missing", async () => {
    await runImport();
    expect(await deleteFile(noPurge, "Pub1.png", NOW)).toBe("deleted");
    await env.DB.prepare("DELETE FROM links WHERE code = 'abc123'").run();
    const skipped = await runImport();
    expect(skipped.missingFiles).toEqual(["Pub1.png"]);
    expect(skipped.missingLinks).toEqual(["abc123"]);
    expect(await findAny(env.DB, "Pub1.png")).toBeNull();
    expect(await env.FILES.head("Pub1.png")).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM links WHERE code = 'abc123'").first()).toBeNull();
    await runImport(true);
    expect(await findAny(env.DB, "Pub1.png")).not.toBeNull();
    expect(await env.FILES.head("Pub1.png")).not.toBeNull();
  });

  it("planRerun: a first run imports everything; a name with a row is never uploaded again", () => {
    const none = { files: new Set<string>(), links: new Set<string>() };
    expect(planRerun(plan(), none, false).plan.files).toHaveLength(plan().files.length);
    const r = planRerun(plan(), { files: new Set(["Pw4.png"]), links: new Set<string>() }, true);
    expect(r.plan.files.map((f) => f.row.name)).not.toContain("Pw4.png");
    expect(r.skipped.existingFiles).toEqual(["Pw4.png"]);
    expect(r.plan.links).toHaveLength(plan().links.length);
  });

  it("importExitCode: names skipped as missing fail the run, like hash and read-back mismatches", () => {
    const ok = { failedHash: 0, failedReadBack: 0, skippedMissing: 0 };
    expect(importExitCode(ok)).toBe(0);
    expect(importExitCode({ ...ok, skippedMissing: 1 })).toBe(1);
    expect(importExitCode({ ...ok, failedHash: 1 })).toBe(1);
    expect(importExitCode({ ...ok, failedReadBack: 2 })).toBe(1);
  });
});
