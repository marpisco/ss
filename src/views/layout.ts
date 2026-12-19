import { page } from "@marpisco/design";
import { SS_CSS_PATH, THEME_CSS_PATH } from "../config";

const STYLES = `<link rel="stylesheet" href="${SS_CSS_PATH}"><link rel="stylesheet" href="${THEME_CSS_PATH}">`;

/** Shared document: the design CSS, the small ss-only stylesheet, then the instance's theme (empty unless restyled). */
export function layout(o: { title: string; html: string; description?: string; head?: string }): string {
  return page({ title: o.title, html: o.html, description: o.description, head: STYLES + (o.head ?? "") });
}
