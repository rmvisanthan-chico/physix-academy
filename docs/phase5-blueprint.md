# Phase 5 Blueprint — Scale, Intelligence & Ecosystem

> Status: **BLUEPRINT ONLY — no implementation beyond local Stage 0/1 artifacts**
> Created: 2026-12-17
> Owner directive recorded 2026-12-17: **Phase 5 work proceeds before the remaining
> Phase 4 stages (4B cloud stages, 4C, 4D).** Phase 4B is paused at the end of its
> Stage 1 (all committed, CI green). See `docs/phase4b-decisions.md` §2 and
> `docs/phase5-decisions.md`.
> Source proposal: ChatGPT PHASE 4 chat, 2026-12-17 — "Phase 5 should be the
> Scale, Intelligence & Ecosystem phase" (5A–5E). This blueprint expands that
> proposal into verifiable, staged, owner-gated work.

---

## 1. Purpose

Turn PhysiX Academy from a strong single-student learning site into a mature,
scalable educational platform, without losing the properties that make it work
today:

- **Local-first**: the site works 100% without an account, offline, and without
  any network call. Cloud features are additive.
- **Privacy by design**: students (many of them minors) are not a data product.
  No ads, no tracking, no public profiles, no sale or sharing of data.
- **₹0 at small scale**: the free tier of one cloud provider covers 1,000+
  active synced students; teacher tools do not add paid services in v1.
- **No silent data loss**: every merge, migration and deletion path is
  deterministic, tested, and revertible.

Phase 5 has five subtopics (the ChatGPT proposal, adopted as working names):

| ID  | Name                         | One line                                                             |
| --- | ---------------------------- | -------------------------------------------------------------------- |
| 5A  | Learning Intelligence        | Deeper analytics, long-term mastery tracking, better personalization |
| 5B  | Teacher & Classroom          | Teacher accounts, classrooms, assignments, progress monitoring       |
| 5C  | Content Ecosystem            | Authoring, validation, versioning, curriculum expansion              |
| 5D  | Platform Scale & Reliability | Performance at scale, backups, observability, security hardening     |
| 5E  | Community & Collaboration    | Shared resources and challenges, carefully moderated                 |

**Non-goals for Phase 5 v1**: monetization, advertising, public profiles,
free-form user-generated content, machine learning model training, a mobile
native app, internationalization of the UI (content stays English with Hindi
where it exists today).

## 2. Verified current state (repo facts, checked 2026-12-17)

Everything in this section was verified directly in the repository at commit
`963d2c7` (main == origin/main, CI green on both workflows). Recommendations
and assumptions are kept out of this section on purpose.

### 2.1 Content inventory

| Fact                  | Value                                                                                                                                                            | Evidence                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Levels                | 9 (`l1, l2, l3, l4, ncert9, ncert10, ncert11, ncert12, slarora11`)                                                                                               | `node tools/audit-bridge.mjs` output (2026-12-17) |
| Chapters              | 104                                                                                                                                                              | same run                                          |
| Lesson content arrays | 111 across 12 `data-*.js` files                                                                                                                                  | count of `content: [` per file, 2026-12-17        |
| Quiz questions        | 87 (`q-…` ids) across `data-quiz-a/b/c.js`; 38 distinct topic tags                                                                                               | regex count, 2026-12-17                           |
| Simulations           | 40 lazy-registered sims in `SIM_MODULE_MAP` (`js/sims-loader.js`) plus a standalone 3D page set (`sims3d-pages.js`, not in the registry)                         | source                                            |
| Knowledge graph       | 53 prerequisite edges in `KG_EDGES` (`js/graph.js`)                                                                                                              | source                                            |
| Content files         | 12 data files: `data-core.js`, `data-l3a..e.js`, `data-l4.js`, `data-ncert9..12.js`, `data-slarora11.js`, plus quiz `data-quiz-a/b/c.js` and `data-quiz-meta.js` | `js/` directory listing                           |

### 2.2 Student data model (what exists on device today)

`Store.data` (`js/utils.js`, key `physix.v1`, localStorage mirror + IndexedDB):

- `settings` (theme/font/contrast/accent) — device-local, never synced
- `completed` (lessonId → timestamp), `lastLesson`, `notes` (lessonId → text)
- `quiz.history` (≤1000 entries: `{id,qid,topic,difficulty,correct,t}`),
  `quiz.perTopic` (topic → `{correct,total}`)
