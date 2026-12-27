/** One request body: Cloudflare caps it at 100 MB on Free and Pro, so ShareX and small dashboard files stop here. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** Larger dashboard files go as an R2 multipart upload: chunks of this size, the last one shorter. */
export const UPLOAD_PART_BYTES = 64 * 1024 * 1024;
/** R2's most parts in one multipart upload. */
export const MAX_UPLOAD_PARTS = 10_000;
export const MAX_CHUNKED_BYTES = UPLOAD_PART_BYTES * MAX_UPLOAD_PARTS;
/** An R2 etag is far shorter; bounds what a finish request may send back. */
export const MAX_ETAG_LENGTH = 200;
/** The most one R2 put takes; a larger object is copied between buckets in ranges of COPY_PART_BYTES. */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 ** 3;
export const COPY_PART_BYTES = 4 * 1024 ** 3;
export const NAME_LENGTH = 6;
export const NAME_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const NAME_RETRIES = 5;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const OIDC_FLOW_TTL_MS = 10 * 60 * 1000;
export const PENDING_UPLOAD_MAX_AGE_MS = 60 * 60 * 1000;
/** A move or delete still marked busy after this died half-way; the hourly job settles it. */
export const STUCK_BUSY_MAX_AGE_MS = 60 * 60 * 1000;
/** Shown when a move or delete is refused because another one holds the file. */
export const FILE_BUSY_MESSAGE = "the file is busy, try again in a moment";
export const REQUIRED_GROUP = "ss";
export const SESSION_COOKIE = "__Host-ss_session";
/** Binds an OIDC flow to the browser that started it (login CSRF / code injection). */
export const FLOW_COOKIE = "__Host-ss_flow";
export const PAGE_SIZE = 50;
/** Highest files page the dashboard asks D1 for; keeps (page - 1) * PAGE_SIZE a safe integer for the OFFSET bind. */
export const MAX_PAGE = 1_000_000;
/** Remembers the files page's last chosen view (list or grid); not secret, scoped to /dashboard. */
export const VIEW_COOKIE = "ss_view";
export const VIEW_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
export const TEXT_PREVIEW_BYTES = 65536;
export const MAX_DESTINATION_LENGTH = 2048;
export const CRON_BATCH = 100;
export const TOKEN_PREFIX = "ssu_";
export const UNLOCK_COOKIE_TTL_S = 60 * 60;
/** How long one counted view of a protected file may fetch its bytes (Range requests while it plays). */
export const VIEW_GRANT_TTL_S = 5 * 60;
export const PUBLIC_FILE_CACHE_CONTROL = "public, max-age=86400";
/** Page assets served by the Worker's static assets on both hosts (zone routes on nvld.dev). */
export const SS_CSS_PATH = "/ss.css";
export const DESIGN_PATH = "/_design/";
/** The instance's optional theme (theme.css in the repo), loaded after the design CSS; short cache, unlike the design. */
export const THEME_CSS_PATH = "/_design/theme.css";
/** The files page's upload script, a static asset on the app host only. */
export const UPLOAD_SCRIPT_PATH = "/ss-upload.js";
