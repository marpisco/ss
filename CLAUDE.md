# ss

`AGENTS.md` is a symlink to this file. Edit `CLAUDE.md` only.

A private, ShareX-compatible screenshot host on Cloudflare Workers: dashboard and uploads at https://ss.nvld.dev, share
links on nvld.dev. TypeScript, Bun, D1, two R2 buckets, static assets, an hourly cron. See `README.md` for the routes,
configuration and the Zipline import.

## Commands

- `bun install --frozen-lockfile`, then `bun run design:copy` (copies `@marpisco/design` into `public/_design/`).
- `bun run typecheck` (worker + scripts), `bunx vitest run` (workerd with real D1 and R2), `bunx wrangler deploy --dry-run`.
- `bun run dev` (needs `.dev.vars`, see `.dev.vars.example`).

## Layout

`src/index.ts` entry, `src/router.ts` routing, `src/routes/` handlers, `src/auth/` OIDC sign-in through `auth`,
`src/db/` D1 access, `src/import/` Zipline import, `src/views/` HTML, `src/cron.ts` hourly cleanup, `migrations/`,
`scripts/`, `dev/` local fake issuer and seed, `tests/` vitest.

## Rules

- Deploys: pushing to `main` deploys production through Cloudflare Workers Builds. Run typecheck, tests and the
  dry run first. There is no deploy workflow in GitHub Actions on purpose.
- Caching: best cache rules per path; anything personal or password-protected is `no-store`.
- Secrets (`OIDC_CLIENT_SECRET`, `PURGE_TOKEN`, `UNLOCK_SECRET`) live in Cloudflare or the git-ignored `.dev.vars`.
  Never commit them.
- Look comes from `@marpisco/design` (terminal style, no window chrome). Do not invent styles here.
- Conventional Commits; English only.
