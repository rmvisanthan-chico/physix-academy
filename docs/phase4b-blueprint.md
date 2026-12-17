# Phase 4B Blueprint — Student Accounts and Cloud Progress Sync

> Status: **BLUEPRINT ONLY — AWAITING OWNER APPROVAL**
> Prepared: 2026-12-17
> Baseline: Phase 4A released at commit `1a413e2` (main == origin/main, clean worktree).
> Scope: architecture and implementation blueprint for secure student accounts and cloud progress sync that preserve PhysiX Academy's local-first behaviour, target ₹0 operating cost, privacy-by-design, and explicit owner approval gates.

## 0. Authorization status and guardrails

This document is **planning only**. While preparing it:

- No source files were edited.
- No packages were installed and `package.json` / lockfiles were not changed.
- No backend projects or accounts were created.
- No authentication was enabled.
- No database tables were created.
- No billing details were entered or payment plans started.
- No production environment variables were changed.
- No deployment was triggered.
- Phase 4A code was not modified.

Nothing in this blueprint may be implemented until the owner explicitly approves the decisions listed in Section 28. Every external action (provider selection, project creation, database migrations, enabling registration, connecting any paid service, entering billing details, migrating real student data, production env/config changes, deployment) is an owner approval gate.

## 1. How to read this document

Every material statement is labelled so verified repository facts are not mixed with proposals:

- **[Verified]** — observed directly in the repository at commit `1a413e2` on 2026-12-16, or in a current official provider page fetched on 2026-12-16.
- **[Recommendation]** — proposed design choice for Phase 4B.
- **[Assumption]** — planning input that must be validated (usage estimates, exchange rate, future owner decisions).

The provider pricing and limits in this document were fetched from official pages on 2026-12-16 and can change. Re-verify before purchasing or enabling anything.

## 2. Verified repository facts

These facts come from direct inspection of commit `1a413e2`.

### 2.1 Application architecture

- **[Verified]** Framework-free SPA written in vanilla ES modules, served directly by Vercel with `framework: null`. There is no production build step ([`vercel.json`](../vercel.json)).
- **[Verified]** `index.html` loads classic vendor scripts from `js/vendor/` (three.js, qrcode, motion, anime) plus the module entry `/js/main.js?v=78`. There is no existing service worker, web app manifest, or PWA registration anywhere in the app.
- **[Verified]** `js/main.js` eagerly imports all curriculum, quiz, view, engine, and app modules; simulations and some feature views are lazy-loaded with dynamic `import()`.
- **[Verified]** Hash-based router in `js/views.js` with routes including `learn`, `topics`, `sims`, `games`, `practice`, `tutor`, `formulas`, `calculators`, `graph`, `scientists`, `dashboard`, `path`, `achievements`, `assessment`, `progress`, `mistakes`, `support`, `lab`, `about`. No account route exists.
- **[Verified]** `js/main.js` imports `js/profile.js`; the only profile UI is the standalone `login.html` page (titled "Your profile"), which saves `{name, class, since}` under localStorage key `physix-user`. The login gate in `index.html` is commented out and disabled. `tools/verify-profile.mjs` tests that standalone profile page.
- **[Verified]** Top navigation is static markup in `index.html` (`#mainnav` with `data-nav` links); the mobile drawer is built from `#mainnav`'s HTML in `js/app.js` (`buildDrawer`).

### 2.2 Local persistence — `Store`

- **[Verified]** `Store` lives in `js/utils.js` with localStorage key `physix.v1` as a synchronous mirror and IndexedDB database `physix-academy` (version 1, object store `kv`) as the primary store. `Store.load()` runs at module evaluation; `Store.ready()` reconciles IndexedDB; `Store.save()` writes localStorage then IndexedDB; `Store.flush()` waits for an IndexedDB write.
- **[Verified]** `Store.data` defaults: `settings` (`theme`, `fontSize`, `contrast`, `accent`), `completed` (lessonId to timestamp), `quiz` (`{history: [], perTopic: {}}`), `solved` (number), `streakDays` (ISO date strings), `timeLog` (date to seconds), `lastLesson`, `notes` (lessonId to text), `achievements` (`version: 2`, `xp`, `level`, `unlocked`, `counters`, `processedEvents`, `history`).
- **[Verified]** Additional keys are added lazily: `sims` (simId to `{opens, ms}` via `Store.noteSimOpened`), `lab` (simId to `{observations, measurements, updatedAt}` in `js/lab.js`), `assessment` (`version: 1`, `ability`, `sessions`, `currentSession`, `processedEvents` in `js/assessment-engine.js`), and `path` (`version: 2`, `planId`, `createdAt`, `updatedAt`, `inputsHash`, `steps` in `js/path-engine.js`).
- **[Verified]** Other browser keys: `physix-sniper` (game best score), `physix-user` (optional local profile), `physix-tutor-history` (offline tutor chat history), `physix-consent` (analytics consent). None of these are part of `Store.data`.
- **[Verified]** `Store.save()` is called from 6 modules: `achievements.js` (10 call sites), `assessment-engine.js` (3), `path-engine.js` (3), `views.js` (3), `lab.js` (1), and `utils.js` (internal helpers). `Store.on/off/emit` exists as a synchronous event bus, but `Store.save()` does not currently emit an event.
- **[Verified]** `Store.exportBackup()` returns an envelope `{app, kind: 'progress-backup', v: 1, exportedAt, counts, data}`. `Store.importBackup(text)` accepts an envelope or bare data object and replaces `Store.data`, normalising only a few fields. `Store.clearAll()` resets `Store.data` and deletes the IndexedDB key.
- **[Verified]** The progress view (`js/progress.js`) has Export backup, Import backup, and a Danger zone "Delete all my data" button that calls `Store.clearAll()`. `views.js` lets a student mark a completed lesson as not done, which deletes `Store.data.completed[id]` and saves. Lesson notes are saved with a 400 ms debounce into `Store.data.notes[id]`.
- **[Verified]** `js/views.js` `route()` calls `Store.touchToday()` on every route change, which saves and can update `streakDays`.
- **[Verified]** `js/assessment-engine.js` `getAbility(topic)` reads `state.ability[topic]`, but no code path writes `state.ability`; it always falls back to `estimateInitialTheta(topic)`. Completed sessions push `abilityBefore` / `abilityAfter` onto each session. This is a known pre-existing quirk and is out of scope for Phase 4B (see Section 26).
- **[Verified]** `js/app.js` shows a one-time toast: "Everything you do here saves itself in this browser. No account, nothing to log into." This copy must become conditional when accounts are enabled.

### 2.3 Network, CSP, and analytics

- **[Verified]** No application module makes network requests except CDN asset loads. Searches for `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon` found no application data network calls.
- **[Verified]** `vercel.json` sets security headers, including `Content-Security-Policy`:
  - `default-src 'self'`
  - `script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://cdn.jsdelivr.net`
  - `connect-src 'self' https://www.google-analytics.com https://analytics.google.com https://*.vercel-insights.com https://*.vercel.com`
  - `form-action 'self'`, `frame-ancestors` is not set, `object-src 'none'`, `base-uri 'self'`
  - `X-Frame-Options: DENY`, HSTS preload, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, restrictive `Permissions-Policy`.
- **[Verified]** `index.html` loads Vercel Analytics and Speed Insights scripts unconditionally and loads Google Analytics (`G-8CL0WM6R4T`) only after consent (`physix-consent` is `yes`; default consent mode denied). Google Fonts and KaTeX CSS/DOM are loaded from public CDNs.
- **[Verified]** `privacy.html` (last updated 3 September 2026) states: no personal data collected, no accounts, no servers storing information, data saved locally in localStorage, and "PhysiX Academy can work offline via a service worker" — the service worker claim is inaccurate today. `terms.html` states "No accounts" and local browser storage. Both must be revised before public registration is enabled.
- **[Verified]** `.github/workflows/phase4a-quality.yml` (Phase 4A Quality Check) runs lint, Prettier check, 28 unit tests, and 11 Playwright browser suites against a local Python HTTP server on port 4311. `.github/workflows/simulation-health-audit.yml` runs the 51-simulation health audit. Latest Phase 4A CI run `49864699248` passed all 25 steps.
- **[Verified]** `package.json` has no build or runtime dependencies (only Electron/Vite devDependencies for unused desktop/bundle paths). Scripts `astra` and `astra:smoke` reference a missing `astra/` folder. The `electron/` folder is absent from this worktree.
- **[Verified]** Production Vercel serves the repository as authored; every push to `main` auto-deploys.
- **[Verified]** Some existing docs are stale relative to Phase 4A code: `docs/data-model.md` still labels Phase 4A schemas as "proposed (not yet implemented)" (line 57) and `docs/testing.md` still lists 44 unit tests while `npm run verify:4a` currently reports 28 passing tests. This blueprint records the discrepancy but does not edit them; cleanup is tracked separately (D17).

### 2.4 Verified provider facts — fetched 2026-12-16

Sources: Supabase pricing (`https://supabase.com/pricing`), Supabase project pausing (`https://supabase.com/docs/guides/platform/free-project-pausing`), Supabase auth rate limits (`https://supabase.com/docs/guides/auth/rate-limits`), Supabase API keys (`https://supabase.com/docs/guides/api/api-keys`), Firebase pricing (`https://firebase.google.com/pricing`), Firebase auth limits (`https://firebase.google.com/docs/auth/limits`), Firebase Firestore pricing (`https://firebase.google.com/docs/firestore/pricing`), Firebase Storage billing changes (`https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024`), Cloudflare Workers limits (`https://developers.cloudflare.com/workers/platform/limits/`), Cloudflare D1 pricing (`https://developers.cloudflare.com/d1/platform/pricing/`).

| Provider                | Verified current fact                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Supabase Free           | $0/month; unlimited API requests; 50,000 MAU; 500 MB database; 5 GB egress + 5 GB cached egress; 1 GB file storage; 2 active projects max; projects paused after 1 week of low activity; no automatic backups and no point-in-time recovery on Free; no leaked-password protection, single-session, or session-timeout features on Free; custom SMTP included; 500,000 Edge Function invocations; Realtime 200 concurrent connections.                 |
| Supabase Pro            | From $25/month, first project included, includes $10/month compute credit covering one Micro instance; 100,000 MAU (then $0.00325/MAU); 8 GB disk (then $0.125/GB); 250 GB egress (then $0.09/GB); 250 GB cached egress (then $0.03/GB); 100 GB file storage (then $0.0213/GB); daily backups retained 7 days; 7-day log retention; spend cap enabled by default; paid projects are not paused for inactivity.                                         |
| Supabase Auth           | Built-in email provider limit: **2 emails per hour on every plan**; custom SMTP or Send Email hook makes it configurable. Default rate limits include 30 sign-up/sign-in requests per 5 minutes per IP, 150 token requests per 5 minutes per IP, 30 verification requests per 5 minutes per IP, and 60-second per-user windows for confirmation/reset/OTP.                                                                                             |
| Supabase API keys       | Publishable key (`sb_publishable_...`) is designed to be public and is constrained by RLS; secret key (`sb_secret_...`) bypasses RLS and must stay server-side. Legacy `anon` / `service_role` keys are being deprecated in early 2027. Edge Functions need explicit caller authorization; `verify_jwt` alone does not authenticate a caller sending only an API key.                                                                                  |
| Supabase pausing        | Free projects with too few database queries over a 7-day window are paused; owner gets warning and confirmation emails; restore is possible for up to 1 year; "typically a few user requests to the database each day" avoids pausing; upgrading to Pro prevents pausing.                                                                                                                                                                              |
| Firebase Spark          | $0, no payment method needed; Authentication 50,000 MAU; email verification 1,000 emails/day, password reset 150 emails/day, email-link sign-in 5 emails/day; Cloud Firestore 1 GiB stored, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day, 10 GiB/month outbound transfer; Cloud Functions not available on Spark; Cloud Storage not available on Spark; Firestore TTL deletes, PITR, backups, restores, and clones require billing enabled. |
| Firebase Blaze          | Pay-as-you-go; linking a Cloud Billing account (payment instrument) is required; Spark no-cost usage is still included; budget alerts recommended. Firestore Standard edition first-tier list prices: $0.09 per 100,000 document writes, $0.03 per 100,000 document reads, $0.01 per 100,000 document deletes; storage/network priced per Google Cloud.                                                                                                |
| Firebase Storage        | Cloud Storage for Firebase requires the Blaze plan for default buckets (new buckets after September 2024; existing buckets requirement effective 3 February 2026 per FAQ); Spark calls fail with 402/403.                                                                                                                                                                                                                                              |
| Cloudflare Workers / D1 | Workers Free: 100,000 requests/day, 10 ms CPU per request, 128 MB memory; Workers Paid starts at $5/month minimum. D1 Free: 5 million rows read/day, 100,000 rows written/day, 5 GB total storage, 10 databases; no egress charges; D1 is only usable with a Worker (custom code).                                                                                                                                                                     |

## 3. Executive architecture overview

**[Recommendation]** Phase 4B adds an **optional cloud layer** around the existing local-first Store:

- **Local-first stays the default and the source of truth on device.** Anonymous students keep using the app exactly as today with zero network calls to any backend.
- **Managed authentication only:** Supabase Auth (email + password, email verification, password reset, sessions). No custom password storage or password hashing in app code.
- **Managed Postgres with Row Level Security (RLS)** stores one compact progress document per account (`user_progress`) plus a small per-user section-change history (`progress_revisions`). No public profiles, no names, no phone numbers, no dates of birth, no file storage, no Realtime subscriptions.
- **Write path is a single concurrency-safe RPC (`sync_progress`)** with optimistic revision checking, section-level hashing, and section-change archiving. Clients never overwrite a newer cloud revision; a stale write receives a conflict response and merges locally first.
- **Client-side sync engine** (`js/sync/*`, lazy-loaded) runs only when signed in and after an explicit migration decision. It does three-way merges using a last-synced base snapshot kept in a separate IndexedDB database (`physix-sync`). It never auto-creates or auto-overwrites cloud data during sign-in.
- **Account deletion** runs through a Supabase Edge Function that verifies the user's JWT, then hard-deletes the auth user with the server-side admin/secret key; foreign-key cascades remove progress and revision rows. No secret key ever reaches the frontend.
- **Feature-flagged dark launch:** the shipped config defaults to `enabled: false`. Merging code to `main` does not turn accounts on. The flag, backend project, migrations, SMTP setup, CSP change, and public registration are separate owner-approved steps.
- **Target cost:** ₹0 on Supabase Free through roughly 1,000 cloud-sync students under stated assumptions; budget for Supabase Pro at $25/month (about ₹2,200/month at an assumed ₹88/USD) at 10,000 students or if provider backups/pause immunity are required earlier.

### 3.1 Goals

1. Optional secure student accounts with email registration, verification, login/logout, password reset, account deletion, and data export.
2. Cloud backup and cross-device sync of learning progress without losing or silently deleting any existing local data.
3. Anonymous local-only use remains fully functional, offline-compatible, and unchanged for students who never sign in.
4. Privacy-by-design: minimum data, private by default, no public profiles, no tracking of students for advertising, and a compliance gate for minors before public registration.
5. ₹0 operating cost at small scale with a clear, predictable upgrade path.
6. Verifiable stages with tests, security checks, acceptance criteria, and rollback per stage.

### 3.2 Non-goals for Phase 4B

- Teacher dashboards, classrooms, rosters, or social features.
- Public profiles, leaderboards, or sharing progress with other users.
- File/avatar uploads (Cloud Storage is not used).
- Realtime collaborative editing or push notifications.
- Social OAuth providers (documented as an optional later addition behind the same auth layer).
- Offline PWA/service-worker installation (Phase 4D), AI tutor server-side keys (Phase 4C), custom domain.
- Fixing pre-existing unrelated issues such as the `assessment.ability` write path, stale docs counts, or the missing `astra/` folder.

## 4. Backend provider comparison

Three candidates were evaluated against the Phase 4B requirements: managed auth only, DB-level per-user isolation, ₹0 target cost, local-first compatibility, low operational burden, security, and migration difficulty.

### 4.1 Comparison matrix

| Criterion                                      | Supabase (recommended)                                                                                                                                       | Firebase                                                                                                                                                                                                       | Custom backend (Cloudflare Workers + D1, or self-hosted)                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Managed auth                                   | Yes: GoTrue email/password, verification, reset, PKCE, sessions; 50K MAU free; social OAuth available later                                                  | Yes: Firebase Authentication email/password, verification, reset, Google email delivery; 50K MAU free on Spark                                                                                                 | No managed auth included. Would need a separate managed auth vendor (two vendors, two bills) or custom password storage (explicitly prohibited) |
| Authorization / isolation                      | Postgres Row Level Security on every table; publishable key is safe in browser; server-side RPC with `auth.uid()`; deny-by-default table grants              | Firestore Security Rules; per-user doc path matching `request.auth.uid`; rules must be written and tested carefully; no SQL/RLS                                                                                | Must hand-write all authorization checks, session validation, rate limiting, and password reset flows; highest risk of authz bugs               |
| Data model fit                                 | One JSONB document per user + revision history table; relational queries/exports simple; matches Store's JSON shape directly                                 | One document per user in Firestore; nested maps work, but merge logic and partial updates cost operations and rules complexity                                                                                 | SQL/relational like Supabase but without built-in Auth/PostgREST/RPC/RLS ergonomics                                                             |
| Free database limits                           | 500 MB DB; unlimited API requests; 5 GB egress                                                                                                               | 1 GiB stored; 50K reads/day; 20K writes/day; 20K deletes/day; 10 GiB/month egress                                                                                                                              | D1 Free: 5M rows read/day; 100K rows written/day; 5 GB storage                                                                                  |
| Free auth limits                               | 50K MAU; built-in email **2/hour on every plan** — custom SMTP required for real registration; custom SMTP included free                                     | 50K MAU; verification 1,000 emails/day; reset 150/day; email link 5/day; Google delivers without custom SMTP                                                                                                   | N/A (auth vendor free tiers vary; email sending is still needed)                                                                                |
| Free function/compute                          | Edge Functions 500,000 invocations/month included on Free                                                                                                    | Cloud Functions require Blaze (billing account); Spark has no functions                                                                                                                                        | Workers Free 100K requests/day, 10 ms CPU/request                                                                                               |
| Storage / bandwidth                            | 1 GB file storage and 5 GB egress; RPC conditional sync keeps transfers tiny                                                                                 | Firestore egress 10 GiB/month; Cloud Storage requires Blaze billing account                                                                                                                                    | D1 no egress charges; Workers Free daily request cap                                                                                            |
| Credit card / charge risk                      | Free plan needs no card and cannot incur usage charges; upgrading to Pro is explicit, with spend cap on by default; paid overages possible if cap removed    | Spark needs no payment method and cannot incur charges; Blaze requires linking a Cloud Billing account (card) and is pay-as-you-go; budget alerts are not hard caps; Storage and Cloud Functions require Blaze | Workers Free/D1 Free have no usage charges; Workers Paid is $5/month minimum; managed auth vendor may have its own paid tiers                   |
| Project inactivity / suspension                | Free projects pause after ~1 week of low DB activity; restore within 1 year; mitigable via real traffic, optional keep-alive, or Pro                         | Spark projects do not pause for inactivity (Google Cloud may have separate policies for inactive billing accounts; not a documented 7-day pause)                                                               | Workers/D1 scale to zero with no inactivity pause                                                                                               |
| Backups / recovery                             | Free: no automated provider backups; Pro: daily backups retained 7 days; our revision table + local backups provide recovery on Free                         | Firestore backups, PITR, restores require billing enabled; Spark has no provider backups; export requires billing                                                                                              | Must design and operate own backups/restore; D1 Time Travel is available but retention/policy must be verified                                  |
| Encryption                                     | TLS in transit, provider-managed encryption at rest                                                                                                          | TLS in transit, Google-managed encryption at rest                                                                                                                                                              | Must verify/configure TLS and at-rest encryption per vendor                                                                                     |
| Security features on free tier                 | RLS, PKCE, short-lived JWTs, refresh tokens, rate limits, CAPTCHA support; leaked-password protection, single-session, and session timeouts are Pro features | Security Rules, App Check, auth rate limits, email enumeration protection; Identity Platform features vary                                                                                                     | Entirely custom or vendor-plan dependent                                                                                                        |
| Vendor lock-in                                 | Low to medium: open-source Postgres/Auth/PostgREST; data exportable as SQL/JSON; passwords are bcrypt hashes in `auth.users` for migration                   | Medium to high: NoSQL data model, Firestore rules, Firebase Auth SDK; exporting users requires CLI/admin; exports may require billing                                                                          | Low lock-in, high engineering cost                                                                                                              |
| Migration difficulty from PhysiX Academy today | Low: static client calls Supabase Auth + RPC; no build step change; RLS schema is small                                                                      | Medium: client SDK, rules, document paths, two-document/history modeling, billing if exceeding Spark                                                                                                           | High: new server, CI/CD, auth wiring, monitoring, on-call                                                                                       |
| Operational burden                             | Low: managed platform, dashboard, SQL migrations via CLI                                                                                                     | Low: managed platform                                                                                                                                                                                          | High: code, deployments, auth integrations, email, backups, incident response                                                                   |
| ₹0 viability at 100 / 1,000 / 10,000 students  | $0 / $0 / not reliably safe on Free at 10K heavy users; Pro ~$25/mo recommended                                                                              | $0 / $0 / Blaze card required, estimated ~$6–15/mo order-of-magnitude at 10K under assumptions                                                                                                                 | $0 infra at 100/1K, ~$5/mo Workers Paid at 10K, plus auth vendor cost and large engineering time                                                |

### 4.2 Why not Firebase for Phase 4B

- **Better default email quota**, and Spark needs no card — genuine advantages.
- **But:** no SQL/row-level policies, no ad-hoc SQL export, NoSQL modeling for JSON merge/history is more complex, backups/PITR require billing, Cloud Functions/Storage require Blaze, and vendor lock-in is higher.
- At 10,000 students, 20K Firestore writes/day is exceeded under our assumptions, forcing Blaze with a payment method, where budget alerts are not hard spending caps.
- Supabase's main weakness is the 2 emails/hour built-in SMTP limit. This is solvable on the Free plan with a free-tier custom SMTP provider (owner approval required for provider account and sender domain), whereas Firebase's strengths do not outweigh the data/authorization/backup trade-offs for this local-first JSON-heavy app.

