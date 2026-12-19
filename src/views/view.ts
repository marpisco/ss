import { escapeHtml, linkButton, prompt, terminalWindow } from "@marpisco/design";
import type { FileRow } from "../db/files";
import { previewKind } from "../lib/mime";
import { layout } from "./layout";

export type TextPreview = { text: string; truncated: boolean };

const formatSize = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`;

/**
 * `mediaUrl` is where the bytes come from: files.nvld.dev for public files, /view/<name>/file for protected ones.
 * OpenGraph tags are only emitted for public files.
 */
export function renderViewPage(
  env: Env,
  f: FileRow,
  textPreview: TextPreview | null,
  mediaUrl: string,
): string {
  const kind = previewKind(f.type);
  const url = escapeHtml(mediaUrl);
  const baseType = f.type.split(";")[0]!.trim();
  let preview = "";
  if (kind === "image") preview = `<img src="${url}" alt="${escapeHtml(f.originalName)}">`;
  else if (kind === "video") preview = `<video controls preload="metadata" src="${url}"></video>`;
  else if (kind === "audio") preview = `<audio controls preload="metadata" src="${url}"></audio>`;
  else if (kind === "text" && textPreview) {
    preview = `<pre>${escapeHtml(textPreview.text)}</pre>${
      textPreview.truncated ? `<p class="ss-meta">preview truncated, download the file for the rest</p>` : ""
    }`;
  }

  let head = "";
  if (!f.private) {
    const pageUrl = `${env.PUBLIC_BASE_URL}/view/${encodeURIComponent(f.name)}`;
    const tags: [string, string][] = [
      ["og:title", f.originalName], ["og:type", kind === "video" ? "video.other" : kind === "audio" ? "music.song" : "website"],
      ["og:url", pageUrl],
      ["twitter:card", kind === "image" ? "summary_large_image" : "summary"],
    ];
    if (kind === "image") tags.push(["og:image", mediaUrl]);
    if (kind === "video") tags.push(["og:video", mediaUrl], ["og:video:type", baseType]);
    if (kind === "audio") tags.push(["og:audio", mediaUrl], ["og:audio:type", baseType]);
    head = tags
      .map(([p, v]) => `<meta property="${p}" content="${escapeHtml(v)}">`)
      .join("");
  }

  const html = terminalWindow({
    title: f.name,
    html: `${prompt({ host: "ss", command: `view ${f.name}` })}
<h1>${escapeHtml(f.originalName)}</h1>
<p class="ss-meta"><span>${escapeHtml(baseType)}</span><span>${formatSize(f.size)}</span></p>
${preview ? `<div class="ss-preview">${preview}</div>` : ""}
<div class="ss-actions">${linkButton({ label: "download", href: mediaUrl, variant: "primary" })}</div>`,
  });
  return layout({ title: f.originalName, html, head });
}
