<picture><source media="(max-width: 767px)" srcset=".github/banner-narrow.svg"><img src=".github/banner.svg" alt="ss banner" width="100%"></picture>

# ss

A private, ShareX-compatible screenshot host on Cloudflare Workers. It replaces Zipline.

[![CI](https://github.com/marpisco/ss/actions/workflows/ci.yml/badge.svg)](https://github.com/marpisco/ss/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/github/license/marpisco/ss)](LICENSE)
[![Live](https://img.shields.io/badge/live-ss.nvld.dev-7ee787)](https://ss.nvld.dev)<br>
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/marpisco/ss)

## How it works

One Worker answers up to three roles. They can share one host or live on separate ones.

- **App host:** the dashboard (files, short links, upload tokens, ShareX configs), the upload API (`/api/upload`,
  `/api/user/urls`) and sign-in through any OpenID Connect provider. Only members of the `ss` group get in.
- **Share host:** the links people open. `/view/<name>` shows a file, `/u/<name>` leads to it, `/go/<code>` is a short
  link. On its own host the Worker answers nothing else.
- **Files:** the bytes of public files, at `/<name>`. Either an R2 public bucket on its own custom domain serves them with
  no Worker at all, or, when no files host is set, the Worker streams them itself.

Files with a password or a view limit live in a second, private bucket and are only ever streamed by the Worker, with
no caching. Public view pages are cached at the edge, and deleting or protecting a file purges them. An hourly job removes
expired files and unfinished uploads, settles protection moves that stopped half-way, and retries purges that failed. Every response carries `noindex`.

The dashboard sends files over 64 MiB in chunks, up to 625 GiB each. ShareX and `/api/upload` send one request per
file, so they stop at 100 MB: Cloudflare caps a request body.

TypeScript, D1, two R2 buckets, static assets and a Cron Trigger. The look comes from `@marpisco/design`.

## Make it yours

### 1. Deploy

Press **Deploy to Cloudflare** above. It copies the repository to your account, creates the D1 database and both R2
buckets (named after your Worker), applies the D1 migrations and deploys to `*.workers.dev`. It asks for the secrets in
`.dev.vars.example`:

- `OIDC_CLIENT_SECRET`: this app's client secret at your sign-in provider.
- `UNLOCK_SECRET`: at least 32 random bytes (`openssl rand -base64 48`). It signs the cookies of unlocked files.
  Rotating it locks everyone out of protected files again.
- `PURGE_TOKEN`: an API token with Cache Purge on your zones. Unused until you set `PURGE_ZONES`.

From a clone, `bun install`, then `bun run deploy` does the same: `wrangler deploy` creates the resources, then the
migrations run against them.

Out of the box everything runs on the one `workers.dev` host: the URLs default to the address of the request, the Worker
serves the files, and there is nothing to purge.

### 2. Set your domains

Add your own instance as a named environment in `wrangler.jsonc` (the file has one as an example) and deploy it with
`--env <name>`. In Workers Builds that is the deploy command
`bunx wrangler d1 migrations apply DB --remote --env <name> && bunx wrangler deploy --env <name>`.

| Var | What it is | Unset |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | the app host, e.g. `https://app.example` | the request's origin |
| `SHARE_BASE_URL` | the share host for `/view`, `/u` and `/go` links | the request's origin |
| `FILES_BASE_URL` | where public files are served | the share host, served by the Worker |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_REDIRECT_URI` | sign-in (see below) | no sign-in; callback on the app host |
| `PURGE_ZONES` | `host-suffix=zoneId,...`: the zones whose cache is purged | no purge |

Typical setups:

- **One host.** Give the Worker a custom domain and leave the URL vars empty.
- **Separate share host.** Route only the share paths of that host to the Worker (`/u/*`, `/view/*`, `/go/*`), plus its
  page assets (`/ss.css`, `/_design/*`). Set `SHARE_BASE_URL`.
- **Files on R2.** Connect a custom domain to the public bucket, set `FILES_BASE_URL` to it, and set `PURGE_ZONES` and
  `PURGE_TOKEN` so deletes clear the cache. Uploads already carry a one-day `Cache-Control`. Add `noindex`,
  `Content-Security-Policy: sandbox` and `nosniff` with a Response Header Transform Rule, as the Worker does when it
  serves the files itself. The share host and the files host can be the same domain: the Worker routes take the share
  paths and the bucket answers the rest.

The Worker never redirects old URLs. To keep old link formats working, add Cloudflare redirect rules (Rules >
Redirect Rules, wildcard pattern, 301, preserve query string) on the zone, for example:

- share links that used to live on the app host:
  `http*://app.example/view/*` to `https://share.example/view/${2}`, and the same for `/u/*` and `/go/*`;
- Zipline's raw links: `http*://app.example/raw/*` and `http*://app.example/r/*` to `https://files.example/${2}`;
- the bare share host, where the Worker answers nothing: `/` to a page of your choice.

Limit them to `GET` and `HEAD` with a custom filter expression if anything still posts to the old paths.

### 3. Sign in

ss signs in through any OpenID Connect provider with the authorization code flow and PKCE, for example
[auth](https://github.com/marpisco/auth). Register a client there with the redirect URI `<app host>/auth/callback`,
then set `OIDC_ISSUER` (the issuer URL), `OIDC_CLIENT_ID` (`ss` by default) and the `OIDC_CLIENT_SECRET` secret. The
ID token must carry a `groups` claim that contains `ss`. Sign in at `/auth/login`, open **tokens**, and download the
ShareX configs from the dashboard.

ss is built for one person. The `ss` group is checked only at sign-in: upload tokens do not expire and a dashboard
session lasts 7 days, so removing someone from the group does not stop a token or session they already have, and their
files and short links stay up. To cut someone off, also revoke their tokens and sessions in D1, where `<sub>` is their
user id at the provider (add `--env <name>` for a named environment):

```
bunx wrangler d1 execute DB --remote --command "UPDATE upload_tokens SET revoked_at = unixepoch() * 1000 WHERE owner_id = '<sub>' AND revoked_at IS NULL; DELETE FROM sessions WHERE owner_id = '<sub>';"
```

### 4. Restyle

- **Tokens:** edit `theme.css`. It is loaded after the design CSS on every page and is empty by default. Override the
  design tokens (`--bg`, `--text`, `--accent`, `--font-mono` and the rest are listed in it). `bun run build` publishes it.
- **Everything:** fork [`@marpisco/design`](https://github.com/marpisco/design) and point the `@marpisco/design`
  dependency in `package.json` at your fork.

## Branch previews

The example environment also has a `previews` block: what `wrangler preview` binds for a branch, in place of the live
resources (its own D1 database, buckets, rate limiters and vars), so a preview never touches live data. A binding added
to the environment must be added there too. To migrate the test database and publish a preview, with `env.preview` naming
that database:

```
bunx wrangler d1 migrations apply DB --remote --env preview && bunx wrangler preview --env <name> --name preview
```

`bun run seed:preview` adds test data to the preview database and buckets (run it after the migrations), owned by
`SEED_OWNER_ID` or by whoever signed in to the preview last.

A preview also needs its own domain (a route with `previews_enabled`) or `preview_urls`, and its own secrets.

## Run locally

```
bun install
cp .dev.vars.example .dev.vars   # throwaway values
bun run dev -- --port 18788
```

The top-level config has no routes, so `wrangler dev` keeps the browser's `Host` and `Origin`: with the URL vars unset,
everything runs on `http://localhost:18788` and dashboard forms pass the same-origin check. For sign-in,
`bun run dev/dev-server.ts` starts a fake OIDC issuer on port 18790 (set `OIDC_ISSUER=http://localhost:18790` in
`.dev.vars`), and `bun dev/seed.ts` seeds the local D1 and R2. Windows reserves some ports (8787, 8799), hence `--port`.

Running a config with routes locally (an environment with `--env`) makes `wrangler dev` rewrite `Host` and `Origin` to
the first route, and dashboard posts are refused. Serve it as its own upstream instead:
`wrangler dev --env <name> --port 18788 --local-upstream localhost:18788 --upstream-protocol http`, with the URL vars
pointing at `http://localhost:18788` in `.dev.vars`.

## Tests

```
bun run typecheck
bun run test          # vitest in workerd with real D1 and R2 semantics
bunx wrangler deploy --dry-run
```

## Configuration

Vars: see the table above. Secrets (Worker secrets, `.dev.vars` locally): `OIDC_CLIENT_SECRET`, `UNLOCK_SECRET`,
`PURGE_TOKEN`. Bindings: `DB` (D1), `FILES` (public R2 bucket), `PRIVATE` (private R2 bucket), `ASSETS`,
`PASSWORD_LIMITER` (Rate Limiting, 5 a minute per address and target, IPv6 by /64) and `PASSWORD_TARGET_LIMITER`
(20 a minute per file or link).

## Import from Zipline

```
bun scripts/import-zipline.ts --export <dir> --owner <authUserId> [--remote] [--env <name>] [--dry-run] [--include-missing]
```

Reads `files.json`, `urls.json` and `files/<name>` from the export, checks every sha256, uploads to R2 and writes D1 rows.
`--env` targets an instance in a named environment. Remotely the buckets are `ss-files` and `ss-private`, the names a
Worker called `ss` gets. Expired files are skipped. Password or view-limited files go to the private bucket with their
argon2 hash. Rows are rejected and listed in the report when a link code or vanity is not routable or
collides, or a password hash is not argon2 within m <= 65536, t <= 10, p <= 4. Every uploaded object is read back and
its sha256 compared; a mismatch gets no row and the run exits non-zero.

Re-running reads the target's rows first and follows them, not the export. A file or link that already has a row is
left exactly as ss has it: nothing is uploaded or written for it, so a file protected since stays only in the private
bucket and a dashboard upload of the same name is not overwritten. D1 keeps no trace of deleted rows, so once any export
name has a row, names without one (deleted in ss since, or not imported the first time, e.g. after a sha256 mismatch)
are skipped and listed, and the run exits non-zero; `--include-missing` imports them, which brings back anything deleted
since the first run. If every export name has been deleted in ss, nothing marks the run as a re-run: it counts as a first
run and imports everything again. `--dry-run` reads the rows too and lists what a re-run would skip.

## Security

See [SECURITY.md](SECURITY.md). Private vulnerability reporting becomes available when the repository is public.

## Licence

GPL-3.0.
