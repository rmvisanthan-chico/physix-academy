-- 0001_init.sql — Phase 4B Stage 2: cloud sync schema, RLS, grants.
--
-- Source of truth: docs/phase4b-blueprint.md Sections 7.2, 7.3 and 7.5.
-- PREP STATUS: authored but applied NOWHERE. These files run only on a local
-- Supabase stack (`supabase start` + `supabase db reset`) after the owner
-- approves the Docker/CLI tooling, or - after owner approval 4B-D5 - on a
-- hosted project through an explicit manual step. Merging code never applies
-- migrations (blueprint Section 22, release process).
--
-- Classroom tables (Phase 5B) are deliberately NOT here: the age-band policy
-- is provisional until 4B-D8 is decided (docs/phase5-blueprint.md 2.5 and 6.1,
-- docs/phase5-decisions.md P5-D4). js/classroom/schema.js is the shape they
-- will be written against when that gate opens.

-- ---------------------------------------------------------------------------
-- One row per student who explicitly enables cloud sync. Holds the synced
-- sections of Store.data; device-local settings never appear (blueprint 7.2).
-- The section allowlist is mirrored client-side by js/sync/sync-schema.js.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Bounded per-user recovery archive (blueprint 7.3): user-authored and
-- destructive-overwrite sections only. The 256 KB / 20-row budget is enforced
-- inside the sync RPC (0002), in the same transaction as the write.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Row Level Security (blueprint 7.5): deny by default. Signed-in users may
-- read only their own rows; ALL writes go through the SECURITY DEFINER RPCs
-- in 0002_progress_rpc.sql. The anon role receives no privileges at all.
-- ---------------------------------------------------------------------------
alter table public.user_progress enable row level security;
alter table public.progress_revisions enable row level security;

revoke all on public.user_progress from anon, authenticated;
revoke all on public.progress_revisions from anon, authenticated;

grant select on public.user_progress to authenticated;
grant select on public.progress_revisions to authenticated;

create policy user_progress_select_own
  on public.user_progress for select to authenticated
  using ((select auth.uid()) = user_id);

create policy progress_revisions_select_own
  on public.progress_revisions for select to authenticated
  using ((select auth.uid()) = user_id);

-- No INSERT/UPDATE/DELETE policies or grants for anon/authenticated: the RPCs
-- are the only write path, and they derive identity from auth.uid(), never
-- from a client-supplied user id (blueprint 9.2).
