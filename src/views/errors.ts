import { escapeHtml, prompt, terminalWindow } from "@marpisco/design";
import { htmlResponse } from "../lib/http";
import { layout } from "./layout";

export function errorPage(env: Env, status: number, title: string, message: string): Response {
  const body = terminalWindow({
    title: `error ${status}`,
    html: `${prompt({ host: "ss", command: `status ${status}` })}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`,
  });
  return htmlResponse(layout({ title: `${status} ${title}`, html: body }), status, env);
}
