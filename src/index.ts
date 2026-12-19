import { runScheduled } from "./cron";
import { handleDashboard } from "./routes/dashboard";
import { handleCallback, handleLogin, handleLogout } from "./routes/auth";
import { handleShorten } from "./routes/shorten";
import { handleUpload } from "./routes/upload";
import { handleShare } from "./routes/share";
import { handleUnlock } from "./routes/unlock";
import { PUBLIC_FILE_CACHE_CONTROL } from "./config";
import { currentSession } from "./auth/session";
import { NO_STORE, redirect } from "./lib/http";
import { matchRoute } from "./router";
import { rootPage } from "./views/root";
import { errorPage } from "./views/errors";

const ROBOTS = "User-agent: *\nDisallow: /\n";

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const r = matchRoute(
    url.hostname, request.method, url.pathname, new URL(env.SHARE_BASE_URL).hostname, new URL(env.PUBLIC_BASE_URL).hostname,
  );
  switch (r.kind) {
    case "moved":
      return redirect(`${env.SHARE_BASE_URL}${url.pathname}${url.search}`, 301, { "cache-control": PUBLIC_FILE_CACHE_CONTROL });
    case "robots":
      return new Response(ROBOTS, {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=86400" },
      });
    case "u":
    case "view":
    case "raw":
    case "go":
      return handleShare(r, request, env, ctx);
    case "viewUnlock":
    case "viewFile":
    case "goUnlock":
      return handleUnlock(r, request, env);
    case "upload":
      return handleUpload(request, env, ctx);
    case "shorten":
      return handleShorten(request, env);
    case "login":
      return handleLogin(request, env);
    case "callback":
      return handleCallback(request, env);
    case "logout":
      return handleLogout(request, env);
    case "dashboard":
      return handleDashboard(r.path, request, env);
    case "root":
      return (await currentSession(request, env, Date.now()))
        ? redirect("/dashboard", 302, { "cache-control": NO_STORE })
        : rootPage(env);
    default:
      return errorPage(env, 404, "not found", "There is nothing at this address.");
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const res = await route(request, env, ctx);
    const out = new Response(res.body, res);
    out.headers.set("x-robots-tag", "noindex, nofollow");
    return out;
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduled(env, Date.now()));
  },
} satisfies ExportedHandler<Env>;
