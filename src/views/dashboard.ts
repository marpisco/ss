import { button, escapeHtml, field, linkButton, notice, prompt, table, terminalWindow } from "@marpisco/design";
import { PAGE_SIZE } from "../config";
import type { FileRow } from "../db/files";
import type { LinkRow } from "../db/links";
import type { SessionRow } from "../db/sessions";
import type { TokenRow } from "../db/tokens";
import { htmlResponse } from "../lib/http";
import { buildSxcu } from "./sxcu";
import { layout } from "./layout";

type Section = "files" | "links" | "tokens";

const csrfField = (s: SessionRow) => `<input type="hidden" name="csrf" value="${escapeHtml(s.csrf)}">`;
const postForm = (s: SessionRow, action: string, inner: string, cls = "") =>
  `<form method="post" action="${escapeHtml(action)}"${cls ? ` class="${cls}"` : ""}>${csrfField(s)}${inner}</form>`;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

function formatSize(n: number): string {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`;
}

export function accessLabel(p: { passwordHash: string | null; maxViews: number | null; views: number }): string {
  const parts: string[] = [];
  if (p.passwordHash) parts.push("password");
  if (p.maxViews !== null) parts.push(`limit ${p.views}/${p.maxViews}`);
  return parts.length ? parts.join(" + ") : "public";
}

/** Dashboard page: navigation, sign-out form, then the section body. Always private, no-store. */
export function dashboardPage(
  env: Env, session: SessionRow, active: Section, title: string, body: string, status = 200,
): Response {
  const link = (href: string, label: string, key: Section) =>
    `<a href="${href}"${active === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const nav = `<nav class="ss-nav">${link("/dashboard", "files", "files")}${link("/dashboard/links", "links", "links")}${link(
    "/dashboard/tokens", "tokens", "tokens",
  )}${postForm(session, "/auth/logout", button({ label: "sign out", type: "submit", variant: "ghost" }), "ss-inline")}</nav>`;
  const html = terminalWindow({
    title: `dashboard ${session.email}`,
    html: `${prompt({ host: "ss", path: "~/dashboard", command: title })}${nav}${body}`,
  });
  return htmlResponse(layout({ title: `${title} · ss`, html }), status, env);
}

export function renderFiles(
  session: SessionRow, rows: FileRow[], total: number, q: string, page: number,
): string {
  const search = `<form method="get" action="/dashboard">${field({ label: "search", name: "q", value: q })}<div class="ss-actions">${button({
    label: "search", type: "submit", variant: "ghost",
  })}</div></form>`;
  const cells = rows.map((f) => [
    `<a href="/dashboard/files/${encodeURIComponent(f.name)}">${escapeHtml(f.name)}</a>`,
    escapeHtml(f.originalName),
    escapeHtml(f.type.split(";")[0]!),
    formatSize(f.size),
    String(f.views),
    escapeHtml(accessLabel(f)),
    date(f.createdAt),
    `<a href="${f.private ? `/dashboard/files/${encodeURIComponent(f.name)}/content` : `/view/${encodeURIComponent(f.name)}`}">open</a> ${postForm(
      session, `/dashboard/files/${encodeURIComponent(f.name)}/delete`,
      button({ label: "delete", type: "submit", variant: "danger" }), "ss-inline",
    )}`,
  ]);
  const pages = Math.ceil(total / PAGE_SIZE);
  const qs = (p: number) => `/dashboard?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
  const pager =
    pages > 1
      ? `<p class="ss-meta">page ${page} of ${pages} ${page > 1 ? `<a href="${escapeHtml(qs(page - 1))}">previous</a>` : ""} ${
          page < pages ? `<a href="${escapeHtml(qs(page + 1))}">next</a>` : ""
        }</p>`
      : "";
  return `${search}<div class="ss-scroll">${table({
    columns: ["name", "original", "type", "size", "views", "access", "created", "actions"],
    rows: cells,
    empty: q ? "no files match this search" : "no files yet",
  })}</div>${pager}`;
}

export function renderFileDetail(session: SessionRow, f: FileRow, notes = ""): string {
  const base = `/dashboard/files/${encodeURIComponent(f.name)}`;
  const form = postForm(
    session, `${base}/protection`,
    `${field({ label: "new password", name: "password", type: "password", autocomplete: "new-password", hint: "leave empty to keep the current one" })}${field({
      label: "view limit", name: "max_views", type: "number", value: f.maxViews === null ? "" : String(f.maxViews), hint: "the file answers 404 after this many views",
    })}<div class="ss-actions">${button({ label: "save", type: "submit", name: "action", value: "save", variant: "primary" })}${
      f.passwordHash ? button({ label: "remove password", type: "submit", name: "action", value: "remove_password", variant: "ghost" }) : ""
    }${f.maxViews !== null ? button({ label: "remove limit", type: "submit", name: "action", value: "remove_limit", variant: "ghost" }) : ""}</div>`,
  );
  return `${notes}<h1>${escapeHtml(f.originalName)}</h1>
<p class="ss-meta"><span>${escapeHtml(f.name)}</span><span>${escapeHtml(f.type)}</span><span>${formatSize(f.size)}</span><span>${f.views} views</span><span>${escapeHtml(accessLabel(f))}</span></p>
<div class="ss-actions">${linkButton({ label: "open", href: f.private ? `${base}/content` : `/view/${encodeURIComponent(f.name)}` })}${linkButton({ label: "back", href: "/dashboard", variant: "ghost" })}</div>
<h2>protection</h2>${form}`;
}

export function renderLinks(session: SessionRow, links: LinkRow[], env: Env, notes = ""): string {
  const rows = links.map((l) => {
    const base = `/dashboard/links/${l.id}`;
    const protect = postForm(
      session, `${base}/protection`,
      `${field({ label: "password", name: "password", type: "password", autocomplete: "new-password" })}${field({
        label: "view limit", name: "max_views", type: "number", value: l.maxViews === null ? "" : String(l.maxViews),
      })}<div class="ss-actions">${button({ label: "save", type: "submit", name: "action", value: "save", variant: "ghost" })}${
        l.passwordHash ? button({ label: "remove password", type: "submit", name: "action", value: "remove_password", variant: "ghost" }) : ""
      }${l.maxViews !== null ? button({ label: "remove limit", type: "submit", name: "action", value: "remove_limit", variant: "ghost" }) : ""}</div>`,
    );
    return [
      `<a href="/go/${escapeHtml(l.vanity ?? l.code)}">${escapeHtml(l.vanity ?? l.code)}</a><br><span class="ss-meta">${escapeHtml(l.code)}</span>`,
      escapeHtml(l.destination),
      String(l.views),
      escapeHtml(accessLabel(l)),
      `${protect}${postForm(session, `${base}/delete`, button({ label: "delete", type: "submit", variant: "danger" }), "ss-inline")}`,
    ];
  });
  const create = postForm(
    session, "/dashboard/links",
    `${field({ label: "destination", name: "destination", type: "url", required: true })}${field({
      label: "vanity (optional)", name: "vanity", hint: "letters, digits, - and _",
    })}<div class="ss-actions">${button({ label: "create link", type: "submit", variant: "primary" })}</div>`,
  );
  return `${notes}${create}<div class="ss-scroll">${table({
    columns: ["link", "destination", "views", "access", "actions"], rows, empty: "no links yet",
  })}</div><p class="ss-meta">short links live at ${escapeHtml(env.PUBLIC_BASE_URL)}/go/&lt;code&gt;</p>`;
}

export function renderTokens(session: SessionRow, tokens: TokenRow[], env: Env, created?: string): string {
  const rows = tokens.map((t) => [
    escapeHtml(t.label), date(t.createdAt), t.lastUsedAt ? date(t.lastUsedAt) : "never",
    t.revokedAt ? "revoked" : postForm(session, `/dashboard/tokens/${encodeURIComponent(t.id)}/revoke`, button({ label: "revoke", type: "submit", variant: "danger" }), "ss-inline"),
  ]);
  let createdHtml = "";
  if (created) {
    const dl = (kind: "files" | "links") =>
      `<a class="d-btn d-btn--ghost" download="ss-${kind}.sxcu" href="data:application/json;charset=utf-8,${encodeURIComponent(
        buildSxcu(kind, { publicBase: env.PUBLIC_BASE_URL, token: created }),
      )}">download ${kind} config</a>`;
    createdHtml = notice({
      kind: "success",
      html: `<p>token created. copy it now, it is not shown again.</p><p class="ss-token">${escapeHtml(created)}</p><div class="ss-actions">${dl("files")}${dl("links")}</div>`,
    });
  }
  const create = postForm(
    session, "/dashboard/tokens",
    `${field({ label: "label", name: "label", required: true, hint: "for example: laptop sharex" })}<div class="ss-actions">${button({
      label: "create token", type: "submit", variant: "primary",
    })}</div>`,
  );
  return `${createdHtml}${create}<div class="ss-scroll">${table({
    columns: ["label", "created", "last used", ""], rows, empty: "no tokens yet",
  })}</div><h2>sharex</h2><p>files and links configs with a placeholder token:</p><div class="ss-actions">${linkButton({
    label: "files.sxcu", href: "/dashboard/sharex/files.sxcu", variant: "ghost",
  })}${linkButton({ label: "links.sxcu", href: "/dashboard/sharex/links.sxcu", variant: "ghost" })}</div>`;
}

export const errorNotice = (message: string) => notice({ kind: "error", html: escapeHtml(message) });
