import { page } from "@marpisco/design";

const SS_CSS = '<link rel="stylesheet" href="/ss.css">';

/** Shared document: the design CSS plus the small ss-only stylesheet. */
export function layout(o: { title: string; html: string; description?: string; head?: string }): string {
  return page({ title: o.title, html: o.html, description: o.description, head: SS_CSS + (o.head ?? "") });
}
