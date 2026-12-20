import { readCookie } from "../auth/session";
import { MAX_PAGE, VIEW_COOKIE, VIEW_COOKIE_MAX_AGE_S } from "../config";
import { DEFAULT_SORT, FIRST_ORDER, parseFileSort, type FileSort, type SortOrder } from "../db/files";

export const FILE_VIEWS = ["list", "grid"] as const;
export type FileView = (typeof FILE_VIEWS)[number];
/** Everything the files page's URL carries. */
export type FileListState = { view: FileView; sort: FileSort; order: SortOrder; q: string; page: number };

const isView = (v: string | null): v is FileView => v === "list" || v === "grid";

/**
 * The files page's state from its request. The view comes from the URL, else the view cookie, else list.
 * `remember` is the view to store in the cookie: set when the URL chose one the cookie does not hold yet.
 */
export function readFileListState(request: Request): { state: FileListState; remember: FileView | null } {
  const p = new URL(request.url).searchParams;
  const fromUrl = p.get("view");
  const fromCookie = readCookie(request, VIEW_COOKIE);
  const view = isView(fromUrl) ? fromUrl : isView(fromCookie) ? fromCookie : "list";
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(p.get("page") ?? "1", 10) || 1));
  return {
    state: { view, ...parseFileSort(p.get("sort"), p.get("order")), q: p.get("q") ?? "", page },
    remember: isView(fromUrl) && fromUrl !== fromCookie ? fromUrl : null,
  };
}

export const viewCookie = (view: FileView): string =>
  `${VIEW_COOKIE}=${view}; Path=/dashboard; Max-Age=${VIEW_COOKIE_MAX_AGE_S}; HttpOnly; Secure; SameSite=Lax`;

export const isDefaultSort = (s: { sort: FileSort; order: SortOrder }): boolean =>
  s.sort === DEFAULT_SORT.sort && s.order === DEFAULT_SORT.order;

/**
 * A files page link: the state with `change` applied. The view is always in it, so a link beats the cookie; the
 * default sort, an empty search and page 1 are left out.
 */
export function filesHref(s: FileListState, change: Partial<FileListState> = {}): string {
  const n = { ...s, ...change };
  const p = new URLSearchParams({ view: n.view });
  if (!isDefaultSort(n)) {
    p.set("sort", n.sort);
    p.set("order", n.order);
  }
  if (n.q) p.set("q", n.q);
  if (n.page > 1) p.set("page", String(n.page));
  return `/dashboard?${p}`;
}

/** Choosing a column: the active one reverses, another starts in its first order. Always back to page 1. */
export const sortChange = (s: FileListState, sort: FileSort): Partial<FileListState> => ({
  sort, order: s.sort === sort ? (s.order === "asc" ? "desc" : "asc") : FIRST_ORDER[sort], page: 1,
});
