# Chunked Dashboard Uploads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dashboard uploads of up to 625 GiB, sent in 64 MiB chunks.

**Architecture:** The dashboard script splits files over 64 MiB. The Worker streams each chunk into an R2 multipart upload whose id is kept on the pending `files` row, and R2 joins them. The hourly sweep and the bucket-to-bucket copy learn about multipart.

**Tech Stack:** TypeScript, Cloudflare Workers, R2 multipart API, D1, vitest in workerd, plain browser JavaScript.

**Spec:** `docs/superpowers/specs/2026-12-27-chunked-uploads-design.md`

## Global Constraints

- Chunk 64 MiB, at most 10,000 chunks, file cap 625 GiB. `/api/upload` and `/dashboard/upload` keep their 100 MiB cap.
- Every new route: session (401 `signed_out` as JSON), `hasCsrfHeader` (403 `refused`), JSON, `no-store`.
- The R2 upload id never leaves the server. Stream chunks; never buffer one.
- No new dependencies or bindings. English, compact style of the surrounding code.
- The implementation is one commit, separate from the spec and plan commits.

## Review Focus

- Finish sent twice because the first answer was lost: same answer, file intact (Task 2).
- A long upload when the hourly job runs: a recent chunk keeps it alive (Task 2).
- Another user's upload name in a chunk, finish or abort request: 404, nothing changed (Task 2).
- Finish with a chunk missing: refused, no file listed (Task 2).
- Abort on a file that is already finished: the file survives (Task 2).

---

### Task 1: Sizes, config and large copies

**Files:** create `src/lib/format.ts`; modify `src/config.ts`, `src/views/dashboard.ts`, `src/views/view.ts`, `src/lib/protection.ts`; test `tests/format.test.ts`, `tests/move-race.test.ts`.

**Interfaces, produces:**
- `formatSize(n: number): string` in `src/lib/format.ts`, replacing both private copies. New: from 1 GiB, `(n / 1073741824).toFixed(1) + " GiB"`.
- `config.ts`: `UPLOAD_PART_BYTES = 64 * 1024 * 1024`, `MAX_UPLOAD_PARTS = 10_000`, `MAX_CHUNKED_BYTES = UPLOAD_PART_BYTES * MAX_UPLOAD_PARTS`, `MAX_SINGLE_PUT_BYTES = 5 * 1024 ** 3`, `COPY_PART_BYTES = 4 * 1024 ** 3`.
- `copyObject(from, to, name, cacheControl?, limits = { single: MAX_SINGLE_PUT_BYTES, part: COPY_PART_BYTES }): Promise<void>`, now exported.

- [x] Test `formatSize`: 512 → `512 B`, 1536 → `1.5 KiB`, 55574528 → `53.0 MiB`, 1073741823 → `1024.0 MiB`, 5368709120 → `5.0 GiB`.
- [x] Test `copyObject` with an 11 MiB object and limits `{ single: 5 MiB, part: 5 MiB }`: same bytes, content type, disposition and given cache control in the target, and its etag ends in `-3`. With `uploadPart` failing: it rejects, `abort` was called, and the source is intact.
- [x] Run both, see them fail, implement, see them pass. Over `limits.single`, copy with `from.get(name, { range })` into `uploadPart`; abort on error.

### Task 2: Chunked upload on the server

**Files:** create `migrations/0005_files_chunked_upload.sql`, `src/routes/chunkedUpload.ts`; modify `src/db/files.ts`, `src/routes/upload.ts`, `src/routes/dashboard.ts`, `src/cron.ts`; test `tests/chunked-upload.test.ts`, `tests/cron.test.ts`.

**Interfaces, produces:**

