# Supabase setup guide — taking PhysiX Academy live

> A plain-English guide for the owner. **Status (2026-12-19): the cloud project
> is set up and connected, and the updated Privacy Policy and Terms are
> published after your approval.** You said **"go live"**, so the website is
> wired to your Supabase project and was checked end-to-end against it. You
> also approved publishing the legal update and chose to **review the minors
> policy first**. **The public account switch is still OFF on purpose** — see
> "What is left" below.

## Where things stand (2026-12-19)

- **The project exists:** `physix-academy`, in **Mumbai** (closest to your
  students), on the **Free** plan — no card, no charges.
  Its address is `https://mnxwdipqtbjklgcjrqke.supabase.co`.
- **The website now points at it:** the site's public settings file
  (`js/cloud-config.js`) holds your project address and the **publishable**
  key, and the site's security rule (CSP) allows the project address. Both are
  live on `https://physix-academy.vercel.app`.
- **The legal pages are updated and live:** with your approval, the Privacy
  Policy and Terms and Conditions were rewritten and published on 19 December 2026. They now explain local-first use, the optional accounts that will come
  when registration opens, where account data lives (Supabase, Mumbai), the
  service providers, how long data is kept, your choices (download, delete,
  local erase), children's privacy, and a contact for privacy questions. The
  cookie banner was updated too and now links to the Privacy Policy.
  Registration is described as **closed while the under-18 policy review is
  completed**.
- **The account switch is still off:** `enabled: false` in the settings file.
  Students see exactly the same learning site as before, and the site sends
  **no** requests to Supabase while the switch is off.
- **Login settings are set:** email login on, email confirmation on, passwords
  must be at least 12 characters, and confirmation/reset emails are allowed to
  return only to `https://physix-academy.vercel.app/auth-callback.html`.
- **The database tables are in:** the progress tables, the classroom tables and
  the secure functions that save/read them — all with row-level security on
  (every student can only ever see their own rows).
- **The "delete my account" function is deployed and tested:** it refuses
  strangers (401), refuses the wrong method (405), and only deletes after the
  signed-in student types the confirmation word. It now also answers the
  browser's safety check correctly (see "Fixed during the check" below).
- **A full end-to-end check passed against the real project:** I created one
  throwaway test account in the dashboard (auto-confirmed), ran the real
  website against your hosted project, and then deleted the account for real.
  - signing in worked, and the first sign-in offered to upload the device's
    progress to the cloud;
  - uploading created the cloud progress record, and a later change synced
    it up (with the previous version kept in the cloud history);
  - the "download my account data" file and the normal progress backup both
    downloaded correctly and contained **no** token, key, password or hash;
  - "Delete my account" worked from the browser: the account, its progress
    and its cloud history were permanently removed.
  - Afterwards a database check showed **0** matching users, **0** progress
    rows and **0** history rows for the test user; the user count in your
    dashboard is back where it was (10). Nothing from the test remains.
- **Fixed during the check:** the delete-account function was missing the
  browser permission headers (CORS). Without them, clicking "Delete my
  account" on the website would have failed. I fixed the function (it only
  trusts the real website address and your local test addresses), added
  automatic tests for it, redeployed it, and confirmed the fix live.
- **Your secret key was never seen, copied, or stored** — only the public
  Project URL and publishable key were used.

## What is left (why the switch is still off)

1. **A proper email sender (needed before students can sign up).** Supabase's
   free built-in test sender only delivers mail to the project's team email
   addresses, and at most 2 emails per hour. Students would not receive their
   confirmation or password-reset emails. The fix is to open a free account
   with an email delivery service (for example Resend) and paste its SMTP
   settings into Supabase (Authentication → Emails → SMTP Settings). This
   needs your email account and credentials, so it stays yours to do — I can
   walk you through it step by step. It is also free at school scale.
2. **The minors policy review.** You chose to review the policy for students
   under 18 before opening registration. The published Children's privacy
   section says registration is closed while that review is completed, so
   nothing is at risk meanwhile. The one-page brief is
   `docs/phase4b-d8-brief.md`; a qualified legal review is recommended before
   accounts open to school-age students.
3. **Opening registration (your final go).** The account switch and public
   sign-up stay closed until you say so. Once the email sender is connected
   and you are happy with the minors policy, say "open registration" and I
   flip the switch, deploy, and run the final live smoke test.

## Reference — how the pieces are set up

1. **Supabase account and project.** You signed in at supabase.com and I
   created the free organization and the `physix-academy` project (region
   South Asia — Mumbai, Free plan). The database password was generated by
   Supabase and never left the panel.
2. **Two public values.** The Project URL
   (`https://mnxwdipqtbjklgcjrqke.supabase.co`) and the publishable key
   (`sb_publishable_…`) live in `js/cloud-config.js`, protected by the unit
   test that pins the public values and the off switch. The **secret key** is
   never shared and never stored in the code — if anyone ever asks you for
   the secret key, that is a red flag.
3. **Login settings.** Email provider on; Confirm email on; minimum password
   length 12; Site URL `https://physix-academy.vercel.app`; redirect
   allow-list `https://physix-academy.vercel.app/auth-callback.html`.
4. **Database tables and functions.** The four migration files
   (`supabase/migrations/0001`–`0004`) were run once in Supabase's SQL editor.
   A verification query confirmed 6 tables (all with Row Level Security on)
   and 12 functions.
5. **Delete-account function.** Deployed from the dashboard editor. The
   dashboard's legacy "Verify JWT" gate is switched off because the project
   uses the newer signing keys it cannot read; the function verifies the
   caller itself. It now also handles browser CORS preflight: the production
   site origin and localhost dev origins are allowed, everything else is
   refused (verified live: 204 for allowed, 403 for unknown, 401 for no auth).
6. **Site wiring.** `js/cloud-config.js` holds the real project URL and
   publishable key with `enabled: false`. `vercel.json` allows the exact
   Supabase project address in the site's CSP and adds
   `frame-ancestors 'none'`. Both are live on Vercel; the live config and
   headers were checked.
7. **Legal pages.** `privacy.html` and `terms.html` were rewritten from
   `docs/phase4b-privacy-draft.md` and published with your approval on
   19 December 2026; the cookie-consent banner text in `index.html` was
   updated with them. They use the existing public contact email
   `r.m.visanthan@gmail.com` for privacy questions; tell me if you want a
   different address published. They are a drafting aid, not legal advice.

## Security, in one line

The **publishable key** is safe to share — it is public and locked down by
database rules. The **secret key** is never shared, never stored in the code,
and never needed by the site.

## Your call

Nothing else happens until you decide. The site is safe and unchanged for
students right now. When you are ready, tell me:

- that you have opened a free email-sender account (for example Resend) so I
  can walk you through the SMTP settings, or give me your existing SMTP
  details;
- and when you have reviewed the minors policy, say "open registration".
