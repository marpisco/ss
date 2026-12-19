export const NO_STORE = "private, no-store";

export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("content-type", "application/json; charset=utf-8");
  if (!h.has("cache-control")) h.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: h });
}

export function redirect(location: string, status: 301 | 302 | 303, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("location", location);
  return new Response(null, { status, headers: h });
}

function securityHeaders(env: Env): Record<string, string> {
  const files = new URL(env.FILES_BASE_URL).origin; // a path source would match that exact path only
  const issuer = new URL(env.OIDC_ISSUER).origin;
  return {
    "content-security-policy":
      `default-src 'none'; img-src 'self' ${files} data:; media-src 'self' ${files}; style-src 'self'; font-src 'self'; ` +
      `form-action 'self' ${issuer}; base-uri 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  };
}

export function htmlResponse(html: string, status: number, env: Env, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("content-type", "text/html; charset=utf-8");
  for (const [k, v] of Object.entries(securityHeaders(env))) h.set(k, v);
  if (!h.has("cache-control")) h.set("cache-control", NO_STORE);
  return new Response(html, { status, headers: h });
}
