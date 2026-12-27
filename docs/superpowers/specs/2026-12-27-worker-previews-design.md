# Worker Previews for ss, auth, conner and stats: design

Status: approved 2026-12-27. Covers four repositories; this copy is the shared one.

## Why

A branch could only be tried on live hosts by merging it. Every push to a branch should build and answer on a real domain,
without touching production data.

## Goals

- Each pull request gets a working URL on a custom domain, posted by Workers Builds.
- Previews never read or write production D1, R2, KV or Durable Object data.
- Production deploys, routes and settings stay as they are.

## Non-goals

- The Workers in the Scala Studios and LunarLabs accounts, `guild-media` and `rough-dawn-b7d2`.
- Cron Triggers: Cloudflare runs them for production only.
- One database per branch. All previews of a Worker share its test data.

## Hosts

| Worker | URL | Test data |
| --- | --- | --- |
| ss | `preview.ss-preview.nvld.dev` | D1 `ss-preview`, R2 `ss-files-preview` and `ss-private-preview` |
| conner | `<branch>.conner-preview.nvld.dev/conner/` | D1 `conner-preview`; a Durable Object namespace per preview |
| auth | `<branch>.auth-preview.marcopisco.com` | D1 `auth-preview`, its own signing key |
| stats | `<branch>.stats-preview.marcopisco.com/wakatime` | KV `stats-preview`, seeded once from production |

The hosts sit one level below the zone, so Cloudflare's certificate covers the names under them. `workers.dev` stays off.

ss has one fixed preview name because `auth` compares redirect URIs exactly: a name per branch would need a registration per
branch. The last branch pushed is the one served.

## Approaches

1. **`wrangler preview` with a `previews` block (chosen).** Cloudflare's own branch previews, on a custom domain.
2. **A separate staging Worker per project.** One more Worker and deploy path each, and no URL per branch.
3. **Aliased version URLs.** They run with production bindings, so a test upload would land in the live bucket.

## Behaviour

- `previews` sits in the block production deploys from (`env.production`, or the top level in conner). Bindings are not
  inherited, so test IDs are listed there.
- `env.preview` names the test database for migrations and operator scripts. It is never deployed.
- ss and auth leave the URL vars empty in previews: each works out its address from the request.
- ss signs in through production `auth` as the client `ss-preview`, with its own secret.
- Rate limiters use their own namespaces.
- Preview URLs are public. ss and auth still need a sign-in.

## Needs a person

Secrets, the `ss-preview` client in `auth`, and switching ss, auth and conner to Worker Previews in the dashboard, which
cannot be undone. stats has been switched already.
