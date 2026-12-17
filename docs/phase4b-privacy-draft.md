# Phase 4B Privacy / Terms / Consent — DRAFT for legal review

> Status: **DRAFT — NOT PUBLISHED.** Stage 0 output per `docs/phase4b-decisions.md`.
> This draft proposes the wording changes to `privacy.html`, `terms.html`, and the
> cookie-consent banner that must be in place **before public registration is enabled**
> (gates D8/D13). It is a technical drafting aid, not legal advice; qualified legal
> review (India DPDP Act 2023 + DPDP Rules 2025, and child-privacy rules for any
> jurisdictions the owner wants to allow) is an owner gate.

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
> progress and login, immediately in our primary database. Device-local data can
> be erased from the progress page. If backups are enabled on our database plan,
> deleted data may persist in encrypted provider backups only until the backup
> expires (at most 7 days).
>
> **Retention.** Cloud data is kept until you delete your account or reset it.
> Provider security logs are kept per their plans (short retention on free
> tiers; up to 7 days on paid tiers).

## 3. Draft children's section (pending owner decision D8)

> **Students under 18.** [Choose one before launch — owner decision D8:]
>
> - **(A)** Accounts are for users 18 and over. If you are under 18, you can keep
>   using PhysiX Academy without an account; local progress works the same.
> - **(B)** If you are under 18, we must receive verifiable consent from your
>   parent or guardian before you create an account; [consent flow to be
>   designed and legally reviewed before enabling].
> - **(C)** Account registration is currently invite-only / closed while we
>   complete this review.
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

## 6. Facts the final text must match (implementation contracts)

- Registration collects **email + password only**; no name/class/DOB (blueprint 15.3).
- Synced sections exclude device settings, local profile, tutor history, and the
  in-progress assessment session (blueprint 7.2).
- Password reset and email verification redirect through an analytics-free
  callback page so verification codes never appear in analytics URLs.
- Deletion removes the auth user and both cloud tables via cascade immediately;
  provider backup retention (if Pro) is disclosed as above.
- Export produces a downloadable JSON with no tokens or secrets.
- The privacy contact/grievance address must be supplied by the owner before
  publication (gate D8) — placeholder: `[grievance contact to be provided]`.
