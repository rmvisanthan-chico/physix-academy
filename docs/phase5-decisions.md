# Phase 5 Decision Log

> Status: **Stages 0–1 of the Phase 5 blueprint complete** (commit `a3430b4`,
> both CI workflows green on 2026-12-17). Stage 2 and later are
> `NOT STARTED` pending owner decisions P5-D3…P5-D12.
> Created: 2026-12-17
> Source blueprint: [`docs/phase5-blueprint.md`](./phase5-blueprint.md), Sections 10–14.
> Companion log: [`docs/phase4b-decisions.md`](./phase4b-decisions.md) — Phase 4B
> is **paused at the end of Stage 1** per the owner directive of 2026-12-17
> ("continue Phase 5 in full; Phase 4 afterwards"). Its gates D2–D17 are
> unchanged and still `PENDING-OWNER`; Phase 5 reuses them where the shared
> cloud foundation is concerned (see cross-references below).

## 1. Purpose and rules

Same rules as the Phase 4B log:

- **No gate is self-approved.** Work beyond an open gate stops until the
  owner records a decision here (directly, or via the ChatGPT PHASE 4 chat,
  mirrored into this log).
- Statuses: `PENDING-OWNER`, `AUTHORIZED` (owner said yes, dated),
  `IN-PROGRESS`, `DONE`, `DECLINED`.
- External actions (Supabase project creation, migrations, public surfaces,
  email, billing) additionally require the matching gate — Phase 4B's, where
  the infrastructure is shared — to be `AUTHORIZED` first.

## 2. Authorization basis recorded so far

| Date       | Event                                                                                                                                                                                                                                                                                                                                                                                                               | Source                          | Effect                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------- |
| 2026-12-17 | ChatGPT PHASE 4 proposal for Phase 5 ("Scale, Intelligence & Ecosystem", 5A–5E) read and adopted as working scope.                                                                                                                                                                                                                                                                                                  | ChatGPT PHASE 4 chat            | Blueprint commissioned.                                                    |
| 2026-12-17 | Owner directive: **"continue phase 5 in full fledge. Start working with phase 5, complete it, and then we go to phase 4."** Interpreted as: Phase 5 stages proceed now; Phase 4B cloud stages, 4C, 4D wait until Phase 5's local stages are done. Phase 4B stays paused at Stage 1 (not declined — its D2–D17 are the shared foundation Phase 5B/5E need). No spending of any kind is authorized by this directive. | Owner (direct message to agent) | P5-D1 accepted; Stages 0–1 `IN-PROGRESS`. Everything else `PENDING-OWNER`. |

If this interpretation is too broad, the owner can say so and the Phase 5
Stage 0/1 commits will be reverted; nothing external was touched.

## 3. Decision register

| ID     | Decision                                                                                                                                                                                | Status                                                                | Owner input needed | Proposed default (from blueprint)                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------ |
| P5-D1  | Accept the Phase 5 blueprint; authorize Stage 0 (blueprint + logs) and Stage 1 (pure local engines + tests, not imported by the app)                                                    | ACCEPTED — Stages 0–1 done (commit `a3430b4`, CI green 2026-12-17)    | No                 | Start Stages 0–1, gate the rest                              |
| P5-D2  | Shared cloud foundation: Phase 5B/5E use the **same** Supabase project as Phase 4B (no second provider)                                                                                 | PENDING-OWNER                                                         | Cross-ref 4B-D2    | Yes; 4B-D2 authorizes it once                                |
| P5-D3  | Teacher accounts: reuse 4B email auth with a `teacher` role; teacher sign-up **invite-only** in v1 (owner adds teachers)                                                                | PENDING-OWNER                                                         | Yes                | Invite-only v1                                               |
| P5-D4  | Classroom age-band matrix: under-13 rejected, 13–17 requires recorded parental consent, 18+ attestation — **stricter matrix enforced in the schema from day one**, independent of 4B-D8 | PENDING-OWNER (blocks classroom enablement until 4B-D8 also resolves) | Yes                | As designed in blueprint §6.1                                |
| P5-D5  | What teachers may see: v1 = counts + k-anonymous topic aggregates; **list of which students completed an assignment: NO in v1** (open question Q5-B1)                                   | PENDING-OWNER                                                         | Yes                | Counts only                                                  |
| P5-D6  | Insights UI on `#/progress` (local-only, anonymous students included) and whether `recommendation()` may consume `freshness` (open question Q5-A1)                                      | PENDING-OWNER                                                         | Yes                | Ship UI; do not change recommendation in Stage 2             |
| P5-D7  | Optional device-local insight snapshot log for longitudinal charts (new device-only key, never synced in v1)                                                                            | PENDING-OWNER                                                         | Yes                | Not built in v1                                              |
| P5-D8  | Add `tools/audit-content.mjs` to CI (extends the Phase 4A quality gate)                                                                                                                 | PENDING-OWNER                                                         | Yes                | Approve; tool-only step                                      |
| P5-D9  | CI hardening: bounded retry for audit remount checks, concurrency-group fix in `simulation-health-audit.yml`, explicit perf budgets                                                     | PENDING-OWNER                                                         | Yes                | Approve (flake observed 2026-12-17, pre-existing class)      |
| P5-D10 | 5E scope: Option A curated read-only pilot vs Option B DECLINED (no free-form UGC in either case)                                                                                       | PENDING-OWNER                                                         | Yes                | Option A only if a concrete resource set is authored; else B |
| P5-D11 | Backups/observability on the shared project (nightly PITR, monthly restore drill, log drains) — inherits 4B-D12 for the Pro upgrade trigger                                             | PENDING-OWNER                                                         | Cross-ref 4B       | Yes, after 4B-D5                                             |
| P5-D12 | Classroom rollout window and teacher-portal surface (after 4B-D13's public-registration decision, not before)                                                                           | PENDING-OWNER — final gate                                            | Yes                | Feature-flag off until then                                  |

## 4. Stage progress

| Stage                                              | Status      | Evidence                                                                                                                                                                                                   |
| -------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P5 Stage 0 — blueprint + decision logs             | DONE        | `docs/phase5-blueprint.md`, this log, 4B log updated with the directive; commit `a3430b4`                                                                                                                  |
| P5 Stage 1 — pure local engines + unit tests       | DONE        | `js/insight/retention.js` (5A), `js/classroom/schema.js` (5B), `js/content/validate.js` (5C) + 3 new suites, 113 tests pass; not imported by the app; commit `a3430b4`, both CI workflows green 2026-12-17 |
| P5 Stage 2 — Insights UI + content validator in CI | NOT STARTED | Gated by P5-D6, P5-D8                                                                                                                                                                                      |
| P5 Stage 3 — CI hardening                          | NOT STARTED | Gated by P5-D9                                                                                                                                                                                             |
| P5 Stage 4 — teacher & classroom app               | NOT STARTED | Requires 4B Stages 2–3 + P5-D3…D5                                                                                                                                                                          |
| P5 Stage 5 — 5E pilot or declined                  | NOT STARTED | Gated by P5-D10                                                                                                                                                                                            |
| P5 Stage 6 — backups/observability                 | NOT STARTED | Gated by P5-D11                                                                                                                                                                                            |

## 5. How the owner records a decision

Say which IDs you are approving (for example "approve P5-D6 and P5-D8") in
chat; the agent records the date and scope here and in the ChatGPT PHASE 4
thread. Declining or deferring is equally valid and stops the related work
immediately.
