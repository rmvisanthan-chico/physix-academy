-- 0003_classroom.sql — Phase 5B classroom tables, RLS, grants. PROVISIONAL.
--
-- Mirrors js/classroom/schema.js (Phase 5 Stage 1, owner-approved via P5-D1)
-- exactly: same ids, same code alphabet, same caps, same age matrix. The JS
-- schema validates on the client and in tests; these constraints are the
-- server-side backstop, so a malformed or under-age row cannot be stored even
-- if a client is bypassed.
--
-- PROVISIONAL STATUS (2026-12-18): drafted ahead of the recorded decisions
-- P5-D3 (teacher accounts), P5-D4 (age-band matrix), P5-D5 (teacher
-- visibility) and 4B-D8 (minors policy). It encodes the blueprint's proposed
-- defaults - invite-only single teacher, the STRICTER age matrix (under-13
-- can never be stored), teachers see aliases and counts only. If any decision
-- lands differently, the affected constraint is a one-line change. Applied
-- nowhere: local stack only, after the owner approves the tooling.
--
-- Privacy rules are structural, not conventional:
--   * no real names, emails or phones exist in any column here - students
--     appear by alias only;
--   * under-13 cannot be stored at all (check constraint), 13-17 requires
--     recorded parental consent, 18+ attests;
--   * a student can read only their own membership and completions; the
--     roster and any per-student completion data are NEVER directly
--     readable - the teacher-facing RPCs (0004) return alias-only rosters
--     and k-anonymous (>= 3 students) aggregates;
--   * writes happen only through the RPCs; direct table writes are denied.