| Request | Input | 200 | Errors |
| --- | --- | --- | --- |
| `POST /dashboard/upload/start` | `X-Filename`, `X-Upload-Size`, optional `X-Protected: 1` | `{ name, partBytes, parts }` | 400 `bad_size`, `empty_file`, `bad_protected_header`; 413 `too_large`; 503 `name_unavailable`; 500 `upload_failed` |
| `POST /dashboard/upload/part?name=&part=` | raw chunk, `Content-Length` | `{ etag }` | 400 `bad_part` (number or length); 404 `upload_gone`; 500 `upload_failed` |
| `POST /dashboard/upload/finish?name=` | JSON `{ etags: string[] }` in chunk order | `{ name, url, private }`, as the single upload | 400 `bad_parts`; 404 `upload_gone`; 500 `upload_failed` |
| `POST /dashboard/upload/abort?name=` | none | `{ aborted: boolean }` | none |

- `db/files.ts`: `FileRow.uploadId: string | null`; `setUpload(db, name, uploadId, size, now)`; `touchUpload(db, name, ownerId, now): Promise<FileRow | null>`, one `UPDATE … RETURNING *` that needs pending, owned, not busy and `upload_id` set; `claimUpload(db, name, ownerId, now): Promise<FileRow | null>`, the same conditions, setting `busy_since`; `markReady` also clears `upload_id` and `last_part_at`. `listStalePending` and `claimStalePending` compare `COALESCE(last_part_at, created_at)`.
- `routes/upload.ts`: share the name, type and row reservation and the R2 metadata between `storeUpload` and the start route instead of copying them.
- `chunkedUpload.ts`: `handleChunkedUpload(step, request, url, session, env)`, and `discardUpload(env, file)`, which aborts the multipart upload, deletes the object and then the row. The caller must hold the row busy. The hourly sweep uses it as well.

Finish: if `complete()` throws, look at the object. If it is there with the declared size, carry on (an earlier finish did it); otherwise answer 500 `upload_failed`, which the page retries, and leave the row for an abort or the sweep. A wrong number of etags or a wrong final size is 400 `bad_parts`. If `markReady` refuses, delete the object only when the row is gone or still pending. An owned row that is already ready answers 200.

- [x] Tests, one each: full round trip of 64 MiB + 5 bytes with identical bytes at the seam, type, disposition and cache header; protected upload lands only in `PRIVATE` with no cache header and is sealed; every refusal in the table; no session, bad CSRF, wrong origin and GET on all four routes; the start answer contains no upload id; every line of Review Focus.
- [x] Cron test: a row created 2 hours ago with a chunk 10 minutes ago stays; with the last chunk 61 minutes ago the row goes and the multipart upload is aborted (a later `uploadPart` rejects).
- [x] Run, see them fail, implement, see them pass.

### Task 3: The page

**Files:** modify `public/ss-upload.js`, `src/views/dashboard.ts`, `README.md`; test `tests/dashboard-upload.test.ts`; browser check.

- Form: `data-max-bytes="671088640000"`, `data-part-bytes="67108864"`, hint `up to 625 GiB each`. Too-large message: `too large, the limit is 625 GiB`, taken from the hint's number, not written twice.
- Files up to `data-part-bytes` use the current request. Larger ones start, send chunks in order with `file.slice`, then finish. Start is not retried; chunks and finish are, as the spec says. While waiting, the status reads `connection problem, retrying`. Progress is bytes sent of the whole file, 100% only at the end, then `finishing`.
- `upload_gone` reads `the upload expired, start it again`.
- README: a short note that dashboard uploads are chunked up to 625 GiB, and ShareX stays at 100 MB per request because of Cloudflare's cap.

- [x] Update the form test, run it, implement.
- [x] In Chromium against `wrangler dev`: upload a file over 128 MiB (3 chunks), with one chunk failing once. It finishes, the stored hash matches, and the progress never goes back past the failed chunk.
- [x] `bun run typecheck`, `bunx vitest run`, both `wrangler deploy --dry-run` commands.
- [x] Commit `feat(upload): send large dashboard files in chunks`.
