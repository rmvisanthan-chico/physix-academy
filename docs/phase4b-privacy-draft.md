# Phase 4B Privacy / Terms / Consent — DRAFT for legal review

> Status: **PUBLISHED 2026-12-19 with the owner's explicit approval.** Stage 0 output
> per `docs/phase4b-decisions.md`. The wording below was published to `privacy.html`,
> `terms.html`, and the cookie-consent banner after the owner approved it in the in-app
> question on 2026-12-19. It is a technical drafting aid, not legal advice; qualified
> legal review (India DPDP Act 2023 + DPDP Rules 2025, and child-privacy rules) remains
> recommended for the owner.
>
> **Publication notes (2026-12-19):** public registration is still OFF (`enabled: false`)
> while the owner reviews the minors policy (D8), so the live pages state that
> registration is currently closed. Drafting scaffolding was removed from the published
> pages (option labels, internal decision IDs and placeholders). The existing published
> contact r.m.visanthan@gmail.com serves as the privacy/grievance contact until the owner
> supplies a different address. The inaccurate service-worker claim was dropped. The
> consent banner now says analytics cookies stay off unless accepted and that optional
> accounts will save progress to the cloud when available, with a link to the Privacy
> Policy.
>
> **Build status (2026-12-19):** the full account feature set - sign-up, email
> confirmation, sign-in, cloud sync, migration preview, conflict review, data
> export, account deletion and local erase - is implemented and test-verified
> behind a disabled feature flag (dark build).

## 1. What changes when accounts launch

| Document                                           | Today (verified)                                                                                                                                 | Draft direction                                                                                                                                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `privacy.html`                                     | "no accounts, no sign-ups, no servers that store your personal data"; data never leaves the device; claims a service worker exists (inaccurate). | Add an "Optional accounts & cloud sync" section (below); keep the anonymous/local-first description for students who never sign in; fix or remove the service-worker claim; add subprocessors, retention, rights, children's section, grievance contact. |
| `terms.html`                                       | "No accounts" section.                                                                                                                           | Replace with optional-account terms (below); keep everything else.                                                                                                                                                                                       |
| Consent banner (`#cookie-consent` in `index.html`) | Asks about analytics cookies only.                                                                                                               | Add one sentence: optional accounts store progress in the cloud; analytics still needs consent.                                                                                                                                                          |
| `auth-callback.html`                               | New page (Stage 3+).                                                                                                                             | No analytics scripts; stated in privacy policy.                                                                                                                                                                                                          |

## 2. Draft privacy policy addition — "Optional accounts and cloud sync"

> **Optional accounts and cloud sync.** PhysiX Academy works fully without an
> account: your progress is saved in your browser and never leaves your device.
> If you choose to create an account, we store the following so your progress can
> be backed up and synced across your own devices:
>
> - **Your email address and a password** — used only to sign you in, verify your
>   email, and let you reset your password. The password is stored only as a
>   secure hash by our authentication provider (Supabase); we never see or store
>   your actual password.
> - **Your learning progress** — lessons completed, quiz answers, notes you write,
>   lab observations, achievements, streaks, study time, and simulator usage.
>   Notes and lab observations are free text that you control; please do not put
>   sensitive personal information in them.
> - **Technical records** kept by our providers (Supabase, Vercel) such as
>   request timestamps and IP addresses, used for security and preventing abuse.
>
> We do **not** collect your name, phone number, date of birth, school, or any
> identity documents for accounts, we do not create public profiles, and we never
> sell your data or use it for advertising. Your notes and progress are visible
> only to you.
>
> **Where your data lives.** Account data is stored by Supabase (database and
> authentication) in the project region selected at creation (for example Mumbai
> or Singapore), and the site itself is served by Vercel. If you consent to
> analytics, Google Analytics also receives standard usage events; analytics is
> off unless you accept cookies, and the email-verification page uses no
> analytics at all.
>
> **Your choices.** At any time you can: download all of your progress and
> account data as a JSON file, turn sync off and keep learning locally, sign out
> of all devices, or delete your account — which permanently erases your cloud
> progress and login, immediately in our primary database, after you re-enter
> your password and type DELETE. An optional checkbox on that page also erases
> the data saved on this device. If backups are enabled on our database plan,
> deleted data may persist in encrypted provider backups only until the backup
> expires (at most 7 days).
>
> **Retention.** Cloud data is kept until you delete your account or reset it.
> Provider security logs are kept per their plans (short retention on free
> tiers; up to 7 days on paid tiers).

