import type { SessionRow } from "../db/sessions";
import { timingSafeEqual } from "../lib/crypto";

/**
 * Checks the `csrf` form field against the session token and, when sent, the Origin header.
 * Returns the parsed form (the body can only be read once) or null when refused.
 */
export async function requireCsrf(request: Request, session: SessionRow, env: Env): Promise<FormData | null> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(env.PUBLIC_BASE_URL).origin) return null;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return null;
  }
  const token = form.get("csrf");
  return typeof token === "string" && timingSafeEqual(token, session.csrf) ? form : null;
}