-- ---------------------------------------------------------------------------
-- Classrooms: one row per class. id is derived from the join code so (id,
-- code) can never disagree (schema.js newClassroom).
-- ---------------------------------------------------------------------------
create table public.classrooms (
  id text primary key check (id ~ '^cl-[a-z0-9]{6,12}$'),
  code text not null unique
    /* Must stay byte-identical to CODE_ALPHABET in js/classroom/schema.js
       (32 symbols: no I, no O, no 0, no 1 - L IS allowed). The first version
       dropped the L (31 symbols) and would have rejected client-valid codes;
       caught by tools/verify-sql-logic.mjs on 2026-12-18. */
    check (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'),
  name text not null check (char_length(name) between 1 and 60),
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Members: students only. The teacher is classrooms.owner_id (v1 is
-- single-teacher, invite-only per P5-D3 default), so no role column.
-- The age matrix is a storage constraint: 'under-13' cannot exist here.
-- ---------------------------------------------------------------------------
create table public.class_members (
  classroom_id text not null
    references public.classrooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  alias text not null check (char_length(alias) between 2 and 30),
  age_band text not null check (age_band in ('13-17', '18+')),
  parental_consent boolean,
  joined_at timestamptz not null default now(),
  active boolean not null default true,
  primary key (classroom_id, user_id),
  constraint class_members_consent_for_minors
    check (age_band <> '13-17' or parental_consent is true)
);

-- ---------------------------------------------------------------------------
-- Assignments: lesson / sim / quiz-topic / free, due 1-720 hours out,
-- optional note <= 200 chars (schema.js validateAssignment).
-- ---------------------------------------------------------------------------
create table public.assignments (
  id text primary key check (id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  classroom_id text not null
    references public.classrooms (id) on delete cascade,
  kind text not null check (kind in ('lesson', 'sim', 'quiz-topic', 'free')),
  target_id text check (target_id is null or target_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  due_in_hours integer check (due_in_hours between 1 and 720),
  note text check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now(),
  /* on delete cascade, not the NO ACTION default: deleting a teacher must
     not deadlock against the classroom cascade (the RI check on this column
     fired before the assignments were removed via the classroom path -
     caught by tools/verify-sql-logic.mjs, 2026-12-18). Semantically nothing
     changes: those assignments die with the classroom anyway. */
  created_by uuid not null references auth.users (id) on delete cascade,
  constraint assignments_free_has_no_target
    check (kind <> 'free' or target_id is null),
  constraint assignments_nonfree_has_target
    check (kind = 'free' or target_id is not null),
  constraint assignments_nonfree_due_required
    check (kind = 'free' or due_in_hours is not null)
);

-- ---------------------------------------------------------------------------
-- Completions: one row per (assignment, student). Teachers never read this
-- table directly in v1 (P5-D5 default: counts and aggregates only) - the
-- RPCs aggregate across members and apply k-anonymity (>= 3 distinct
-- students) before anything is returned.
-- ---------------------------------------------------------------------------
create table public.assignment_completions (
  assignment_id text not null
    references public.assignments (id) on delete cascade,
  student_id uuid not null references auth.users (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (assignment_id, student_id)
);

create index class_members_user_idx on public.class_members (user_id);
create index assignments_classroom_idx on public.assignments (classroom_id);
create index completions_assignment_idx
  on public.assignment_completions (assignment_id);

-- ---------------------------------------------------------------------------
-- Capacity guards (schema.js caps: 100 active students, 50 assignments).
-- The RPCs check first for a clean error; these triggers are the backstop so
-- a race or a bypassed client can never exceed the caps.
-- ---------------------------------------------------------------------------
create function public.guard_member_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare n integer;
begin
  select count(*) into n
    from public.class_members
   where classroom_id = new.classroom_id and active;
  if n >= 100 then
    raise exception using errcode = '22023', message = 'class_full';
  end if;
  return new;
end;
$$;

create trigger class_members_capacity
  before insert on public.class_members
  for each row execute function public.guard_member_capacity();

create function public.guard_assignment_capacity() returns trigger
language plpgsql set search_path = '' as $$
declare n integer;
begin
  select count(*) into n
    from public.assignments
   where classroom_id = new.classroom_id;
  if n >= 50 then
    raise exception using errcode = '22023', message = 'assignment_limit';
  end if;
  return new;
end;
$$;

create trigger assignments_capacity
  before insert on public.assignments
  for each row execute function public.guard_assignment_capacity();

-- ---------------------------------------------------------------------------
-- Row Level Security (blueprint 9.2 pattern: deny by default, own-row reads,
-- writes through SECURITY DEFINER RPCs only).
-- ---------------------------------------------------------------------------
alter table public.classrooms enable row level security;
alter table public.class_members enable row level security;
alter table public.assignments enable row level security;
alter table public.assignment_completions enable row level security;

revoke all on public.classrooms from anon, authenticated;
revoke all on public.class_members from anon, authenticated;
revoke all on public.assignments from anon, authenticated;
revoke all on public.assignment_completions from anon, authenticated;

grant select on public.classrooms to authenticated;
/* Members may select their OWN membership row (the self-select policy below
   is the only filter); the full roster stays behind the teacher RPC. The
   first version of this migration forgot the grant entirely, so even a
   student could not read their own row - caught by
   tools/verify-sql-logic.mjs on 2026-12-18. */
grant select on public.class_members to authenticated;
grant select on public.assignments to authenticated;
/* Completions are READ-selectable by their owner, never directly writable:
   an insert policy could only check student_id = auth.uid(), not that the
   assignment belongs to the inserter's classroom - a fabricated completion
   would slip through. complete_assignment (RPC) re-checks membership, so
   the table gets no insert grant at all. Same deny-by-default principle as
   user_progress in 0001. */
grant select on public.assignment_completions to authenticated;

-- Classrooms: the owner has full control of their own; an active member may
-- read the classroom they belong to. No anon access at all.
create policy classrooms_owner_all on public.classrooms
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create policy classrooms_member_select on public.classrooms
  for select to authenticated
  using (
    exists (
      select 1 from public.class_members m
      where m.classroom_id = public.classrooms.id
        and m.user_id = auth.uid()
        and m.active
    )
  );

-- Members: a student sees only their own row. The roster (aliases of other
-- students) is teacher-only and comes through the RPC, never this table.
create policy class_members_self_select on public.class_members
  for select to authenticated
  using (user_id = auth.uid());

-- Assignments: readable by the owning teacher and by active members.
create policy assignments_member_select on public.assignments
  for select to authenticated
  using (
    exists (
      select 1 from public.classrooms c
      where c.id = public.assignments.classroom_id
        and (
          c.owner_id = auth.uid()
          or exists (
            select 1 from public.class_members m
            where m.classroom_id = c.id
              and m.user_id = auth.uid()
              and m.active
          )
        )
    )
  );

-- Completions: a student reads only their own rows. Teachers get aggregates
-- through the RPC (k-anonymous, >= 3 students), never the rows.
create policy completions_self_select on public.assignment_completions
  for select to authenticated
  using (student_id = auth.uid());

-- No insert/update/delete policies or grants on ANY classroom table in v1:
-- membership changes, completions and assignment edits all go through the
-- RPCs (0004), which re-validate the schema.js rules server-side.
