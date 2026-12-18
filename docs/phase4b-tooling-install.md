# Local Backend Tooling — Install Guide (Phase 4B Stage 2)

> Status: **Supabase CLI is installed. Docker + WSL need you, once, ~20 minutes.**
> Everything here is local: no accounts, no cloud, no money, nothing public.
> Recorded in `docs/phase4b-decisions.md` (2026-12-18, owner delegation).

## Already done (2026-12-18, by the agent under owner delegation)

| Component    | Version | Where                                                | Needs admin? |
| ------------ | ------- | ---------------------------------------------------- | ------------ |
| Supabase CLI | 3.7.0   | `%LOCALAPPDATA%\Programs\supabase` (user PATH entry) | No           |

Verify any time in a NEW terminal:

```powershell
supabase --version   # -> 3.7.0
```

Version is pinned deliberately (blueprint: upgrades are deliberate commits).
To undo: delete that folder and remove the PATH entry — nothing else changes.

## Needs the owner present (admin rights, one click-through, maybe a reboot)

### 1. Windows Subsystem for Linux

Open **PowerShell as Administrator** (Start → type `powershell` → right-click →
Run as administrator), then:

```powershell
wsl --install --no-distribution
```

If it says a reboot is required: **restart the PC**, then continue.

### 2. Docker Desktop

In the same admin PowerShell:

```powershell
winget install -e --id Docker.DockerDesktop
```

(Or download it from docker.com/desktop/releases/windows — same thing.)
Accept the subscription terms when the window opens (it is the free tier for
this use — small business/personal, no card needed), then **start Docker
Desktop** and wait until the whale icon in the tray stops spinning.

### 3. Verify both

```powershell
wsl --status          # no error
docker info           # no error, Server Version shown
docker run --rm hello-world   # prints "Hello from Docker!"
```

## Then the local stack (say "the tooling is in" and the agent runs these)

```powershell
cd F:\PhysixAcademy\physix-academy   # or this worktree
supabase init          # creates supabase/config.toml (committed); .temp stays out of git
supabase start         # first run pulls images; takes a few minutes
supabase db reset      # applies supabase/migrations 0001-0004
supabase functions serve delete-account   # separate terminal, leave running
node --test tests/integration/authz.test.mjs tests/integration/delete-account.test.mjs tests/integration/classroom.test.mjs
```

Expected: the three integration suites go from SKIP to PASS. That is the
moment Phase 4B Stage 2 and the Phase 5B classroom backend are proven on a
real database. Nothing is deployed anywhere by any of these commands.

## Hard stops (unchanged)

- No hosted Supabase project, no migrations applied anywhere external, no
  deployment, no registration, no spending — all still gated (4B-D2/D5/D13).
- The classroom features stay DARK until the owner opens them.