- `solved`, `streakDays` (≤400 ISO dates), `timeLog` (date → seconds)
- `achievements` (version 2: xp, level, unlocked, counters, history;
  `xpToLevel(xp) = floor(sqrt(xp/50)) + 1`)
- Phase 4A-era sections: `assessment`, `path`, `lab`, `sims`, `tombstones`,
  `conflicts` (allowlisted for cloud sync by Phase 4B Stage 1 — 14 keys total)
- Device-only keys: `settings`, `physix-user`, `physix-sniper`,
  `physix-tutor-history`, `physix-consent`

### 2.3 Intelligence that already exists (Phase 5 must build on this, not replace it)

| Module                    | What it does                                                                                                                                                                                                                                                                                                                                                                         | Verified properties                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `js/mastery.js`           | Per-topic mastery from `quiz.perTopic` (min 3 answers to be non-provisional), weighted overall mastery (cap 20/topic), review queue (weak <70%, fading 70–85%), roadmap per chapter/level, next/resume lesson, one-line `recommendation()` with priority: open mistake → resume → weak topic → next lesson; explicit chapter↔topic bridge `CHAPTER_TOPICS` + `LEVEL_TOPICS` fallback | pure over `Store.data`; statuses: mastered / learning / todo |
| `js/path-engine.js`       | Prerequisite DAG from `KG_EDGES`, topological order, per-lesson plan with statuses (mastered, blocked, in-progress, weak, ready, mistake), PATH_VERSION 2                                                                                                                                                                                                                            | MASTERY_THRESHOLD 70, FADING 85, MIN_ANSWERS 3               |
| `js/mistakes.js`          | Mistake notebook ("retry until correct")                                                                                                                                                                                                                                                                                                                                             | feeds `recommendation()` priority 1                          |
| `js/assessment-engine.js` | Assessment section incl. `currentSession` (device-local)                                                                                                                                                                                                                                                                                                                             | synced minus `currentSession` (4B)                           |
| `js/prediction.js`        | Prediction feature with its own verification suite                                                                                                                                                                                                                                                                                                                                   | verified by `verify-prediction.mjs` in CI                    |
| `js/progress.js`          | Dashboard: 7-day bars, 35-day heatmap, per-level bars, focus areas (top-5 lowest topics with ≥3 answers), recent 8 answers, export/import/erase                                                                                                                                                                                                                                      | the only "analytics UI" today                                |
| `js/tutor.js`             | Local heuristic tutor (stopword-tokenized document search over all lessons)                                                                                                                                                                                                                                                                                                          | replaced/augmented by Phase 4C (real AI), not Phase 5        |

### 2.4 Platform facts

- Static site on Vercel (`vercel.json` CSP); auto-deploys `main`.
- CI: `.github/workflows/phase4a-quality.yml` (lint, prettier, `npm run
verify:4a` unit tests — 61 tests after 4B Stage 1, then 10 browser
  verification/audit steps) and `.github/workflows/simulation-health-audit.yml`
  (runs `tools/audit-sims.mjs`; **`concurrency: cancel-in-progress: true`** —
  reruns of the same ref cancel each other; observed twice during the 4B week).
- **Known flake (observed 2026-12-17, pre-existing class)**: under CI load the
  audit's "remount does not duplicate the animation loop" check failed on
  _different_ sims per run (`ktg-gas`, then `doppler` + `ncert9-echo`); all
  pass locally (verified 2/2 on `6d946c3` during the 4B week) and on rerun.
- **Known tooling defect (observed 2026-12-17)**: `tools/audit-bridge.mjs` run
  under plain Node reports `quiz topics: 0` because `data-quiz-*.js` imports
  `utils.js`, whose module scope touches `window`. It is **not** part of CI.
  Any new Node-side content tooling must parse data files statically (or shim
  globals before import) — this is the trap its own header warns about.
- No backend, no database, no real authentication exists anywhere. `login.html`
  is a local name profile. The Phase 4B sync engine (`js/sync/`) is written and
  tested but not imported by the app.

### 2.5 Legal / product constraints that bind Phase 5

