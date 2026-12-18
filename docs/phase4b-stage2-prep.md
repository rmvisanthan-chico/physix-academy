# Phase 4B Stage 2 — Local Backend Preparation

> Status: **PREP ONLY.** These files are authored but applied nowhere. Nothing
> is installed, no external action has occurred, nothing is deployed. The owner
> checkpoint is the tooling installation itself (consultation of 2026-12-18,
> item 4: "PREPARE; owner checkpoint for system installation").

## What Stage 2 will do (when unpaused)

Per [`phase4b-blueprint.md`](./phase4b-blueprint.md): a LOCAL Supabase stack
with the sync schema, RLS, the two progress RPCs, the delete-account Edge
Function, and authorization integration tests against it. No production
project is involved at any point in Stage 2.

## What is prepared (2026-12-18)

| File                                         | Contents                                                                                                                                                                        | Blueprint refs    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `supabase/migrations/0001_init.sql`          | `user_progress` + `progress_revisions`, RLS own-row policies, deny-by-default grants                                                                                            | §7.2, §7.3, §7.5  |
| `supabase/migrations/0002_progress_rpc.sql`  | `create_progress` + `sync_progress` — SECURITY DEFINER, empty search_path, fully-qualified names, allowlist/hash/size validation, conflict-on-stale-base, bounded archive prune | §7.4, §7.6, §18.3 |
| `supabase/functions/delete-account/index.ts` | Hard-delete Edge Function: JWT verified via `getUser`, `{confirm:"DELETE"}` body, generic errors, no PII in logs                                                                | §8.4, §18.3E      |
| `tests/integration/authz.test.mjs`           | 12 authorization invariants (anon denied, cross-user RLS, RPC validation, never-overwrite, conflict, archive budget)                                                            | §9.2              |
| `tests/integration/delete-account.test.mjs`  | 5 deletion-flow checks (405/401/400 paths, cascade, token invalidation)                                                                                                         | §18.3E            |

The section allowlist in the SQL mirrors `SECTION_KEYS` in
`js/sync/sync-schema.js` — the two lists must change together (noted in both
files).

**Deliberately NOT included:** classroom tables (Phase 5B). The age-band
policy is provisional until 4B-D8 is decided (`docs/phase5-blueprint.md` §2.5
and §6.1; `docs/phase5-decisions.md` P5-D4). `js/classroom/schema.js` is the
shape they will be written against when that gate opens.

## Owner checkpoint — tooling to install (nothing installed yet)

- **Docker Desktop for Windows** — the local Supabase stack runs on Docker.
- **Supabase CLI** — pinned at install time; record the exact version here:
  `________` (blueprint: pinned so upgrades are deliberate commits).

These are developer tooling only: no `package.json` change, no app dependency,
no production impact.

## Commands once approved (run from the repo root)

```text
supabase init                            # creates supabase/config.toml; keep supabase/.temp/ out of git
supabase start                           # local stack via Docker
supabase db reset                        # applies supabase/migrations
supabase functions serve delete-account  # separate terminal; note the port it prints
node --test tests/integration/authz.test.mjs tests/integration/delete-account.test.mjs
```

Test environment: `SUPABASE_URL` + keys — the LOCAL defaults printed by
`supabase status`. These are demo keys and safe to use locally; hosted
secrets never enter the repo or CI. `SUPABASE_FUNCTIONS_URL` overrides the
functions base URL when `functions serve` runs on its own port.

## Stage 2 verification checklist

- [ ] Migrations apply cleanly on a fresh stack (`supabase db reset`, no errors)
- [ ] All authz tests pass; assertions tightened against real platform behaviour
- [ ] Delete-account tests pass, including the deleted-token retry returning 401
- [ ] Supabase DB linter / Security Advisor: warnings cleared or explicitly justified (§7.5)
- [ ] RLS smoke: anon denied everywhere; user A cannot see user B's rows
- [ ] Archive budget: 20-row prune demonstrated by the integration test

## Open items for the first Stage 2 run

1. Exact status-code mapping (PostgREST permission-denied → 401/403; auth
   admin responses) — tests are written to the documented contract and must be
   tightened on first run.
2. `supabase functions serve` local port/routing vs the gateway route —
   `SUPABASE_FUNCTIONS_URL` exists for this; confirm and record.
3. The delete-error not-found heuristic (401 vs 500) needs verification
   against the real admin API; the platform may expose a structured code.
4. Vercel serves the repo as authored: `supabase/*.sql` and the function
   source are fetchable. They contain no secrets (schema and logic only; the
   secret key is runtime-injected). If desired, a path-block can be added at
   the D7 CSP step — not done now (production config is gated).
5. The `jsr:@supabase/supabase-js@2` import in the Edge Function is a major
   floor, not a pin; pin the exact version at deploy time.

## Hard stops (unchanged)

- No hosted project, no migrations applied anywhere, no deployment, no
  registration — gated by 4B-D2/D5/D13.
- No spending of any kind.
