# Phase 4B Decision Log

> Status: **Stage 0 of the Phase 4B blueprint (docs only)**
> Created: 2026-12-17
> Source blueprint: [`docs/phase4b-blueprint.md`](./phase4b-blueprint.md) (commit `087daa2`), Section 28.6 decisions D1–D17.

## 1. Purpose and rules

This file is the single owner-approval register for Phase 4B. Every gate from blueprint Section 28.6 is tracked here with a status. Rules:

- **No gate is self-approved.** Work beyond an open gate stops until the owner records a decision here (directly or via the ChatGPT PHASE 4 chat, which is mirrored into this log).
- Statuses: `PENDING-OWNER` (waiting), `AUTHORIZED` (owner said yes, dated), `IN-PROGRESS`, `DONE`, `DECLINED`.
- External actions (project creation, migrations on a hosted project, billing, env changes, registration, deployment) additionally require the matching gate below to be `AUTHORIZED` before execution.

## 2. Authorization basis recorded so far

| Date       | Event                                                                                                                                                                                                                                                     | Source                          | Effect                                                                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-16 | Phase 4B blueprint commissioned (blueprint only, no implementation).                                                                                                                                                                                      | Owner via ChatGPT PHASE 4 chat  | Blueprint prepared; STOP recorded.                                                                                                                               |
| 2026-12-17 | Blueprint committed as `087daa2`, CI green, reported to ChatGPT. ChatGPT verdict: blueprint ready for owner review; recommended 7-gate staged approval.                                                                                                   | Agent + ChatGPT                 | No authorization change.                                                                                                                                         |
| 2026-12-17 | Owner instruction: **"continue"** (after receiving the blueprint summary and the STOP notice). Interpreted per blueprint D1's proposed default: authorize **Stage 0 (decision log, legal drafts)** and **Stage 1 (pure sync modules + unit tests)** only. | Owner (direct message to agent) | Stages 0–1 `IN-PROGRESS`. D2–D17 remain `PENDING-OWNER`. Rollback: revert the Stage 0/1 commits; zero user impact (Stage 1 modules are not imported by the app). |

If this interpretation is too broad, the owner can say so and the Stage 1 commit will be reverted; nothing external was touched.

## 3. Decision register

| ID  | Decision                                                                                                                              | Status                                     | Owner input needed             | Proposed default (from blueprint)                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------ | -------------------------------------------------------------------- |
| D1  | Accept blueprint; stage-by-stage authorization                                                                                        | Stages 0–1 IN-PROGRESS (2026-12-17)        | No                             | Start Stages 0–1, gate the rest                                      |
| D2  | Supabase as provider; create Supabase organization/project(s)                                                                         | PENDING-OWNER                              | Yes                            | Supabase; create only after approval                                 |
| D3  | Project region and initial plan                                                                                                       | PENDING-OWNER                              | Yes                            | Free plan, nearest approved region                                   |
| D4  | Custom SMTP provider, sender domain, SPF/DKIM/DMARC, templates                                                                        | PENDING-OWNER                              | Yes (owner enters credentials) | Free-tier SMTP with verified domain                                  |
| D5  | Apply production DB tables/RPCs/Edge Function; any paid service, billing info, or env/config change                                   | PENDING-OWNER                              | Yes                            | Only after staging verification                                      |
| D6  | Vendor pinned `@supabase/supabase-js` build into `js/vendor/supabase/`                                                                | PENDING-OWNER                              | Yes                            | Approve vendored pinned build                                        |
| D7  | CSP update in `vercel.json` (`connect-src` Supabase origin, `frame-ancestors 'none'`)                                                 | PENDING-OWNER                              | Yes                            | Approve when project ref exists                                      |
| D8  | Minors policy: 18+ attestation vs verifiable parental consent vs defer registration; legal review of privacy/terms; grievance contact | PENDING-OWNER — blocks public registration | Yes + legal review             | Option A (18+ attestation) with legal sign-off, or defer             |
| D9  | Analytics handling (consent-gated GA, analytics-free auth callback, banner wording)                                                   | PENDING-OWNER                              | Yes                            | Keep consent-gated GA with analytics-free callback                   |
| D10 | Password/session policy (min length 12, JWT expiry, Pro-only session controls)                                                        | PENDING-OWNER                              | Yes                            | Min length 12, 1-hour JWT, no Pro upgrade for this                   |
| D11 | Free-pause mitigation (accept risk vs keep-alive vs Pro)                                                                              | PENDING-OWNER                              | Yes                            | Accept risk initially; revisit at upgrade trigger                    |
| D12 | Supabase Pro upgrade trigger ($25/mo, card, spend cap on)                                                                             | PENDING-OWNER                              | Yes                            | ~1,000–2,000 active synced students or backups/pause immunity needed |
| D13 | Enable public registration + production rollout window                                                                                | PENDING-OWNER — final gate                 | Yes                            | Signups stay disabled until then                                     |
| D14 | Deletion/export defaults (local data kept; optional local erase scope)                                                                | PENDING-OWNER                              | Yes                            | As specified in blueprint Section 14                                 |
| D15 | CAPTCHA/Turnstile now or later                                                                                                        | PENDING-OWNER                              | Yes                            | Provider rate limits first; add only if abused                       |
| D16 | CI additions (`phase4b-quality.yml`, Docker Supabase job, protected staging env)                                                      | PENDING-OWNER                              | Yes                            | Approve; scope backend-local job to main/phase4b/PRs                 |
| D17 | Pre-existing items handled separately (`assessment.ability` bug, stale docs, missing `astra/`, CSP `unsafe-inline` hardening)         | PENDING-OWNER                              | Yes                            | Separate follow-ups, not Phase 4B blockers                           |

## 4. Stage progress

| Stage                                                                          | Status      | Evidence                                                                                                                                                                                       |
| ------------------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stage 0 — decisions + legal drafts                                             | IN-PROGRESS | This log. Privacy/terms/consent drafts to follow as `docs/phase4b-privacy-draft.md` (not published; legal review pending).                                                                     |
| Stage 1 — pure sync modules + unit tests                                       | IN-PROGRESS | `js/sync/sync-schema.js`, `js/sync/merge.js`, `tests/unit/sync-schema.test.mjs`, `tests/unit/merge.test.mjs`; 33/33 new tests passing, ESLint/Prettier clean; modules not imported by the app. |
| Stage 2 — local backend (schema/RLS/RPC/Edge Function on local Supabase stack) | NOT STARTED | Requires developer tooling (Docker + Supabase CLI) with owner awareness; no external project.                                                                                                  |
| Stages 3–6                                                                     | NOT STARTED | Gated by D2/D5/D6/D7/D13/D16 as applicable.                                                                                                                                                    |

## 5. How the owner records a decision

Say which IDs you are approving (for example "approve D2 and D3") in chat; the agent records the date and scope here and in the ChatGPT PHASE 4 thread. Declining or deferring is equally valid and stops the related work immediately.