- India DPDP Act: most students are minors. The 4B privacy/terms draft
  (`docs/phase4b-privacy-draft.md`, DRAFT-NOT-PUBLISHED) leaves the minors
  policy open (18+ attestation vs verifiable parental consent vs defer) —
  4B decision D8. **Phase 5B classrooms inherit that decision**: until D8 is
  resolved, classroom features must not be buildable for under-13 students.
- No external action without an explicit owner gate (see
  `docs/phase5-decisions.md`).

## 3. Architecture principles (unchanged from Phases 3–4)

1. **Pure engines, dumb UI.** All intelligence lives in dependency-free ES
   modules that take data as parameters and return deterministic results
   (`js/sync/`, `js/mastery.js`, `js/path-engine.js` pattern). New Phase 5
   engines follow the same pattern: no DOM, no network, no `Date.now()`
   (explicit `now` parameter), fully unit-tested, not imported by the app
   until their stage is approved.
2. **Local-first, cloud-additive.** Every Phase 5 feature must have a
   local-only mode that works when the student is not signed in or offline.
3. **Privacy by design.** Student raw data (notes, raw answers, exact
   timestamps) never leaves the device except the allowlisted 4B sync
   sections, and only for the student's own account. Aggregates shown to
   teachers are computed with k-anonymity (see 6.4).
4. **Deterministic and revertible.** Merges, migrations, scoring and ranking
   have stable tie-breaks; every stage's commits are revertible with zero
   user impact until the stage is wired into the app.
5. **One provider.** All cloud needs (4B + 5B + 5E) share the single
   Supabase project decided in 4B-D2. No second backend, no second vendor,
   in v1.
6. **Everything external is gated.** Creating the Supabase project, applying
   migrations, enabling anything public, spending money — each requires the
   matching `AUTHORIZED` decision in `docs/phase5-decisions.md` /
   `docs/phase4b-decisions.md`.

## 4. The dependency truth (read this first)

Phase 5B (teacher accounts, classrooms, assignments, monitoring) and 5E
(shared resources, challenges) are **cloud features**. They need:

1. Student/teacher accounts → Phase 4B Stages 2–4 (Supabase project, schema,
   auth UI), decisions 4B-D2…D13.
2. The one Supabase project that 4B creates.

Phase 5A (intelligence) and 5C (content tooling) are **local-first** and can
proceed immediately with zero external dependency. 5D (reliability) is
half-local (CI hardening, budgets) and half-cloud (backups, observability —
gated on the shared project).

**Execution order under the owner directive:**

```
NOW (no external actions)
  P5 Stage 0   blueprint + decision register          (this file + decisions)
  P5 Stage 1   pure local engines + tests             (5A retention, 5B schema, 5C validator)
  P5 Stage 2   5A Insights UI (local-only) + 5C validator in CI   [gates P5-D6, P5-D8]
  P5 Stage 3   5D CI hardening (audit retries, concurrency fix)   [gate P5-D9]

SHARED FOUNDATION (the only cloud work; unblocks everything else)
  4B Stage 2   local Supabase stack (Docker)           [gate 4B-D2/D16, local-only]
  4B Stage 3   schema/RLS/RPC incl. classroom tables   [gate 4B-D5]

THEN (cloud, in this order)
  P5 Stage 4   5B teacher & classroom app on the shared project   [gates P5-D3..D5, 4B-D13]
  P5 Stage 5   5E curated shared resources pilot — or DECLINED    [gate P5-D10]
  P5 Stage 6   5D backups/observability on the shared project     [gate P5-D11]

AFTER 4B IS DONE
  4C (AI tutor) and 4D (offline app, domain) proceed on the same foundation.
```

Nothing in this plan spends money. The Supabase free tier covers the
1,000-student target (4B blueprint §11). If the owner later prefers 4B's cloud
stages before 5B, only the order of the "shared foundation" block changes —
no design rework.

## 5. 5A — Learning Intelligence

### 5.1 Gap analysis (what is genuinely missing, verified)

The existing engines measure **cumulative** state. Nothing models **time**:

- `quiz.perTopic` is all-time; a student at 80% on _waves_ who last practised
  waves 90 days ago is reported identically to one who practised yesterday.
- `quiz.history` carries timestamps (`t`) but no engine uses them for
  recency, decay or trend (verified: `js/mastery.js`, `js/path-engine.js`
  never read `t`).
