// Pure part of scripts/seed-preview.ts (no node imports, so vitest runs it in workerd): where it may write, what it
// writes and the SQL. Every seeded row has a fixed name starting with "seed-".
import { PUBLIC_FILE_CACHE_CONTROL } from "../../src/config";
import { contentDisposition, contentTypeForExtension } from "../../src/lib/mime";
import { extensionFor } from "../../src/lib/names";

export type Targets = { databaseId: string; files: string; private: string };

type D1 = { binding?: string; database_id?: string };
type R2 = { binding?: string; bucket_name?: string };
type Section = { d1_databases?: D1[]; r2_buckets?: R2[] };
export type Config = { env?: { production?: Section & { previews?: Section }; preview?: Section } };

/** wrangler.jsonc only has whole-line comments, so dropping them leaves plain JSON. */
export const parseConfig = (jsonc: string): Config => JSON.parse(jsonc.replace(/^\s*\/\/.*$/gm, "")) as Config;

/** The preview resources, or a throw: seeding must never be able to reach production. */
export function previewTargets(config: Config): Targets {
  const refuse = (why: string): never => {
    throw new Error(`refusing to seed: ${why}`);
  };
  const production = config.env?.production;
  const previews = production?.previews;
  const db = (s?: Section) => s?.d1_databases?.find((d) => d.binding === "DB")?.database_id;
  const bucket = (s: Section | undefined, binding: string) => s?.r2_buckets?.find((b) => b.binding === binding)?.bucket_name;

  const databaseId = db(previews) || refuse("env.production.previews has no D1 database");
  const files = bucket(previews, "FILES") || refuse("env.production.previews has no FILES bucket");
  const priv = bucket(previews, "PRIVATE") || refuse("env.production.previews has no PRIVATE bucket");
  const live = [...(production?.d1_databases ?? []).map((d) => d.database_id), ...(production?.r2_buckets ?? []).map((b) => b.bucket_name)];
  if (!db(production)) refuse("env.production has no D1 database to compare against");
  if (!bucket(production, "FILES") || !bucket(production, "PRIVATE")) refuse("env.production has no buckets to compare against");
  for (const id of [databaseId, files, priv]) if (live.includes(id)) refuse(`${id} is a production resource`);
  if (files === priv) refuse("the public and private preview buckets are the same");
  // `wrangler d1 execute DB --env preview` writes to this one
  if (db(config.env?.preview) !== databaseId) refuse("env.preview does not name the previews database");
  return { databaseId, files, private: priv };
}

export const isOwnerId = (id: string): boolean => /^usr_[A-Za-z0-9]+$/.test(id);

// The public dev password hash of dev/seed.sql (password `dev-pass`): fine here, everything behind it is fake content.
export const DEV_PASS_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$zrvD9nv0DV2ZqEEpMRzN9g$nabTKKL9e7yH12JhZ8e2ZY0l/iTJF2wBF1h7LCIe+/M";

/** Where an object's bytes come from: a file in dev/fixtures, text, or generated archives of a chosen size. */
export type Source = { fixture: string } | { text: string } | { zip: number } | { gzip: string };

export type SeedFile = {
  name: string; originalName: string; type: string; source: Source; private: boolean; views: number;
  createdAt: number; lastViewedAt: number | null; deletesAt: number | null; passwordHash: string | null; maxViews: number | null;
};
export type SeedLink = {
  code: string; vanity: string | null; destination: string; views: number; createdAt: number;
  passwordHash: string | null; maxViews: number | null;
};
export type SeedToken = { id: string; label: string; createdAt: number; lastUsedAt: number | null; revokedAt: number | null };
export type Seed = { files: SeedFile[]; links: SeedLink[]; tokens: SeedToken[] };

const DAY = 24 * 60 * 60 * 1000;
type Extra = { views?: number; password?: boolean; limit?: number; sealed?: boolean; expiresInDays?: number };

const code = [
  'export const hello = (name: string) => `hello <${name}> & "friends"`;',
  "for (const n of [1, 2, 3]) console.log(hello(String(n)));",
  "",
].join("\n");
const log = Array.from({ length: 1500 }, (_, i) => `line ${i + 1}: GET /seed/${i % 37} 200 ${(i * 7) % 90}ms`).join("\n");

