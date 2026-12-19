import { env } from "cloudflare:workers";

const TABLES = ["files", "links", "upload_tokens", "sessions", "oidc_flows", "pending_purges"];

export async function resetDb(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}
