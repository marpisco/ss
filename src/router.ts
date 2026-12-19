import { isValidName } from "./lib/names";

export type ValueRoute = { kind: "u" | "view" | "raw" | "go" | "viewUnlock" | "viewFile" | "goUnlock"; value: string };

export type Route =
  | ValueRoute
  | { kind: "upload" | "shorten" | "login" | "callback" | "logout" | "root" | "robots" | "notFound" | "moved" }
  | { kind: "dashboard"; path: string };

const NOT_FOUND: Route = { kind: "notFound" };
/** The only routes the Worker answers on the share host (nvld.dev): its apex is somebody else's site. */
const SHARE_HOST_KINDS = new Set(["u", "view", "go", "viewUnlock", "viewFile", "goUnlock"]);
/** Share routes that moved to the share host; answered with a 301 on the app host. */
const MOVED_KINDS = new Set(["u", "view", "go", "viewFile"]);

function decodeSegments(pathname: string): string[] | null {
  if (!pathname.startsWith("/")) return null;
  const parts = pathname.slice(1).split("/");
  try {
    return parts.map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
}

function matchAny(method: string, pathname: string): Route {
  const get = method === "GET";
  const post = method === "POST";
  if (pathname === "/") return get ? { kind: "root" } : NOT_FOUND;
  if (pathname === "/robots.txt") return get ? { kind: "robots" } : NOT_FOUND;
  if (pathname === "/api/upload") return post ? { kind: "upload" } : NOT_FOUND;
  if (pathname === "/api/user/urls") return post ? { kind: "shorten" } : NOT_FOUND;
  if (pathname === "/auth/login") return get ? { kind: "login" } : NOT_FOUND;
  if (pathname === "/auth/callback") return get ? { kind: "callback" } : NOT_FOUND;
  if (pathname === "/auth/logout") return post ? { kind: "logout" } : NOT_FOUND;
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) {
    return get || post ? { kind: "dashboard", path: pathname } : NOT_FOUND;
  }

  const segs = decodeSegments(pathname);
  if (!segs) return NOT_FOUND;
  const [prefix, value, tail, ...rest] = segs;
  if (value === undefined || rest.length > 0 || !isValidName(value)) return NOT_FOUND;
  if (tail !== undefined) {
    return prefix === "view" && tail === "file" && get ? { kind: "viewFile", value } : NOT_FOUND;
  }
  switch (prefix) {
    case "u": return get ? { kind: "u", value } : NOT_FOUND;
    case "raw":
    case "r": return get ? { kind: "raw", value } : NOT_FOUND;
    case "view": return get ? { kind: "view", value } : post ? { kind: "viewUnlock", value } : NOT_FOUND;
    case "go": return get ? { kind: "go", value } : post ? { kind: "goUnlock", value } : NOT_FOUND;
    default: return NOT_FOUND;
  }
}

/**
 * Pure routing: host name (no port), method and path to a Route. HEAD counts as GET.
 * `shareHost` serves only share links; on the app host those paths are `moved` (POSTs are not found).
 * Any other host gets nothing. When both hosts are the same (local dev) nothing is restricted.
 */
export function matchRoute(host: string, method: string, pathname: string, shareHost: string, appHost: string): Route {
  const m = method === "HEAD" ? "GET" : method;
  const route = matchAny(m, pathname);
  if (shareHost === appHost) return route;
  if (host === shareHost) return SHARE_HOST_KINDS.has(route.kind) ? route : NOT_FOUND;
  if (host !== appHost) return NOT_FOUND;
  if (MOVED_KINDS.has(route.kind)) return { kind: "moved" };
  if (route.kind === "viewUnlock" || route.kind === "goUnlock") return NOT_FOUND;
  return route;
}
