# 4B-D8 Brief — The Minors Policy Decision (one page)

> Purpose: make the single biggest Phase 4B/5 gate a 10-minute decision.
> Plain English, no legal advice — the "questions for a lawyer" list at the
> bottom is what a professional should confirm before registration opens.
> Decision owner: **you**. Recorded in `docs/phase4b-decisions.md` (D8).
>
> **Update (2026-12-19):** the owner decided **D8: no age restriction**.
> Anyone can use PhysiX Academy, of any age — including students under 18.
> There is no 18+ attestation, no parental-consent requirement, and no
> age-based registration block. Option C / registration closed remains in force
> only until D4 custom SMTP credentials are connected (students need
> confirmation and password-reset emails to arrive); then the owner says open
> registration (D13 final go). No Option A or B is needed — the decision is
> open to all ages.

## The question

Most visitors to PhysiX Academy are school students — roughly ages 13–18 —
and India's DPDP Act treats anyone under 18 as a minor. When accounts and
classrooms turn on, the site must have a policy for young users. Three
options were on the table (Phase 4B blueprint D8):

## Option A — 18+ attestation only

Sign-up requires ticking "I am 18 or older". Simplest to build and operate;
zero consent machinery.
**The problem:** it excludes most of your actual audience. A Class 9 student
(≈14 years old) could not have an account at all. For a school-subject site,
this is closer to "no accounts" than to a policy.

## Option B — Parental consent for 13–17, attestation for 18+

Under-13: cannot register (matches the classroom schema's enforced matrix).
13–17: an account opens only after a parent/guardian consents — and "consent"
must be _verifiable_: the hard, costly part. Candidates: email-to-parent link,
parent OTP, uploaded ID/guardian document, or video KYC. Each trades friction
against assurance. 18+: self-attestation.
**The cost:** consent records must be stored, auditable and deletable with the
account; some verification method needs legal sign-off; support burden is real.

## Option C — Defer registration (the current state)

The site stays local-first: no accounts, no cloud, no minors policy needed
until you choose. Everything built since Stage 1 stays behind flags and waits.
**This is not nothing** — it is the honest default while the product has no
revenue and no legal review done. It simply means Phase 5 Stages 4–6 pause.

## Recommendation (for you to accept or reject)

**C now, design B later.** Keep registration off (nothing changes for users,
nothing is at risk), and while the local backend work proceeds, draft the
parental-consent flow (Option B) so the day you want accounts — or a school
pilot — the policy is written, legally reviewed, and ready. Option A alone
contradicts the product's audience; it should not be the final policy.

## Questions for the legal review (before anything opens)

1. Under DPDP Act 2023, what parental-consent mechanism is acceptable for
   13–17 year olds — and does "verifiable" require identity documents?
2. Is there a verified "young minor" (under 13) distinction we must respect
   differently from 13–17?
3. What must the privacy policy and terms say about minors, consent records,
   and retention? (`docs/phase4b-privacy-draft.md` is the DRAFT to review.)
4. Grievance officer / contact requirements — who is named, and where is it
   published?
5. Data deletion: does deleting an account have to erase parental-consent
   records too, or retain them for a statutory period?

## What each choice unblocks

| Choice           | Effect                                                                           |
| ---------------- | -------------------------------------------------------------------------------- |
| C (defer)        | Nothing changes; Stages 4–6 wait; local backend prep stays ready                 |
| A or B (decided) | Stage 4 classroom + account UI unblocks (after Supabase project + tooling)       |
| B specifically   | Parental-consent flow gets designed, built, tested before any registration opens |

_Prepared 2026-12-18 by the Phase 5 fork conversation. Not legal advice._
