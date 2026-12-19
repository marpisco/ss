import { PUBLIC_FILE_CACHE_CONTROL } from "../config";
import { validateDestination } from "../lib/destination";
import { contentDisposition, contentTypeForExtension } from "../lib/mime";
import { extensionFor, isValidName, sanitizeOriginalName } from "../lib/names";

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
  skippedExpired: number; skippedInvalidName: number; skippedViewLimit: number;
  publicLinks: number; privateLinks: number; disabledLinks: number; skippedLinks: number;
};
export type ImportPlan = { files: PlannedFile[]; links: LinkInsert[]; report: ImportReport };

const limitReached = (views: number, maxViews: number | null) => maxViews !== null && views >= maxViews;

export function planImport(files: ExportFile[], urls: ExportUrl[], owner: string, now: number): ImportPlan {
  const report: ImportReport = {
    publicFiles: 0, privateFiles: 0, protectedByPassword: 0, protectedByLimit: 0,
    skippedExpired: 0, skippedInvalidName: 0, skippedViewLimit: 0,
    publicLinks: 0, privateLinks: 0, disabledLinks: 0, skippedLinks: 0,
  };
  const plannedFiles: PlannedFile[] = [];
  for (const f of files) {
    if (!isValidName(f.name)) { report.skippedInvalidName++; continue; } // thumbnails and other leftovers
    const deletesAt = f.deletesAt ? Date.parse(f.deletesAt) : null;
    if (deletesAt !== null && deletesAt <= now) { report.skippedExpired++; continue; }
    if (limitReached(f.views, f.maxViews)) { report.skippedViewLimit++; continue; }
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
  for (const u of urls) {
    const destination = validateDestination(u.destination); // normalized: safe for a Location header
    if (!destination || limitReached(u.views, u.maxViews)) { report.skippedLinks++; continue; }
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