// slug (the stored name is seed-<slug>.<ext>), original name, bytes, options
const SPECIAL: [string, string, Source, Extra?][] = [
  ["photo", "sunset.jpg", { fixture: "photo.jpg" }, { views: 27 }],
  ["tall", "IMG_phone_tall.png", { fixture: "shot-tall.png" }],
  ["wide", "ultrawide capture.png", { fixture: "shot-wide.png" }, { views: 9 }],
  ["video", "screen recording.webm", { fixture: "sample.webm" }, { views: 3 }],
  ["audio", "voice memo.mp3", { fixture: "sample.mp3" }, { views: 1 }],
  ["notes", "notes.txt", { fixture: "notes.txt" }, { views: 7 }],
  ["code", "snippet.js", { text: code }, { views: 5 }],
  ["json", "config.json", { text: JSON.stringify({ name: "seed", tags: ["<b>", "&"], nested: { ok: true } }, null, 2) }],
  ["readme", "README.md", { text: "# Seed data\n\nFake content for trying the dashboard.\n" }],
  ["table", "prices.csv", { text: "item,price\nwidget,3.50\ngadget,12\n" }],
  ["log", "server.log", { text: log }, { views: 2 }],
  ["zip", "project backup.zip", { zip: 3 * 1024 * 1024 }],
  ["zipsmall", "photos.zip", { zip: 1200 * 1024 }, { views: 4 }],
  ["gz", "access-log.gz", { gzip: log }],
  ["noext", "Makefile", { text: "all:\n\techo seed\n" }],
  ["longname", `${"a very long screenshot name that keeps going ".repeat(4)}end.png`, { fixture: "sample.png" }],
  ["spaces", "my holiday   photos (final) v2.jpg", { fixture: "photo.jpg" }],
  ["accents", "relatório de março - ação.txt", { fixture: "notes.txt" }],
  ["emoji", "party 🎉🚀 time.png", { fixture: "shot-wide.png" }, { views: 15 }],
  ["html", `<b>&"' not bold <i>.png`, { fixture: "sample.png" }, { views: 1 }],
  ["popular", "popular meme.png", { fixture: "sample.png" }, { views: 48213 }],
  ["password", "secret plans.png", { fixture: "sample.png" }, { password: true, views: 2 }],
  ["passtext", "password notes.txt", { fixture: "notes.txt" }, { password: true }],
  ["limit-new", "three looks only.png", { fixture: "shot-wide.png" }, { limit: 3 }],
  ["limit-half", "half used.jpg", { fixture: "photo.jpg" }, { limit: 10, views: 5 }],
  ["limit-done", "used up.png", { fixture: "shot-tall.png" }, { limit: 2, views: 2 }],
  ["passlimit", "password and limit.png", { fixture: "sample.png" }, { password: true, limit: 5, views: 1 }],
  ["sealed", "sealed upload.jpg", { fixture: "photo.jpg" }, { sealed: true }],
  ["expiring", "expires later.png", { fixture: "shot-wide.png" }, { expiresInDays: 180, views: 6 }],
];

/** Everything seeded, dated relative to `now`. */
export function buildSeed(now: number): Seed {
  const images = ["sample.png", "shot-wide.png", "shot-tall.png", "photo.jpg"];
  // enough plain screenshots to fill a second page
  const filler = Array.from({ length: 42 }, (_, i): [string, string, Source, Extra] => {
    const fixture = images[i % images.length]!;
    const n = String(i + 1).padStart(2, "0");
    return [`shot${n}`, `Screenshot ${n}.${fixture.split(".")[1]}`, { fixture }, { views: i % 6 === 0 ? 0 : (i * 37) % 101 }];
  });
  const all = [...SPECIAL, ...filler];
  const files = all.map(([slug, originalName, source, o = {}], i): SeedFile => {
    const ext = extensionFor(originalName, null);
    // 37 is coprime with the count, so dates cover the year without following the list order
    const age = DAY / 24 + Math.floor((((i * 37) % all.length) / all.length) * 364 * DAY);
    const views = o.views ?? 0;
    const passwordHash = o.password ? DEV_PASS_HASH : null;
    const maxViews = o.limit ?? null;
    return {
      name: `seed-${slug}.${ext}`, originalName, type: contentTypeForExtension(ext), source,
      private: passwordHash !== null || maxViews !== null || o.sealed === true,
      views, createdAt: now - age, lastViewedAt: views ? now - Math.floor((age * (i % 5)) / 6) : null,
      deletesAt: o.expiresInDays ? now + o.expiresInDays * DAY : null, passwordHash, maxViews,
    };
  });

  const link = (slug: string, vanity: string | null, destination: string, daysAgo: number, o: Extra = {}): SeedLink => ({
    code: `seed-${slug}`, vanity, destination, views: o.views ?? 0, createdAt: now - daysAgo * DAY,
    passwordHash: o.password ? DEV_PASS_HASH : null, maxViews: o.limit ?? null,
  });
  const links = [
    link("public", null, "https://example.com/", 2, { views: 4 }),
    link("vanity", "seed-docs", "https://developers.cloudflare.com/workers/", 20, { views: 210 }),
    link("password", "seed-private", "https://example.com/private-page", 45, { password: true }),
    link("limit", null, "https://example.com/limited", 80, { limit: 10, views: 3 }),
    link("usedup", "seed-used-up", "https://example.com/gone", 140, { limit: 1, views: 1 }),
    link("long", null, `https://example.com/search?${"q=a+very+long+query&".repeat(40)}end=1`, 300),
  ];

  const token = (slug: string, label: string, daysAgo: number, used: number | null, revoked: number | null): SeedToken => ({
    id: `seed-${slug}`, label, createdAt: now - daysAgo * DAY,
    lastUsedAt: used === null ? null : now - used * DAY, revokedAt: revoked === null ? null : now - revoked * DAY,
  });
  const tokens = [
    token("active", "seed: laptop sharex", 90, 1, null),
    token("unused", "seed: never used", 10, null, null),
    token("revoked", "seed: old phone", 200, 120, 100),
  ];
  return { files, links, tokens };
}

