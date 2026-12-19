import type { ImportPlan } from "./plan";

/** One SQL string literal. Newlines become char(10) so no tool can split a statement inside a value. */
export function sqlString(value: string): string {
  return value
    .replaceAll("\u0000", "")
    .split(/\r\n|\n|\r/)
    .map((part) => `'${part.replaceAll("'", "''")}'`)
    .join("||char(10)||");
}

const sqlValue = (v: string | number | boolean | null): string =>
  v === null ? "NULL" : typeof v === "string" ? sqlString(v) : typeof v === "boolean" ? (v ? "1" : "0") : String(Math.trunc(v));

/** Idempotent inserts: an existing name or code is left alone. */
export function toSql(plan: ImportPlan): string[] {
  const files = plan.files.map(({ row: r }) =>
    `INSERT OR IGNORE INTO files (name, owner_id, original_name, type, size, private, status, views, created_at, deletes_at, password_hash, max_views) VALUES (${[
      r.name, r.ownerId, r.originalName, r.type, r.size, r.private, "ready", r.views, r.createdAt, r.deletesAt, r.passwordHash, r.maxViews,
    ].map(sqlValue).join(", ")});`);
  const links = plan.links.map((l) =>
    `INSERT OR IGNORE INTO links (code, vanity, destination, owner_id, private, enabled, views, created_at, password_hash, max_views) VALUES (${[
      l.code, l.vanity, l.destination, l.ownerId, l.private, l.enabled, l.views, l.createdAt, l.passwordHash, l.maxViews,
    ].map(sqlValue).join(", ")});`);
  return [...files, ...links];
}
