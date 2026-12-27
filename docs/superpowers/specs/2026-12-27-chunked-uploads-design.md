# Chunked dashboard uploads: design

Status: approved 2026-12-27.

## Why

The dashboard refuses files over 100 MiB. The cap is Cloudflare's: a request body may be at most 100 MB on the Free and
Pro plans and 200 MB on Business. It follows the zone's plan, so no Worker setting lifts it. Backups and recordings are
often larger.

## Goals

- Upload files far larger than one request allows from the dashboard, with one progress bar per file.
- A dropped connection costs one chunk, not the whole file.
- Password and view-limit uploads still never touch the public bucket.

## Non-goals

- ShareX and `/api/upload`: ShareX sends one raw body, so they stay at 100 MiB.
- Resuming after the page is closed or reloaded. Parallel chunks. A storage quota.

## Limits

| What | Value | Why |
| --- | --- | --- |
| Chunk | 64 MiB | under the request cap; R2 wants 5 MiB or more, all equal except the last |
| Chunks per file | 10,000 | R2 |
| File | 625 GiB | the two above multiplied |
| Unfinished multipart upload | 7 days | R2 aborts it by itself |

## Approaches

1. **R2 multipart upload through the Worker (chosen).** R2 joins the chunks; the Worker only streams each one. Reuses the
   session, CSRF check and buckets.
2. **Presigned URLs, browser straight to R2.** Larger chunks, but needs R2 access keys, a CORS policy per bucket and a CSP
   exception. Not worth it at these sizes.
3. **Store chunks as objects and join them in the Worker.** Rewrites every byte and rebuilds what multipart already does.

## Behaviour

- Up to 64 MiB: the current single request. Larger: start, one request per chunk in order, finish.
- All four requests are `POST` under `/dashboard/upload`, need the session, `X-CSRF-Token` and the app `Origin`, and answer
  JSON with `no-store`.
- The server fixes name, type, bucket and total size at the start, and checks every chunk's length against them.
- The upload id stays in D1 and is never sent to the browser.
- A chunk that fails on the network, with 408, 429 or 5xx is tried 5 times in total, waiting 1, 2, 4 and 8 seconds. Any other
  error ends that file, and the page asks the server to drop the upload.
- Finish can be repeated: when the first answer was lost, the second returns the same file and never deletes it.
- The hourly job removes an unfinished upload one hour after its **last chunk**, not after its start. It aborts the
  multipart upload too, so its chunks stop taking up storage.
- A public/private switch copies the object between buckets. One `put` takes at most 5 GiB, so larger objects are copied as
  a multipart upload in 4 GiB ranges.
- Sizes of 1 GiB or more are shown in GiB.

## Data

Migration `0005`: `files.upload_id TEXT` (set while a multipart upload is open) and `files.last_part_at INTEGER` (ms).
`files.size` holds the declared size while the row is pending.
