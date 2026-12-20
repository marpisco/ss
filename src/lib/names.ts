import { NAME_ALPHABET, NAME_LENGTH } from "../config";

const defaultRng = (n: number) => crypto.getRandomValues(new Uint8Array(n));
// Largest multiple of the alphabet size that fits a byte: bytes at or above it are rejected (no modulo bias).
const LIMIT = 256 - (256 % NAME_ALPHABET.length);

/** NAME_LENGTH characters from the alphabet, by rejection sampling. */
export function randomCode(rng: (n: number) => Uint8Array = defaultRng): string {
  let out = "";
  while (out.length < NAME_LENGTH) {
    for (const b of rng(NAME_LENGTH * 2)) {
      if (b >= LIMIT) continue;
      out += NAME_ALPHABET[b % NAME_ALPHABET.length];
      if (out.length === NAME_LENGTH) break;
    }
  }
  return out;
}

export const randomName = (ext: string, rng?: (n: number) => Uint8Array): string => `${randomCode(rng)}.${ext}`;

export const isValidName = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name);

const MAX_VANITY_LENGTH = 64;
/** A dashboard vanity short-link code: a name the router can serve at /go/<vanity>, without dots, up to 64 characters. */
export const isValidVanity = (vanity: string): boolean =>
  vanity.length <= MAX_VANITY_LENGTH && !vanity.includes(".") && isValidName(vanity);

/**
 * Paths the Worker or its static assets own on nvld.dev (and robots.txt); a stored file with one of these names could never
 * be reached, or would shadow the share pages' assets. Anything starting with `_` is kept for assets such as `_design`.
 */
const RESERVED_NAMES = new Set(["u", "view", "go", "ss.css", "robots.txt"]);
export const isReservedName = (name: string): boolean => name.startsWith("_") || RESERVED_NAMES.has(name.toLowerCase());

export function decodeFilenameHeader(raw: string | null): string | null {
  if (raw === null) return null;
  if (raw.includes("%")) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  // Headers are Latin-1: UTF-8 bytes arrive as one char per byte.
  if (/[\u0080-\u00ff]/.test(raw) && ![...raw].some((c) => c.charCodeAt(0) > 0xff)) {
    try {
      const bytes = Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return raw;
    }
  }
  return raw;
}

export function sanitizeOriginalName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
  "image/svg+xml": "svg", "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3", "audio/ogg": "ogg",
  "audio/wav": "wav", "text/plain": "txt", "text/csv": "csv", "application/json": "json",
  "application/pdf": "pdf", "application/zip": "zip",
};

export function extensionFor(filename: string | null, contentType: string | null): string {
  const dot = filename?.lastIndexOf(".") ?? -1;
  if (filename && dot >= 0) {
    const ext = filename.slice(dot + 1).toLowerCase();
    if (/^[a-z0-9]{1,10}$/.test(ext)) return ext;
  }
  const base = contentType?.split(";")[0]!.trim().toLowerCase() ?? "";
  return EXT_BY_TYPE[base] ?? "bin";
}
