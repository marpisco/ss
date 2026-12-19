import { htmlResponse } from "../lib/http";
import { layout } from "./layout";

/**
 * Signed-out landing page. Same markup as the design's section(), which has no slot for the sign-in link that sits
 * at the right of the `$ whoami` line.
 */
export function rootPage(env: Env): Response {
  const html =
    `<section class="d-section"><div class="d-section-cmd ss-cmd-row"><span><span class="d-section-sign">$</span> whoami</span>` +
    `<a class="ss-cmd-link" href="/auth/login">sign in</a></div>` +
    `<h1>ss</h1><p>A private screenshot host. Sign in to manage files, links and upload tokens.</p></section>`;
  return htmlResponse(layout({ title: "ss", html }), 200, env);
}
