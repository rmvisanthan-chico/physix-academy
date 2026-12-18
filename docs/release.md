# Release Guide

> PhysiX Academy — release workflow. Last verified: 2026-11-03.

## Overview

Production is served by Vercel with `framework: null` — Vercel serves the repository as authored. Pushes to `main` trigger automatic deployment. There is no build step in production.

## Release process

1. **Feature branch** — create a branch from `origin/main`
2. **Implement + test** — all tests must pass (unit, integration, simulation audit)
3. **Pull Request** — create PR targeting `main`
4. **CI** — `Simulation Health Audit` must pass (51 sims)
5. **Merge** — regular merge (preserve commits, no squash)
6. **Deploy** — Vercel auto-deploys from `main`
7. **Verify** — check production at https://physix-academy.vercel.app

## Rollback

Vercel keeps previous deployments. To rollback:

1. Go to Vercel dashboard → Deployments
2. Find the last known-good deployment
3. Click "Promote to Production"

Or revert the merge commit on GitHub and push — Vercel will auto-deploy.

## Performance budgets (Phase 5, P5-D9)

Enforced by `tools/audit-perf.mjs` in CI. The tool now exits non-zero on any
failed check - before 2026-12-18 it always exited 0, so its checks were
advisory no matter how red. Baselines were measured before any budget was
set, per the consultation's "baseline first" rule (ChatGPT PHASE 4,
2026-12-18):

| Budget                                                                             | Baseline (2026-12-18)   | Cap                             |
| ---------------------------------------------------------------------------------- | ----------------------- | ------------------------------- |
| Initial HTML+JS payload (index.html + eager main.js graph + eager classic scripts) | 1,640.9 KB, 59 files    | 1,800 KB                        |
| First paint: home page, 390×844 touch, 4× CPU throttle (LCP)                       | 776–828 ms              | 3,500 ms (blueprint §8.1)       |
| Simulation animates (newton, ~2.5 s)                                               | 469 rAF frames          | > 10 frames                     |
| Loop stops when leaving a simulation                                               | 0 frames in 2 s         | < 20 frames                     |
| Hidden tab stops simulating (not just requesting frames)                           | 0 integrations in 2 s   | < 5 integrations                |
| Canvas backing store                                                               | 828 px at dpr 1 (1.00×) | < 6,000 px and < 3.2× CSS width |
| Remount hygiene over 12 remounts                                                   | 3 canvases, 373 nodes   | ≤ 3 canvases, < 4,000 nodes     |

Largest single payload contributor: `js/vendor/three.min.js` (594 KB, eager
on every page). Lazy-loading it for non-3D pages is a possible future
optimisation - an app change that needs its own decision.

## Worktree layout

| Worktree                                         | Branch           | Purpose                        |
| ------------------------------------------------ | ---------------- | ------------------------------ |
| `F:\PhysixAcademy\physix academy project`        | `main`           | Development (protected, dirty) |
| `F:\PhysixAcademy\physix-academy-release-lab-v1` | `release/lab-v1` | Lab release (clean, merged)    |
| `F:\PhysixAcademy\physix-academy-4a`             | `phase4a`        | Phase 4A implementation        |

## Git rules

- Never force-push
- Never rewrite history
- Preserve all release commits
- Use regular merge commits (not squash)
- Protected worktrees must never be modified by automation