const crc32 = (bytes: Uint8Array): number => {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};

/** A real, uncompressed zip with one file of `length` filler bytes, so sizes vary without large fixtures. */
function zip(length: number): Uint8Array {
  const entry = new TextEncoder().encode("filler.bin");
  const data = new Uint8Array(length).map((_, i) => (i * 31) & 0xff);
  const crc = crc32(data);
  const local = 30 + entry.length;
  const central = 46 + entry.length;
  const out = new Uint8Array(local + length + central + 22);
  const view = new DataView(out.buffer);
  const u16 = (at: number, v: number) => view.setUint16(at, v, true);
  const u32 = (at: number, v: number) => view.setUint32(at, v, true);
  u32(0, 0x04034b50); u16(4, 20); u32(14, crc); u32(18, length); u32(22, length); u16(26, entry.length);
  out.set(entry, 30);
  out.set(data, local);
  const c = local + length;
  u32(c, 0x02014b50); u16(c + 4, 20); u16(c + 6, 20); u32(c + 16, crc); u32(c + 20, length); u32(c + 24, length);
  u16(c + 28, entry.length);
  out.set(entry, c + 46);
  const e = c + central;
  u32(e, 0x06054b50); u16(e + 8, 1); u16(e + 10, 1); u32(e + 12, central); u32(e + 16, c);
  return out;
}

export async function sourceBytes(source: Source, fixture: (file: string) => Promise<Uint8Array>): Promise<Uint8Array> {
  if ("fixture" in source) return fixture(source.fixture);
  if ("text" in source) return new TextEncoder().encode(source.text);
  if ("zip" in source) return zip(source.zip);
  const stream = new Blob([source.gzip]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The `wrangler r2 object put` of one file: the metadata src/routes/upload.ts would store. */
export function putArgs(targets: Targets, f: SeedFile, path: string): string[] {
  return [
    "r2", "object", "put", `${f.private ? targets.private : targets.files}/${f.name}`, "--file", path,
    "--content-type", f.type, "--content-disposition", contentDisposition(f.originalName),
    ...(f.private ? [] : ["--cache-control", PUBLIC_FILE_CACHE_CONTROL]),
  ];
}

const sql = (v: string | number | null): string =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`;
const values = (list: (string | number | null)[]) => list.map(sql).join(", ");

/**
 * Inserts that never change an existing row. `files` are the ones just uploaded, with their objects' sizes. Token hashes
 * are `randomHash()`, not the hash of any token: the repo and the preview are public, so no seeded token may be usable.
 */
export function buildSql(
  ownerId: string, seed: Seed, files: (SeedFile & { size: number })[], randomHash: () => string,
): string {
  if (!isOwnerId(ownerId)) throw new Error("invalid owner id");
  const statements = [
    ...files.map((f) =>
      `INSERT INTO files (name, owner_id, original_name, type, size, private, status, views, created_at, deletes_at, password_hash, max_views, last_viewed_at) VALUES (${values(
        [f.name, ownerId, f.originalName, f.type, f.size, f.private ? 1 : 0, "ready", f.views, f.createdAt, f.deletesAt, f.passwordHash, f.maxViews, f.lastViewedAt],
      )}) ON CONFLICT DO NOTHING;`,
    ),
    // code and vanity share one namespace (see createLink), which the unique indexes alone do not cover
    ...seed.links.map((l) => {
      const keys = values([l.code, l.vanity ?? l.code]);
      return `INSERT INTO links (code, vanity, destination, owner_id, private, views, created_at, password_hash, max_views) SELECT ${values(
        [l.code, l.vanity, l.destination, ownerId, l.passwordHash !== null || l.maxViews !== null ? 1 : 0, l.views, l.createdAt, l.passwordHash, l.maxViews],
      )} WHERE NOT EXISTS (SELECT 1 FROM links WHERE code IN (${keys}) OR vanity IN (${keys})) ON CONFLICT DO NOTHING;`;
    }),
    ...seed.tokens.map((t) =>
      `INSERT INTO upload_tokens (id, owner_id, label, token_hash, created_at, last_used_at, revoked_at) VALUES (${values(
        [t.id, ownerId, t.label, randomHash(), t.createdAt, t.lastUsedAt, t.revokedAt],
      )}) ON CONFLICT DO NOTHING;`,
    ),
  ];
  return `${statements.join("\n")}\n`;
}
