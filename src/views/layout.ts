import { page } from "@marpisco/design";
import { SS_CSS_PATH } from "../config";

const SS_CSS = `<link rel="stylesheet" href="${SS_CSS_PATH}">`;

/** Shared document: the design CSS plus the small ss-only stylesheet. */
export function layout(o: { title: string; html: string; description?: string; head?: string }): string {
  return page({ title: o.title, html: o.html, description: o.description, head: SS_CSS + (o.head ?? "") });
}