- There is no longitudinal record ("how was I in March vs now"), no
  improvement/decline trend per topic, and no study-rhythm signal beyond the
  dashboard's 7-day/35-day charts (which are drawn, not analysed).
- No cohort/class aggregate exists anywhere (obviously — no accounts yet).

### 5.2 Design — `retention-v1` engine (local, pure, Stage 1)

New module `js/insight/retention.js` (name reflects the function, not a
product promise). Pure ES module, no imports, no DOM, no clock:

```
topicRetention(snapshot, topic, now, opts?)  → {
  topic, correct, total, pctAll,             // cumulative (same basis as mastery.js)
  pctRecent,                                 // recency-weighted, window = windowDays
  lastAnsweredAt, daysSince,
  freshness: 'fresh'|'review'|'stale'|'lost'|'no-data',
  decay,                                     // exp(-daysSince / halfLifeDays)
  trend: 'improving'|'declining'|'stable'|'insufficient',
  retentionScore,                            // 0..100, see formula
}

retentionReport(snapshot, now, opts?) → {
  model: 'retention-v1', version, topics: [ …weakest-first, stable tie-breaks ],
  weakest: [ …top N by (pctAll asc, total desc, topic) ],
  rhythm: studyRhythm(snapshot, now),
  overall: { retentionIndex }                // weighted mean of retentionScore
}

studyRhythm(snapshot, now) → {
  activeDays30, activeDays7, minutes30, minutes7,
  trend: 'increasing'|'decreasing'|'steady'|'no-data',
  currentStreak, bestStreak                  // from streakDays
}
```

Formulas (documented in-code, intentionally simple and auditable):

- Recency weight of an answer age `a` days: `w = exp(-a / halfLifeDays)`,
  `halfLifeDays = 30` default. `pctRecent` uses only answers inside
  `windowDays = 30` default; fewer than `minEvidence = 3` answers in the
  window → `pctRecent = null` (honesty: not enough recent signal).
- `retentionScore = round(100 · (0.6·accAll + 0.4·accRecentEff) · (0.5 + 0.5·decay))`
  where `accRecentEff = pctRecent ?? accAll`. A student who was once 90% but
  has not answered in 60 days visibly decays; a current 70% student with
  fresh answers does not.
- `freshness` by `daysSince` (last answer, or last activity on the topic's
  chapter if the topic has no answers): fresh <7d, review 7–21d, stale
  21–60d, lost ≥60d (thresholds in `opts`, defaults conservative on purpose).
- `trend`: split the topic's history at its median answer time; both halves
  need ≥3 answers; second-half accuracy minus first-half ≥ +10pp →
  improving, ≤ −10pp → declining, else stable.
- Date-only strings (`streakDays`, `timeLog` keys) are parsed as UTC
  midnights so results are timezone-independent and deterministic.
- Input shape is the existing `Store.data` sections (`quiz`, `completed`,
  `streakDays`, `timeLog`) passed explicitly — the module never imports the
  app, so it is unit-testable in Node exactly like `js/sync/`.

**Complementarity (no duplication):** `mastery.js` stays the cumulative
"what is true" engine; `retention.js` is the "how is it changing and how
stale is it" engine. The UI (Stage 2) shows both; the recommendation engine
can later consume `freshness` as an extra signal (gated, P5-D6).

### 5.3 UI — "Insights" section on the Progress page (Stage 2, local-only)

- A new card/section on `#/progress` (not a new page): per-topic freshness
  chips (fresh/review/stale/lost), trend arrows, the study-rhythm summary,
  and a one-line "your memory is fading fastest on X — a 10-minute review".
- No new persisted data in v1: computed on demand from existing sections.
  (An optional device-local snapshot log for longitudinal charts is P5-D7 —
  default: not built.)
- Anonymous students see it too (it is all local). This is the 5A payoff
  that exists **before any cloud work**.

### 5.4 Acceptance criteria (5A)

- AC5A-1: `retention-v1` passes a unit suite including boundary tests for
  every freshness class, trend class, and the min-evidence fallback.
- AC5A-2: report is byte-identical for reordered input with the same data
  (determinism test).
- AC5A-3: no change to any existing dashboard number (mastery/roadmap
  outputs untouched — separate modules, no shared writes).