## 3. Draft children's section (D8 DECIDED: defer - registration stays closed)

> **Students under 18.** D8 was decided as DEFER on 2026-12-18: public
> registration stays closed until the legal review is complete, so option C
> below is the policy in force. Options A and B remain future choices if the
> owner revisits this with counsel.
>
> - **(A)** Accounts are for users 18 and over. If you are under 18, you can keep
>   using PhysiX Academy without an account; local progress works the same.
> - **(B)** If you are under 18, we must receive verifiable consent from your
>   parent or guardian before you create an account; [consent flow to be
>   designed and legally reviewed before enabling].
> - **(C — IN FORCE, D8 defer)** Account registration is currently invite-only /
>   closed while we complete this review.
>
> We do not track children for advertising, do not run behavioural profiling, and
> do not sell data — for any user, of any age.

## 4. Draft terms addition — "Optional accounts"

> **Accounts.** Accounts are optional. You are responsible for keeping your
> password confidential and for the activity in your account. You may delete
> your account at any time from the account page, which permanently removes your
> cloud progress and login. We may suspend or delete accounts used for abuse,
> spam, or attempts to compromise the service. The learning features of PhysiX
> Academy are provided as-is; cloud sync is a convenience backup and you should
> keep your own export if the data matters to you. These terms and the privacy
> policy change when features change; material changes to account data handling
> will be announced on this page before they take effect.

## 5. Draft consent-banner line

> Optional accounts save your progress to the cloud. Analytics cookies stay off
> unless you accept. [Learn more](privacy.html)

## 6. Facts the final text must match (implementation contracts, all test-verified)

- Registration collects **email + password only**; no name, class, phone or DOB
  (blueprint 15.3). Password minimum 12 characters, enforced client-side.
- Synced sections exclude device settings, local profile, tutor history, game
  score, and the in-progress assessment session (blueprint 7.2).
- Password reset and email verification redirect through an analytics-free
  callback page (`auth-callback.html`) so PKCE codes never appear in analytics
  URLs; that page loads no third-party or analytics scripts at all.
- Cloud sync is **preview-first**: a fresh sign-in shows a local-vs-cloud preview
  and writes nothing until the student confirms; every migration takes a local
  backup before it touches anything.
- Conflicts never discard data: both versions are kept and the student chooses
  (keep local / use cloud / keep both / edit).
- **Deletion** requires password re-auth plus a typed DELETE, then removes the
  auth user and both cloud tables via cascade immediately; provider backup
  retention (if Pro) is disclosed as above. An optional checkbox erases
  device-local data: progress, both IndexedDB stores, and the local UX keys
  (profile name, tutor history, game score). It does NOT touch the analytics
  consent flag, which stays a separate cookie-banner decision.
- **Export** produces downloadable JSON with no tokens, keys or password hashes:
  a progress backup, and an account export bundling account info, the cloud
  snapshot + revision archive, and the local backup.
- The privacy contact/grievance address must be supplied by the owner before
  publication (gate D8) — placeholder: `[grievance contact to be provided]`.
  Published 2026-12-19 using the existing public contact r.m.visanthan@gmail.com;
  the owner can supply a different address.

## 7. Data inventory (the published policy must match this)

| Data                                                                                                                | Where stored                                            | Synced to cloud?          |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------- |
| Email + password hash                                                                                               | Supabase Auth (password only as a hash; never app code) | Yes (Auth)                |
| Learning progress: lessons, quiz answers, notes, lab observations, achievements, streaks, study time, simulator use | Browser Store + cloud `user_progress` + local backups   | Yes, only with an account |
| Archive of overwritten sections (bounded: 20 rows / 256 KB per user)                                                | Cloud `progress_revisions`                              | Yes (account only)        |
| Device id, sync state, local backups, conflict archive                                                              | Browser IndexedDB only (`physix-sync`)                  | No                        |
| Local profile name, tutor history, game score, device settings, in-progress assessment                              | Browser localStorage / IndexedDB only                   | No                        |
| Analytics consent flag                                                                                              | Browser localStorage only                               | No                        |
| Request metadata (IP, user agent, timestamps)                                                                       | Supabase / Vercel / SMTP provider logs                  | Provider-side only        |

Notes and lab observations are free text the student controls; the policy tells
them not to put sensitive personal information in them. No public profiles, no
advertising, no data selling, for any user of any age.
