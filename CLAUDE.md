# ss

`AGENTS.md` is a symlink to this file. Edit `CLAUDE.md` only.

A private, ShareX-compatible screenshot host on Cloudflare Workers: dashboard and uploads at https://ss.nvld.dev, share
links on nvld.dev. TypeScript, Bun, D1, two R2 buckets, static assets, an hourly cron. See `README.md` for the routes,
configuration and the Zipline import.

## Commands

- `bun install --frozen-lockfile`, then `bun run design:copy` (copies `@marpisco/design` into `public/_design/`).
- `bun run typecheck` (worker + scripts), `bunx vitest run` (workerd with real D1 and R2), `bunx wrangler deploy --dry-run`
  and `bunx wrangler deploy --dry-run --env production`.
- `bun run dev` (needs `.dev.vars`, see `.dev.vars.example`).

## Layout

`src/index.ts` entry, `src/router.ts` routing, `src/routes/` handlers, `src/auth/` OIDC sign-in through `auth`,
`src/db/` D1 access, `src/import/` Zipline import, `src/views/` HTML, `src/cron.ts` hourly cleanup, `migrations/`,
`scripts/`, `dev/` local fake issuer and seed, `tests/` vitest.

## Rules

- Deploys: pushing to `main` deploys production through Cloudflare Workers Builds, with `--env production` on the
  migration and deploy commands. Run typecheck, tests and both dry runs first. There is no deploy workflow in GitHub
  Actions on purpose.
- `wrangler.jsonc`: the top level is the generic template (no routes, no resource IDs, empty vars) that the Deploy
  button uses; the live instance is `env.production`. Bindings, vars and routes are not inherited, so a binding added at
  the top level must be added to `env.production` too.
- Previews: `preview-ss.nvld.workers.dev` (one fixed name for sign-in, so the last branch pushed is served). Workers Builds builds every pushed branch and comments the link on
  the pull request. Its preview commands, kept in the Cloudflare settings, skip forks and Dependabot, and
  `SKIP_DEPENDENCY_INSTALL=1` there stops their code from running first: keep both, since builds hold a token that can
  change production. Published with
  `bunx wrangler d1 migrations apply DB --remote --env preview && bun run seed:preview && bunx wrangler preview --env production --name preview`.
  `seed:preview` adds what is missing of the test data (`--local`, `--dry-run`), owned by the build variable
  `SEED_OWNER_ID` (a `usr_` id), else whoever signed in to the preview last.
  Test data only: D1 `ss-preview`, R2 `ss-files-preview` and `ss-private-preview`, sign-in client `ss-preview` at `auth`.
  Secrets `OIDC_CLIENT_SECRET`, `UNLOCK_SECRET` and `PURGE_TOKEN` are set with
  `wrangler preview base-config secret put <NAME> --env production`. A new binding must be added to `previews` too;
  `env.preview` is only for migrations and scripts, never deployed.
- URL moves (old hosts, old paths) are Cloudflare redirect rules, never Worker code. README stays generic: no instance
  URLs in its prose.
- Caching: best cache rules per path; anything personal or password-protected is `no-store`.
- Secrets (`OIDC_CLIENT_SECRET`, `PURGE_TOKEN`, `UNLOCK_SECRET`) live in Cloudflare or the git-ignored `.dev.vars`.
  Never commit them.
- Look comes from `@marpisco/design` (terminal style, no window chrome). Do not invent styles here.
- Conventional Commits; English only.
