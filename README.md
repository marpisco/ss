![ss banner](.github/banner.svg)

# ss

A private, ShareX-compatible screenshot host on Cloudflare Workers. It replaces Zipline.

- `ss.nvld.dev`: dashboard, uploads (`/api/upload`, `/api/user/urls`), sign-in through `auth` (group `ss`). Old share paths
  (`/u /view /go`) answer 301 to `nvld.dev`; `/raw` and `/r` 301 to the file itself.
- `nvld.dev/u/*`, `nvld.dev/view/*`, `nvld.dev/go/*`: the share links, served by the same Worker (zone routes).
  `nvld.dev/ss.css` and `nvld.dev/_design/*` are zone routes too, answered by the Worker's static assets (the share pages'
  styles and fonts). Nothing else on `nvld.dev` reaches the Worker.
- `nvld.dev/<name>`: the public R2 bucket `ss-files` (its custom domain), served by Cloudflare with no Worker. `/` redirects to
  marcopisco.com by a zone rule.
- Files with a password or a view limit live in `ss-private` and are only streamed by the Worker.

TypeScript, D1, two R2 buckets, static assets, an hourly Cron Trigger. Look from `@marpisco/design`.

[![CI](https://github.com/marpisco/ss/actions/workflows/ci.yml/badge.svg)](https://github.com/marpisco/ss/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/github/license/marpisco/ss)](LICENSE)
[![Live](https://img.shields.io/badge/live-ss.nvld.dev-7ee787)](https://ss.nvld.dev)<br>
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/marpisco/ss)

## Run locally

```
bun install
cp .dev.vars.example .dev.vars   # fill in throwaway values
bun run dev
```

`bun run dev/dev-server.ts` starts a fake OIDC issuer for the sign-in flow; `bun dev/seed.ts` seeds local D1 and R2.
Locally, set `PUBLIC_BASE_URL` and `SHARE_BASE_URL` to the same `http://localhost:<port>` in `.dev.vars`: with one host, nothing redirects.
Windows reserves some ports (8787, 8799): pass `--port` to `wrangler dev`.

## Tests

```
bun run typecheck
bun run test          # vitest in workerd with real D1 and R2 semantics
```

## Configuration

Vars (in `wrangler.jsonc`, not secret): `PUBLIC_BASE_URL`, `FILES_BASE_URL`, `SHARE_BASE_URL`, `OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_REDIRECT_URI`, `PURGE_ZONES` (`host-suffix=zoneId,...`).
Secrets (Worker secrets, `.dev.vars` locally): `OIDC_CLIENT_SECRET`, `PURGE_TOKEN` (Cache Purge on both zones),
`UNLOCK_SECRET` (signs the password-unlock and view-grant cookies; at least 32 random bytes; rotating it signs
everyone out of protected files).
Bindings: `DB`, `FILES`, `PRIVATE`, `ASSETS`, `PASSWORD_LIMITER` (Rate Limiting, 5/min per address and target;
IPv6 by /64), `PASSWORD_TARGET_LIMITER` (Rate Limiting, 20/min per file or link).

## Deploy (Workers Builds)

Pushing to `main` deploys production: Cloudflare Workers Builds is connected to this repository (build command `bun install && bun run build`, deploy command `bun run deploy`, root `/`) and reports each build on the commit. There is no deploy job in GitHub Actions. The **Deploy to Cloudflare** button above creates your own copy of the Worker; it works once the repository is public (it is private for now).

## Import from Zipline

```
bun scripts/import-zipline.ts --export <dir> --owner <authUserId> [--remote] [--dry-run]
```

Reads `files.json`, `urls.json` and `files/<name>` from the export, checks every sha256, uploads to R2 and writes D1 rows.
Expired files are skipped; password or view-limited files go to `ss-private` with their argon2 hash. Safe to re-run.
Rows are rejected and listed in the report when a link code or vanity is not routable or collides, or a password hash
is not argon2 within m <= 65536, t <= 10, p <= 4. Every uploaded object is read back and its sha256 compared; a
mismatch gets no row and the run exits non-zero.

## Security

See [SECURITY.md](SECURITY.md). Private vulnerability reporting becomes available when the repository is public.

## Licence

GPL-3.0.
