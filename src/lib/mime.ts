const TEXT = "text/plain; charset=utf-8";

const BY_EXTENSION: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  // svg stays an image so it previews; files.nvld.dev adds CSP sandbox + nosniff, private streams already do.
  avif: "image/avif", svg: "image/svg+xml", svgz: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
  mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac", m4a: "audio/mp4",
  txt: TEXT, log: TEXT, md: TEXT, csv: "text/csv; charset=utf-8", json: "application/json; charset=utf-8",
  css: "text/css; charset=utf-8",
  // script-capable markup and code are stored as plain text
  html: TEXT, htm: TEXT, xhtml: TEXT, xht: TEXT, xml: TEXT, xsl: TEXT, xslt: TEXT, mml: TEXT, js: TEXT, mjs: TEXT,
  pdf: "application/pdf", zip: "application/zip",
};

const ACTIVE = new Set([
  "text/html", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript",
  "text/xml", "application/xml", "text/xsl",
]);
/** HTML, XML and every +xml type (XHTML, XSLT, MathML, RSS, Atom...) can run script, except SVG, which is kept. */
const isActive = (base: string) => ACTIVE.has(base) || (base.endsWith("+xml") && base !== "image/svg+xml");

export function contentTypeForExtension(ext: string): string {
  return BY_EXTENSION[ext.toLowerCase()] ?? "application/octet-stream";
}

/** Stored content type: active types become text/plain, text and JSON get a charset. */
export function normalizeContentType(type: string): string {
  const base = type.split(";")[0]!.trim().toLowerCase();
  if (!base) return "application/octet-stream";
  if (isActive(base)) return TEXT;
  if (base.startsWith("text/") || base === "application/json") return `${base}; charset=utf-8`;
  return type;
}

const rfc5987 = (s: string) =>
  encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function contentDisposition(originalName: string): string {
  let ascii = "";
  for (const ch of originalName) {
    const code = ch.codePointAt(0)!;
    ascii += code >= 0x20 && code < 0x7f && ch !== '"' && ch !== "\\" ? ch : "_";
  }
  return `inline; filename="${ascii}"; filename*=UTF-8''${rfc5987(originalName)}`;
}

export function previewKind(type: string): "image" | "video" | "audio" | "text" | "none" {
  const base = type.split(";")[0]!.trim().toLowerCase();
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("video/")) return "video";
  if (base.startsWith("audio/")) return "audio";
  if (base.startsWith("text/") || base === "application/json") return "text";
  return "none";
}