- AC5A-4: Insights section renders with zero network requests, offline.
- AC5A-5: all Phase 4A CI stays green after the UI lands.

## 6. 5B — Teacher & Classroom

### 6.1 Design (v1: invite-only, small classes, zero PII)

- **Teacher accounts**: reuse 4B's Supabase email auth; role column
  `teacher` vs `student`. Teacher sign-up is **invite-only in v1** (owner
  adds teachers directly; no public teacher registration). Gate: P5-D3.
- **Classrooms**: a classroom has a name, a 6-character join code from a
  non-ambiguous alphabet (no `0/O/1/I`), and a roster. Caps: 100 students,
  50 active assignments. Schema module `js/classroom/schema.js` (Stage 1)
  defines and validates the whole shape locally before any cloud table
  exists, so the RPC/RLS design (4B Stage 3) can be written against it.
- **Joining**: a student with an account enters the join code. Age-band
  rules (inherit 4B-D8): `under-13` cannot join (rejected); `13-17` joins
  only with `parentalConsent: true` recorded at join time; `18+` joins with
  attestation. Until 4B-D8 is decided, the classroom stage cannot be
  enabled — the schema enforces the _stricter_ matrix (under-13 always
  rejected) from day one.
- **Identity**: students appear to teachers as an **alias** (2–30 chars,
  student-chosen, default generated). Real names, email, phone never exist
  in the classroom tables. This is a hard schema rule, not a convention.

### 6.2 Assignments (v1 kinds)

| Kind         | targetId   | Purpose                                                                                                               |
| ------------ | ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `lesson`     | lesson id  | "read + finish this lesson"                                                                                           |
| `sim`        | sim id     | "run this simulation, note one observation" (observation stays on the student's device — teachers never see it in v1) |
| `quiz-topic` | quiz topic | "practise this topic until your accuracy is 70%+" (target is local; only the _completion flag_ syncs)                 |
| `free`       | —          | open study with due date                                                                                              |

Due window 1–720 hours. The assignment row stores **intent** (what, when);
completion is a per-student boolean derived from the student's own synced
sections — the teacher row never accumulates raw student results.

### 6.3 What the teacher sees

- Roster: alias + joined date + active/inactive. Never email, never age
  beyond band, never notes.
- Per assignment: how many students marked it complete (count + %, not a
  list of who, in v1 — the per-student list is a P5-D5 decision).
- Class aggregate per quiz topic: `{correct, total, studentsPracticed}` —
  computed from students' own synced `quiz.perTopic`, **k-anonymity ≥ 3**:
  a topic is omitted from the class view when fewer than 3 students have
  answers on it (a 3-student class sees topic aggregates only for topics all
  three touched; a 2-student class sees counts of completions only). This
  prevents re-identifying a student in a small class from their pattern.
- Weekly digest (email, reuses 4B-D4 SMTP): class completion + topic
  aggregates. No individual student data.

### 6.4 Privacy model (the line we do not cross)

1. Raw answers, notes, mistake notebooks, exact timestamps: **device +
   student's own synced row only**. Teachers cannot query them; RLS makes it
   impossible, not just discouraged.
2. Teachers see aggregates and completion flags, with k-anonymity ≥ 3 on
   anything per-topic.
3. Class codes are join-only: a code reveals nothing about the classroom to
   non-members (4B RLS: membership check on every read).
4. Deletion: a student leaving a classroom erases their roster row and any
   per-student completion flags (one RPC, verified by test); the account
   deletion flow (4B §14) covers the rest.
5. Minors: nothing about a minor's class membership is visible to anyone but
   the minor's own device and (with consent recorded) their classroom's
   teacher, as an alias.

### 6.5 Cloud shape (4B Stage 3, extended)

`classrooms(id, code unique, name, owner_id, created_at)`,
`class_members(classroom_id, user_id, alias, age_band, parental_consent,
joined_at, active)`, `assignments(id, classroom_id, kind, target_id,
due_in_hours, created_at, note)`, `assignment_progress(assignment_id,
user_id, completed_at)` — all RLS: owner reads/writes own; member reads
classroom + own row only; no anon role. Exact SQL lands in 4B Stage 3
(deliverable of the shared foundation), designed against
`js/classroom/schema.js` so client and server validate the same shape.

### 6.6 Acceptance criteria (5B)

- AC5B-1: schema module rejects every invalid shape in a property-based
  suite; valid classroom round-trips `validateClassroom` cleanly.
- AC5B-2: the age-band matrix (under-13 reject / 13-17 consent / 18+
  attestation) is unit-tested as a truth table.
- AC5B-3: redaction functions provably drop other students' aliases (unit
  test with a 5-student fixture).