### 4.3 Why not a custom backend for Phase 4B

- The constraint "managed auth only, no custom password storage" rules out writing our own auth.
- A custom Cloudflare Worker + D1 backend would still need a separate managed auth provider, adding a second vendor, or would violate the auth constraint.
- It shifts security engineering (JWT verification, CORS, rate limiting, revisions, backups, monitoring) onto a solo-maintainer project, with high risk and zero cost advantage at 100–1,000 students.
- It remains a fallback option only if vendor neutrality becomes a hard requirement later; D1 data is exportable and the client sync protocol is designed so the transport can be replaced behind the same merge engine.

## 5. Final recommended architecture and justification

**[Recommendation] Backend: Supabase Free**, with these components only:

- **Supabase Auth** for identity: email + password, email confirmation required, password reset, PKCE flow, session auto-refresh, sign-out.
- **Postgres** with two tables: `public.user_progress` (one row per user) and `public.progress_revisions` (bounded per-user section-change archive).
- **RLS + deny-by-default grants**: signed-in users can read only their own row via SELECT; all writes go through two `SECURITY DEFINER` RPCs (`create_progress`, `sync_progress`) that derive identity from `auth.uid()` and never accept a user id from the client.
- **One Edge Function**, `delete-account`, the only component that uses the secret key (through Supabase's server-side runtime injection), to hard-delete the caller's auth user after verifying the caller's JWT.
- **No Storage, no Realtime, no paid add-ons** in the initial release.
- **Vendored official Supabase JS client** (`js/vendor/supabase/`, pinned version with license) dynamically imported only when the cloud feature flag is enabled and the app is idle or the account route is opened. This keeps the CSP tight (`script-src 'self'`), avoids a runtime CDN dependency for auth, and preserves first-paint performance.
- **Publishable key only in frontend config** (`sb_publishable_...`); secret key never leaves the Edge Function runtime. RLS is the actual data boundary.

### 5.1 Justification

1. **Security model fits the requirement best:** database-level RLS + column/table grants + security-definer RPCs + JWT verification gives testable, DB-enforced per-user isolation.
2. **Cheapest path to ₹0:** Supabase Free covers 50K MAU, 500 MB DB, 5 GB egress and 500K Edge Function calls. With conditional RPC sync, egress stays far below 5 GB. Free plan needs no credit card, so there is no risk of accidental charges.
3. **Clean upgrade path:** Pro ($25/month) removes pausing, adds daily backups, and raises disk/egress enough for 10,000 students. No rewrite needed.
4. **Low migration cost and low lock-in:** plain Postgres + standard email/password auth; data exports as JSON/SQL; the merge engine is pure client-side JavaScript tested independently of Supabase.
5. **Fits no-build static architecture:** PostgREST + Auth are HTTPS APIs; no server to deploy on Vercel; CSP needs only `connect-src` addition for the project origin.
6. **Privacy-by-design:** only two tables, keyed by auth UUID; no email duplication in public schema; no public read policies; easy cascade deletion; no file storage.
7. **Known weaknesses are explicit and manageable:** built-in SMTP 2/hour requires custom SMTP before public registration; Free pauses after a week of inactivity (mitigated by normal traffic, a tiny optional keep-alive, and Pro at scale); Free has no provider backups (mitigated by local pre-sync backups, section-level revision archive, export, and Pro when needed).

## 6. Architecture diagrams

### 6.1 System context and trust boundaries

```mermaid
flowchart TB
  subgraph StudentDevice["Student device (browser)"]
    UI["SPA UI: lessons, sims, progress, account view"]
    Store["Store: localStorage physix.v1 + IndexedDB physix-academy/kv"]
    Sync["Sync engine (lazy-loaded): merge, validation, queue, backups"]
    SyncDB["IndexedDB physix-sync: base, state, backups, conflicts"]
    Auth["Auth client (vendored supabase-js): session in browser storage"]
    UI --> Store
    Store -->|"store:changed event / debounce"| Sync
    Sync --> Store
    Sync --- SyncDB
    UI --> Auth
    Auth --> Sync
  end

  subgraph Vercel["Vercel (static host)"]
    Static["Static files: HTML/CSS/JS, vendored supabase-js"]
    CSP["vercel.json: CSP + security headers"]
  end

  subgraph Supabase["Supabase project (region chosen at creation, e.g. Mumbai if available)"]
    GoTrue["Supabase Auth (GoTrue): email/password, JWT, refresh"]
    PostgREST["PostgREST: RPC create_progress/sync_progress, RLS SELECT only"]
    PG[("Postgres: auth.users, public.user_progress, public.progress_revisions")]
    Edge["Edge Function delete-account (JWT verify + admin delete)"]
    Edge --> PG
    PostgREST --> PG
  end

  SMTP["Custom SMTP provider (approval gate)"] -.->|"verification/reset emails"| GoTrue
  Static --> UI
  Auth -->|"HTTPS /auth/v1/*"| GoTrue
  Sync -->|"HTTPS /rest/v1/rpc/* publishable key + user JWT"| PostgREST
  UI -->|"HTTPS /functions/v1/delete-account user JWT"| Edge
  GoTrue --> PG
  GoTrue -.-> SMTP
```

### 6.2 Trust boundaries

- **Browser is untrusted.** Anything shipped to the browser (publishable key, URLs, code) is public. Only the user's JWT identifies the user, and Postgres RLS/functions enforce ownership.
- **Vercel is a static host.** It has no database or session authority; CSP headers are served from `vercel.json`.
- **Supabase public API surface** (`/auth/v1`, `/rest/v1`, `/functions/v1`) is internet-facing. `anon` has no table grants or policies. `authenticated` has only RLS-filtered SELECT on own rows and EXECUTE on the two progress RPCs.
- **Secret key boundary:** the Edge Function runtime only. Never present in source, frontend config, logs, or error messages.

### 6.3 Local-first sync data flow

```mermaid
sequenceDiagram
  participant U as Student
  participant App as SPA UI
  participant S as Store (local)
  participant E as Sync engine
  participant DB as IndexedDB physix-sync
  participant RPC as Supabase RPC

  U->>App: Completes lesson / answers quiz / writes note
  App->>S: Store.save()
  S-->>E: store:changed
  E->>DB: mark dirty, debounce 3s
  alt signed in, sync bound, online
    E->>DB: read base revision + hashes
    E->>E: collect sections + hash local changes
    E->>RPC: sync_progress(baseRev, baseHashes, changedSections, changedHashes)
    alt status ok
      RPC-->>E: new revision + hashes (small payload)
      E->>DB: save base snapshot, dirty=false, lastSyncAt
    else status conflict
      RPC-->>E: current revision + server-changed sections
      E->>E: three-way merge(base, local, remote)
      E->>DB: backup local + save conflict archive
      E->>S: apply merged data (guarded) + save
      E->>RPC: retry with merged sections and new base revision (max 5)
    else offline / network error
      E->>DB: keep dirty=true, exponential backoff
    end
  else anonymous or offline
    E-->>E: do nothing; local-first unchanged
  end
```

### 6.4 Authentication state machine

```mermaid
stateDiagram-v2
  [*] --> AnonymousLocal
  AnonymousLocal --> SignedOut: open Account when flag enabled
  SignedOut --> AwaitingVerification: sign up (email+password)
  AwaitingVerification --> SignedIn: email link / PKCE code verified
  AwaitingVerification --> SignedOut: cancel / expiry (resend allowed)
  SignedOut --> SignedIn: sign in with password
  SignedOut --> AwaitingReset: request password reset
  AwaitingReset --> SignedIn: recovery link + new password set
  SignedIn --> MigrationPending: sign-in state loaded, no cloud binding yet
  MigrationPending --> SignedInLocalOnly: user declines cloud sync
  MigrationPending --> SyncBound: explicit migration preview + confirm
  SyncBound --> SyncBound: sync cycle ok / conflict merged / offline dirty
  SyncBound --> SignedInLocalOnly: pause sync on this device
  SignedInLocalOnly --> SyncBound: explicit enable sync
  SyncBound --> SignedOut: sign out (local progress kept)
  MigrationPending --> AccountDeleted: delete cloud account via Edge Function
  SignedInLocalOnly --> AccountDeleted: delete cloud account via Edge Function
  SyncBound --> AccountDeleted: delete cloud account via Edge Function
  AccountDeleted --> AnonymousLocal: optionally erase local data
  SignedInLocalOnly --> SignedOut: sign out
```

### 6.5 Deployment topology

```mermaid
flowchart LR
  Dev["Feature branch phase4b"] --> PR["Pull request + Phase 4A gate + Phase 4B gate"]
  PR --> Main["main (merge only after owner approval)"]
  Main --> VercelProd["Vercel production (auto-deploy)"]
  CFG["js/cloud-config.js: enabled=false until approved"] --> VercelProd
  Migrations["supabase/migrations + functions (applied only via owner-approved step)"] --> SupabaseProd["Supabase production project (Free)"]
  VercelProd -->|"HTTPS with publishable key + user JWT"| SupabaseProd
```

## 7. Database schema and relationships

### 7.1 Entity relationship diagram

```mermaid
erDiagram
  AUTH_USERS ||--o| USER_PROGRESS : "has one"
  AUTH_USERS ||--o{ PROGRESS_REVISIONS : "has many"

  AUTH_USERS {
    uuid id PK
    text email
    timestamptz created_at
    timestamptz email_confirmed_at
  }
  USER_PROGRESS {
    uuid user_id PK, FK
    int schema_version
    bigint revision
    jsonb sections
    jsonb section_hashes
    text last_device_id
    timestamptz client_updated_at
    timestamptz updated_at
  }
  PROGRESS_REVISIONS {
    bigint id PK
    uuid user_id FK
    bigint replaced_revision
    jsonb previous_sections
    text client_id
    timestamptz replaced_at
  }
```

- `auth.users` is managed by Supabase Auth; this project never stores or copies the email in `public`.
- `user_progress.user_id` references `auth.users(id) on delete cascade`.
- `progress_revisions.user_id` references `auth.users(id) on delete cascade`.
- Deleting the auth user removes both public rows automatically. No orphan rows, no soft-delete flag, no PII in public tables.
- No `profiles` table is proposed. The optional local display name (`physix-user`) remains local-only. If a display name is requested later, it can be added as an owner-approved additive migration with its own RLS (no public read policy).

### 7.2 Table: `public.user_progress`

One row per student who explicitly enables cloud sync. It holds the synced sections of `Store.data` (minus device-local settings and in-progress assessment state).

```sql
create table public.user_progress (
  user_id uuid primary key references auth.users (id) on delete cascade,
  schema_version integer not null default 1,
  revision bigint not null default 1,
  sections jsonb not null default '{}'::jsonb,
  section_hashes jsonb not null default '{}'::jsonb,
  last_device_id text,
  client_updated_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint user_progress_sections_object check (jsonb_typeof(sections) = 'object'),
  constraint user_progress_hashes_object check (jsonb_typeof(section_hashes) = 'object'),
  constraint user_progress_sections_size check (octet_length(sections::text) <= 1048576)
);
```

**[Recommendation]** Constants and limits:

- `schema_version = 1` for the first cloud schema. Client includes schema version in requests; future migrations are additive and versioned in `supabase/migrations/`.
- `revision` starts at 1 and increments on each accepted write; it is the optimistic concurrency token.
- `sections` contains only allowlisted top-level section keys:

| Section key    | Source in `Store.data`                | Content notes                                                        |
| -------------- | ------------------------------------- | -------------------------------------------------------------------- |
| `completed`    | `completed`                           | Map `lessonId -> timestampMs`                                        |
| `quiz`         | `quiz`                                | `{history: [...], perTopic: {...}}`                                  |
| `solved`       | `solved`                              | Monotonic counter                                                    |
| `streakDays`   | `streakDays`                          | Array of ISO dates                                                   |
| `timeLog`      | `timeLog`                             | Map `ISO date -> seconds`                                            |
| `lastLesson`   | `lastLesson`                          | Lesson id or null                                                    |
| `notes`        | `notes`                               | Map `lessonId -> text`                                               |
| `achievements` | `achievements`                        | `{version, xp, level, unlocked, counters, processedEvents, history}` |
| `assessment`   | `assessment` without `currentSession` | `{version, ability, sessions}`; `currentSession` stays device-local  |
| `path`         | `path`                                | Derived plan object; regenerated if inputs differ                    |
| `lab`          | `lab`                                 | Map `simId -> {observations, measurements, updatedAt}`               |
| `sims`         | `sims`                                | Map `simId -> {opens, ms}`                                           |
| `tombstones`   | sync metadata only                    | Deletion markers for `completed` and explicit resets                 |
| `conflicts`    | sync metadata only                    | Archived divergent values preserved for user review                  |

- **Not synced (device-local):** `settings` (theme, font size, contrast, accent), `assessment.currentSession`, `physix-user`, `physix-sniper`, `physix-tutor-history`, `physix-consent`, raw auth tokens.
- `section_hashes` maps each section key to a lowercase hex SHA-256 hash of its canonical JSON (keys sorted recursively). Hashes let the server send only sections the client does not already have and let the client detect what changed locally.
- Limits: total serialized `sections` must stay under 1 MiB (hard DB check). Client warns before reaching it; typical payload under our assumptions is 15–120 KB. Normal per-request changed sections limit 256 KB in the RPC. If a legitimately heavy student exceeds the limit, sync pauses with a clear message and export guidance; it never truncates data silently.
- `last_device_id` is a random per-browser UUID (not a fingerprint). `client_updated_at` is informational only; the server clock (`updated_at`) is authoritative.

### 7.3 Table: `public.progress_revisions`

Bounded per-user recovery archive. Full snapshots of every sync would multiply database size and risk the 500 MB Free limit, so the archive is deliberately narrow and budgeted:

- Only **user-authored or destructive-overwrite** sections are archived: `notes` and `lab` by default on every accepted sync that changes them; other sections only when the client explicitly requests full archival for that write (`p_archive_all = true`, used for "Replace cloud with this device" and explicit resets).
- Merge-safe sections (`completed`, `quiz.history`, `streakDays`, `achievements`, `assessment.sessions`) do not need server-side history because the merge rules in Section 12 never remove entries.
- The server enforces a per-user archive budget of **256 KB** and at most **20 rows**; oldest rows are pruned first inside the same transaction.
- If a previous value is too large to fit the budget, it is skipped and the RPC returns `archive_skipped: true`. The client keeps its own pre-sync local backup (Section 11.2), and the UI does not claim server-side recovery for that write.

```sql
create table public.progress_revisions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  replaced_revision bigint not null,
  previous_sections jsonb not null,
  payload_bytes integer not null,
  client_id text,
  replaced_at timestamptz not null default now(),
  constraint progress_revisions_previous_object check (jsonb_typeof(previous_sections) = 'object'),
  constraint progress_revisions_payload_positive check (payload_bytes > 0)
);

create index progress_revisions_user_idx
  on public.progress_revisions (user_id, id desc);
```

- Recovery UI lists recent archived sections from the owner's rows with preview and explicit confirmation before restoring; a restore is applied as a normal new sync revision, never a destructive rollback.
- Revision rows are visible only to their owner and are deleted by cascade on account deletion. If Pro backups are enabled later, deleted data can persist in provider backups for the backup retention window; the privacy policy must disclose this.

### 7.4 Allowlisted section keys and validation

The RPC rejects requests where:

- `auth.uid()` is null.
- Any JSON argument is not a plain object/array of expected type.
- Any key in `changed_sections` is not in the allowlist.
- A section hash is not a 64-character lowercase hex string.
- `p_changed_sections` and `p_changed_hashes` have different key sets, or a non-empty changed map exceeds the 256 KB request limit. An empty changed map is allowed and means pull-only.
- The resulting merged row would exceed 1 MiB.
- `client_id` is not a short string (truncated to 64 chars, sanitized).

Client validation runs before sending and after receiving (`js/sync/sync-schema.js`). Both sides validate; client checks give friendly messages, server checks enforce security.

### 7.5 Row Level Security and grants

```sql
alter table public.user_progress enable row level security;
alter table public.progress_revisions enable row level security;

-- Deny by default for browser roles.
revoke all on public.user_progress from anon, authenticated;
revoke all on public.progress_revisions from anon, authenticated;

-- Signed-in users may read only their own rows (export, recovery, preview).
grant select on public.user_progress to authenticated;
grant select on public.progress_revisions to authenticated;

create policy user_progress_select_own
  on public.user_progress for select to authenticated
  using ((select auth.uid()) = user_id);

create policy progress_revisions_select_own
  on public.progress_revisions for select to authenticated
  using ((select auth.uid()) = user_id);

-- No INSERT/UPDATE/DELETE policies or grants for anon/authenticated.
-- All writes go through SECURITY DEFINER RPCs defined in Section 7.6 and Section 18.
```

Additional hardening:

- `anon` role receives no table or function privileges at all.
- RPC functions are `security definer`, `set search_path = ''`, use fully-qualified names (`public.user_progress`, `auth.uid()`), and revoke execute from `public` and `anon`.
- Supabase database linter and Security Advisor (on the hosted project) warnings must be reviewed and cleared (or explicitly justified) before production.
- No views, materialized views, or public schemas are exposed that bypass RLS.
- Storage and Realtime remain unused; their free quotas are not a data path.

### 7.6 RPC write pseudocode

`create_progress(p_sections jsonb, p_section_hashes jsonb, p_client_id text) returns jsonb`:

1. Require `auth.uid()` not null.
2. Validate keys, hashes, sizes against allowlist.
3. Insert into `public.user_progress (user_id, sections, section_hashes, last_device_id, client_updated_at)` values (`auth.uid()`, ...) `on conflict (user_id) do nothing returning *`.
4. If no row returned: fetch existing row and return `{status: "exists", revision, sections, section_hashes, updated_at}` so the client can run the migration preview/merge flow. Never overwrite.
5. If inserted: return `{status: "created", revision: 1, section_hashes, updated_at}`.

`sync_progress(p_base_revision bigint, p_base_hashes jsonb, p_changed_sections jsonb, p_changed_hashes jsonb, p_client_id text, p_archive_all boolean default false) returns jsonb`:

1. Require `auth.uid()` not null.
2. Validate inputs; reject unknown keys and oversize payloads.
3. `select * into v_row from public.user_progress where user_id = auth.uid() for update;` If not found, return `{status: "missing"}` (client runs initial create flow).
4. If `v_row.revision <> p_base_revision`:
   - Compute `changed_sections` = server sections whose current hash differs from `p_base_hashes` (if `p_base_hashes` is null, return all sections up to 1 MiB).
   - Return `{status: "conflict", revision: v_row.revision, section_hashes: v_row.section_hashes, changed_sections, updated_at: v_row.updated_at}` without modifying data.
5. If no changed sections: return `{status: "ok", revision: v_row.revision, section_hashes: v_row.section_hashes, updated_at: v_row.updated_at}` (no write, no revision bump).
6. Determine `archive_keys`: keys in `p_changed_sections` that are `notes` or `lab`, plus all changed keys when `p_archive_all` is true. Build `previous_sections` from the old row for those keys only that currently exist; compute `payload_bytes = octet_length(previous_sections::text)`. If `previous_sections` is empty, skip archival.
7. Update the row: `sections = sections || p_changed_sections`, `section_hashes = section_hashes || p_changed_hashes`, `revision = revision + 1`, `last_device_id`, `client_updated_at = now()`, `updated_at = now()`, checking the total size constraint. Validation and update happen in one transaction with the row lock.
8. If archiving applies and `payload_bytes <= 262144`: insert into `progress_revisions (user_id, replaced_revision, previous_sections, payload_bytes, client_id)` values (uid, `p_base_revision`, previous_sections, payload_bytes, client_id), then delete oldest rows for that user until row count is at most 20 and total `payload_bytes` is at most 262144, never deleting the row just inserted. Otherwise set `archive_skipped = true`.
9. Return `{status: "ok", revision: v_row.revision + 1, section_hashes: (merged hashes), updated_at: now(), archive_skipped}`.

## 8. Authentication design

All authentication is delegated to Supabase Auth via the vendored official `@supabase/supabase-js` browser build configured with `flowType: 'pkce'`, `detectSessionInUrl: false`, `persistSession: true`, `autoRefreshToken: true`. Explicit PKCE code exchange happens only on the analytics-free `auth-callback.html` page. No password ever reaches application code beyond passing it to the SDK call, and no passwords or hashes are stored by PhysiX Academy code.

### 8.1 Flows

| Flow                   | Endpoint / SDK call                                                                                                                                                                  | Behaviour and UX                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration           | `supabase.auth.signUp({email, password, options: {emailRedirectTo}})`                                                                                                                | Email + password only (no name, phone, class, or DOB collected). Password minimum length 12 characters enforced client-side and in Supabase settings (owner approval for final policy). Email confirmation is required before a session is issued. UI always shows "Check your inbox to confirm your email" style messaging so existing-email probing is reduced. Confirmation redirects to `${origin}/auth-callback.html?flow=confirm` (registered in Supabase redirect allowlist). The analytics-free callback page exchanges the single-use PKCE code via `/auth/v1/token?grant_type=pkce`, stores the session through the SDK, strips the query string, and forwards to `/#/account`. |
| Email verification     | Email link opens Supabase verification URL, then redirects to `/auth-callback.html?flow=confirm` with a PKCE `code`; callback exchanges it via `POST /auth/v1/token?grant_type=pkce` | On success user is signed in and sent to the account/migration view. Expired or invalid links show a friendly error and a resend button with 60-second cooldown. Resending hits Supabase rate limits. The callback page loads no analytics or third-party scripts.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Login                  | `supabase.auth.signInWithPassword({email, password})`                                                                                                                                | Errors mapped to generic messages: invalid credentials; "email not confirmed" with a resend action; rate-limited with a cooldown message. No autocomplete of other fields. Form uses `autocomplete="email"` and `autocomplete="current-password"`.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Session handling       | `getSession()`, `onAuthStateChange`                                                                                                                                                  | Boot does not block on auth. Session restore and refresh run asynchronously after first paint (idle or when account route opens). Handles `SIGNED_IN`, `SIGNED_OUT`, `TOKEN_REFRESHED`, `USER_UPDATED`, `PASSWORD_RECOVERY`. A 401 from an RPC triggers one refresh attempt then sign-out with local data preserved.                                                                                                                                                                                                                                                                                                                                                                      |
| Logout                 | `supabase.auth.signOut({scope: 'local'})`                                                                                                                                            | Default local-device sign-out. Clears the local cloud binding (`base`, `state`), stops sync timers, and **keeps local learning progress untouched**. A separate "Sign out of all devices" action uses global scope. UI clearly states progress stays on this device.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Password reset request | `supabase.auth.resetPasswordForEmail(email, {redirectTo})`                                                                                                                           | Always shows the same generic confirmation message whether or not the email exists. 60-second cooldown. Link redirects to `/auth-callback.html?flow=recovery`; callback exchanges the code, sets a one-time `sessionStorage['physix-auth-flow'] = 'recovery'` flag, and forwards to `/#/account`. The account view sees the flag and opens a "Set new password" form calling `supabase.auth.updateUser({password})`, then clears the flag on success.                                                                                                                                                                                                                                     |
| Account deletion       | Edge Function `delete-account`                                                                                                                                                       | See Sections 8.4 and 14.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Data export            | Client-side export                                                                                                                                                                   | See Section 14.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 8.2 Rate limiting and abuse controls

- Supabase Auth built-in limits apply (verified default: sign-up/sign-in 30 requests per 5 minutes per IP; token 150 per 5 minutes per IP; verification 30 per 5 minutes per IP; per-user 60-second windows for confirmation, reset, and OTP; built-in email 2 per hour per project).
- **Blocker before public registration:** built-in email limit of 2 emails/hour makes real email verification unusable. Public registration stays disabled until a custom SMTP provider is configured (owner approval gate: provider account, sender domain/address, DNS records, credentials stored only in Supabase dashboard, never in repo). Free tiers of third-party SMTP providers have their own daily limits and may require a verified domain; verify current terms before launch.
- Client-side UI cooldowns (60 seconds on resend/reset) are UX aids, not security controls; server-side Supabase limits are the real boundary.
- If abuse appears later, enable Supabase CAPTCHA/Turnstile (optional owner decision).
- Leaked password protection is a Pro-plan feature on Supabase (verified); note as residual risk and recommend strong minimum password length on Free.

### 8.3 Session storage and token handling

- Supabase JS persists the session in localStorage under its standard project-scoped key (`sb-<project-ref>-auth-token`) or a configured custom key. This is standard for static SPAs; the main risk is XSS (see threat model).
- Access tokens are short-lived JWTs; refresh tokens rotate through the SDK.
- Tokens are never logged, never placed in URLs by our code, never included in exports, and never sent to analytics.
- On account deletion and sign-out, local session storage is cleared by the SDK.

### 8.4 Account deletion security

1. Account view requires the signed-in user to re-enter their current password; client verifies by calling `signInWithPassword` again so a borrowed unlocked session alone cannot delete the account.
2. User must type the exact confirmation word (for example `DELETE`) and confirm an explicit summary: cloud account + cloud progress + revision archive are deleted; local progress on this device is kept unless the separate "Also erase progress on this device" checkbox is ticked.
3. Client calls the Edge Function with the fresh user JWT and body `{confirm: "DELETE"}`.
4. Edge Function verifies the JWT using Supabase Auth (`getUser` on a user-scoped client), never trusts a body-supplied user id, and uses the server-side admin client with the runtime-injected secret key to call `auth.admin.deleteUser(user.id)` (hard delete).
5. Foreign-key cascades remove `user_progress` and `progress_revisions`.
6. Function returns `200 {deleted: true}`; failures return `500 {error: "deletion_failed"}` without leaking details. Client removes local cloud binding and signs out; if the "also erase local" box was ticked, it runs the explicit local erase flow (clears `physix.v1`, IndexedDB `physix-academy`, and `physix-sync` backups for that account).
7. If a retry arrives with an already-deleted user's token, the function returns `401`; the client treats this as signed out and cleans up local binding.

## 9. Authorization and security model

### 9.1 Key handling

| Key                                                   | Where it lives                                                               | Exposure rule                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Supabase URL + publishable key (`sb_publishable_...`) | `js/cloud-config.js` committed only after owner approval; safe to expose     | Public by design; RLS is the boundary                                                      |
| Supabase secret key (`sb_secret_...`)                 | Only in Supabase Edge Function runtime (server-side injected / secret store) | Never in frontend, repo, logs, docs, CI logs, screenshots, or chat                         |
| SMTP credentials                                      | Supabase dashboard Auth SMTP settings only                                   | Never in repo; owner-entered                                                               |
| User JWT                                              | Browser session storage managed by SDK                                       | Sent only as `Authorization: Bearer` to the Supabase project origin and functions endpoint |

- The Edge Function must not read environment variables in a way that prints or returns them. It must verify the caller's user JWT explicitly; the platform `verify_jwt` setting alone is not sufficient when API keys may be sent (verified Supabase docs).
- When using current Supabase platform features, prefer the documented server SDK / runtime secret injection (`SUPABASE_SECRET_KEYS`) over legacy env names; legacy `service_role` keys are being deprecated in early 2027.
- If a secret key is ever suspected leaked: rotate immediately in Supabase dashboard, review logs, and never paste it into issues or chat.

### 9.2 Database authorization invariants

- RLS enabled on every public table; no exceptions.
- `anon` has zero table and function privileges.
- `authenticated` has SELECT only on own rows via RLS; all writes go through RPCs that use `auth.uid()`.
- Users cannot change `user_id`; RPCs ignore any user id supplied by the client.
- Revision mismatch never overwrites; it returns a conflict payload.
- Account deletion only through the JWT-verified Edge Function.
- Automated authz tests in CI must prove all of the above (see Section 21).

### 9.3 Content Security Policy changes

When (and only when) the production project is approved and created, update `vercel.json` CSP:

- Add `https://<project-ref>.supabase.co` to `connect-src`. No WebSocket origin is needed because Realtime is not used.
- Do **not** add any Supabase origin to `script-src`; the client library is vendored under `js/vendor/supabase/` and served as `'self'`.
- Keep `form-action 'self'`; Supabase SDK uses `fetch`, not HTML form posts.
- Add `frame-ancestors 'none'` while touching CSP (defense in depth alongside `X-Frame-Options: DENY`).
- Pre-existing weaknesses to record, not silently expand: `script-src` includes `'unsafe-inline'` and `https://cdn.jsdelivr.net`, and third-party analytics scripts are allowed. Phase 4B must not add any new third-party script origin. Tightening existing CSP is a separate hardening task with its own regression tests.
- Local development: allow the local Supabase stack origin or test mock only in dev config, never in production config. Because the site has no build step, CSP is one file for production; browser tests use mocked routes on same-origin/localhost, and authz tests call the local Supabase stack from Node, so production CSP does not need localhost origins.

### 9.4 Code and supply chain security

- Vendor a pinned official `@supabase/supabase-js` browser ESM build into `js/vendor/supabase/` with its license file and a recorded version/SHA-256 in `docs/`. No new CDN script origin.
- New JS files use existing lint/Prettier rules; no new npm runtime dependencies in `package.json`.
- All user-controlled strings (notes, lab observations, imported backup strings, email display where shown) must be inserted with `textContent` or through `esc()`. Account UI must not render note content via raw `innerHTML`.
- Error messages shown to users are generic; console logs never include email, tokens, notes, or full payloads.
- Secrets scanning: no secret key patterns in repo; CI can add a lightweight grep check for `sb_secret_` / legacy service-role JWT patterns in tracked files (excluding docs that mention the placeholder prefix only).

## 10. Local-to-cloud migration design

Migration is the highest-risk moment for student data. The design rule is: **never silently upload, overwrite, merge, or delete; preview first, back up first, confirm explicitly, validate after.**

### 10.1 Preconditions

- Cloud feature flag is enabled and user is signed in.
- Sync binding state is `migrationPending` (fresh sign-in or new device); the sync engine makes **no** writes in this state.
- A local backup is created automatically before any migration action: an envelope with timestamp, reason, full `Store.exportBackup()`, and sync metadata summary, stored in IndexedDB `physix-sync` store `backups` (keep newest 5) and offered as a file download.

### 10.2 Preview content

The preview screen shows a read-only comparison:

- Local device summary: lessons completed, quiz answers, notes count, XP/level, assessment sessions, sim usage count, last activity date.
- Cloud account summary: same counts from cloud sections (if any), last updated date, revision number.
- What will happen per section if the user chooses "Merge": counts added, retained, or in conflict; no raw note text shown by default (privacy on shared screens) with an expandable "Review differences" list.
- Any conflicts that would need review.

### 10.3 Decision matrix

| Situation                                                                 | User choices (explicit, previewed)                                                                                                                                                                                                                                                                 | Default recommendation                                     |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Cloud has no progress row                                                 | "Upload this device's progress to my account" or "Not now / stay local-only"                                                                                                                                                                                                                       | Upload only after confirmation; stay local-only by default |
| Cloud row exists, local student has no meaningful progress (fresh device) | "Use cloud progress on this device" (local still backed up) or "Merge"                                                                                                                                                                                                                             | Use cloud                                                  |
| Cloud row exists and local has progress                                   | "Merge local + cloud" (recommended); "Use cloud on this device" (local backed up first); "Replace cloud with this device" (prior cloud values archived server-side within the archive budget plus a pre-replace cloud snapshot saved locally; preview shows exact sections overwritten); "Not now" | Merge                                                      |
| Local progress was explicitly reset or imported                           | Same dialog; import required explicit confirmation before this point                                                                                                                                                                                                                               | Merge with archive                                         |

No option executes without a confirm button; "Not now" leaves local data untouched and no cloud write occurs. If the user chooses "Replace cloud", the client stores a pre-replace cloud snapshot in `physix-sync/backups`, and the server archives the previous values of overwritten sections in `progress_revisions` with `p_archive_all = true` within the archive budget.

### 10.4 Migration algorithm

1. Capture local snapshot `L0` and hash sections.
2. Fetch cloud row via RLS SELECT (own row) or `create_progress`/existing check; if no network, stop and show offline message; nothing changes.
3. Show preview from `L0` and cloud `R0`.
4. On confirm:
   - Save local backup of `L0` in `physix-sync/backups` and (optionally) trigger file download.
   - If cloud empty: call `create_progress(sections(L0), hashes(L0), deviceId)`.
   - If cloud exists:
     - Merge: compute `merged = mergeThreeWay(base=null first-sync two-way merge, L0, R0)` with the non-destructive first-sync rules; apply merged locally via guarded `Store.replaceDataFromSync(merged)`; push only sections whose hash differs from cloud using `sync_progress(base_revision=R0.revision, base_hashes=R0.hashes, changed_sections, changed_hashes)`.
     - Use cloud: apply `R0` sections to local Store while archiving local `L0` in backup/conflict archive; no cloud write needed.
     - Replace cloud: local backup and pre-replace cloud snapshot saved; push changed sections with base revision = R0.revision and `p_archive_all = true`; server archives overwritten old values within the archive budget.
5. Validate after push: response revision/hashes match expected; re-read own row (or trust returned hashes) and compare merged local hashes to cloud hashes. If mismatch or error: do not mark synced; restore working state from backup if local was changed; show error with "Retry" and "Restore backup"; cloud remains at last confirmed revision.
6. Only on success: save base snapshot (`sections`, hashes, revision) to `physix-sync`, clear `migrationPending`, set mode `syncBound`, show "Synced" with timestamp.

### 10.5 First-sync two-way merge safety

When there is no common base (new device linking to existing cloud), merge rules are conservative:

- Sets/maps: union; per-key conflicts preserve local as primary and archive remote in `conflicts`.
- Counters with no base: take `max(local, remote)` (never sum and double count) and record the approximation in the merge report.
- Event logs: dedupe union by stable fingerprint; sorted by time; caps enforced with overflow preserved in `conflicts`.
- Derived fields (`path`, `level`): recomputed from merged inputs.
- Any result that would reduce lessons completed or XP below `max(local, remote)` (absent an explicit reset) aborts migration and restores backup.

## 11. Cloud sync architecture

### 11.1 New client modules

All new modules are dependency-free ES modules under `js/sync/`, linted by existing config. They are loaded lazily only when the feature flag is enabled and either the account view is opened or the browser is idle after boot.

| Module                                                        | Responsibility                                                                                                                                                                                                       |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `js/cloud-config.js`                                          | Static config: `{ enabled: false, supabaseUrl: '', supabasePublishableKey: '' }`. No secrets. Feature flag default off.                                                                                              |
| `js/vendor/supabase/supabase-js.mjs` (+ license, version doc) | Pinned official browser build; no CDN.                                                                                                                                                                               |
| `js/sync/sync-schema.js`                                      | Section allowlist, collect sections from `Store.data`, strip device-local fields, canonical JSON + SHA-256 hashing, payload validation. Pure functions; Node-testable.                                               |
| `js/sync/merge.js`                                            | Deterministic three-way and two-way merge, tombstones, conflict archive entries, merge report, safety assertions. Pure functions; Node-testable.                                                                     |
| `js/sync/sync-store.js`                                       | IndexedDB `physix-sync` (version 1): stores `state`, `base`, `backups`, `conflicts`. No auth tokens. Browser-only.                                                                                                   |
| `js/sync/auth-client.js`                                      | Lazy creation of Supabase client, session/auth state helpers, error mapping, export/delete calls.                                                                                                                    |
| `js/sync/sync-engine.js`                                      | Dirty tracking, debounce, sync cycle, optimistic concurrency retries, backoff, online/focus/visibility triggers, status events for UI.                                                                               |
| `js/sync/views-account.js`                                    | `#/account` view: signed-out forms (sign in, sign up, reset), signed-in dashboard (sync status, sync now, backup/export, recovery list, sign out, delete account), migration preview dialog, conflict resolution UI. |

Minimal changes to existing files:

- `js/utils.js`: add `this.emit('store:changed')` at the end of `save()` and add a guarded `replaceDataFromSync(nextData)` helper that validates shape before swapping `this.data` and saving; no engine logic changes.
- `js/views.js`: register `case 'account'` (feature-flagged view; when disabled, account route can render an informational local-only page or redirect home, with zero network calls).
- `js/main.js`: import nothing new eagerly; sync engine is dynamically imported after boot idle or on demand.
- `index.html`: optional topbar account icon/link only when feature enabled, or a nav link added behind flag; avoid breaking existing `audit-a11y`/`verify` route checks. Drawer automatically picks up `#mainnav` links.
- `js/app.js`: make the "no account" toast conditional on cloud feature state.
- `js/progress.js`: when signed in and sync bound, route "Delete all my data" through the explicit reset flow instead of calling `Store.clearAll()` directly; import backup while signed in requires preview/merge confirmation.
- `vercel.json`: add Supabase origin to `connect-src` only when project is approved; add `frame-ancestors 'none'`.
- `privacy.html`, `terms.html`: rewrite before enabling registration.

### 11.2 Local sync storage (`physix-sync` IndexedDB)

Separate database to avoid bumping or risking the existing `physix-academy` database:

- `state` (key `current`): `{ deviceId, accountId, mode: 'localOnly' | 'migrationPending' | 'syncBound' | 'localWithAccount', lastRevision, lastSyncAt, dirty, lastErrorCode }`.
- `base` (key `current`): `{ revision, hashes, sections }` last confirmed cloud snapshot used for three-way merge. Absent unless syncBound.
- `backups` (keyed by id): `{ id, accountId, createdAt, reason, envelope }`; keep newest 5; envelope is `Store.exportBackup()` shape.
- `conflicts` (keyed by id): archived conflict records and resolved history; bounded.

Device id is a random UUID generated with `crypto.randomUUID()` and stored in `physix-sync/state` (fallback random string if unavailable). On sign-out: delete `base` and reset mode; keep local backups until user clears them or account deletion with local erase.

### 11.3 Sync triggers

- After `store:changed`, debounce 3 seconds; ignore if content hashes unchanged from last synced base.
- On `online` event after offline.
- On `visibilitychange` to visible and window `focus`, at most once per 60 seconds.
- On sign-in completion and after manual "Sync now".
- Periodic gentle pull every 5 minutes while tab is visible and signed in (browser timer; stops when hidden), to pick up changes from other devices without Realtime.
- Before sign-out, attempt a final flush/sync if online (bounded timeout ~5 seconds); if it fails, warn user that unsynced local changes remain on the device and will sync next sign-in; local data is never discarded.

### 11.4 Sync cycle

1. If feature disabled, not signed in, mode not `syncBound`, or `navigator.onLine === false`: stop (mark dirty remains).
2. If another cycle is running: coalesce into a single rerun flag.
3. Collect local sync sections from `Store.data` and compute canonical hashes. Ignore `settings`, `assessment.currentSession`, and all non-Store keys.
4. Compare hashes to `base.hashes`; if no differences and no periodic pull needed: update last checked timestamp and return.
5. Call `sync_progress(base.revision, base.hashes, changed_sections, changed_hashes, deviceId)`.
6. Handle result:
   - `ok`: update `base` with changed sections + returned hashes/revision; save state (`dirty=false`, `lastSyncAt`); emit status.
   - `missing`: unexpected (row deleted externally); enter recovery flow: offer to create cloud row from local or leave local-only; never auto-create.
   - `conflict`: reconstruct remote sections = `base.sections` merged with `result.changed_sections`; run `mergeThreeWay(base.sections, local, remote)`; show/save merge report and conflicts; save pre-merge local backup if merge changed local data; apply merged locally via guarded replace; save conflict archive; retry push with `p_base_revision = result.revision`, `p_base_hashes = result.section_hashes`, changed = merged vs remote. Bounded retries (max 5 with small jittered backoff); if still conflicting, stop and show "Sync paused — retry".
   - Network error/timeout: mark dirty; exponential backoff (5s, 15s, 60s, max 5 min while visible); no data change.
   - `401`/auth error: try one session refresh; if still failing, sign out locally, preserve local data, show message.
7. On any applied local change from sync, `Store.replaceDataFromSync` emits a `sync:applied` source flag so the engine does not immediately echo a push.

### 11.5 Conflict-free steady-state payloads

Because the RPC only accepts changed sections and returns only hashes on success, steady-state sync exchanges a few hundred bytes per request. Full sections transfer only when another device changed them or during migration/conflict. This is what keeps 10,000 students under Supabase's 5 GB Free egress and reduces Frost/Firestore-style per-read costs in alternatives.

### 11.6 Status and UX

- Account view and a small indicator show: Signed in as masked email (for example `a***@example.com` with full email available on demand), Sync status (`Synced just now`, `Syncing…`, `Offline — changes saved on this device`, `Action needed: review 1 conflict`, `Sync paused`), last sync time, "Sync now" button, "Export my data", "Download local backup", "Recovery", "Sign out", "Delete account".
- Sync failures never block lessons, quizzes, simulations, or local saving.
- Toasts use existing `toast()` helper, concise and non-alarming.

## 12. Conflict-resolution algorithm

### 12.1 Inputs and guarantees

Inputs: `base` (last synced snapshot or null on first sync), `local` (current device data), `remote` (cloud sections). All rules are deterministic and independent of merge order. Guarantees:

1. **No silent deletion:** a value present in local or remote is never dropped without either being merged, winning by documented rule, or being archived in `conflicts`/revision history.
2. **No silent downgrade:** merged lessons completed, XP, solved count, and quiz totals never fall below the larger single-device value unless an explicit reset marker is present.
3. **Validation before apply:** the merged document is normalized, shape-checked, size-checked, and safety-asserted before `Store.replaceDataFromSync`. On any assertion failure, local data stays unchanged, remote stays unchanged, both are backed up, and the UI asks the user to review.
4. **Recoverability:** pre-merge local backup, pre-replace cloud snapshots, and server revision entries (where within the archive budget) allow undoing accepted merges.

### 12.2 Per-section policy

| Section                             | Detection of change                       | Merge rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Deletion / reset                                                                                                  | Conflicts                                                                                             |
| ----------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `completed`                         | Hash diff or per-key compare against base | Union of lesson ids; if both have timestamp, keep earliest completion time. Tombstones in `tombstones.completed` override if tombstone timestamp is newer than completion timestamp; if a later completion exists on another device, completion wins.                                                                                                                                                                                                                                                                                                                        | Un-completing a lesson writes a tombstone; explicit reset uses reset epoch.                                       | Report lesson id when tombstone and completion collide; latest action wins deterministically.         |
| `quiz.history`                      | Union                                     | Deduplicate records by a stable fingerprint of qid, t, correct, and given (given treated as empty when absent); sort ascending by `t`; keep the newest 1000 records active (matching the current code cap); overflow records go to `conflicts.quizHistoryOverflow` rather than being lost.                                                                                                                                                                                                                                                                                   | Records are never deleted by merge.                                                                               | A duplicate fingerprint with differing fields keeps both records but flags the merge report.          |
| `quiz.perTopic`                     | Counter map                               | Delta-add against base per topic: `base + max(0, local-base) + max(0, remote-base)` for `total` and `correct`. If no base: per-topic `max(local, remote)` and report approximation.                                                                                                                                                                                                                                                                                                                                                                                          | Counters never decrease.                                                                                          | If computed `correct > total`, clamp `correct = total` and report.                                    |
| `solved`                            | Scalar counter                            | Delta-add against base; no base: `max(local, remote)`. Never below either side.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Never decreases from merge.                                                                                       | Report value delta.                                                                                   |
| `streakDays`                        | Set of dates                              | Union sorted unique; cap 400 keeping most recent (current code cap), overflow noted in report.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Never removes dates via merge.                                                                                    | None.                                                                                                 |
| `timeLog`                           | Per-date counter map                      | Delta-add per date against base; no base: per-date `max`. Values non-negative.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Never decreases.                                                                                                  | Report delta only.                                                                                    |
| `lastLesson`                        | Scalar                                    | Track `lastLessonChangedAt` in local sync state. If both changed since base to different values, pick the one with later change timestamp; tie goes to local and is logged.                                                                                                                                                                                                                                                                                                                                                                                                  | null treated as a value only if explicitly changed; otherwise preserve non-null.                                  | Logged in merge report, non-destructive (pointer only).                                               |
| `notes`                             | Per lesson key compare against base       | Per-key three-way: local changed only -> local; remote changed only -> remote; both same -> that value; both changed differently -> keep local as active value, archive remote value as unresolved conflict record `{kind:'note', key, local, remote, detectedAt}`. If no base: same rule.                                                                                                                                                                                                                                                                                   | Empty string is a normal edited value, not deletion. Explicit note deletion (if added later) requires tombstones. | Both versions preserved; UI shows "Review note conflicts" to pick local, remote, merge, or keep both. |
| `achievements.unlocked` / `history` | Union                                     | Union by achievement id; keep earliest `unlockedAt`; dedupe history by achievement id + unlockedAt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Never removed by merge.                                                                                           | None.                                                                                                 |
| `achievements.xp` / `level`         | Derived                                   | In current code XP is the sum of `xpAwarded` for unlocked achievements; merge recomputes XP from merged unlocks when possible, otherwise takes `max(local.xp, remote.xp)` plus delta-add for any unrecognized bonus; `level = xpToLevel(xp)`. Never below max.                                                                                                                                                                                                                                                                                                               | Never decreases.                                                                                                  | Report recomputation delta.                                                                           |
| `achievements.counters`             | Key-specific                              | Verified numeric counters (`lessonsCompleted`, `weekendLessons`, `questionsAnswered`, `correctAnswers`, `wrongAnswers`, `sessionsCompleted`, `simulationsOpened`, `mistakesFixed`, `pathChaptersMastered`, `reviewQueueCleared`) delta-add against base; `lastLessonTime` takes latest and `maxStreak` takes max; maps `difficulties` and `simulations` delta-add per key; `sessions` array is deduped and keeps newest 50 with overflow archived; unknown keys delta-add if numeric else keep local and archive remote. Classified in a constant map covered by unit tests. | Never decreases.                                                                                                  | Unknown-key conflicts archived.                                                                       |
| `achievements.processedEvents`      | Set                                       | Union; cap 1000 keeping newest entries (existing cap); overflow not critical since events dedupe by content hash; note in report.                                                                                                                                                                                                                                                                                                                                                                                                                                            | None.                                                                                                             | None.                                                                                                 |
| `assessment.sessions`               | Union by session `id`                     | Union sessions by `id`; if same id differs, keep record with later `endedAt` and archive the other. Sort by `startedAt`. `currentSession` excluded and remains local.                                                                                                                                                                                                                                                                                                                                                                                                        | Never removed by merge.                                                                                           | Rare duplicate id conflict archived.                                                                  |
| `assessment.ability`                | Per topic                                 | If present, per topic choose record with latest `updatedAt`. Currently never written by app; rule is ready for future fix.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | None.                                                                                                             | Report if same timestamp differs.                                                                     |
| `path`                              | Derived cache                             | If both sides have same `inputsHash` and current completed/quiz inputs match, keep newer `updatedAt` and union step statuses by step key (`kind + lessonId`). If inputs changed (`inputsHash` differs from recomputed merged inputs), regenerate path after applying merged data using existing `generatePathPlan()` and preserve completed step marks by lesson id.                                                                                                                                                                                                         | `invalidatePath`/missing path simply regenerates.                                                                 | Report regeneration.                                                                                  |
| `lab`                               | Per simId key                             | Per simId three-way on `{observations, measurements, updatedAt}`: one side changed -> take it; both changed differently -> keep local active, archive remote observation/measurements as conflict. If no base, treat same way.                                                                                                                                                                                                                                                                                                                                               | Empty observations normal edit.                                                                                   | Both preserved; conflict UI review.                                                                   |
| `sims`                              | Per simId counters                        | Delta-add `opens` and `ms` against base; no base: max per simId. Never negative.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Never decreases.                                                                                                  | None.                                                                                                 |
| `tombstones`                        | Map                                       | Union per key keeping newest timestamp.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Explicit un-complete and reset markers.                                                                           | None.                                                                                                 |
| `conflicts`                         | Append-only archive                       | Union by conflict `id`; keep newest 50 unresolved/recent entries. Resolving a conflict updates the active section and marks the archive entry resolved; resolved entries pruned after 30 days on next merge (subject to client clock; non-critical).                                                                                                                                                                                                                                                                                                                         | None.                                                                                                             | None.                                                                                                 |
| Unknown top-level key               | Preserve                                  | If unchanged on one side take changed; if both changed differently keep local and archive remote in `conflicts.other`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Never silently dropped.                                                                                           | Archived.                                                                                             |

### 12.3 Explicit reset (danger zone)

- Signed-out local reset: existing behaviour remains (with clearer confirmation) because there is no cloud copy.
- Signed-in reset while syncBound: the progress page intercepts "Delete all my data" and shows a dialog:
  - Explains cloud progress for this account will be reset on all synced devices.
  - Requires typing confirmation.
  - Saves a local backup (kept in `physix-sync/backups`) and requests server archival with `p_archive_all = true`; if the previous payload exceeds the archive budget, the UI states that recovery relies on the local backup only.
  - Writes reset marker `tombstones.reset = { at: timestampMs, deviceId }` and resets sections to defaults.
  - Pushes via normal sync with expected base revision and `p_archive_all = true`; server archives previous values within budget.
  - Other devices detect reset marker newer than their base and apply reset after keeping a local pre-reset backup; UI informs them "Progress was reset on another device. A backup of the previous progress is available in Recovery."
- "Reset this device only": offered only after signing out (or by pausing sync on this device via account view "Use without syncing"), so it cannot be silently re-uploaded or fight cloud state. No implicit destructive sync.

### 12.4 Merge report and UI

Every merge produces a short report: sections updated, counts added, tombstones applied, regenerated derived fields, and conflicts needing review. Non-conflicting merges show a non-blocking toast; conflicts show a badge on the account view and a review screen listing note/lab conflicts side by side with actions: Keep local, Use cloud version, Keep both (stores remote under a suffixed key / archive), Edit. Nothing is auto-discarded.

## 13. Offline and local-first compatibility

- **Anonymous mode identical:** with `CLOUD_CONFIG.enabled === false` or signed out, no new module initializes network code, no new CSP origin is contacted, boot path and first paint are unchanged, and all Phase 4A routes/tests remain valid.
- **Offline while signed in:** lessons, quizzes, simulations, labs, notes, achievements, assessment, path all keep writing to `Store` synchronously as today. Sync marks `dirty` in `physix-sync`; network failures are caught and surfaced only as a subtle "Offline — saved on this device" status. On reconnect, dirty changes push automatically and remote changes pull before push. Reload while offline preserves dirty state in IndexedDB.
- **No new blocking awaits:** auth session check and sync engine load happen after boot. `Store.save()` stays synchronous; the only addition is a synchronous event emit. IndexedDB failures degrade safely (existing behaviour).
- **Storage failure handling:** if `physix-sync` IndexedDB operations fail (private mode/quota), sync disables itself for the session with a clear message while local app and existing `Store` fallback remain functional. Cloud remains optional.
- **Multiple tabs:** each tab has its own sync engine instance but shares IndexedDB and localStorage. A `BroadcastChannel('physix-sync')` message (best-effort, guarded) notifies other tabs after accepted sync so they refresh from local Store; optimistic revision checks on server prevent lost writes even if two tabs race. `storage` events for `physix.v1` are not currently listened to by the app; avoid introducing cross-tab overwrite by having only one tab run push at a time via a short IndexedDB lease lock (`navigator.locks` when available, with IDB timestamp fallback). If lock unavailable, conflicts still resolved by server revision check.
- **Offline compatibility tests:** Playwright context offline mode, reload, make progress, reconnect, assert sync and no data loss.

## 14. Account deletion and export design

### 14.1 Data export

Export is fully client-side and requires no server endpoint.

| Export                      | When available                          | Contents                                                                                                                                                                                       | Notes                                                                                                                                                                                                                                                        |
| --------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Progress backup (.json)     | Always, signed in or anonymous          | Existing `Store.exportBackup()` envelope: `{app, kind: 'progress-backup', v: 1, exportedAt, counts, data}`                                                                                     | Format is unchanged so existing import and Phase 4A tests keep working. When sync is active, `data` is the merged local state, so this is also a cloud backup.                                                                                               |
| Account data export (.json) | Signed in; cloud snapshot needs network | Envelope `{app, kind: 'account-export', v: 1, exportedAt, account: {email, userId, createdAt}, cloud: {schemaVersion, revision, updatedAt, sections, revisions}, local: Store.exportBackup()}` | `account` comes from the current Supabase session user object. No password hash, access token, refresh token, or publishable/secret key is ever included. `revisions` contains the own rows from `progress_revisions` (at most the 20-row / 256 KB archive). |

- Both downloads are generated in the browser with `Blob` + temporary object URL (revoked after download) and a filename such as `physix-account-export-2026-12-16.json`.
- Export works offline for local data; the account view clearly says that cloud-only recovery data requires a connection and offers a retry.
- Import of an account-export file is not supported directly; the existing progress backup inside `local` (or a standalone progress backup) is the importable format. The UI explains this instead of silently accepting and dropping data.
- Export is a read-only own-row SELECT under RLS; no export rate limit is added beyond provider limits.

### 14.2 Account deletion

Two clearly separated actions, never merged into one ambiguous button:

1. **Delete cloud account** (signed in only): permanently deletes the Supabase Auth user and all cloud data for that account. Local progress on this device is kept by default.
2. **Delete all my data on this device** (existing Danger zone in `js/progress.js`): handled as described in Section 12.3. When signed in and sync-bound, it is a synced reset with backup/archival; if the user wants a complete wipe with no cloud trace, they use Delete cloud account and tick the local erase checkbox.

**Cloud account deletion flow (matches Section 8.4):**

1. Dialog explains exactly what will be deleted: email/login, cloud progress, archive of overwritten sections, and active sessions on all devices. It also warns if there are unsynced local changes and offers "Export first".
2. User re-enters their password for fresh re-authentication (`signInWithPassword`); failure stops the flow before any delete call.
3. User types `DELETE` and ticks nothing by default. Optional unchecked box: "Also erase all PhysiX local data on this device" (clears `physix.v1`, IndexedDB `physix-academy` and `physix-sync`, and localStorage keys `physix-user`, `physix-tutor-history`, `physix-sniper`. It does not touch `physix-consent` or analytics cookies; the privacy page and cookie banner explain how to withdraw analytics consent separately).
4. Client calls `POST /functions/v1/delete-account` with the fresh access token and `{confirm: "DELETE"}`.
5. Edge Function verifies the JWT with a user-scoped client (`auth.getUser`), then on success with the server-side secret key calls `auth.admin.deleteUser(user.id)` (hard delete). It never reads a user id from the request body.
6. Foreign-key cascades delete `public.user_progress` and `public.progress_revisions`. The Auth user row and its sessions are removed, invalidating refresh tokens on all devices.
7. On `200 {deleted: true}`, the client clears the local cloud binding (`physix-sync` `state`/`base`/`conflicts` for that account, keeping or erasing backups per the checkbox), signs out the SDK, optionally runs the local erase, and shows a completion screen.

**Failure and edge behaviour:**

- Offline: button disabled with "Deleting your account needs an internet connection".
- Edge Function returns `500`: show generic failure, keep everything, offer retry; no partial local cleanup.
- `401` on call: session expired; client refreshes once and retries the function call. If the user no longer exists (already deleted on another device/tab), treat as deleted, clear local binding, sign out, show the completion screen.
- Other devices still signed in: next auth/RPC call returns `401`; they clear the cloud binding, keep local progress, and show "This account was signed out or deleted. Your progress on this device is safe." They do not auto-delete local data.
- Provider backup window: on Free there are no automated provider backups; if Pro is enabled, deleted data may remain in daily backups only until they expire (up to 7 days per verified pricing) and is not restored unless needed for disaster recovery. This is disclosed in the privacy policy.

### 14.3 Deletion and export verification checklist

- Automated tests prove RLS isolation and cascade deletion, Edge Function rejects missing/invalid tokens and wrong confirmation, and the browser flow handles success, `500`, offline, and already-deleted cases (Section 21).
- Production smoke test uses a freshly created internal test account only, never a real student account.
- Post-deletion verification queries `auth.users`, `public.user_progress`, and `public.progress_revisions` for the test user id and confirms zero rows.

## 15. Privacy and compliance

### 15.1 Data inventory

| Data                                                                                                                                                                                                           | Stored where                                                  | Purpose                                                                  | Retention                                                                                             | Synced to cloud?                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Email address                                                                                                                                                                                                  | Supabase `auth.users`; transactional emails via SMTP provider | Registration, email verification, password reset, account identification | Until account deletion, plus provider backup/log window                                               | Not in `public` schema; stored by Supabase Auth                                            |
| Password hash                                                                                                                                                                                                  | Supabase Auth only                                            | Sign-in                                                                  | Until password change or account deletion                                                             | Never visible to app code or database tables                                               |
| User UUID                                                                                                                                                                                                      | `auth.users`, `user_progress`, `progress_revisions`           | Per-user ownership and RLS key                                           | Until account deletion                                                                                | Yes as opaque id                                                                           |
| Progress sections (completion, quiz history, XP/achievements, streak, time log, path, sim usage, assessment history)                                                                                           | Browser Store + cloud tables + local backups                  | Cross-device sync, backup, recovery                                      | Until overwritten, reset, or account deletion                                                         | Yes                                                                                        |
| Lesson notes, lab observations/measurements (free text)                                                                                                                                                        | Browser Store + cloud tables + local backups                  | Student-authored notes                                                   | Until edited, deleted, or account deletion; overwritten values kept only within server archive budget | Yes; UI tells students notes sync and should not contain sensitive personal information    |
| Internet/request metadata (IP, user agent, timestamps)                                                                                                                                                         | Supabase, Vercel, SMTP provider platform logs                 | Security, abuse prevention, operations                                   | Per provider plan: Free short retention; Pro logs 7 days per pricing                                  | Provider-side only; not used for advertising                                               |
| Auth audit events                                                                                                                                                                                              | Supabase Auth logs                                            | Account security                                                         | Free: 24-hour auth audit logs; Pro: 7-day logs per pricing                                            | Provider-side only                                                                         |
| Optional local profile name/class (`physix-user`), tutor chat history (`physix-tutor-history`), game score (`physix-sniper`), device settings, in-progress assessment session, consent flag (`physix-consent`) | Browser localStorage / IndexedDB only                         | Local UX                                                                 | Until local erase                                                                                     | No                                                                                         |
| Local backups (`physix-sync/backups`)                                                                                                                                                                          | Browser IndexedDB only                                        | Recovery before sync/merge/reset                                         | Newest 5 kept until cleared                                                                           | No (generated locally; account export includes Store data only when the user downloads it) |
| Analytics (Vercel Analytics, Speed Insights; Google Analytics 4 only after consent)                                                                                                                            | Vercel / Google                                               | Aggregate usage understanding                                            | Per provider; GA only if `physix-consent = yes`                                                       | No email, notes, or tokens; see Section 15.3                                               |

### 15.2 Legal and regulatory considerations (not legal advice)

- **[Verified]** `privacy.html` (last updated 3 September 2026) currently states there are no accounts, no sign-ups, no servers storing personal data, and that data never leaves the device. `terms.html` states "No accounts". Both are materially inaccurate once accounts are enabled and **must be rewritten before public registration is enabled** (owner approval gate; recommend qualified legal review).
- **India — DPDP Act 2023 and DPDP Rules 2025:** Rules were notified in November 2025 with staged enforcement; public analyses state the children's-data provisions (verifiable parental consent for data principals under 18, and prohibitions on tracking, behavioural monitoring, and targeted advertising directed at children) become enforceable on 13 May 2027. Confirm dates and duties with Indian counsel. Regardless of dates, the app is used by Class 11–12 students, many of whom are minors, so the following owner decisions are required before public registration:
  - **Option A (lowest risk, recommended for initial launch):** require an 18+ attestation checkbox at sign-up and state that accounts are for users 18 and older until a verifiable parental-consent mechanism exists; anonymous local-only use remains open to everyone. This reduces but does not eliminate risk because self-attestation is weak.
  - **Option B:** implement a verifiable parental/guardian consent flow (guardian email, verification, consent record). This adds another adult's personal data, more UI, more email volume, and more compliance work; design must be approved before implementation.
  - **Option C:** defer public registration entirely and keep accounts behind an invite/internal gate while legal review is completed.
- **International users:** COPPA (US, under 13) and GDPR/UK GDPR (EU/UK, under 16 unless a member state sets 13) impose parental consent and children's safeguards. Site content is globally accessible. Owner should decide whether to restrict registration by age/region or add the corresponding consent language; not a Phase 4B engineering default.
- **Data principal rights:** in-app data export (Section 14.1) and cloud deletion (Section 14.2) cover access, portability, and erasure for cloud data; device-local data erasure exists in the Danger zone. A privacy contact/grievance address must be published; the owner must supply the address.
- **Consent and notice:** registration form must link to the updated Privacy Policy and Terms, require an explicit unchecked agreement checkbox, and record the policy version string locally (and optionally in auth user metadata only if the owner decides an audit record is needed; metadata would then be personal data covered by deletion).
- **Analytics and children:** keep GA disabled unless `physix-consent = yes`; ensure no personal data or user id is sent; add a dedicated analytics-free `auth-callback.html` page (Section 8.1) so PKCE codes never appear in analytics page URLs; no targeted ads; no sale of data. Review whether GA should be removed or disabled on account routes.
- **Subprocessors and transfers:** Supabase (Auth/Postgres hosting), Vercel (static hosting and analytics), Google Analytics (only after consent), and the chosen custom SMTP provider must be named in the privacy policy. Create the Supabase project in the closest approved region offered at creation time (for example Mumbai or Singapore) and document any cross-border transfer in the policy. Verify current DPDP cross-border rules with counsel.
- **Security safeguards to disclose:** TLS in transit, provider-managed encryption at rest, RLS, least-privilege keys, immediate hard-delete in primary DB, backup retention window if Pro is used, and breach escalation procedure (owner obligations under DPDP Rules; legal review).

### 15.3 Privacy-by-design requirements for implementation

- Registration collects **email and password only**; no name, class, phone, DOB, address, school, or photo. Local optional profile remains local and is excluded from sync.
- No public profiles, no sharing features, no user search, no Realtime presence, no file/avatar storage, no third-party auth tracking scripts on the auth callback page.
- Never log emails, tokens, note contents, lab observations, or full request bodies in console or analytics.
- Notes/lab UI shows a plain-language hint that synced notes are stored in the student's cloud account and should not contain sensitive personal information.
- Export and delete are self-service in-app; no email request needed for cloud deletion.
- Analytics consent banner updated wording to mention optional cloud accounts (still no analytics without consent for GA; keep existing `#cookie-consent` mechanism intact).
- Privacy Policy, Terms of Service, and `docs/architecture.md` / `docs/data-model.md` documentation updated as part of the approved stage; stale docs noted in Section 2.

## 16. Free-tier estimates

All numbers are planning estimates under the assumptions below, using verified provider limits from Section 2.4. Re-check provider quotas before launch.

### 16.1 Assumptions

- A "student" in these tables is an active cloud-sync account used at least monthly; anonymous local-only users generate zero backend usage.
- Average stored synced sections: about 40 KB per student (range 15–150 KB; hard database check at 1 MiB), plus revision archive averaging about 40 KB (hard cap 256 KB per user).
- Sync volume: about 10 sync writes per active student per day with a ~1 KB success response; about 30 lightweight pull checks on active days with ~0.5 KB response when unchanged; about 10 token refreshes/day; about one full conflict/other-device pull of 100 KB per month; 20 active days per month.
- Resulting egress: roughly 1–2 MB per student per month of Supabase outbound traffic. Uploaded request bodies do not count as Supabase egress.
- Currency assumption for INR conversions: 1 USD = ₹88 (must be re-checked when paying; provider list prices exclude applicable taxes/fees).

### 16.2 Supabase Free vs projected usage

| Resource                      | Supabase Free limit                                              | 100 students                                     | 1,000 students                                                         | 10,000 students                                                    |
| ----------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Monthly active users (MAU)    | 50,000                                                           | 100                                              | 1,000                                                                  | 10,000 — within limit                                              |
| Database size                 | 500 MB                                                           | ~8 MB                                            | ~80 MB average; up to ~1.25 GB if all 1,000 are worst-case heavy users | ~800 MB average; exceeds 500 MB Free → Pro 8 GB                    |
| Egress per month              | 5 GB (+5 GB cached, unused)                                      | 0.1–0.2 GB                                       | 1–2 GB average; could approach 5 GB with heavy multi-device conflicts  | 10–20 GB — exceeds Free → Pro 250 GB                               |
| Edge Function invocations     | 500,000/month                                                    | negligible                                       | negligible                                                             | negligible (deletion only)                                         |
| Realtime connections/messages | 200 / 2M                                                         | unused                                           | unused                                                                 | unused                                                             |
| File storage                  | 1 GB                                                             | unused                                           | unused                                                                 | unused                                                             |
| Active projects               | 2                                                                | prod + staging fits                              | fits                                                                   | fits                                                               |
| Automated backups             | none                                                             | none                                             | none                                                                   | none on Free; Pro has 7-day daily backups                          |
| Inactivity pausing            | pauses after ~1 week of low DB activity                          | risk during holidays/summer even at 100 students | same                                                                   | same; Pro does not pause                                           |
| Auth email sending            | built-in 2 emails/hour project-wide on every plan                | unusable → custom SMTP required                  | same                                                                   | same; custom SMTP required                                         |
| Custom SMTP                   | included in Supabase feature set; external provider limits apply | likely $0 free tier                              | likely $0 free tier                                                    | possible $0–15/month depending on provider and signup/reset volume |

**Interpretation:**

- At **100 students**, Supabase Free fits all resource quotas with wide margin, assuming custom SMTP is set up. The main operational risks are project pausing during low-activity periods and no provider backups, not capacity.
- At **1,000 students**, Free still fits under average assumptions (about 16% of DB and 20–40% of egress), but heavy users or many multi-device conflicts can approach limits. Monitor database size and egress monthly; consider Pro when reliability or backups matter.
- At **10,000 students**, Free database size (and likely egress) exceeds Free; Supabase Pro at $25/month covers it comfortably with an 8 GB database, 250 GB egress, 7-day backups, and no inactivity pausing.
- Free project pause can potentially be mitigated by regular real usage or a tiny scheduled database request, but Supabase documents that only sufficient user database activity prevents pausing; a keep-alive's effectiveness is not guaranteed, and GitHub scheduled workflows pause after long repository inactivity. The only guaranteed mitigation is upgrading to Pro. Treat the keep-alive vs Pro vs accept-pause choice as an owner decision.

### 16.3 Firebase Spark vs projected usage (for comparison)

| Resource                        | Spark limit             | 100 students | 1,000 students                                      | 10,000 students                                   |
| ------------------------------- | ----------------------- | ------------ | --------------------------------------------------- | ------------------------------------------------- |
| Auth MAU                        | 50,000                  | within       | within                                              | within                                            |
| Verification/reset emails       | 1,000 / 150 per day     | within       | within typical use                                  | launch spikes could exceed daily verification cap |
| Firestore stored data           | 1 GiB                   | ~8 MB        | ~80 MB                                              | ~800 MB average, near 1 GiB; heavy users exceed   |
| Firestore reads                 | 50,000/day              | ~5,000/day   | ~30,000–60,000/day with periodic pulls — borderline | exceeds                                           |
| Firestore writes                | 20,000/day              | ~1,000/day   | ~10,000/day                                         | ~100,000/day — exceeds                            |
| Firestore deletes               | 20,000/day              | low          | low                                                 | low                                               |
| Outbound transfer               | 10 GiB/month            | within       | within                                              | exceeds under 10–20 GB estimate                   |
| Cloud Functions / Cloud Storage | not available on Spark  | not used     | not used                                            | would require Blaze billing account               |
| Backups/PITR                    | require billing enabled | none         | none                                                | none on Spark                                     |

### 16.4 Custom backend (Cloudflare Workers + D1) vs projected usage (for comparison)

| Resource             | Free limit                                   | 100 students                                                               | 1,000 students           | 10,000 students                                        |
| -------------------- | -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------ |
| Worker requests      | 100,000/day                                  | ~6,000/day                                                                 | ~60,000/day — near limit | ~600,000/day — exceeds, requires Workers Paid $5/month |
| Worker CPU           | 10 ms/request                                | simple JSON sync fits barely; heavy hashing/validation may not             | same                     | same                                                   |
| D1 rows read/written | 5M read / 100K written per day; 5 GB storage | within                                                                     | within                   | written rows near cap; storage within                  |
| Managed auth         | not included                                 | separate vendor required (cost varies; must not store passwords ourselves) | same                     | same                                                   |

## 17. Costs at 100 / 1,000 / 10,000 students

| Stack                                                                | 100 students                                      | 1,000 students                                                     | 10,000 students                                                                                                                                      | Payment instrument / charge risk                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Supabase Free + custom SMTP free tier (recommended initial)**      | **$0 / ₹0**                                       | **$0 / ₹0** under average assumptions                              | **Not recommended** — exceeds Free DB/egress                                                                                                         | No card needed for Supabase Free; custom SMTP free tier may require domain verification; verify no card requirement or set billing alerts |
| **Supabase Pro, one project (recommended at scale)**                 | Not needed ($25/mo / ~₹2,200)                     | Optional, ~$25/mo / ~₹2,200 if backups/pause-immunity wanted early | **~$25/month (~₹2,200/month) + SMTP $0–15/month (~₹0–1,320)**                                                                                        | Card required; Pro has spend cap enabled by default; keep cap on                                                                          |
| **Supabase Pro org with separate staging project**                   | —                                                 | —                                                                  | Not included in the single-project estimate: extra projects add per-project and compute charges; keep staging on a second Free project to avoid this | Card required for Pro; verify exact total in dashboard before any purchase                                                                |
| **Firebase Spark**                                                   | $0                                                | $0 to borderline under periodic pulls                              | Not viable — requires Blaze with billing card                                                                                                        | Spark needs no card; Blaze charges are pay-as-you-go with budget alerts only, not hard caps                                               |
| **Firebase Blaze estimate**                                          | —                                                 | —                                                                  | ~$6–15/month (~₹530–1,320) order-of-magnitude under assumptions                                                                                      | Card required; Firestore writes/reads + egress beyond Spark free quota; no hard spending cap                                              |
| **Custom backend (Cloudflare Workers + D1 + separate managed auth)** | $0 infra + auth vendor (unknown, likely $0–25/mo) | $0 infra + auth vendor                                             | ~$5/month Workers Paid + auth vendor cost                                                                                                            | Workers Free no charge; Workers Paid card required; auth vendor separate billing; engineering time not included                           |

**Cost conclusion:**

- **[Recommendation]** Launch on Supabase Free (₹0) with no card on file, behind feature flags and owner gates. Add custom SMTP (owner-approved provider; budget $0–15/month at 10K) before enabling registration.
- Move to Supabase Pro ($25/month, ~₹2,200 at assumed exchange rate) when any of these triggers occurs: active synced students approach ~1,000–2,000 with growing heavy-user storage/egress, provider backups or pause immunity are required, or a public launch would make a week-long pause unacceptable. Even at 10,000 students Supabase Pro is the lowest-risk low-cost option among the three candidates.
- Never enable Blaze or remove a spend cap without explicit owner approval; re-verify all provider prices and exchange rates before any purchase.

## 18. API endpoint specifications

### 18.1 General conventions

- Supabase project URL form: `https://<project-ref>.supabase.co`. Frontend sends `apikey: <publishable key>` on every request; the SDK also sends `Authorization: Bearer <user access token>` when signed in.
- Content type: `application/json`. All timestamps are ISO 8601 UTC strings from the server; the server clock is authoritative.
- Error responses from RPCs use generic messages and codes; the client maps codes to friendly UI text. Raw database errors, SQL, stack traces, and tokens are never returned to the browser or written to logs.
- Client retry policy: no automatic retry on 4xx except one token refresh on 401; network errors and 5xx use bounded exponential backoff with jitter; write retries are safe because revision checking is server-side.
- Maximum request body for progress writes: 256 KB changed sections; maximum stored `sections` row: 1 MiB; `p_client_id` is sanitized to at most 64 characters.

### 18.2 Authentication endpoints (used through the vendored SDK)

| Flow                        | SDK call                                                                         | Underlying Supabase endpoint                   | Notes                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign up                     | `auth.signUp({email, password, options: {emailRedirectTo}})`                     | `POST /auth/v1/signup`                         | `emailRedirectTo = https://physix-academy.vercel.app/auth-callback.html?flow=confirm` (plus localhost dev URL in dev project settings). Generic response shown. |
| Email confirmation callback | `auth.exchangeCodeForSession(code)` or SDK URL detection on `auth-callback.html` | `POST /auth/v1/token?grant_type=pkce`          | Callback page has no analytics scripts; exchanges single-use PKCE code, stores session via SDK, then redirects to `/#/account`.                                 |
| Sign in                     | `auth.signInWithPassword({email, password})`                                     | `POST /auth/v1/token?grant_type=password`      | Rate limited by Supabase per IP.                                                                                                                                |
| Session refresh             | SDK automatic                                                                    | `POST /auth/v1/token?grant_type=refresh_token` | Rotating refresh tokens handled by SDK.                                                                                                                         |
| Current user                | `auth.getUser()`                                                                 | `GET /auth/v1/user`                            | Used to validate stale sessions and by Edge Function.                                                                                                           |
| Password reset request      | `auth.resetPasswordForEmail(email, {redirectTo})`                                | `POST /auth/v1/recover`                        | Redirect: `/auth-callback.html?flow=recovery`; callback sets a sessionStorage recovery flag then redirects to `/#/account` which shows the new-password form.   |
| Set new password            | `auth.updateUser({password})`                                                    | `PUT /auth/v1/user`                            | Only after a recovery session or normal signed-in confirmation.                                                                                                 |
| Resend verification         | `auth.resend({type: 'signup', email, options: {emailRedirectTo}})`               | `POST /auth/v1/resend`                         | 60-second UI cooldown; server rate limits apply.                                                                                                                |
| Sign out                    | `auth.signOut({scope})`                                                          | `POST /auth/v1/logout`                         | Local scope default; global scope for all devices.                                                                                                              |
| Delete account              | Client `fetch` / `functions.invoke`                                              | `POST /functions/v1/delete-account`            | Requires fresh user JWT; explicit password re-auth first (Section 14.2).                                                                                        |

### 18.3 Data endpoints

**A. Read own progress (migration preview, cloud export, conflict recovery read)**

- `GET /rest/v1/user_progress?select=schema_version,revision,sections,section_hashes,updated_at,client_updated_at&user_id=eq.<own uuid>`
- Access: `authenticated` with RLS policy; `anon` denied. Even if `user_id` filter is omitted or points to another user, RLS returns only the caller's row.
- Response `200`: array of zero or one object `{schema_version, revision, sections, section_hashes, updated_at, client_updated_at}`.
- Errors: `401` missing/expired JWT; `403` insufficient privilege.

**B. Read own revision archive**

- `GET /rest/v1/progress_revisions?select=id,replaced_revision,previous_sections,payload_bytes,replaced_at&order=id.desc&limit=20`
- Access: `authenticated` with RLS own-row policy; `anon` denied.
- Response `200`: array of own archive rows.

**C. Create initial progress row**

- `POST /rest/v1/rpc/create_progress`
- Request body:

```json
{
  "p_sections": { "completed": {}, "quiz": { "history": [], "perTopic": {} } },
  "p_section_hashes": { "completed": "64-char-lowercase-hex", "quiz": "64-char-lowercase-hex" },
  "p_client_id": "random-device-uuid"
}
```

- Behaviour: inserts only if no row exists for `auth.uid()`; never overwrites.
- Response `200`:
  - `{ "status": "created", "revision": 1, "section_hashes": {...}, "updated_at": "..." }`
  - `{ "status": "exists", "revision": <bigint>, "sections": {...}, "section_hashes": {...}, "updated_at": "..." }` (client must run preview/merge; never retry blindly).
- Errors: `401` no/invalid JWT; `400` validation failure such as unknown section key, bad hash, size over limit, malformed JSON.

**D. Sync progress (push changed sections, pull remote changes)**

- `POST /rest/v1/rpc/sync_progress`
- Request body:

```json
{
  "p_base_revision": 3,
  "p_base_hashes": { "completed": "…", "quiz": "…", "notes": "…" },
  "p_changed_sections": { "quiz": { "history": [], "perTopic": {} } },
  "p_changed_hashes": { "quiz": "…" },
  "p_client_id": "random-device-uuid",
  "p_archive_all": false
}
```

- Pull-only call: send `p_changed_sections: {}` and `p_changed_hashes: {}` with the last known `p_base_revision == current revision`; returns hashes only. If the server revision differs, it returns the conflict response containing only sections whose server hash differs from `p_base_hashes`.
- Response `200` variants:
  - `{ "status": "ok", "revision": 4, "section_hashes": {...}, "updated_at": "...", "archive_skipped": false }` — changed sections were applied (or pull found nothing).
  - `{ "status": "conflict", "revision": 7, "section_hashes": {...}, "changed_sections": {...}, "updated_at": "..." }` — no write occurred; client three-way merges and retries with the new revision/hashes.
  - `{ "status": "missing" }` — no progress row exists; client offers initial create flow rather than auto-creating.
- Server guarantees: relies only on `auth.uid()`, ignores any client user id, locks the row, enforces key allowlist/hash format/size limits, archives only permitted sections within budget, and never overwrites on stale base revision.
- Errors: `401`; `400` validation/size error; `500` unexpected (client retries with backoff, data unchanged server-side on rollback).

**E. Delete account**

- `POST /functions/v1/delete-account`
- Headers: `Authorization: Bearer <access token>`, `Content-Type: application/json`, `apikey: <publishable key>`.
- Request body: `{ "confirm": "DELETE" }`.
- Success `200`: `{ "deleted": true }`.
- Errors: `400 { "error": "confirmation_required" }`; `401 { "error": "unauthorized" }` (includes already-deleted users); `405 { "error": "method_not_allowed" }`; `429` if function-level throttling is enabled; `500 { "error": "deletion_failed" }`. No email, token, or user id in responses or logs.
- Behaviour: JWT verified via `auth.getUser()`; hard delete through admin API; cascades remove all public rows.

### 18.4 Endpoint abuse limits

| Control               | Value                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth requests per IP  | Supabase defaults: sign-up/sign-in 30 per 5 min; token 150 per 5 min; verification 30 per 5 min; per-user confirmation/reset/OTP windows 60 seconds |
| Auth emails           | Built-in 2/hour project-wide every plan → custom SMTP required; SMTP provider limits apply                                                          |
| Progress write body   | ≤256 KB changed sections and ≤1 MiB resulting row                                                                                                   |
| Revision archive      | ≤20 rows and ≤256 KB payload per user                                                                                                               |
| Sync conflict retries | ≤5 attempts per cycle with jitter, then pause and surface "Sync paused — retry"                                                                     |
| Account deletion      | Password re-auth + explicit `DELETE` body + valid JWT; one hard-delete call per invocation                                                          |

## 19. Frontend integration plan

### 19.1 Design principles

- No production build step is added; all new browser code is static ES modules under `js/sync/` plus one static callback page.
- Feature flag `enabled` defaults to `false`; while false the new SDK and sync modules are never imported or fetched, no account UI or navigation entry appears, no new CSP origin is contacted, and app behavior matches Phase 4A exactly.
- Local-first remains synchronous: `Store.save()` stays non-blocking; all sync/auth work happens asynchronously after first paint or on user action.
- UI reuses existing layout classes, design tokens, and accessibility conventions (`.card`, `.btn`, `.chip`, `.sec`, labeled inputs, visible focus states, 44px touch targets, `prefers-reduced-motion` respected).

### 19.2 Files and modules

| Path                                                                            | Type                            | Responsibility                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `js/cloud-config.js`                                                            | New                             | Exports frozen config `{ enabled: false, supabaseUrl: '', supabasePublishableKey: '' }`. Public values only; updated in a dedicated owner-approved commit when a project exists.                                                    |
| `js/vendor/supabase/supabase-js.mjs` and `LICENSE`                              | New vendored file               | Pinned official browser ESM build of `@supabase/supabase-js`; version and SHA-256 recorded in `docs/phase4b-vendor.md`. No CDN script origin added.                                                                                 |
| `js/sync/sync-schema.js`                                                        | New pure module                 | Section allowlist, collect/normalize sections from `Store.data`, strip device-local fields, canonical JSON serialization, SHA-256 hashing via WebCrypto, payload validation.                                                        |
| `js/sync/merge.js`                                                              | New pure module                 | Two-way and three-way merge rules, tombstones, conflict archive entries, merge report, safety assertions.                                                                                                                           |
| `js/sync/sync-store.js`                                                         | New browser module              | IndexedDB `physix-sync` opening/migrations for `state`, `base`, `backups`, `conflicts`; backup retention; no auth tokens.                                                                                                           |
| `js/sync/auth-client.js`                                                        | New browser module              | Lazy-imports vendored SDK, creates client with PKCE config, session helpers, generic error mapping, auth state events, callback handling helpers.                                                                                   |
| `js/sync/sync-engine.js`                                                        | New browser module              | Dirty tracking, debounce, sync cycle, conflict retries, backoff, online/focus/visibility triggers, tab lease, status events.                                                                                                        |
| `js/sync/views-account.js`                                                      | New browser module              | Renders `#/account` signed-out forms, signed-in status panel, migration preview dialog, conflict review, recovery, export, deletion.                                                                                                |
| `js/sync/boot.js`                                                               | New browser module              | Entry loaded lazily when `CLOUD_CONFIG.enabled` is true and browser is idle or account route opens; wires engine and views.                                                                                                         |
| `js/auth-callback.js` + `auth-callback.html`                                    | New                             | Minimal analytics-free page that completes PKCE email links (confirm/recovery) and redirects to `/#/account`; sets sessionStorage flag for recovery flow; clears the query string from history.                                     |
| `js/utils.js`                                                                   | Modify                          | Emit `store:changed` at end of `Store.save()`; add `Store.replaceDataFromSync(patch)` that validates merged allowlisted sections, preserves non-synced/device-local fields, swaps data, and saves.                                  |
| `js/views.js`                                                                   | Modify                          | Register `case 'account'`; lazy-load account/sync only when cloud flag enabled (or render local-only information page with zero network when disabled).                                                                             |
| `js/app.js`                                                                     | Modify                          | Make one-time "no account" toast conditional; if cloud enabled, add account button/status indicator after boot idle; keep drawer building from `#mainnav` working.                                                                  |
| `js/progress.js`                                                                | Modify                          | Signed-in sync-bound handling for reset/import (Sections 12.3, 14.2); add link to account export/sync; keep existing export/import behavior when signed out.                                                                        |
| `js/profile.js`, `login.html`                                                   | Modify lightly                  | Keep local-only profile behavior and existing test passing; add note/link to optional cloud account view; do not conflate local profile name with auth identity.                                                                    |
| `index.html`                                                                    | Modify                          | Minimal: keep analytics scripts/consent mode intact; update consent banner wording to mention optional accounts if approved; no static account nav markup needed because the entry point is injected dynamically only when enabled. |
| `css/style.css`                                                                 | Modify                          | Account view, dialogs, status badges, forms, focus states reusing existing variables and responsive patterns.                                                                                                                       |
| `vercel.json`                                                                   | Modify (owner-gated CSP change) | Add `https://<project-ref>.supabase.co` to `connect-src`; add `frame-ancestors 'none'`; no new script-src origins.                                                                                                                  |
| `privacy.html`, `terms.html`                                                    | Rewrite before launch           | Accounts, cloud sync, data inventory, subprocessors, retention, rights, children's section, contact.                                                                                                                                |
| `supabase/**`                                                                   | New backend source              | Migrations, Edge Function, tests/config (Section 20).                                                                                                                                                                               |
| `tests/unit/*.test.mjs`, `tools/verify-account*.mjs`, `tests/integration/*.mjs` | New tests                       | Section 21.                                                                                                                                                                                                                         |

### 19.3 Boot and runtime sequence

1. Page loads as today; `Store.load()` runs synchronously; first paint unaffected.
2. If `CLOUD_CONFIG.enabled === false`: nothing else happens. `#/account` shows a local-only explanation page with no network calls.
3. If enabled: after first paint (idle callback or timeout), `boot.js` dynamically imports `auth-client.js`, initializes the SDK, checks existing session asynchronously, and shows a small account status indicator only if useful. Opening `#/account` triggers immediate lazy load if idle load has not run yet.
4. Signing in with no cloud binding puts the device in `migrationPending` and opens the preview dialog; no background write occurs until the user confirms.
5. While `syncBound`, Store saves emit `store:changed`; the engine debounces 3 seconds, computes section hashes, and runs a sync cycle if online. Delivery failures never throw into UI code or block local saves.

### 19.4 Callback page details

- `auth-callback.html` contains no analytics scripts, no third-party scripts, and loads only `/js/auth-callback.js` (module) and minimal inline styles or the shared stylesheet.
- Script reads `window.location.search`: validates `code` and optional `flow` (`confirm` or `recovery`), calls the SDK's PKCE code exchange on a client configured with `detectSessionInUrl: false` (manual exchange) so behaviour is explicit. On success, sets `sessionStorage['physix-auth-flow'] = 'recovery'` when applicable and does `location.replace('/#/account')`. On failure, shows an accessible error message with a link back to `/#/account` (no sensitive details).
- Because the page has no analytics and replaces the URL, PKCE codes never reach GA/Vercel analytics page URLs.
- Email templates in Supabase must use redirect URLs that pass Supabase's redirect allowlist: production origin `https://physix-academy.vercel.app/auth-callback.html` (with optional `?flow=` query allowed by pattern) and localhost URLs only in the local/dev project.

### 19.5 State and error UX

- Signed-out account view: clear explanation that accounts are optional and local progress already works; tabs for Sign in / Create account / Forgot password; password show/hide toggle with accessible label; inline field errors with `aria-live="polite"`.
- Signed-in view sections: identity (masked email with reveal), sync status and last sync time, Sync now, Sync/device settings, Backup & export, Recovery, Sign out, Sign out all devices, Danger zone (Delete cloud account).
- Status states: Local only; Not synced yet; Syncing; Synced; Offline — saved on this device; Action needed (N conflicts); Sync paused; Signed out. Use text + icon, not color alone.
- Dialogs (migration preview, reset, delete account, conflict review) trap focus, close on Escape (except destructive confirmation mid-request), restore focus to trigger, and are labelled with `aria-labelledby`.
- All user strings including notes and lab text are rendered with `textContent` or `esc()`; account UI never interpolates user data into raw HTML.

### 19.6 Performance and regression constraints

- Lazy-loaded modules do not run for anonymous users; verify no extra requests on initial load when flag is off.
- Record vendored SDK size and ensure lazy loading does not regress `audit-perf` thresholds or first-contentful-paint in CI's local audit.
- Adding the account route/view must not change existing route rendering, navigation active states, mobile drawer behavior, or ARIA labels tested by Phase 4A suites.

## 20. Backend implementation plan

### 20.1 Repository layout

```text
supabase/
  config.toml
  migrations/
    20261216000100_phase4b_progress_schema.sql
    20261216000200_phase4b_progress_rpcs.sql
  functions/
    delete-account/
      index.ts
  tests/
    authz.test.mjs        # Node integration test against local stack
    delete-account.test.mjs
```

- SQL migration files contain schema, constraints, RLS, grants, policies, and functions; every migration is forward-only and additive, with a documented reverse SQL script for rollback.
- Edge Function is TypeScript for the Supabase Deno runtime; keep imports pinned to documented runtime-supported modules and verify at implementation time against current Supabase Edge Function docs.
- No Supabase project ref, keys, SMTP credentials, or secrets are committed. `supabase/config.toml` contains local-only settings (default local URLs/ports, `verify_jwt` setting, function config) and no production secrets.

### 20.2 Migration 1 — schema, RLS, grants

1. Create `public.user_progress` and `public.progress_revisions` exactly as specified in Sections 7.2 and 7.3, including check constraints and indexes.
2. `alter table ... enable row level security` on both tables.
3. `revoke all` on both tables from `anon` and `authenticated`; `grant select` to `authenticated` only.
4. Create the two own-row SELECT policies using `(select auth.uid()) = user_id`.
5. Ensure `anon` has no schema usage additions or function access; keep default Supabase `anon`/`authenticated` schema privileges limited to what PostgREST needs for allowed RPCs/SELECTs, and verify with tests.
6. Run the Supabase database linter locally and review SQL output (no RLS-disabled tables, no overly broad policies, security-definer search_path warnings resolved). Security Advisor is reviewed again in the hosted project dashboard on staging before launch.

### 20.3 Migration 2 — RPC functions

Implement `public.create_progress` and `public.sync_progress` with:

- `security definer` and `set search_path = ''`.
- Fully qualified references (`public.user_progress`, `public.progress_revisions`, `auth.uid()`).
- `revoke all on function ... from public, anon; grant execute on function ... to authenticated;`.
- Shared validation rules: allowlist of section keys (Section 7.2), each hash matches `^[0-9a-f]{64}$`, `p_changed_sections` and `p_changed_hashes` have identical key sets, changed-section payload under 256 KB, resulting row under 1 MiB, `p_client_id` trimmed to 64 characters, `p_base_revision` positive.
- `create_progress`: single `insert ... on conflict (user_id) do nothing returning ...`; if no row returned, return existing row payload as `exists`; caller must be authenticated.
- `sync_progress`: `select ... for update` on own row (returns `missing` if none); if revision differs from `p_base_revision`, compute `changed_sections` as keys where current server hash differs from `p_base_hashes` and return `conflict` without writing; if no changed sections return `ok` without bumping revision; otherwise validate merged result size, update row with `sections = sections || p_changed_sections`, `section_hashes = section_hashes || p_changed_hashes`, incremented revision, device id, timestamps; archive per Section 7.3/7.6 steps 6–8; return `ok`.
- Concurrency: row-level `for update` lock serializes two devices writing at the same time; the second sees the new revision and gets `conflict`, then merges client-side. No advisory locks needed.
- Avoid dynamic SQL entirely; use `jsonb` operators and loop over allowlisted keys. Guard against dividing logic with `null`; treat absent keys precisely (absent `base_hashes` key means client had no base for that section).
- Do not create SECURITY DEFINER helpers exposed to `public` without explicit revoke/grant; prefer inline logic or private-schema helpers with locked-down execute privileges.

**Testing note:** implement `tests/` SQL-backed checks before wiring frontend, and verify functions with a local Supabase stack. Local development requires Docker plus the Supabase CLI as developer tooling (not an app dependency; no `package.json` change). Installing these tools and starting the local stack is part of Stage 2 and does not touch any external production project.

### 20.4 Edge Function — `delete-account`

Implementation outline (Deno TypeScript):

1. Handle CORS preflight `OPTIONS` with explicit allowed origin list (production site origin; localhost dev origin for local testing only), methods `POST, OPTIONS`, headers `authorization, apikey, content-type, x-client-info`.
2. Accept only `POST`; otherwise `405`.
3. Read `Authorization` header, require `Bearer <jwt>`. Create a user-scoped Supabase client with the runtime-provided project URL and publishable/anon key plus forwarding the caller's JWT; call `auth.getUser()`. If error or no user → `401 {error:'unauthorized'}`.
4. Parse JSON body; require `confirm === 'DELETE'`; otherwise `400 {error:'confirmation_required'}`.
5. Create an admin client using the runtime-provided project URL and server-only secret key (use the current documented runtime-injected server secret variable; verify exact env var name in current Supabase docs at implementation; do not print env object). Call `auth.admin.deleteUser(user.id)`.
6. On success return `200 {deleted:true}`. On failure log only a generic error code/message without email/token, return `500 {error:'deletion_failed'}`.
7. Never trust body-supplied ids; never return user ids or provider errors; keep function small and reviewed.

### 20.5 Dashboard and provider configuration checklist (owner approval required)

- Create Supabase organization/project only after owner approval; choose approved region and Free plan; record project ref and publishable key (public).
- Auth settings: enable Email provider; require email confirmation; disable anonymous sign-ins; disable signups until launch approval; set minimum password length 12 and strong password policy if offered; set Site URL and redirect allowlist to production `/auth-callback.html` pattern plus localhost only for dev/testing; configure JWT expiry (default 3600 seconds; consider shorter, owner decision); enable secure email change/password change.
- Custom SMTP: connect owner-approved provider, verify sender domain (SPF/DKIM/DMARC), set sender name/address, customize confirmation/recovery emails without tracking pixels/branding that requires paid plan. Test deliverability and reset links.
- Edge Function secrets/env: rely only on auto-injected Supabase URL/keys for the function runtime; if any custom secret or allowed-origin setting is added, it is owner-entered in Supabase dashboard/CLI, never committed. Record env-var changes in owner approval log.
- Keep Storage and Realtime disabled/unused; keep Pro features off on Free; do not enable leaked-password protection or other paid features without approval.
- Enable GitHub/Vercel/Supabase 2FA for owner accounts (owner action).

## 21. Testing strategy

### 21.1 Unit tests — pure sync modules (Node test runner, no browser)

Add `tests/unit/sync-schema.test.mjs` and `tests/unit/merge.test.mjs` using the existing `node --test` pattern:

- Canonical JSON/hash: stable key order at all nesting levels, arrays order-preserving, unicode/surrogate handling, identical data hashes equally across key insertion orders.
- Section collection: device-local fields stripped (`settings`, `assessment.currentSession`), allowlist enforced, defaults handled when sections missing, unknown keys preserved on client and not silently uploaded.
- Validation: rejects unknown keys, malformed hashes, oversized payloads, non-object section maps, overlong client id.
- Merge rules for every section in Section 12.2: union/dedupe, timestamp earliest wins, delta-add counters, no double counting on repeat merge, tombstones newest wins, reset marker behavior, cap overflow archived not dropped, notes/lab conflicts preserved, derived XP/level/path recomputation, unknown-key preservation.
- Invariant/property-style tests with deterministic seeded random generator across many base/local/remote combinations:
  - `merge(base, x, x)` returns `x` (idempotence).
  - Merging the same triple twice is deterministic.
  - Monotonic counters/completed/XP never fall below `max(local, remote)` absent reset markers.
  - Every non-empty conflicting value is present either in merged output or conflict archive.
  - Re-running merge with merged output and same remote adds nothing new (convergence).
- Performance sanity: merging 1,000 quiz records and large notes stays under a small time budget (for example well below 100 ms) in Node.

### 21.2 Backend authorization and database tests (local Supabase stack)

`tests/integration/authz.test.mjs` and `delete-account.test.mjs` run against the local stack started by the Supabase CLI:

- Create users A and B through local admin API; obtain real user JWTs.
- Anonymous key: `SELECT` on both tables returns permission error/empty; RPC `create_progress`/`sync_progress` denied for `anon`.
- User A creates progress; user A can read own row; user B's SELECT with A's `user_id` filter returns empty; user B cannot call RPC to modify A's row (RPC always keys off `auth.uid()`); direct `INSERT/UPDATE/DELETE` by authenticated user is denied by missing grants/policies.
- `create_progress` twice: second call returns `exists` with existing data unchanged.
- `sync_progress` with stale `p_base_revision` returns `conflict` with only changed sections vs provided base hashes and leaves row revision/data unchanged.
- Concurrent sync with same base revision from two clients: exactly one succeeds, the other gets `conflict`; row lock verified.
- Pull-only call with current revision returns hashes only; with stale revision returns conflict sections; no revision bump on pull.
- Archive: notes/lab changes create archive row; `p_archive_all` includes other present sections; 20-row and 256 KB budget pruning works; oversized unarchivable payload returns `archive_skipped: true`; archive rows not readable by another user.
- Limits: unknown section key, bad hash, mismatched changed keys, >256 KB request, >1 MiB stored row, overlong client id rejected.
- Cascade deletion: `auth.admin.deleteUser(A)` removes A's rows; B's rows untouched.
- Edge Function: valid JWT + `DELETE` deletes auth user and rows; missing/invalid JWT, spoofed body user id, wrong confirm text, GET method all handled correctly; already-deleted user returns `401`; function logs contain no token/email.

### 21.3 Browser suites with mocked Supabase network (always-on CI)

New Playwright scripts under `tools/` following existing `verify-*.mjs` patterns, using route interception for `**/auth/v1/**`, `**/rest/v1/**`, `**/functions/v1/**`, and overriding `js/cloud-config.js` via `page.route` to enable the feature without any production backdoor or real backend:

- Flag-off parity: no Supabase requests, no account button/nav, all routes render with zero console errors.
- Auth flows: sign-up validation and generic success message; confirmation via mocked `/auth-callback.html?code=...` redirects to `#/account` with no analytics requests on callback; login, logout keeps local progress; password reset request and recovery set-password flow; expired/error links show friendly message.
- Migration: fresh sign-up shows "Check your inbox" then preview; declining ("Not now") makes zero cloud writes; confirming uploads after backup entry exists; existing cloud row preview with merge/use cloud/replace cloud choices; local backup stored before action.
- Sync: simulated answer triggers debounced sync with changed sections; success updates revision/base; mocked conflict returns remote changed section, three-way merge preserves both notes and shows conflict badge; conflict review keeps both versions; reset while signed in sends tombstones and requires confirmation; "Sync paused" after repeated conflicts.
- Offline: set browser context offline, complete lesson/quiz, reload, reconnect, assert sync call and no data loss; mocked 500/network errors show status without blocking local saving.
- Account deletion: below-min password/reauth failure stops call; confirm text required; success clears binding and signs out while keeping local data; "also erase local" clears local keys/IDBs; `500` and offline states show safe errors; masked email display.
- Export: progress backup and account export produce valid JSON with expected envelope and no tokens/keys; imported progress backup still works.
- Security/privacy assertions: DOM text does not include raw injected `<script>` from note content (XSS check), analytics requests/beacons never contain email, tokens, note text, or PKCE `code`.
- Accessibility and responsive: run axe-based audit on `#/account` signed-out and signed-in states, dialogs; mobile viewport (390px) no horizontal overflow; keyboard-only operation of dialogs and forms.
- Performance: initial load with flag off issues no new requests; with flag on, SDK load is lazy and `audit-perf` thresholds remain green.

### 21.4 Staging integration suite (owner-approved test project; manual/protected workflow)

- Can be a separate Free test project (second of the two Free projects) or shared staging project; never use real student data.
- Test with synthetic email addresses on a domain controlled by owner/test inbox; verify real email delivery, confirmation link and recovery link redirect to `/auth-callback.html` and complete PKCE exchange, custom SMTP sender/domain passes SPF/DKIM/DMARC.
- Two browser contexts (two devices): sign in both, make different progress on each, verify merge convergence and no data loss; test concurrent writes; test sign-out all devices; test local-only continue.
- Account deletion E2E with a throwaway test user: verify via owner-run SQL/CLI that auth user and both public tables have zero rows; verify other device handles 401 without deleting local data.
- Check rate-limit headers/messaging and email provider quotas under a small burst using test accounts only.

### 21.5 Regression, accessibility, performance, and simulation gates

- Keep all existing Phase 4A gates green: `npm run verify:4a`, all 11 Playwright suites, `audit-a11y`, `audit-perf`, simulation health audit, ESLint, Prettier.
- Add new unit tests to the unit runner invocation or a dedicated `verify:4b` script that CI runs; do not remove or weaken existing checks.
- Manual + automated checks that existing local export/import, reset, streak, achievements, path, lab, assessment, and simulations are unchanged when flag is off.

### 21.6 Test hygiene

- No real emails, tokens, secrets, or student notes in test fixtures, CI logs, screenshots, or committed files.
- Verification screenshots stay under `shots/` or temp paths and are never committed.
- Local Supabase default keys are local-only and must never be used in production config.

## 22. CI/CD

### 22.1 Existing pipeline to preserve

- `.github/workflows/phase4a-quality.yml` remains the primary quality gate: installs tooling without modifying manifests, runs ESLint, Prettier check, `npm run verify:4a` (28 unit tests), starts a local Python server, runs the 11 Playwright suites, `audit-a11y`, and `audit-perf`. It must stay green after every Phase 4B commit.
- `.github/workflows/simulation-health-audit.yml` remains unchanged; no simulation engine or physics code is modified by Phase 4B.
- Vercel continues to auto-deploy every push to `main` with no build step.

### 22.2 New workflow — `phase4b-quality.yml`

Trigger: `push` to `main` and `phase4b`, `pull_request` targeting `main`, and `workflow_dispatch`. Pin GitHub Actions and Supabase CLI versions (for example via an explicit CLI version argument) so upgrades are deliberate commits.

| Job                   | Runs on                                                                                 | What it does                                                                                                                                                                                                                                                                                                    | Secrets                             |
| --------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `static-and-unit`     | Every trigger                                                                           | Checkout, Node 22, existing no-save tooling install, `npx eslint .`, `npx prettier --check .`, `npm run verify:4a`, new sync unit tests (`node --test tests/unit/sync-*.test.mjs` or extended `verify:4b` script).                                                                                              | None                                |
| `browser-mocked`      | Every trigger                                                                           | Install Playwright Chromium; start Python HTTP server on 4312; run new mocked-backend account/sync suites and regression `verify-profile`, plus accessibility checks for `#/account`.                                                                                                                           | None                                |
| `backend-local`       | Push to `main` and `phase4b`, PRs (recommended)                                         | Use GitHub-hosted Ubuntu Docker to run Supabase CLI (`supabase start`, `supabase db reset` applying migrations, `supabase functions serve` for Edge Function), then run `tests/integration/*.mjs` with local default URL/keys output by the CLI.                                                                | None (local default demo keys only) |
| `secret-scan`         | Every trigger                                                                           | Lightweight grep of tracked changes for `sb_secret_`, legacy service-role JWT patterns, and accidental `.env`/key files; allow only documented placeholder text in docs.                                                                                                                                        | None                                |
| `staging-integration` | `workflow_dispatch` only, protected GitHub Environment `staging` with required reviewer | Runs real-backend integration suite against an owner-approved staging project. Uses environment secrets `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_PUBLISHABLE_KEY`, and (only if DB verification is automated) a test-only secret key stored solely in that protected environment. Never triggered by fork PRs. | Protected environment secrets only  |

- The `backend-local` job is recommended because it proves RLS and RPC behavior on every change. It adds CI minutes because of Docker image pulls and Supabase startup; if CI minutes become a concern, run it on pushes to `main` and phase4b plus PRs labeled `backend`, with documented owner approval. Local developers run the same commands.
- No production credentials are stored in GitHub. Staging secrets are entered by the owner in GitHub Environment settings, masked, and never printed; the integration script must not echo env values.
- Tests must not rely on downloading unpinned code at runtime. The vendored SDK has a recorded hash check in tests or docs.

### 22.3 Branch and release flow

1. Work on branch `phase4b` (or small feature branches merged into it), never directly on `main` for Phase 4B changes.
2. Each stage in Section 27 is one or more small commits with tests; open a PR into `main` or merge after both Phase 4A and Phase 4B checks are green. Since `main` auto-deploys to Vercel, merge only when the change is safe with feature flag off (Stages 1–5) or explicitly approved for rollout (Stage 6).
3. Backend migrations and Edge Functions are **not** deployed automatically by merging code. They are applied only through an owner-approved manual step using the Supabase CLI against the approved project.
4. Production activation is a separate, approved commit/step (config flag + CSP + privacy/terms + Auth registration toggle) as detailed in Section 23.
5. Rollback draft: reverting a commit on `main` triggers Vercel auto-deploy of the previous static files; backend rollback uses documented reverse migrations or forward fixes under owner approval.

## 23. Deployment and rollback

### 23.1 Pre-deployment checklist (all owner-gated)

- Blueprint approved and decisions recorded (Section 28).
- Privacy Policy, Terms of Service, consent copy, children's/privacy policy decision, and grievance contact finalized with legal review sign-off.
- All Phase 4A gates and Phase 4B CI jobs green on the release commit; staging integration suite passed against the approved staging project.
- Supabase project created on Free plan (no card), region chosen, baseline settings recorded.
- Custom SMTP configured and tested; sender domain SPF/DKIM/DMARC verified; email templates reviewed; redirect allowlist contains only production `/auth-callback.html` (and dev URLs only in dev project).
- Migrations reviewed line by line, applied to staging and local, Security Advisor warnings reviewed/cleared.
- Edge Function deployed to staging and tested; server secret confirmed present only in function runtime env.
- Frontend config contains only the publishable key and project URL; `enabled` still `false` until final activation step.
- CSP `connect-src` includes only the exact production Supabase origin; `frame-ancestors 'none'` added if approved; no new `script-src` origins.
- Rollback plan rehearsed locally/staging (flag off, static revert, function redeploy, signups disabled).
- Production smoke test script prepared using a throwaway internal test account, never a real student account.

### 23.2 Production rollout sequence

1. **Code dark launch:** merge Stages 1–5 code with `js/cloud-config.js` `enabled: false`; Vercel auto-deploys; verify all Phase 4A production smoke checks (routes, simulations, zero console errors) and confirm no new network calls.
2. **Project setup:** owner creates production Supabase project, enables Auth email settings with **signups disabled**, configures SMTP and templates, sets redirect allowlist and site URL, keeps Storage/Realtime unused.
3. **Database and function deploy:** owner approves applying migrations and deploying `delete-account` via CLI; verify tables/RLS/function exist and no unexpected grants; run harmless internal checks.
4. **Config and CSP commit:** owner approves commit adding Supabase project URL and publishable key to `js/cloud-config.js` (flag still `false`) and updating `connect-src` CSP + security headers; merge, verify Vercel deploy and no requests are initiated while flag is off.
5. **Internal verification:** temporarily enable signups in Supabase (owner gate), create a throwaway production test account, run end-to-end checks: confirm email, callback page, sign in, migration preview, sync two browsers, conflict merge, export, delete account, confirm zero rows remain. Close signups again if not launching immediately.
6. **Public activation:** publish updated privacy/terms/consent copy, flip `enabled: true` in `js/cloud-config.js` (approved commit), enable public signups in Supabase, announce/enable account entry point. Monitor auth/SMTP delivery and function errors during the window.
7. **Post-launch monitoring:** daily checks for first two weeks, then weekly: Supabase database size, egress, MAU, auth error rates, SMTP bounce/limit notices, Edge Function errors, security advisories; record in owner log. Set an internal review date to decide Pro upgrade based on actual thresholds.

### 23.3 Rollback matrix

| Failure scenario                            | Rollback action                                                                                                                                                                        | Data impact                                                                                               | Approval / who                                                            |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Frontend bug or UI regression               | Revert the offending commit on `main` (Vercel redeploys previous static files) or merge commit setting `enabled: false`.                                                               | Local Store data untouched; sync stops; already-synced cloud data stays at last accepted revision.        | Owner approval for revert/flag change; can be immediate emergency action. |
| Sync/merge defect risking data correctness  | Set `enabled: false` immediately to stop all client sync; preserve local data and local backups; fix, add regression tests, re-release.                                                | Cloud data unchanged after flag off; local data intact. Recovery from local backups/revision archive.     | Emergency flag-off approved by owner; fix forward.                        |
| Registration abuse or email sending failure | Disable signups in Supabase Auth dashboard; keep sign-in for existing accounts; adjust SMTP/rate limits/CAPTCHA decision.                                                              | Existing accounts and data unaffected.                                                                    | Owner dashboard action.                                                   |
| Edge Function failure                       | Redeploy previous function version from git; if unavailable, disable in-app deletion temporarily and have owner handle explicit deletion requests via Supabase dashboard admin delete. | No data loss; deletion requests may be delayed.                                                           | Owner.                                                                    |
| Database migration defect                   | Prefer forward-fix migration; if severe, run documented reverse SQL (additive tables/functions only) and restore affected rows from backups/export. Disable sync flag while fixing.    | Depends on defect; Free has no provider PITR, so never run destructive migrations and always stage first. | Owner approval for any production migration change.                       |
| CSP or security header breaks site/auth     | Revert `vercel.json` change on `main`; Vercel redeploys previous headers; verify key routes.                                                                                           | None.                                                                                                     | Immediate revert; notify owner.                                           |
| Provider outage, pause, or quota breach     | App remains local-first and usable; show offline/paused sync status; owner restores project in Supabase dashboard if paused or upgrades to Pro if quota-driven; resume sync.           | No local data loss; remote changes queue locally until sync resumes.                                      | Owner for restore/upgrade/billing.                                        |
| Secret key suspected leaked                 | Rotate secret key in Supabase dashboard immediately; update Edge Function runtime env (if manually stored); review logs; monitor.                                                      | No client data deletion required.                                                                         | Owner immediate security action.                                          |
| Legal/compliance concern                    | Set `enabled: false` and disable public signups; unpublish account UI immediately while retaining cloud data for existing users pending resolution.                                    | Local and cloud data preserved.                                                                           | Owner + legal.                                                            |
| Staging project misconfigured               | Reset/recreate staging project (synthetic test data only).                                                                                                                             | Test data only.                                                                                           | Engineering; no owner approval for test data reset.                       |

### 23.4 Post-launch verification and upkeep

- Re-run production smoke tests after every release touching app shell, routing, CSP, or cloud code: routes render with zero console errors, anonymous flows work with no new network calls when signed out, sign-in/sync works with internal test account, cookie banner and consent intact.
- Monthly dependency/security review: Supabase advisories, pinned SDK version (vendor updates via explicit commit with hash recorded), GitHub Actions versions, CLI version pins.
- Re-verify pricing and limits quarterly; watch Supabase deprecation of legacy `anon`/`service_role` keys (early 2027 per docs) and ensure the function uses current server secret injection before then.

## 24. Security threat model

Assumptions: attackers can read all frontend source, register accounts, send arbitrary HTTP requests with the publishable key, and attempt malicious payloads. The browser is untrusted; Supabase and Vercel infrastructure are trusted only for hosting/compute, not for authorization decisions by the client.

| #   | Threat                                          | Vector                                                                                                 | Impact                                                | Mitigation                                                                                                                                                                                                         | Verification                                                                                                        |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 1   | Credential stuffing / brute force               | Repeated login/signup/reset attempts                                                                   | Account takeover / email abuse                        | Supabase IP rate limits (verified defaults), generic error messages, strong 12+ char password guidance, optional CAPTCHA/Turnstile later, monitoring auth failures                                                 | Staging rate-limit test; UI error mapping tests                                                                     |
| 2   | Account enumeration                             | Signup/reset responses revealing existing email                                                        | Privacy leak                                          | Generic responses for signup/reset/login-not-confirmed flows; Supabase email enumeration protections where available; no public profile lookups                                                                    | Browser tests assert identical messages for new/existing email mocks                                                |
| 3   | Password reset poisoning / open redirect        | Redirect link to attacker site leaking PKCE code or session                                            | Account takeover                                      | Redirect URL allowlist in Supabase Auth settings limited to production `/auth-callback.html` and dev URLs; PKCE single-use codes; callback page validates path and uses `location.replace`; no token in hash       | Staging config review; callback tests; redirect allowlist checklist                                                 |
| 4   | Session token theft via XSS                     | Malicious note/import content rendered as HTML; inline script injection; third-party script compromise | Session hijack, data exposure                         | All user content via `textContent`/`esc()`; review account rendering; existing CSP; no new script origins; vendored SDK self-hosted; tokens never logged; short-lived JWT via SDK; ability to sign out all devices | XSS Playwright tests with script payloads; CSP audit; `secret-scan`; manual code review                             |
| 5   | CSRF                                            | Cross-site requests using ambient cookies                                                              | Unauthorized changes                                  | Auth uses bearer tokens in Authorization header (not cookies); no cookie-based session; PostgREST RPC requires JSON body; `form-action 'self'`                                                                     | Endpoint review; tests confirm cookie-less requests rejected without bearer token                                   |
| 6   | IDOR / broken authz                             | Changing user id in URL/body; direct table queries; RPC misuse                                         | Read/modify another student's progress                | RLS enabled on all tables; `anon` zero grants; `authenticated` only own-row SELECT; writes only via SECURITY DEFINER RPC using `auth.uid()`; all inputs validated; user id never accepted from client              | `authz.test.mjs` covers A/B/anon/direct table/RPC; CI `backend-local` required                                      |
| 7   | Secret key exposure                             | Secret key committed, bundled, logged, pasted in chat, or leaked from CI                               | Full database bypass, account deletion abuse          | Secret key only in Supabase Edge Function runtime env; frontend gets publishable key only; function never logs env/tokens; protected GitHub environment for any staging secret; secret scan job; rotation runbook  | Repo grep/secret-scan; manual review of frontend bundle and CI logs; dashboard config checklist                     |
| 8   | Auth token/code leakage to analytics            | PKCE `code` in page URL captured by GA/Vercel scripts                                                  | Session takeover                                      | Dedicated analytics-free `auth-callback.html`; query string replaced immediately; no GA/Vercel scripts on callback; no PII sent in events                                                                          | Playwright asserts callback makes no analytics requests and analytics never sees code/email/notes                   |
| 9   | Forged or replayed JWT to Edge Function         | Calling delete-account with crafted/expired/already-used token or body user id                         | Delete another account / bypass auth                  | Function calls `auth.getUser()` against Supabase Auth for every request; ignores body ids; requires `confirm: "DELETE"`; platform validates JWT signature; returns generic errors                                  | Edge Function integration tests with missing/invalid/expired/other-user tokens                                      |
| 10  | Malicious or oversized payloads                 | Huge JSON, unknown keys, bad hashes, massive notes/quiz data, rapid repeated writes                    | Storage exhaustion, errors, denial for other users    | 1 MiB row check, 256 KB request limit, allowlisted keys, hash format validation, input type checks, client pre-validation, size warning in UI, per-user row lock; archive budget caps storage                      | Validation tests in authz suite; unit tests for schema; monitor DB size                                             |
| 11  | Lost updates / sync race                        | Two devices write at same time; stale revision overwrite; tab races                                    | Student progress silently lost                        | Optimistic `revision` check with `select ... for update`; conflict returns remote changes; client three-way merge with no-silent-delete assertions; pre-merge local backups; revision archive; retry cap           | Concurrency test in `authz.test.mjs`; merge unit/property tests; mocked conflict tests; staging two-device test     |
| 12  | Cross-user data leak via export/revisions       | RLS misconfiguration on revision table; export reads wrong row                                         | Progress/notes disclosure                             | Same own-row RLS on both tables; export only uses own session and own SELECT; tests B cannot read A revisions                                                                                                      | Authz tests; browser export tests with mocked second-user isolation                                                 |
| 13  | Incomplete account deletion                     | Function fails mid-way, wrong order, or tokens remain valid                                            | Privacy violation / stale personal data               | Single admin `deleteUser` call with FK cascade; verify zero rows in tests; `401` treated as already deleted; disclosure of Pro backup retention window; local binding cleanup                                      | Integration deletion tests verifying all three tables; staging/throwaway production test; privacy policy disclosure |
| 14  | Signup spam / email bombing / cost abuse        | Automated signups, repeated resets, many requests                                                      | SMTP quota exhaustion, support burden, potential cost | Email verification required, Supabase rate limits, 60s UI cooldown, custom SMTP daily caps, optional CAPTCHA decision, no card on Free Supabase; monitor SMTP usage                                                | Rate-limit tests; monitoring checklist; owner approval before adding paid SMTP                                      |
| 15  | Email spoofing/phishing                         | Spoofed sender using project name                                                                      | Reputation/phishing risk                              | Custom SMTP with verified domain SPF/DKIM/DMARC; plain branded templates; no credential requests in emails                                                                                                         | DNS verification evidence recorded at setup                                                                         |
| 16  | Supply chain compromise                         | Tampered vendored SDK, malicious upstream package update, unpinned CI tool                             | Token theft / code execution                          | Vendor pinned official browser build with recorded version and SHA-256; no runtime npm dependencies; no new CDN; pinned CI actions/CLI; review updates as explicit commits                                         | Vendor doc hash check; diff review; dependency review                                                               |
| 17  | Analytics/privacy leakage                       | GA/Vercel events with email, notes, tokens, or user id                                                 | Privacy/compliance breach                             | No PII in URLs (callback page), no user id/email in analytics calls, consent-gated GA, privacy copy updated, review analytics config on account routes                                                             | Browser tests assert no PII in requests; manual network review                                                      |
| 18  | Shared/public device exposure                   | Student leaves session open; local data readable by next person                                        | Account/data exposure                                 | Clear sign-out labels, sign-out all devices, session persists per SDK standard; privacy page advises signing out on shared devices; optional local erase; no sensitive data displayed in toasts/status             | UX review; browser tests for sign out flow                                                                          |
| 19  | Minor's data processed without required consent | Public signup by under-18 users; stale privacy copy                                                    | Legal/regulatory and trust harm                       | Owner legal decision between 18+ attestation, parental consent, or deferred registration; updated privacy/terms; consent checkbox; analytics restrictions; no public profiles; feature flag off until approved     | Legal sign-off gate; privacy policy review; code supports age-attestation toggle                                    |
| 20  | Provider pause/outage/cost surprise             | Free project paused during inactivity; scale exceeds free tier; paid tier card used accidentally       | Sync unavailable / unexpected charge                  | Monitor usage; explicit owner decisions on keep-alive vs Pro; keep spend cap enabled on Pro; alert thresholds; local-first works offline; rollback/upgrade procedure                                               | Owner gate log; monitoring checklist; pricing re-verification                                                       |
| 21  | Backdoor/unsafe RPC behavior                    | SECURITY DEFINER search_path hijack; public execute grants; SQL injection                              | Privilege escalation/data breach                      | `set search_path = ''`, fully qualified identifiers, no dynamic SQL, revoke from public/anon, grant only authenticated; RLS advisor + tests                                                                        | SQL review; Security Advisor; authz tests attempt anon execute                                                      |
| 22  | Pre-existing CSP/HTML weakness                  | `script-src 'unsafe-inline'` and `cdn.jsdelivr` already allowed; local data unencrypted at rest        | XSS risk beyond Phase 4B scope                        | Phase 4B adds no new inline scripts or third-party origins; account UI uses safe DOM APIs; tightening existing CSP is a separate tracked hardening task; browser storage risk documented in privacy page           | CSP diff review; XSS tests; tracked follow-up issue                                                                 |
| 23  | Data deletion/backup retention confusion        | Pro backups retain deleted rows up to 7 days                                                           | User expectation mismatch                             | Privacy policy states backup retention window; in-app delete copy explains cloud deletion and local erase; support runbook                                                                                         | Legal/privacy copy review; deletion UI test                                                                         |
| 24  | Lockout / unusable auth due to config mistake   | Missing SMTP, redirect mismatch, disabled provider                                                     | Users cannot register or log in                       | Staging dry-run with real email, checklist, gradual activation, rollback steps (restore SMTP/settings/flag off)                                                                                                    | Staging suite; production internal test account before opening signups                                              |

Residual accepted risks after mitigations: localStorage session tokens remain vulnerable to any successful same-origin XSS (existing CSP has `unsafe-inline`); Free plan lacks leaked-password protection, single-session control, session timeouts, automated backups, and pause immunity; students can lose device-local unsynced data if they clear browser storage (mitigated by export and sign-in sync but not eliminated). These are recorded for owner acceptance in Section 28.

## 25. Acceptance criteria

Phase 4B is complete only when every item below is verified with evidence (test output, CI run, staging run, production smoke record) after owner approval of implementation:

| #    | Criterion                                                                                                                                                                                                                     | Verification method                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| AC1  | Email + password registration works with verification email and generic responses; password rules enforced                                                                                                                    | Staging integration test with real SMTP; mocked browser tests; auth settings checklist                                |
| AC2  | Login, logout, session restore/refresh, password reset with recovery callback all work; logout preserves local progress                                                                                                       | Mocked browser suites; staging integration; manual smoke                                                              |
| AC3  | Authorization isolation: anonymous has no table/RPC access; user A cannot read/write user B data via API, filters, RPC, or revisions; direct table writes denied                                                              | `tests/integration/authz.test.mjs` in CI `backend-local`; staging run                                                 |
| AC4  | No secret key or service-role credential in frontend JS, repo, docs, CI logs, or analytics; publishable key only in config; Edge Function verifies JWT                                                                        | Secret scan, grep, manual review, Edge Function tests                                                                 |
| AC5  | Safe local-to-cloud migration: preview shows local vs cloud counts; automatic local backup exists before action; explicit confirmation required; "Not now" performs zero cloud writes; validation and recovery path exist     | Mocked browser migration tests; staging two-state test; unit tests                                                    |
| AC6  | Cloud progress stored per account with allowlisted sections, size limits, revision archive budget, and RLS                                                                                                                    | Authz tests; schema tests; DB checks                                                                                  |
| AC7  | Cross-device sync works incrementally and pulls remote changes; two browser contexts converge                                                                                                                                 | Staging integration two-device test; mocked sync tests                                                                |
| AC8  | Conflict resolution never silently deletes data; conflicting notes/lab values preserved and reviewable; monotonic counters never decrease; tombstones/reset work with backups                                                 | Merge unit/property tests; mocked conflict UI tests; staging conflict test                                            |
| AC9  | Offline and local-first compatibility: app works offline signed in or signed out; dirty state survives reload; reconnect syncs; flag off causes zero new network/SDK activity                                                 | Playwright offline tests; flag-off parity test; existing Phase 4A gates                                               |
| AC10 | Account deletion: requires fresh password re-auth + typed confirmation; removes Supabase Auth user and both public table rows via cascade; local progress preserved by default; optional local erase works; failures are safe | Edge Function integration tests; mocked browser tests; staging/throwaway production verification with row-count check |
| AC11 | Data export: local progress backup format unchanged; account export downloads valid JSON with account/cloud/revisions/local data and zero tokens/secrets                                                                      | Browser export tests; JSON schema assertions                                                                          |
| AC12 | Rate limiting and abuse controls documented and active: Supabase auth limits, custom SMTP quotas, 60s client cooldown, optional CAPTCHA decision recorded                                                                     | Staging auth test; settings screenshot/checklist (no secrets)                                                         |
| AC13 | Privacy and compliance: privacy.html, terms.html, consent wording updated and legally reviewed; minors decision implemented; grievance contact published; analytics no PII and auth callback analytics-free                   | Legal sign-off record; browser analytics assertions; content review                                                   |
| AC14 | Automated tests: new unit tests, mocked browser suites, backend authz tests pass; all Phase 4A unit/browser/a11y/perf/simulation checks remain green                                                                          | GitHub Actions runs for Phase 4A and Phase 4B workflows on final commit                                               |
| AC15 | Staging integration suite passes end-to-end against real Supabase project with custom SMTP; production smoke tests pass after approved rollout                                                                                | Staging workflow run log summary; production smoke checklist with timestamps                                          |
| AC16 | Rollback verified: feature flag off stops sync and leaves local/cloud data intact; static revert deploys; Edge Function redeploy process tested on staging                                                                    | Rollback drill record on staging; documented runbook                                                                  |
| AC17 | Costs and gates respected: Free plan used with no card by default; any upgrade/billing/purchase/env change has explicit owner approval; Free-tier usage recorded; monitoring plan active                                      | Owner approval log; Supabase billing/usage screenshot; cost review                                                    |
| AC18 | Documentation updated: architecture, data model, vendor version/hash, privacy, terms, runbook, and Phase 4B release note; stale-doc issues either fixed or tracked                                                            | Documentation review; Prettier check; owner sign-off                                                                  |

## 26. Risk register

Likelihood/impact are planning judgments: H = high, M = medium, L = low.

| ID  | Risk                                                                                                                    | Likelihood                              | Impact | Mitigation                                                                                                                                                                           | Owner gate / follow-up                     |
| --- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| R1  | Supabase Free project pauses after ~1 week of low DB activity, breaking sync                                            | M                                       | M      | Normal traffic helps; optional tested keep-alive; Pro removes pausing; offline/local-first keeps app usable; owner warning emails enabled                                            | D11, D12 (keep-alive vs Pro)               |
| R2  | Built-in Supabase email limit of 2/hour makes registration unusable                                                     | H if unaddressed                        | H      | Custom SMTP configured and tested before enabling registration; provider limits monitored                                                                                            | D4 (SMTP provider/domain)                  |
| R3  | SMTP free-tier limits, deliverability failures, or unexpected email costs                                               | M                                       | M      | Choose provider with adequate free tier; SPF/DKIM/DMARC; bounce monitoring; budget cap; paid SMTP only with approval                                                                 | D4, D5 (paid service approval)             |
| R4  | Free plan has no provider backups or PITR; accidental/malicious data corruption                                         | L–M                                     | H      | Local pre-sync backups, revision archive budget, export reminders, migrations tested on staging, no destructive migrations; Pro for 7-day backups if needed                          | D11, D12                                   |
| R5  | Minors' data / DPDP Rules and international child-privacy compliance                                                    | M                                       | H      | 18+ attestation or parental consent or deferred registration decided with legal review; privacy/terms rewrite; data minimization; no public profiles                                 | D8, D9 (legal + policy)                    |
| R6  | Stale privacy.html and terms.html contradict account reality                                                            | H if unaddressed                        | H      | Rewrite as part of Stage 5, legal sign-off before public registration; keep feature flag off until done                                                                              | D8, D13                                    |
| R7  | Session token theft via XSS or third-party script                                                                       | L–M                                     | H      | Safe DOM rendering, esc(), no new script origins, self-hosted SDK, short-lived JWTs, sign-out-all, callback page free of analytics; existing CSP `unsafe-inline`/CDN is pre-existing | D7 (CSP), separate CSP hardening follow-up |
| R8  | Sync/merge bug silently loses or corrupts progress                                                                      | L–M                                     | H      | Pure merge modules with property tests and no-silent-delete assertions; revision conflicts never overwrite; backups + archive; flag-off rollback; staging multi-device tests         | Stage 1/4 exit gates                       |
| R9  | Confusing multi-device conflicts or explicit reset propagates unexpectedly                                              | M                                       | M      | Clear previews and confirmations, conflict UI keeping both versions, tombstones, backups, reset only via signed-in danger-zone flow                                                  | UX review                                  |
| R10 | Free-tier DB or egress limits exceeded as usage grows                                                                   | L at 100, M at 1,000 heavy, H at 10,000 | M      | Usage estimates and monitoring; archive budget; upgrade trigger to Pro; spend cap; payload limits                                                                                    | D12 (upgrade trigger)                      |
| R11 | Unexpected charges from Firebase Blaze, paid SMTP, or Pro if adopted                                                    | M if adopted                            | M      | Recommended stack avoids card by default; Blaze not chosen; Pro spend cap on; explicit approval before billing info or paid service; price re-verification                           | D5, D12                                    |
| R12 | Free-tier security feature gaps (no leaked-password protection, single-session, session timeouts)                       | M                                       | M      | Strong min password length and guidance; short-ish JWT expiry decision; sign-out-all; consider Pro later                                                                             | D10                                        |
| R13 | Supabase legacy `anon`/`service_role` key deprecation in early 2027 breaks function/config                              | L                                       | M      | Use publishable key in frontend and current runtime-injected server secret in Edge Function; quarterly key/deprecation review                                                        | Engineering follow-up before 2027          |
| R14 | Vendored SDK version churn, license, or size/performance impact                                                         | L                                       | M      | Pin official build with version/license/SHA-256; lazy load; update deliberately with tests and audit-perf                                                                            | Stage 3 review                             |
| R15 | GitHub Actions minutes/cost from Docker-based backend job; CI slowdowns                                                 | M                                       | L      | Scope job triggers, pin images, monitor minutes; keep browser/unit jobs fast                                                                                                         | D16 (CI additions)                         |
| R16 | Account deletion fails or leaves backup copies; user confusion about local data retained                                | L–M                                     | M      | JWT-verified Edge Function, cascade FK, verified tests, clear copy, optional local erase, backup-retention disclosure; retry/401 handling                                            | AC10, AC13                                 |
| R17 | Email enumeration or reset-link phishing/open redirect                                                                  | L–M                                     | M      | Generic responses, PKCE, strict redirect allowlist, verified SMTP domain, no token in logs                                                                                           | Staging config check                       |
| R18 | Cost/price change, currency/tax assumptions wrong                                                                       | M                                       | L      | Planning estimates labelled assumptions; re-verify before purchase; ₹0 baseline avoids exposure; owner approves any purchase                                                         | D5, D12                                    |
| R19 | Pre-existing `assessment.ability` never-written bug and stale docs/data-model inaccuracies confuse Phase 4B development | M                                       | L      | Documented here as pre-existing; not fixed in Phase 4B unless separately approved; sync merges `ability` per blueprint for future fix                                                | D17 (separate follow-up)                   |
| R20 | Provider region availability/legal cross-border transfer concerns                                                       | L–M                                     | M      | Choose region at creation after counsel input; document transfer in privacy policy; keep data minimal                                                                                | D3, D8                                     |
| R21 | Browser storage clearing or device loss before sync/export                                                              | M                                       | M      | Upfront copy, export reminders, automatic pre-migration backups, sign-in sync across devices; never promise device durability without backup                                         | UX + privacy copy                          |
| R22 | Free plan project suspension/restore window missed or owner email unmonitored                                           | L                                       | M      | Owner monitors account email; calendar reminder; Pro option; restore within documented window if paused                                                                              | D11                                        |

## 27. Implementation phases and dependencies

All stages are sequential unless noted; each is independently verifiable, leaves existing Phase 4A functionality intact, and can be rolled back by reverting its commit(s) or keeping the feature flag off. Stage 0 and Stage 1 decisions/tests may overlap, but Stage 3+ waits on the protocol contract from Stage 1 and local backend verification from Stage 2.

```mermaid
flowchart LR
  S0["Stage 0: Decisions & legal drafts"] --> S5["Stage 5: Deletion/export UI + privacy/terms"]
  S0 --> S6["Stage 6: CI/CD + approved rollout"]
  S1["Stage 1: Pure sync modules + unit tests"] --> S2["Stage 2: Local backend schema/RLS/RPC/function"]
  S1 --> S4["Stage 4: Sync engine + migration/conflict UI"]
  S2 --> S3["Stage 3: Vendored SDK + auth UI (flag off)"]
  S3 --> S4
  S3 --> S5
  S4 --> S6
  S5 --> S6
```

### Stage 0 — Decisions, legal drafts, and decision log

| Field                  | Detail                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objective              | Record owner approvals for all decisions in Section 28 and draft updated privacy/terms/consent copy for legal review without publishing misleading text.                                                                            |
| Files/modules affected | `docs/phase4b-decisions.md` (decision/approval log), draft privacy/terms changes held until approved (for example `docs/phase4b-privacy-draft.md`), no runtime code.                                                                |
| Dependencies           | Owner approval of this blueprint.                                                                                                                                                                                                   |
| Implementation details | Log each decision with date, approver, chosen option, provider/region/SMTP/age-policy/analytics/pausing choices; draft data inventory, subprocessors, retention, rights, children's and grievance sections matching Sections 14–15. |
| Tests                  | Prettier check on docs; review checklist confirming every Section 28 decision has an explicit recorded answer.                                                                                                                      |
| Security checks        | No secrets or real credentials in docs; no production access requested; privacy contact info handled appropriately.                                                                                                                 |
| Acceptance criteria    | All decisions recorded; privacy/terms drafts reviewed for legal sign-off (or dated plan if counsel review takes longer); no code or external changes.                                                                               |
| Rollback strategy      | Revert documentation commit; no runtime effect.                                                                                                                                                                                     |

### Stage 1 — Pure sync protocol modules and unit tests

| Field                  | Detail                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Objective              | Implement and exhaustively test deterministic section collection, canonical hashing, validation, two-way/three-way merge, tombstones, conflict archive, and safety assertions as pure ES modules with no network or DOM use.                                                                                                   |
| Files/modules affected | `js/sync/sync-schema.js`, `js/sync/merge.js`, `tests/unit/sync-schema.test.mjs`, `tests/unit/merge.test.mjs`; possibly `package.json` script alias only if needed (avoid changing dependencies; can run via CI command without manifest edits).                                                                                |
| Dependencies           | Blueprint approval; no backend dependency.                                                                                                                                                                                                                                                                                     |
| Implementation details | Implement Sections 7.2, 7.4, 12.1, 12.2 exactly, including allowlist, canonical JSON key sorting, SHA-256 via WebCrypto (with Node `crypto.subtle` in tests), caps and overflow archive, monotonic assertions, unknown-key preservation, path/XP derived recomputation hooks, report objects. Keep functions side-effect free. |
| Tests                  | Unit and seeded property-style tests described in Section 21.1 covering every rule and invariant; Node test runner passes under existing tooling.                                                                                                                                                                              |
| Security checks        | Validation rejects malformed input by default; no `eval`/dynamic code; no secrets; no network; pure functions do not mutate inputs.                                                                                                                                                                                            |
| Acceptance criteria    | All new unit tests pass, ESLint/Prettier pass, documented coverage of each Section 12.2 row, no imports from browser-only APIs in these modules, Phase 4A unit tests still pass.                                                                                                                                               |
| Rollback strategy      | Revert Stage 1 commits; modules are not imported by the app yet, so no user impact.                                                                                                                                                                                                                                            |

### Stage 2 — Supabase schema, RLS, RPCs, and delete-account Edge Function on local stack

| Field                  | Detail                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objective              | Build the complete backend contract locally with automated authz tests before any external project exists.                                                                                                                                                                                                                                                              |
| Files/modules affected | `supabase/config.toml`, `supabase/migrations/20261216000100_phase4b_progress_schema.sql`, `supabase/migrations/20261216000200_phase4b_progress_rpcs.sql`, `supabase/functions/delete-account/index.ts`, `tests/integration/authz.test.mjs`, `tests/integration/delete-account.test.mjs`, reverse SQL documented in migration comments or `docs/phase4b-backend.md`.     |
| Dependencies           | Stage 1 protocol shapes; local developer tooling Docker + Supabase CLI installed for Stage 2 with owner awareness (not added to app dependencies or package.json).                                                                                                                                                                                                      |
| Implementation details | Implement Sections 7, 18, and 20: tables/constraints/indexes, RLS and grants, SECURITY DEFINER functions with locked search_path and validation, archive budget/pruning, concurrency row locks, Edge Function JWT verification and admin delete via runtime secret, CORS limited to site origins.                                                                       |
| Tests                  | Run local stack migrations and integration suites in Section 21.2: anon/A/B isolation, direct write denials, create exists, conflict payloads, concurrent sync race, archive pruning/budget, limits, cascade delete, Edge Function negative/positive cases. Also run the Supabase database linter locally; Security Advisor is re-checked on hosted staging in Stage 6. |
| Security checks        | No secrets committed; no broad grants to anon; functions revoked from public/anon; no dynamic SQL; function never logs PII/tokens; verify generated OpenAPI does not expose unauthorized write endpoints.                                                                                                                                                               |
| Acceptance criteria    | Local stack resets cleanly from migrations; all integration tests pass; database linter and SQL review checklist clean; no external Supabase project created or billed.                                                                                                                                                                                                 |
| Rollback strategy      | Revert backend files and reset local stack; zero production/external impact. If later applied to staging only, recreate staging project (synthetic data).                                                                                                                                                                                                               |

### Stage 3 — Vendored SDK, account UI, and auth flows behind disabled flag

| Field                  | Detail                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Objective              | Deliver sign-up, verification callback, login, logout, session restore, password reset, and account view using the real SDK but a disabled feature flag and mocked network tests.                                                                                                                                                    |
| Files/modules affected | `js/cloud-config.js` (enabled false), `js/vendor/supabase/supabase-js.mjs` + license + `docs/phase4b-vendor.md`, `js/sync/auth-client.js`, `js/sync/views-account.js`, `js/sync/boot.js`, `js/auth-callback.js`, `auth-callback.html`, `js/views.js`, `js/app.js`, `css/style.css`, `tools/verify-account-auth.mjs`.                 |
| Dependencies           | Stage 2 endpoint contract; no production backend needed (Playwright route overrides).                                                                                                                                                                                                                                                |
| Implementation details | Vendor pinned official browser ESM build with version/hash doc; implement auth-client lazy init with PKCE and manual callback exchange; create `#/account` views, feature-flagged dynamic account entry, conditional toast; analytics-free callback page; generic error mapping and cooldowns; accessibility and responsive styling. |
| Tests                  | Mocked browser suites for auth flows, callback page (no analytics requests), validation, error states, accessibility audit, mobile layout; flag-off parity test; existing Phase 4A suites including `verify-profile`.                                                                                                                |
| Security checks        | No secret keys or tokens in repo/logs; no new script-src origin; callback page loads only self scripts; DOM rendering escapes user data; auth errors generic; review CSP compatibility (mocked routes or local test origins avoid needing production CSP changes).                                                                   |
| Acceptance criteria    | Auth flows pass against mocks; callback works with PKCE mocks and never loads analytics; flag off produces zero new network requests and unchanged UI; all Phase 4A gates still green; vendored license/hash recorded.                                                                                                               |
| Rollback strategy      | Revert Stage 3 commits or ensure `js/cloud-config.js` remains `enabled: false`; no backend or user data exists yet.                                                                                                                                                                                                                  |

### Stage 4 — Local-to-cloud migration, sync engine, conflict resolution, offline support

| Field                  | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objective              | Implement safe migration preview/backup/confirm, incremental sync with optimistic revision handling, three-way merge application, conflict review, reset semantics, offline queue, multi-tab safety, and recovery UI.                                                                                                                                                                                                                              |
| Files/modules affected | `js/sync/sync-store.js`, `js/sync/sync-engine.js`, expanded `js/sync/merge.js` integration, expanded `js/sync/views-account.js`, `js/utils.js` (`store:changed`, `replaceDataFromSync`), `js/views.js`, `js/progress.js` (reset/import interception and account links), `tools/verify-account-sync.mjs`, `tools/verify-account-offline.mjs`, `tools/verify-account-migration.mjs`.                                                                 |
| Dependencies           | Stages 1, 2, and 3.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Implementation details | Implement Sections 10–13 and 14.1 export support: IndexedDB `physix-sync` stores, debounce/backoff/triggers, device id, tab lease/BroadcastChannel best-effort, pull/conflict retries capped at 5, pre-sync local backups (newest 5), pre-replace cloud snapshot, guarded Store replacement preserving device-local keys, reset tombstones with confirmation, recovery UI from archive, conflict review keeping both versions, sync status events. |
| Tests                  | Mocked Playwright suites for migration choices/cancel zero writes, incremental sync, conflict merge and review, reset, offline reload/reconnect, 500/network failure status, multi-tab race, recovery; unit tests still pass; manual two-tab verification.                                                                                                                                                                                         |
| Security checks        | Client validates incoming sections before applying; never writes raw remote user id fields; user content rendered safely in conflict/recovery UI; no conflict path deletes data silently; backups contain no auth tokens; size caps handled with clear messages.                                                                                                                                                                                   |
| Acceptance criteria    | All mocked sync/migration/offline suites pass; unit property tests pass; flag off unchanged; existing local export/import and reset behavior preserved when signed out; Phase 4A gates green.                                                                                                                                                                                                                                                      |
| Rollback strategy      | Revert Stage 4 commits while keeping `enabled: false`; since no production sync was enabled, local data and Phase 4A behavior are unaffected.                                                                                                                                                                                                                                                                                                      |

### Stage 5 — Account deletion UI, export UI, privacy/terms/consent updates

| Field                  | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Objective              | Complete user-facing deletion and export flows, update legal pages and consent copy with approved Stage 0 drafts, and keep local profile page coherent.                                                                                                                                                                                                                                                                                                                                |
| Files/modules affected | Expanded `js/sync/views-account.js` (delete dialog, re-auth, local erase option, export downloads), `js/sync/sync-store.js` (backup cleanup/download helpers as needed), `js/progress.js`, `js/profile.js`, `login.html`, `privacy.html`, `terms.html`, `index.html` (consent banner wording if needed), `docs/architecture.md`, `docs/data-model.md`, `docs/phase4b-vendor.md`, `docs/phase4b-backend.md`, `tools/verify-account-delete-export.mjs`, `tools/verify-account-a11y.mjs`. |
| Dependencies           | Stage 0 approved legal drafts; Stage 2 Edge Function; Stage 3/4 account UI and sync store.                                                                                                                                                                                                                                                                                                                                                                                             |
| Implementation details | Implement Section 14 flows (`POST /functions/v1/delete-account` invocation with fresh re-auth, typed DELETE, optional local erase scope, error/401 handling), both export envelopes, download blob handling, privacy/terms/consent publication text after legal approval, privacy contact, backup-retention disclosure, local profile note linking to account view without breaking `verify-profile.mjs`.                                                                              |
| Tests                  | Mocked browser tests for deletion success/500/offline/already-deleted/local-erase, export JSON contents without tokens/secrets, import compatibility, legal-page link/route checks, a11y checks; staging deletion verification once staging project exists (can run at Stage 6 start).                                                                                                                                                                                                 |
| Security checks        | Fresh password re-auth before delete; no tokens/hashes in exports; delete copy unambiguous; local erase scope explicit; no analytics scripts in callback page; privacy page accurately matches implementation and Section 15 inventory.                                                                                                                                                                                                                                                |
| Acceptance criteria    | Deletion and export tests pass; privacy/terms/consent copy signed off and published-ready; local profile test green; documentation updated and Prettier clean; no public accounts enabled yet.                                                                                                                                                                                                                                                                                         |
| Rollback strategy      | Revert docs/UI commits; if legal pages were already deployed with account flag off, either keep accurate-is-not-yet-available wording or revert to prior pages while keeping registration disabled; no data impact.                                                                                                                                                                                                                                                                    |

### Stage 6 — CI/CD workflows, staging verification, owner-approved production rollout

| Field                  | Detail                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Objective              | Add automated CI coverage, verify against an owner-approved staging project with real SMTP, then dark-launch and activate production only after explicit owner approvals, with monitoring and rollback drills.                                                                                                                                                                                                                       |
| Files/modules affected | `.github/workflows/phase4b-quality.yml`, `tests/integration/*.mjs` CI wiring, `tools/verify-account-*.mjs` if not already in Stage 3–5, `js/cloud-config.js` (production values, flag false then true), `vercel.json` (Supabase origin in `connect-src`, `frame-ancestors 'none'`), `docs/phase4b-runbook.md`, release notes; owner dashboard settings outside repo.                                                                 |
| Dependencies           | Stages 0–5 complete; owner approvals D2–D5, D7, D13, D16 (project creation, SMTP, migration deploy, CSP/config, CI additions, registration launch); staging project exists.                                                                                                                                                                                                                                                          |
| Implementation details | Add workflow jobs in Section 22, protected staging environment, secret scan. Run staging suite: real email verification/reset, two-browser sync/conflict, deletion row-count check, rate-limit messaging, analytics/PII checks. Then execute Section 23.2 rollout steps with recorded approvals, dark launch flag off, internal throwaway production test, privacy/terms publish, flag on + signups enabled, post-launch monitoring. |
| Tests                  | Both CI workflows green on final commit; staging integration suite passes; production internal-account smoke passes (auth, callback, sync, conflict, export, deletion, zero rows check); anonymous production smoke verifies routes and zero new network requests when signed out; rollback drill (flag off + re-enable) completed on staging.                                                                                       |
| Security checks        | Staging/production secrets only in protected GitHub environment/Supabase runtime, never in repo/logs/screenshots; CSP exact origin; signups disabled until launch; spend cap on if Pro; verify no service-role string in frontend bundle; verify Privacy/Terms live and accurate; verify owner 2FA on GitHub/Vercel/Supabase.                                                                                                        |
| Acceptance criteria    | Section 25 acceptance criteria all verified with evidence; production smoke passes; monitoring plan active; owner sign-off on launch; cost recorded (expected ₹0 at launch on Free).                                                                                                                                                                                                                                                 |
| Rollback strategy      | If any smoke check fails before public announcement, set `enabled: false`, disable signups in Supabase, revert config/CSP if needed via git revert; cloud test data deleted via throwaway account deletion; production remains on Phase 4A behavior. After launch, rollback matrix in Section 23.3 applies.                                                                                                                          |

## 28. Summary, decisions requiring owner approval, and STOP

### 28.1 Blueprint summary

- **Architecture:** optional cloud layer around the existing local-first `Store`. Anonymous use stays fully local with zero backend calls. Signed-in students get email/password accounts via Supabase Auth (managed, no custom password storage), a per-user progress document plus bounded revision archive in Postgres protected by RLS and two `SECURITY DEFINER` RPCs, and a JWT-verified Edge Function for hard account deletion. The client sync engine is lazy-loaded behind a default-off feature flag, performs explicit-preview/backup/confirm migration, incremental section-hash sync with optimistic revision checks, deterministic non-destructive three-way merge, local conflict/recovery archives, offline queuing, and safe reset/tombstone behavior.
- **Local-first preservation:** `Store.data` schema and synchronous local saving are unchanged except emitting `store:changed` on save and a validated `replaceDataFromSync` helper; existing local backup format, routes, simulations, physics engines, and Phase 4A tests remain intact.
- **Privacy by design:** email + password only, no public profiles, device-local settings/profile excluded from sync, in-app export and deletion, analytics-free auth callback, updated privacy/terms and children's-data policy gate before public registration.

### 28.2 Recommended backend provider

**Supabase Free (managed Auth + Postgres + RLS + Edge Functions)**, upgrading to **Supabase Pro** at the agreed trigger. No Firebase (Firestore rules/NoSQL/backups/Blaze billing constraints and card requirement) and no custom backend (violates managed-auth-only constraint or adds a second auth vendor and heavy security engineering) for Phase 4B.

### 28.3 Estimated costs

| Students | Recommended setup                                                                | Estimated cost                                 | Card / charge note                                                          |
| -------- | -------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| 100      | Supabase Free + custom SMTP free tier                                            | $0 / ₹0                                        | No Supabase card; verify SMTP provider free tier                            |
| 1,000    | Supabase Free under average assumptions; Pro optional for backups/pause immunity | $0 / ₹0 Free; optional ~$25/mo (~₹2,200) Pro   | No card on Free; Pro requires card with spend cap on                        |
| 10,000   | Supabase Pro single project + custom SMTP                                        | ~$25/mo (~₹2,200) + SMTP ~$0–15/mo (~₹0–1,320) | Card required for Pro and possibly paid SMTP; owner approval before billing |

### 28.4 Major security risks

1. **Minor students' personal data and legal compliance:** current Privacy Policy/Terms say no accounts/no servers; DPDP Rules children's provisions require verifiable parental consent for under-18 users by the reported May 2027 date, and international rules may also apply. Public registration must wait for owner legal decision and updated pages (18+ attestation, parental consent flow, or deferral).
2. **Service-role/secret key exposure:** only the Edge Function may hold the secret key; any leak bypasses RLS. Mitigate with runtime-only secrets, JWT verification, secret scanning, rotation runbook.
3. **Authorization/isolation defects:** RLS, grants, and RPC `auth.uid()` behavior are the data boundary; require automated A/B/anon/direct-access tests in CI and staging before launch.
4. **Sync data loss or silent overwrites:** optimistic revision checks, non-destructive merge rules, backups, archive budget, property tests, conflict UI, and flag-off rollback are mandatory.
5. **XSS/session theft:** existing CSP includes `unsafe-inline` and a CDN script origin; Phase 4B must add no new script origins, render user content safely, keep callback analytics-free, and treat session tokens in browser storage as a residual risk.
6. **SMTP deliverability and Free-tier limits:** built-in 2 emails/hour is unusable; no Free backups and 7-day inactivity pause risk; free-tier capacity is comfortable through ~1,000 average students but 10,000 requires Pro.
7. **Abuse/cost and account deletion correctness:** rate limits/CAPTCHA decisions, SMTP quota monitoring, JWT-verified cascade deletion, and backup-retention disclosure.

### 28.5 Proposed implementation stages

- **Stage 0:** Decisions + legal/privacy drafts and decision log.
- **Stage 1:** Pure sync schema/hash/merge modules with unit and property tests.
- **Stage 2:** Local backend schema, RLS, RPCs, Edge Function, and authz integration tests on local Supabase stack.
- **Stage 3:** Vendored Supabase SDK + account/auth UI behind disabled flag + mocked browser tests.
- **Stage 4:** Migration preview/backup/confirm, sync engine, conflict resolution UI, offline support, recovery.
- **Stage 5:** Account deletion/export UI, privacy/terms/consent updates, documentation.
- **Stage 6:** CI/CD workflow additions, protected staging verification with real SMTP, dark launch, owner-approved production activation, monitoring and rollback drill.

### 28.6 Decisions requiring owner approval

No action on any item below will be taken until the owner explicitly approves it. Approvals of one gate do not imply approval of later gates.

| ID  | Decision / approval gate                                                                                                                                                                                                                                                                         | Proposed default                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| D1  | Approve this Phase 4B blueprint and authorize implementation stage by stage (preparing this blueprint only added this documentation file; it changed no app code, packages, backend, auth, DB, billing, env, or deployment).                                                                     | Approve blueprint; authorize Stages 0–1 to start, later stages gated below.                                      |
| D2  | Select Supabase as backend provider and approve creating a Supabase organization/project for production (and separately a staging project when ready).                                                                                                                                           | Supabase; create projects only after approval.                                                                   |
| D3  | Choose project region nearest to students (for example Mumbai or Singapore if offered) and initial Free plan.                                                                                                                                                                                    | Free plan, nearest approved region.                                                                              |
| D4  | Approve custom SMTP provider, sender domain/address, DNS records (SPF/DKIM/DMARC), and email templates; acknowledge provider free-tier limits and any paid-tier charge risk. Credentials entered only in Supabase dashboard by owner.                                                            | Free-tier SMTP with verified domain; no paid SMTP without further approval.                                      |
| D5  | Approve creating and applying production database tables, RPCs, and Edge Function; approve any paid service, billing info, or production env/config change before it happens.                                                                                                                    | Apply only after staging verification and recorded approval.                                                     |
| D6  | Approve vendoring a pinned official `@supabase/supabase-js` browser build into `js/vendor/supabase/` with license and SHA-256 record (no npm dependency or package.json/lockfile change).                                                                                                        | Approve vendored pinned build.                                                                                   |
| D7  | Approve CSP update in `vercel.json`: add exact `https://<project-ref>.supabase.co` to `connect-src` and add `frame-ancestors 'none'`. No new `script-src` origins.                                                                                                                               | Approve when project ref exists.                                                                                 |
| D8  | Decide minor-account policy before public registration: Option A 18+ attestation, Option B verifiable parental consent flow, or Option C defer public registration/invite-only; approve legal review of updated Privacy Policy/Terms/consent and provide grievance/privacy contact.              | Option A with legal sign-off, or defer registration until counsel advises.                                       |
| D9  | Decide analytics handling: keep Google Analytics strictly consent-gated with analytics-free auth callback, or disable GA on account/site; approve consent banner wording update.                                                                                                                 | Keep consent-gated GA with analytics-free callback; review later.                                                |
| D10 | Approve password and session policy: minimum password length 12, JWT expiry setting, and whether any Pro-only session controls (leaked-password protection, single session, session timeout) are needed later.                                                                                   | Min length 12, default 1-hour JWT with SDK refresh rotation, no Pro upgrade just for this initially.             |
| D11 | Choose Supabase Free pause mitigation: accept pause risk, test a scheduled keep-alive request, or upgrade to Pro.                                                                                                                                                                                | Accept Free pause risk initially with owner email monitoring; revisit at upgrade trigger.                        |
| D12 | Approve upgrade trigger to Supabase Pro ($25/month, card required, spend cap on) and any early upgrade for backups/pause immunity; approve all billing details before entry.                                                                                                                     | Upgrade when approaching ~1,000–2,000 active synced students, capacity risk, or backups/pause immunity required. |
| D13 | Approve enabling public registration, production env/config changes, and the production deployment/rollout window after staging tests and legal sign-off.                                                                                                                                        | Explicit final gate; signups stay disabled until then.                                                           |
| D14 | Approve deletion/export defaults: local progress kept on cloud deletion unless optional local-erase box is ticked; backup-retention wording; scope of local erase (Store, `physix-academy`, `physix-sync`, `physix-user`, `physix-tutor-history`, `physix-sniper`; analytics consent untouched). | Approve as specified.                                                                                            |
| D15 | Decide whether to add Supabase CAPTCHA/Turnstile now or only if abuse appears.                                                                                                                                                                                                                   | Start with provider rate limits; add only if needed.                                                             |
| D16 | Approve CI additions: `phase4b-quality.yml` including Docker-based local Supabase authz job and protected GitHub `staging` environment secrets; confirm GitHub Actions minute budget is acceptable.                                                                                              | Approve with backend-local job scoped to main/phase4b/PRs as feasible.                                           |
| D17 | Confirm pre-existing items are handled separately and not in Phase 4B: `assessment.ability` write-path bug, stale lines in existing docs, missing `astra/` references, existing CSP `unsafe-inline`/CDN hardening.                                                                               | Separate follow-ups, not Phase 4B blockers.                                                                      |

**STOP.** This document is a blueprint only. No Phase 4B implementation, source changes, package installations, backend project creation, authentication activation, database table creation, billing entry, environment-variable change, student-data migration, or deployment will occur until the owner explicitly approves the decisions above. Awaiting owner approval.
