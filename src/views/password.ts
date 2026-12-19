import { button, escapeHtml, field, notice, section } from "@marpisco/design";
import { htmlResponse } from "../lib/http";
import { layout } from "./layout";

/** Password form for a protected file or link. `action` is the same URL, answered to POST. */
export function passwordPage(
  env: Env,
  o: { action: string; subject: string; error?: string; status?: number },
): Response {
  const form = `<form method="post" action="${escapeHtml(o.action)}">${field({
    label: "password", name: "password", type: "password", required: true, autocomplete: "current-password",
  })}<div class="ss-actions">${button({ label: "unlock", type: "submit", variant: "primary" })}</div></form>`;
  const html = section({
    command: "unlock",
    html: `<p>${escapeHtml(o.subject)} is protected by a password.</p>${
      o.error ? notice({ kind: "error", html: escapeHtml(o.error) }) : ""
    }${form}`,
  });
  return htmlResponse(layout({ title: "protected", html }), o.status ?? 200, env);
}
