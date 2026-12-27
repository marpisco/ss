# Worker Previews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A preview on a custom domain for every branch of ss, auth, conner and stats.

**Architecture:** Configuration only. A production deploy registers a preview-only custom domain; Workers Builds runs `wrangler preview` on other branches with the bindings in the `previews` block.

**Tech Stack:** Wrangler 4.135 or later, Workers Builds, D1, R2, KV, Durable Objects.

**Spec:** `docs/superpowers/specs/2026-12-27-worker-previews-design.md` in `marpisco/ss`

## Global Constraints

- No production ID, bucket or URL inside a `previews` or `env.preview` block. No change to what production deploys, other than the added preview domain.
- Only whole-line comments in `wrangler.jsonc` in ss and auth, none in stats: tests parse the file.
- One branch and one pull request per repository. English, Conventional Commits.

## Review Focus

- The migration command aimed at the live database: it must use `--env preview` (every task's test compares the IDs).
- auth request URLs in preview logs: setup tokens must stay out, so `invocation_logs` and traces are off in previews too (Task 2).
- A new production binding forgotten in `previews`: the test compares binding names (every task).

---

The route added to each Worker is `{ "pattern": "<host>", "custom_domain": true, "enabled": false, "previews_enabled": true }`.

### Task 1: ss

**Files:** `wrangler.jsonc`, `tests/config.test.ts`, `README.md`, `CLAUDE.md`

- [ ] Test: `env.production.previews` binds the same names as production for D1, R2, rate limits and vars, with no production ID; `env.preview.d1_databases` equals the previews one; the preview domain is preview-only. See it fail.
- [ ] `env.production`: route `ss-preview.nvld.dev`, and `previews` with D1 `ss-preview` (`22c49db9-6420-4df3-9b2c-30ccbceebf6a`), R2 `ss-files-preview` and `ss-private-preview`, limiters `1101` and `1102` at production's limits, `limits.cpu_ms` 1000, and the template's vars with `OIDC_ISSUER` `https://auth.marcopisco.com` and `OIDC_CLIENT_ID` `ss-preview`.
- [ ] `env.preview`: the same D1 with `migrations_dir`, name `ss-preview`.
- [ ] Preview command, documented in `CLAUDE.md`: `bunx wrangler d1 migrations apply DB --remote --env preview && bunx wrangler preview --env production --name preview`.

### Task 2: auth

**Files:** `wrangler.jsonc`, `test/config.test.ts`, `CLAUDE.md`

- [ ] The same tests, plus: `previews.observability` equals the top-level one.
- [ ] `env.production`: route `auth-preview.marcopisco.com`; `previews` with D1 `auth-preview` (`2ae50380-ec62-464b-a5fe-678ee3c426ed`), limiters `2101` and `2102`, `limits`, `observability`, empty vars. `env.preview`: that D1 and empty vars, so the operator scripts accept `--env preview`.
- [ ] Command: `bunx wrangler d1 migrations apply DB --remote --env preview && bunx wrangler preview --env production`.

### Task 3: conner

**Files:** `wrangler.jsonc`, `CLAUDE.md`

- [ ] Top level: route `conner-preview.nvld.dev`; `previews` with D1 `conner-preview` (`d693532b-a82e-4de0-8093-6d22ada0d19d`), the `ROOM` Durable Object and limiter `2201`. `env.preview`: that D1.
- [ ] Production commands gain `--env=""` nowhere: Wrangler only warns that an environment exists.
- [ ] Command: `npx wrangler d1 migrations apply DB --remote --env preview && npx wrangler preview`.
- [ ] No test suite: check with `npm run build`.

### Task 4: stats

**Files:** `wrangler.jsonc`, `tests/config.test.ts`, `CLAUDE.md`

- [ ] The same tests. `env.production`: route `stats-preview.marcopisco.com`; `previews` with KV `1a417c7803394f70b6508d60040964fe`, `limits`, and `ALLOWED_ORIGINS` empty.
- [ ] Command: `bunx wrangler preview --env production`.

### Task 5: Roll out

- [ ] Merge, so the production deploys register the preview domains. Check production still answers.
- [ ] A person sets the secrets and switches ss, auth and conner in the dashboard. Set the preview commands above.
- [ ] Push a branch to each and open its preview.
