import { findTokenByHash } from "../db/tokens";
import { sha256Hex } from "../lib/crypto";
import { json } from "../lib/http";

/** The Authorization header holds the raw upload token; only its SHA-256 is stored. */
export async function authenticateToken(
  request: Request, env: Env,
): Promise<{ id: string; ownerId: string } | Response> {
  const raw = request.headers.get("authorization")?.trim();
  if (!raw) return json({ error: "missing_token" }, 401);
  const token = await findTokenByHash(env.DB, await sha256Hex(raw));
  return token ?? json({ error: "invalid_token" }, 401);
}
