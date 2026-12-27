import { button, escapeHtml, field, inlineForm, linkButton, notice, section, table } from "@marpisco/design";
import { MAX_UPLOAD_BYTES, PAGE_SIZE } from "../config";
import { FILE_SORTS, type FileRow, type FileSort, type SortOrder } from "../db/files";
import type { LinkRow } from "../db/links";
import type { SessionRow } from "../db/sessions";
import type { TokenRow } from "../db/tokens";
import { FILE_VIEWS, filesHref, isDefaultSort, sortChange, type FileListState } from "../lib/fileList";
import { htmlResponse } from "../lib/http";
import { previewKind } from "../lib/mime";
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

export function accessLabel(p: { passwordHash: string | null; maxViews: number | null; views: number; private?: boolean }): string {
  const parts: string[] = [];
  if (p.passwordHash) parts.push("password");
  if (p.maxViews !== null) parts.push(`limit ${p.views}/${p.maxViews}`);
  // private with neither: a dashboard upload whose protection is not set yet, only its owner can open it
  return parts.length ? parts.join(" + ") : p.private ? "private" : "public";
}

/** Dashboard page: navigation, sign-out form, then the section body. Always private, no-store. */
export function dashboardPage(
  env: Env, session: SessionRow, active: Section, title: string, body: string, status = 200, o: { script?: string } = {},
): Response {
  const link = (href: string, label: string, key: Section) =>
    `<a href="${href}"${active === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const nav = `<nav class="ss-nav">${link("/dashboard", "files", "files")}${link("/dashboard/links", "links", "links")}${link(
    "/dashboard/tokens", "tokens", "tokens",
  )}${inlineForm({
    action: "/auth/logout", html: `${csrfField(session)}${button({ label: "sign out", type: "submit", variant: "link" })}`,
  })}</nav>`;
  const html = section({
    command: `dashboard ${title}`,
    html: `<div class="ss-wide"><p class="ss-meta">signed in as ${escapeHtml(session.email)}</p>${nav}${body}</div>`,
  });
  const head = o.script ? `<script src="${escapeHtml(o.script)}" defer></script>` : "";
  return htmlResponse(layout({ title: `${title} · ss`, html, head }), status, env, {}, { script: o.script });
}

/** open, edit, delete on one line. */
function rowActions(session: SessionRow, openHref: string, editHref: string, deleteAction: string): string {
  return `<div class="ss-row-actions">${linkButton({ label: "open", href: openHref, variant: "ghost" })}${linkButton({
    label: "edit", href: editHref, variant: "ghost",
  })}${postForm(session, deleteAction, button({ label: "delete", type: "submit", variant: "danger" }), "ss-inline")}</div>`;
}

/**
 * `$ upload`: the form is driven by UPLOAD_SCRIPT_PATH and stays hidden without it. A native submit would be a POST,
 * so the password fields can never land in a URL.
 */
function uploadSection(session: SessionRow): string {
  const mib = Math.round(MAX_UPLOAD_BYTES / 1048576);
  const form = `<form id="ss-upload" class="ss-upload-form" method="post" action="/dashboard/upload" data-max-bytes="${MAX_UPLOAD_BYTES}" hidden>${csrfField(session)}` +
    `<input class="ss-file" id="f-files" name="files" type="file" multiple>` +
    `<label class="ss-drop" for="f-files"><span>drop files here or <span class="ss-drop-pick">choose files</span></span>` +
    `<span class="d-hint ss-drop-chosen">up to ${mib} MiB each</span></label>` +
    `<div class="d-row ss-upload-row">${field({ label: "password (optional)", name: "password", type: "password", autocomplete: "new-password" })}${field({
      label: "confirm password", name: "password_confirm", type: "password", autocomplete: "new-password",
    })}</div>${field({
      label: "view limit (optional)", name: "max_views", type: "number",
      hint: "with a password or a view limit the files go straight to the private bucket",
    })}<div class="ss-actions">${button({ label: "upload", type: "submit", variant: "primary" })}</div></form>` +
    `<noscript><p class="ss-meta">uploading here needs javascript. sharex uploads still work.</p></noscript>`;
  return section({
    command: "upload", id: "upload",
    html: `${form}<ul id="ss-upload-results" class="ss-results" aria-live="polite"></ul>`,
  });
}

const ARROW: Record<SortOrder, string> = { asc: "↑", desc: "↓" };
const ARIA_SORT: Record<SortOrder, string> = { asc: "ascending", desc: "descending" };
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
const current = (label: string) => `<span class="ss-switch-current" aria-current="true">${escapeHtml(label)}</span>`;
const switchLink = (label: string, href: string) => `<a class="ss-switch-link" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

/** `list grid` beside the search: plain text, the current one marked, the other a link that keeps everything else. */
function viewSwitch(s: FileListState): string {
  const items = FILE_VIEWS.map((v) => (v === s.view ? current(v) : switchLink(v, filesHref(s, { view: v }))));
  return `<p class="ss-switch" role="group" aria-label="view">${items.join("")}</p>`;
}

/** What each sort is called on the page: its header in the list and its word in the sort row. */
const SORT_LABEL: Record<FileSort, string> = { file: "file", size: "size", views: "views", created: "created", viewed: "last viewed" };

/** `sort: file size views created last viewed`: the grid's sort control, and the list's on narrow screens (no headers). */
function sortRow(s: FileListState, cls = ""): string {
  const items = FILE_SORTS.map((c) => {
    const href = filesHref(s, sortChange(s, c));
    return c === s.sort
      ? `<a class="ss-sort-link ss-sort-link--active" aria-current="true" href="${escapeHtml(href)}">${SORT_LABEL[c]} ${ARROW[s.order]}</a>`
      : switchLink(SORT_LABEL[c], href);
  });
  return `<p class="ss-sort ss-meta${cls}">sort: ${items.join("")}</p>`;
}

const SORT_BY_LABEL = new Map(FILE_SORTS.map((c) => [SORT_LABEL[c], c]));
const SORTABLE_TH = new RegExp(`<th scope="col">(${[...SORT_BY_LABEL.keys()].join("|")})</th>`, "g");

/** table() escapes its headers, so the sortable ones become links afterwards. Only header cells carry scope="col". */
function sortableHeaders(tableHtml: string, s: FileListState): string {
  return tableHtml.replace(SORTABLE_TH, (_, label: string) => {
    const c = SORT_BY_LABEL.get(label)!;
    const active = c === s.sort;
    const href = escapeHtml(filesHref(s, sortChange(s, c)));
    return active
      ? `<th scope="col" aria-sort="${ARIA_SORT[s.order]}"><a class="ss-sort-link ss-sort-link--active" href="${href}">${label} ${ARROW[s.order]}</a></th>`
      : `<th scope="col"><a class="ss-sort-link" href="${href}">${label}</a></th>`;
  });
}

function fileList(session: SessionRow, env: Env, rows: FileRow[], s: FileListState): string {
  const cells = rows.map((f) => {
    const base = `/dashboard/files/${encodeURIComponent(f.name)}`;
    return [
      `<div class="ss-file-cell"><a href="${base}">${escapeHtml(f.name)}</a> <span class="ss-orig ss-meta" title="${escapeHtml(f.originalName)}">${escapeHtml(f.originalName)}</span></div>`,
      formatSize(f.size),
      String(f.views),
      escapeHtml(accessLabel(f)),
      date(f.createdAt),
      f.lastViewedAt === null ? "—" : date(f.lastViewedAt),
      rowActions(session, f.private ? `${base}/content` : `${env.SHARE_BASE_URL}/view/${encodeURIComponent(f.name)}`, base, `${base}/delete`),
    ];
  });
  const list = table({
    columns: ["file", "size", "views", "access", "created", "last viewed", ""],
    rows: cells,
    empty: s.q ? "no files match this search" : "no files yet",
  });
  return `<div class="ss-scroll">${sortRow(s, " ss-sort--narrow")}${sortableHeaders(list, s)}</div>`;
}

/**
 * A 16:9 preview: whole images, letterboxed (public ones straight from the files host, protected ones through the owner's
 * /content, which counts no view), anything else its extension as text.
 */
function thumb(env: Env, f: FileRow): string {
  const name = encodeURIComponent(f.name);
  if (previewKind(f.type) === "image") {
    const src = f.private ? `/dashboard/files/${name}/content` : `${env.FILES_BASE_URL}/${name}`;
    return `<span class="ss-thumb"><img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async"></span>`;
  }
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(f.name)?.[1];
  return `<span class="ss-thumb ss-thumb--ext" aria-hidden="true">${ext ? `.${escapeHtml(ext.toLowerCase())}` : "file"}</span>`;
}

function fileGrid(env: Env, rows: FileRow[], s: FileListState): string {
  if (rows.length === 0) return `${sortRow(s)}<p class="ss-meta ss-grid-empty">${s.q ? "no files match this search" : "no files yet"}</p>`;
  const cards = rows.map((f) => {
    const original = escapeHtml(f.originalName);
    return `<li><a class="ss-card" href="/dashboard/files/${encodeURIComponent(f.name)}" title="${original}">${thumb(env, f)}` +
      `<span class="ss-card-name">${original}</span>` +
      `<span class="ss-meta"><span>${formatSize(f.size)}</span><span>${date(f.createdAt).slice(0, 10)}</span></span>` +
      `${f.private ? `<span class="ss-card-private">private</span>` : ""}</a></li>`;
  });
  return `${sortRow(s)}<ul class="ss-grid">${cards.join("")}</ul>`;
}

export function renderFiles(session: SessionRow, env: Env, rows: FileRow[], total: number, s: FileListState): string {
  const keep = hidden("view", s.view) + (isDefaultSort(s) ? "" : hidden("sort", s.sort) + hidden("order", s.order));
  const search = `<form method="get" action="/dashboard">${keep}<div class="d-row ss-search-row">${field({ label: "search", name: "q", value: s.q })}${button({
    label: "search", type: "submit", variant: "ghost",
  })}${viewSwitch(s)}</div></form>`;
  const pages = Math.ceil(total / PAGE_SIZE);
  const pageLink = (p: number, label: string) => `<a href="${escapeHtml(filesHref(s, { page: p }))}">${label}</a>`;
  const pager =
    pages > 1
      ? `<p class="ss-meta">page ${s.page} of ${pages} ${s.page > 1 ? pageLink(s.page - 1, "previous") : ""} ${
          s.page < pages ? pageLink(s.page + 1, "next") : ""
        }</p>`
      : "";
  const body = s.view === "grid" ? fileGrid(env, rows, s) : fileList(session, env, rows, s);
  return `${uploadSection(session)}${search}${body}${pager}`;
}

export function renderFileDetail(session: SessionRow, env: Env, f: FileRow, notes = ""): string {
  const base = `/dashboard/files/${encodeURIComponent(f.name)}`;
  const form = postForm(
    session, `${base}/protection`,
    `${field({ label: "new password", name: "password", type: "password", autocomplete: "new-password", hint: "leave empty to keep the current one" })}${field({
      label: "view limit", name: "max_views", type: "number", value: f.maxViews === null ? "" : String(f.maxViews), hint: "the file answers 404 after this many views",
    })}<div class="ss-actions">${button({ label: "save", type: "submit", name: "action", value: "save", variant: "primary" })}${
      f.passwordHash ? button({ label: "remove password", type: "submit", name: "action", value: "remove_password", variant: "ghost" }) : ""
    }${f.maxViews !== null ? button({ label: "remove limit", type: "submit", name: "action", value: "remove_limit", variant: "ghost" }) : ""}</div>`,
  );
  const makeForm = f.private
    ? `<p class="ss-meta">removes the password and the view limit and moves the file back to the public bucket.</p>${postForm(
        session, `${base}/make-public`, `<div class="ss-actions">${button({ label: "make public", type: "submit", variant: "primary" })}</div>`,
      )}`
    : `<p class="ss-meta">sets a password and moves the file to the private bucket. public links to it stop working.</p>${postForm(
        session, `${base}/make-private`,
        `${field({ label: "password", name: "password", type: "password", required: true, autocomplete: "new-password" })}${field({
          label: "confirm password", name: "password_confirm", type: "password", required: true, autocomplete: "new-password",
        })}<div class="ss-actions">${button({ label: "make private", type: "submit", variant: "primary" })}</div>`,
      )}`;
  return `${notes}<h1>${escapeHtml(f.originalName)}</h1>
<p class="ss-meta"><span>${escapeHtml(f.name)}</span><span>${escapeHtml(f.type)}</span><span>${formatSize(f.size)}</span><span>${f.views} views</span><span>${escapeHtml(accessLabel(f))}</span></p>
<div class="ss-actions">${linkButton({ label: "open", href: f.private ? `${base}/content` : `${env.SHARE_BASE_URL}/view/${encodeURIComponent(f.name)}` })}${linkButton({ label: "back", href: "/dashboard", variant: "ghost" })}</div>
<h2>${f.private ? "make public" : "make private"}</h2>${makeForm}<h2>protection</h2>${form}`;
}

export function renderLinks(session: SessionRow, links: LinkRow[], env: Env, notes = ""): string {
  const rows = links.map((l) => {
    const base = `/dashboard/links/${l.id}`;
    const key = encodeURIComponent(l.vanity ?? l.code);
    return [
      `<a href="${base}">${escapeHtml(l.vanity ?? l.code)}</a> <span class="ss-meta">${escapeHtml(l.code)}</span>`,
      `<span class="ss-orig ss-wide-cell" title="${escapeHtml(l.destination)}">${escapeHtml(l.destination)}</span>`,
      String(l.views),
      escapeHtml(accessLabel(l)),
      rowActions(session, `${env.SHARE_BASE_URL}/go/${key}`, base, `${base}/delete`),
    ];
  });
  const create = postForm(
    session, "/dashboard/links",
    `${field({ label: "destination", name: "destination", type: "url", required: true })}${field({
      label: "vanity (optional)", name: "vanity", hint: "letters, digits, - and _; starts with a letter or digit",
    })}<div class="ss-actions">${button({ label: "create link", type: "submit", variant: "primary" })}</div>`,
  );
  return `${notes}${create}<div class="ss-scroll">${table({
    columns: ["link", "destination", "views", "access", ""], rows, empty: "no links yet",
  })}</div><p class="ss-meta">short links live at ${escapeHtml(env.SHARE_BASE_URL)}/go/&lt;code&gt;</p>`;
}

export function renderLinkDetail(session: SessionRow, env: Env, l: LinkRow, notes = ""): string {
  const base = `/dashboard/links/${l.id}`;
  const form = postForm(
    session, `${base}/protection`,
    `${field({ label: "new password", name: "password", type: "password", autocomplete: "new-password", hint: "leave empty to keep the current one" })}${field({
      label: "view limit", name: "max_views", type: "number", value: l.maxViews === null ? "" : String(l.maxViews),
    })}<div class="ss-actions">${button({ label: "save", type: "submit", name: "action", value: "save", variant: "primary" })}${
      l.passwordHash ? button({ label: "remove password", type: "submit", name: "action", value: "remove_password", variant: "ghost" }) : ""
    }${l.maxViews !== null ? button({ label: "remove limit", type: "submit", name: "action", value: "remove_limit", variant: "ghost" }) : ""}</div>`,
  );
  return `${notes}<h1>${escapeHtml(l.vanity ?? l.code)}</h1>
<p class="ss-meta"><span>${escapeHtml(l.destination)}</span><span>${l.views} views</span><span>${escapeHtml(accessLabel(l))}</span></p>
<div class="ss-actions">${linkButton({ label: "open", href: `${env.SHARE_BASE_URL}/go/${encodeURIComponent(l.vanity ?? l.code)}` })}${linkButton({ label: "back", href: "/dashboard/links", variant: "ghost" })}</div>
<h2>protection</h2>${form}`;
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
