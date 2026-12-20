import { PUBLIC_FILE_CACHE_CONTROL } from "../config";
import { validateDestination } from "../lib/destination";
import { contentDisposition, contentTypeForExtension } from "../lib/mime";
import { extensionFor, isReservedName, isValidName, sanitizeOriginalName } from "../lib/names";

export type ExportFile = {
  name: string; originalName: string; type: string; size: number; createdAt: string; deletesAt: string | null;
  views: number; maxViews: number | null; passwordHash: string | null; favorite: boolean; sha256: string;
};
export type ExportUrl = {
  code: string; vanity: string | null; destination: string; views: number; maxViews: number | null;
  passwordHash: string | null; enabled: boolean; createdAt: string;
};

export type FileInsert = {
  name: string; ownerId: string; originalName: string; type: string; size: number; private: boolean; views: number;
  createdAt: number; deletesAt: number | null; passwordHash: string | null; maxViews: number | null;
};
export type LinkInsert = {
  code: string; vanity: string | null; destination: string; ownerId: string; private: boolean; enabled: boolean;
  views: number; createdAt: number; passwordHash: string | null; maxViews: number | null;
};
export type PlannedFile = {
  bucket: "ss-files" | "ss-private"; contentType: string; contentDisposition: string; cacheControl: string | null; row: FileInsert;
};
export type ImportReport = {
  publicFiles: number; privateFiles: number; protectedByPassword: number; protectedByLimit: number;
  skippedExpired: number; skippedInvalidName: number; skippedViewLimit: number; skippedBadHash: number;
  publicLinks: number; privateLinks: number; disabledLinks: number; skippedLinks: number;
  /** Rows refused for a reason the operator should look at, in export order. */
  rejected: Array<{ kind: "file" | "link"; id: string; reason: string }>;
};
export type ImportPlan = { files: PlannedFile[]; links: LinkInsert[]; report: ImportReport };

const limitReached = (views: number, maxViews: number | null) => maxViews !== null && views >= maxViews;

// Every verification runs argon2 in the Worker: bound its cost to Zipline's defaults (m=65536 KiB, t=3, p=4) with some
// room on t. A hash outside the bounds, or not argon2 at all, is refused rather than imported.
const ARGON2_PHC = /^\$argon2(?:id|i|d)\$(?:v=\d+\$)?m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;
const LIMITS = { m: 65536, t: 10, p: 4 };

function isSupportedHash(hash: string | null): boolean {
  if (hash === null) return true;
  const m = ARGON2_PHC.exec(hash);
  return m !== null && Number(m[1]) <= LIMITS.m && Number(m[2]) <= LIMITS.t && Number(m[3]) <= LIMITS.p;
}