- AC5B-4: k-anonymity: a topic with 2 contributors is absent from the class
  aggregate (boundary tested at 2 vs 3).
- AC5B-5: RLS tests (in the local Supabase stack, 4B Stage 2/3) show a
  member cannot read another member's row or another classroom's room.
- AC5B-6: zero teacher-facing UI reachable until P5-D13-equivalent
  (4B-D13 rollout gate) is authorized.

## 7. 5C — Content Ecosystem

### 7.1 Current state (verified)

Content is hand-written JS: 12 data files push into `CURRICULUM` (9 levels,
104 chapters, 111 lessons) and `QUIZ_BANK` (87 questions, 38 topics),
registered 40 sims + standalone 3D pages, 53 `KG_EDGES`. Versioning is git
(the site is a static build; "content release" = commit to main). The only
content guard in CI is the chapter↔topic bridge, and its Node path is broken
(§2.4) — so today, renaming a chapter or a quiz topic ships silently.

### 7.2 v1 — "content is code, verified" (no CMS, no authoring UI)

1. **`tools/audit-content.mjs`** (Stage 1 module + runner; gate P5-D8 to add
   to CI): static-parse the data files (regex/AST, no module import —
   explicitly to avoid the `window` trap in §2.4) and fail on: duplicate
   lesson/chapter/question ids; KG edge referencing a nonexistent chapter;
   lesson `content` block of unknown type (the 17 documented block types the
   renderer actually implements, verified in `js/blocks.js`: h, p, ul, why,
   intuition, def, mistakes, revise, formula, formulas, derive, example,
   table, svg, sim, quiz, video); `sim` block referencing an unregistered sim id;
   quiz question without `topic`/`difficulty`/4 choices/valid answer index;
   chapter with zero lessons; topic referenced by `CHAPTER_TOPICS`/
   `LEVEL_TOPICS` but absent from the bank (the reverse of what
   audit-bridge checks, and runnable under plain Node).
2. **Authoring guide** (`docs/content-authoring.md`): the block schema, id
   conventions, how to add a lesson/sim/level, how to map new chapters to
   quiz topics, and the command to run the validator locally.
3. **Versioning stays git** in v1: a content change is a reviewed commit
   with the validator in CI; the changelog section of `docs/release.md`
   notes user-visible additions. (A headless-CMS/authoring-UI option is
   deliberately deferred: at 111 lessons and one author, a CMS is a cost
   without a benefit. Revisit only when a second author appears — recorded
   as open question Q5-C1.)
4. **Curriculum expansion** (the actual "ecosystem" goal): L3/L4 and NCERT
   lines exist as data files; the growth path is new lessons into existing
   structures plus KG edges, all validator-checked. No new runtime content
   format in v1 — adding one is a P5 decision, not a default.

### 7.3 Acceptance criteria (5C)

- AC5C-1: validator fails on every seeded defect in a fixture suite
  (duplicate id, dangling KG edge, unknown block, unregistered sim, 3-choice
  question, …) and passes on the real repo at `963d2c7`.
- AC5C-2: validator runs under plain Node with no DOM globals (regression
  guard against the audit-bridge trap).
- AC5C-3: CI step added only after P5-D8; until then the tool runs on demand.
- AC5C-4: authoring guide exists and its "add a lesson" walkthrough is
  executed once end-to-end (test fixture, not a real lesson) in CI or a
  recorded run.

## 8. 5D — Platform Scale & Reliability

### 8.1 Local (Stage 3; gate P5-D9)

- **CI audit hardening**: (a) bounded retry (2 attempts, fresh page) for the
  audit's remount-loop checks — the flake observed during the 4B week
  (different sims per run; all pass locally); (b) fix
  `simulation-health-audit.yml` concurrency so a rerun does not cancel the
  run it is replacing (or document the expected behaviour and stop rerunning
  mid-run); (c) keep `verify-simstore`'s catalogue wait bounded and explicit.
  All three are tool-only changes, no app changes.
