import { linkButton, prompt, terminalWindow } from "@marpisco/design";
import { htmlResponse } from "../lib/http";
import { layout } from "./layout";

export function rootPage(env: Env): Response {
  const html = terminalWindow({
    title: "ss",
    html: `${prompt({ host: "ss", command: "whoami" })}<h1>ss</h1><p>A private screenshot host. Sign in to manage files, links and upload tokens.</p><div class="ss-actions">${linkButton({
      label: "dashboard", href: "/dashboard", variant: "primary",
    })}</div>`,
  });
  return htmlResponse(layout({ title: "ss", html }), 200, env);
}
