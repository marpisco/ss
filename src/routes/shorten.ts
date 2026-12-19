import { authenticateToken } from "../auth/token";
import { NAME_RETRIES } from "../config";
import { createLink } from "../db/links";
import { validateDestination } from "../lib/destination";
import { json } from "../lib/http";
import { randomCode } from "../lib/names";

export { validateDestination };

export async function handleShorten(request: Request, env: Env): Promise<Response> {
  const auth = await authenticateToken(request, env);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const destination = validateDestination((body as { destination?: unknown } | null)?.destination);
  if (!destination) return json({ error: "invalid_destination" }, 400);
  for (let i = 0; i < NAME_RETRIES; i++) {
    const link = await createLink(env.DB, { code: randomCode(), vanity: null, destination, ownerId: auth.ownerId, now: Date.now() });
    if (link) return json({ url: `${env.PUBLIC_BASE_URL}/go/${link.code}` });
  }
  return json({ error: "name_unavailable" }, 503);
}