- **Performance budget**: `tools/audit-perf.mjs` already runs in CI; add an
  explicit budget (first interactive < 3.5s on a throttled mobile profile,
  bundle size cap on the initial HTML+JS) so "scale" is measured, not felt.
- **Accessibility pass**: `audit-a11y.mjs` in CI; new Phase 5 UI (Insights,
  teacher views) must pass before merge (WCAG-ish basics: contrast, focus,
  labels — same bar as the existing UI).
- **Security checklist** (review, not code): CSP review after the Supabase
  origin is added (4B-D7), dependency pinning, no `unsafe-inline` expansion,
  secrets only in Vercel env / Supabase, rate limits on public endpoints
  (4B-D15), and a written incident procedure (who does what, in one page).

### 8.2 Cloud (Stage 6; gates P5-D11, reusing 4B infrastructure)

- **Backups**: nightly Postgres PITR (Supabase feature) enabled once the
  project exists; monthly restore drill (documented, one command); export of
  the student table into the owner's own storage once a month (the
  "we can always get it back" guarantee).
- **Observability**: Supabase log drains + a minimal Vercel function log for
  the sync endpoint; a single dashboard (queries, error rate, sync latency)
  — no APM vendor, no user-level tracing.
- **Reliability at 10k**: load-test the sync RPC with 1k simulated devices
  (scripted, local) before the 4B-D12 upgrade trigger; the Pro upgrade
  decision stays with 4B-D12, Phase 5 adds no new upgrade trigger.

### 8.3 Acceptance criteria (5D)

- AC5D-1: five consecutive green CI runs on the same commit with no manual
  rerun (flake fixed, not rerun-away).
- AC5D-2: perf budget numbers recorded in `docs/release.md` and enforced.
- AC5D-3: backup restore drill documented with actual output.

## 9. 5E — Community & Collaboration (highest risk, built last)

### 9.1 Design decision for v1: **curated read-only, or declined**

Free-form user-generated content with minors is a moderation and safety
liability the project is not set up to carry (no trust-and-safety team, no
review pipeline, DPDP exposure). Therefore v1 has exactly two options,
decided by the owner (P5-D10):

- **Option A — curated read-only pilot**: owner-authored "shared resources"
  (worked problems, formula sheets, challenge sets) published as static
  content with a deterministic answer checker for challenges (the challenge
  model already exists locally: questions have `answer` + `why`). No
  student-to-student surface, no comments, no uploads. This is content, not
  community — safe, and it reuses 5C tooling.
- **Option B — DECLINED**: 5E is cut from Phase 5; the roadmap says so
  explicitly instead of drifting.

Either way: no free-form UGC, no public profiles, no DMs, no student-visible
leaderboards in v1 (leaderboards for minors are a DPDP and welfare concern;
if ever revisited, it is a fresh decision with fresh analysis).

### 9.2 Acceptance criteria (5E, if Option A)

- AC5E-1: every published resource passes the 5C validator and a review
  checklist (answer key checked twice, no PII, no external links except
  allowlisted).
- AC5E-2: challenge answer checking is deterministic and unit-tested
  (case/whitespace/number-tolerance rules documented).
- AC5E-3: zero new personal data collected by the feature.

## 10. Execution stages

| Stage | Content                                                                                                                     | External?                         | Gate(s)                             | Rollback                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------- | ---------------------------------------- |
| P5-0  | This blueprint + `docs/phase5-decisions.md` + 4B decision log updated with the ordering directive                           | No                                | P5-D1                               | revert commits                           |
| P5-1  | `js/insight/retention.js`, `js/classroom/schema.js`, `js/content/validate.js` (pure) + unit suites; not imported by the app | No                                | P5-D1                               | revert commits (zero user impact)        |
| P5-2  | Insights section on `#/progress` (local-only); `audit-content.mjs` wired into CI                                            | No                                | P5-D6, P5-D8                        | revert UI commit; CI step removable      |
| P5-3  | CI hardening (audit retry, concurrency fix, perf budget)                                                                    | No (CI only)                      | P5-D9                               | revert tool/CI changes                   |
| P5-4  | Classroom tables in 4B Stage 3 schema; teacher + classroom app                                                              | **Yes** (shared Supabase project) | 4B-D2/D5 + P5-D3…D5; rollout 4B-D13 | RLS + migration revert; feature flag off |
| P5-5  | 5E Option A pilot or DECLINED                                                                                               | No (static) if A                  | P5-D10                              | remove routes                            |
| P5-6  | Backups, observability, restore drill on the shared project                                                                 | **Yes**                           | P5-D11 (4B-D12 for upgrade)         | disable drains; PITR is additive         |

