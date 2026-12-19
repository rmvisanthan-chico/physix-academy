# Supabase setup guide — taking PhysiX Academy live

> A plain-English guide for the owner. Everything else is built and tested.
> The one thing standing between here and live accounts is a free Supabase
> project — the database and login system your account feature will use. This
> guide explains what that is, what you do, and what I do. **No coding is
> needed from you**, though one part is technical; I will walk you through it
> step by step so you never have to figure anything out alone.

## The big picture

- **What is already done:** accounts, cloud sync, migration, conflict review,
  data export, and account deletion are all built, tested, and sitting behind a
  safety switch on the live site. Students see no change until you choose to
  turn it on. Nothing is broken or half-finished.
- **What Supabase is:** a free cloud service that stores accounts and progress
  and handles sign-in, password reset, and email confirmation. Think of it as
  the back office your account feature rents.
- **What is left, in order:**
  1. You create a free Supabase project. (~30 minutes, no code.)
  2. The database tables and the secure "delete account" function are set up
     inside it. (Copy-paste; I prepare every step and stay with you.)
  3. You read and approve the Privacy and Terms pages.
  4. You say "go live," and I flip the switch and verify everything.

## Part 1 — What you do (about 30 minutes, no coding)

1. **Create a free Supabase account** at supabase.com with your email. The free
   tier is enough to start; you do not need a credit card to begin.
2. **Create a new project.** Name it something like `physix-academy` and choose
   a region close to your students — **Mumbai** or **Singapore** is ideal for
   India. Supabase then builds your project (a few minutes).
3. **Send me two values** from _Project Settings → API_:
   - the **Project URL** (it looks like `https://abcd1234.supabase.co`), and
   - the **publishable / anon key** (a long public string).
   - **Never send me the "secret" or `service_role` key.** That is a master key.
     It should never be shared, committed, or needed by the website. I will tell
     you exactly where each one lives so there is no confusion.
4. **Switch on email login and three settings.** I will give you the exact
   clicks: enable the Email provider, set the minimum password length to 12,
   and add your site's `auth-callback.html` page to the redirect allow-list so
   confirmation and reset emails work.

## Part 2 — The technical part (I prepare it; you or I run it)

Your account feature needs two things created **inside your Supabase project**:

- **The database tables** that store progress. The exact SQL is already written
  and tested — it is pasted into Supabase's SQL editor and run once.
- **One small cloud function** that deletes an account securely. The code is
  already written and tested — it is deployed to Supabase.

Both are copy-paste jobs, but they happen inside _your_ Supabase project, so
they need someone logged in to do them. **When you are ready, I will hand you
the exact SQL and the click-by-click steps, and I will stay on the line with
you through the whole thing.** You will not be left guessing, and you do not
need to understand the code to carry it out.

## Part 3 — What I do after that

- Point the website at your project with a single, reviewed switch-flip change.
- Run the complete test suite against your real project in a safe staging pass
  before anything is public.
- Give you a short go-live checklist. You approve; accounts open.

## Security, in one line

The **publishable key** is safe to share — it is public and locked down by
database rules. The **secret key** is never shared, never stored in the code,
and never needed by the site. If anyone ever asks you for the secret key, that
is a red flag.

## Your call

None of this has to happen today. The site is safe and unchanged until you act.
When you are ready, just say so — I will walk you through Part 1 live, then
prepare the exact steps for Part 2 and be with you for all of it.