export function planImport(files: ExportFile[], urls: ExportUrl[], owner: string, now: number): ImportPlan {
  const report: ImportReport = {
    publicFiles: 0, privateFiles: 0, protectedByPassword: 0, protectedByLimit: 0,
    skippedExpired: 0, skippedInvalidName: 0, skippedViewLimit: 0, skippedBadHash: 0,
    publicLinks: 0, privateLinks: 0, disabledLinks: 0, skippedLinks: 0, rejected: [],
  };
  const plannedFiles: PlannedFile[] = [];
  for (const f of files) {
    if (!isValidName(f.name) || isReservedName(f.name)) { report.skippedInvalidName++; continue; } // thumbnails and other leftovers
    const deletesAt = f.deletesAt ? Date.parse(f.deletesAt) : null;
    if (deletesAt !== null && deletesAt <= now) { report.skippedExpired++; continue; }
    if (limitReached(f.views, f.maxViews)) { report.skippedViewLimit++; continue; }
    if (!isSupportedHash(f.passwordHash)) {
      report.skippedBadHash++;
      report.rejected.push({ kind: "file", id: f.name, reason: "unsupported_hash" });
      continue;
    }
    const isPrivate = f.passwordHash !== null || f.maxViews !== null;
    if (f.passwordHash !== null) report.protectedByPassword++;
    if (f.maxViews !== null) report.protectedByLimit++;
    if (isPrivate) report.privateFiles++; else report.publicFiles++;
    const original = sanitizeOriginalName(f.originalName) || f.name;
    const type = contentTypeForExtension(extensionFor(f.name, null)); // the upload table, not Zipline's stored type
    plannedFiles.push({
      bucket: isPrivate ? "ss-private" : "ss-files",
      contentType: type,
      contentDisposition: contentDisposition(original),
      cacheControl: isPrivate ? null : PUBLIC_FILE_CACHE_CONTROL,
      row: {
        name: f.name, ownerId: owner, originalName: original, type, size: f.size,
        private: isPrivate, views: f.views, createdAt: Date.parse(f.createdAt), deletesAt,
        passwordHash: f.passwordHash, maxViews: f.maxViews,
      },
    });
  }

  const links: LinkInsert[] = [];
  const taken = new Set<string>(); // /go/<x> matches code or vanity, so both share one namespace
  const reject = (id: string, reason: string) => {
    report.rejected.push({ kind: "link", id, reason });
    report.skippedLinks++;
  };
  for (const u of urls) {
    const destination = validateDestination(u.destination); // normalized: safe for a Location header
    if (!destination || limitReached(u.views, u.maxViews)) { report.skippedLinks++; continue; }
    if (!isValidName(u.code)) { reject(u.code, "invalid_code"); continue; } // the router's rule for /go/<x>
    if (u.vanity !== null && !isValidName(u.vanity)) { reject(u.code, "invalid_vanity"); continue; }
    if (!isSupportedHash(u.passwordHash)) { reject(u.code, "unsupported_hash"); continue; }
    const ids = u.vanity !== null && u.vanity !== u.code ? [u.code, u.vanity] : [u.code];
    if (ids.some((id) => taken.has(id))) { reject(u.code, "collision"); continue; }
    for (const id of ids) taken.add(id);
    const isPrivate = u.passwordHash !== null || u.maxViews !== null;
    if (isPrivate) report.privateLinks++; else report.publicLinks++;
    if (!u.enabled) report.disabledLinks++;
    links.push({
      code: u.code, vanity: u.vanity, destination, ownerId: owner, private: isPrivate, enabled: u.enabled,
      views: u.views, createdAt: Date.parse(u.createdAt), passwordHash: u.passwordHash, maxViews: u.maxViews,
    });
  }
  return { files: plannedFiles, links, report };
}

/** Names that already have a row in the target D1: file names and link codes. */
export type ExistingRows = { files: ReadonlySet<string>; links: ReadonlySet<string> };
export type RerunSkips = { existingFiles: string[]; existingLinks: string[]; missingFiles: string[]; missingLinks: string[] };

/**
 * The last decision before anything is uploaded or written, made from the target's current rows.
 * A name that already has a row is ss's now: it may have been protected, unprotected or replaced since, so its object
 * and row are left alone (no upload, no insert). D1 keeps no trace of a deleted row, so once any export name has a row
 * (this is a re-run) a name without one may have been deleted on purpose: it is skipped too, unless `includeMissing`
 * (then deleted files and links come back). A first run, with none of the export's names in D1, imports everything.
 */
export function planRerun(plan: ImportPlan, existing: ExistingRows, includeMissing: boolean): { plan: ImportPlan; skipped: RerunSkips } {
  const rerun = plan.files.some((f) => existing.files.has(f.row.name)) || plan.links.some((l) => existing.links.has(l.code));
  const skipped: RerunSkips = { existingFiles: [], existingLinks: [], missingFiles: [], missingLinks: [] };
  const files = plan.files.filter((f) => {
    if (existing.files.has(f.row.name)) { skipped.existingFiles.push(f.row.name); return false; }
    if (rerun && !includeMissing) { skipped.missingFiles.push(f.row.name); return false; }
    return true;
  });
  const links = plan.links.filter((l) => {
    if (existing.links.has(l.code)) { skipped.existingLinks.push(l.code); return false; }
    if (rerun && !includeMissing) { skipped.missingLinks.push(l.code); return false; }
    return true;
  });
  return { plan: { ...plan, files, links }, skipped };
}

/**
 * Non-zero when the import is not complete: a sha256 or read-back mismatch, or names skipped on a re-run for having no
 * row (an interrupted first run must not look finished). Existing rows left alone and rejected rows do not count.
 */
export function importExitCode(r: { failedHash: number; failedReadBack: number; skippedMissing: number }): 0 | 1 {
  return r.failedHash > 0 || r.failedReadBack > 0 || r.skippedMissing > 0 ? 1 : 0;
}