Stage P5-4 is the only stage that cannot start without the shared
foundation; it is sequenced after 4B Stages 2–3 by construction (§4).

## 11. Cost (₹, per month, free tier unless stated)

| At                                     | What runs                                                               | Cost                                             |
| -------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| Now (Stages 0–3)                       | Nothing external                                                        | ₹0                                               |
| 1,000 synced students + ≤50 classrooms | Supabase free tier (500 MB DB, 1,000 MAU auth) + SMTP free tier (4B-D4) | ₹0                                               |
| 10,000 students                        | Supabase Pro (~$25) per 4B-D12 + SMTP volume (≈₹200–500)                | ≈₹2,300 (4B blueprint §11, unchanged by Phase 5) |

Teacher tools add **no new vendor and no new paid service** in v1: same
project, same auth, same email. Classroom tables are small (≤100 rows per
class). Digests reuse the 4B email budget.

## 12. Risk register

| ID   | Risk                                                                                              | Likelihood          | Impact | Mitigation                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------- | ------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| R5-1 | Classroom features leak student PII (email/real name) to teachers                                 | Low                 | High   | Alias-only schema, RLS, k-anonymity ≥3, redaction unit tests (AC5B-3/4)                                                       |
| R5-2 | Under-13 students reach a classroom before 4B-D8 is decided                                       | Medium              | High   | Stricter matrix enforced in schema from day one (under-13 rejected); classroom stage gated on 4B-D8                           |
| R5-3 | Retention model read as precision it does not have ("73% mastery")                                | Medium              | Medium | UI wording shows evidence counts and "estimate" framing; thresholds documented; no invented skill axes (mastery.js precedent) |
| R5-4 | CI audit flake misread as a regression (as happened in the 4B week)                               | Medium              | Medium | P5-3 hardening + "5 green runs, no rerun" acceptance (AC5D-1)                                                                 |
| R5-5 | New Node content tooling repeats the audit-bridge `window` trap                                   | High (if unguarded) | Medium | Static-parse requirement (AC5C-2) is a hard design rule, tested                                                               |
| R5-6 | Phase 5 scope creep into 4C (AI) territory                                                        | Medium              | Medium | Tutor/AI explicitly out of Phase 5 scope (§1); 4C keeps its own plan                                                          |
| R5-7 | Owner expectation mismatch: "complete Phase 5" means cloud features that legally require 4B first | High                | High   | This blueprint §4 states the dependency and the order; decision log records the directive verbatim                            |
| R5-8 | 5E pilot becomes an unmoderated UGC surface by drift                                              | Low                 | High   | v1 = curated read-only or declined; no UGC primitives shipped at all                                                          |
| R5-9 | Two sessions/agents editing Phase 4B and 5 artifacts simultaneously                               | Medium              | Medium | Single decision log per phase; external actions only via gates; git is the arbiter                                            |

## 13. Open questions

- Q5-C1: When does content authoring stop being one person? (Triggers the
  CMS/authoring-UI question; default: not now.)
- Q5-B1: May teachers see the _list_ of which students completed an
  assignment (P5-D5 decides; default: count only in v1)?
- Q5-A1: Should the recommendation engine (mastery.js) consume `freshness`
  from the retention engine? (P5-D6 decides; default: no in Stage 2,
  evaluate after one month of real local usage.)
- Q5-D1: Which email provider for digests (inherits 4B-D4; no separate
  decision).

## 14. STOP

Implementation beyond P5 Stage 0–1 artifacts (docs + unimported pure
modules + their tests) **requires the matching gate in
`docs/phase5-decisions.md` to be `AUTHORIZED`** by the owner. External
actions (Supabase project, migrations, any public surface, email, money)
additionally require the corresponding Phase 4B gate. Nothing in Phase 5
spends money.
