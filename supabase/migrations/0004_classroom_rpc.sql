-- 0004_classroom_rpc.sql — Phase 5B classroom server functions. PROVISIONAL.
--
-- Mirrors js/classroom/schema.js (Phase 5 Stage 1) and the 0003 table
-- constraints. Same error vocabulary as the schema validator (underage_rejected,
-- missing_consent, bad_alias, class_full, ...), same caps, same rules. The
-- client validates for friendly messages; these functions enforce.
--
-- Privacy contract (P5-D5 default, owner-delegated 2026-12-18):
--   * teacher_roster returns ALIASES ONLY - no user_id ever leaves the
--     database through it;
--   * per-student completion data is never exposed: completions appear only
--     as aggregate counts per assignment;
--   * class_topic_overview reports a topic only when at least MIN_K_ANONYMY
--     (3) distinct students have answers on it, and reads ONLY synced cloud
--     data (user_progress) - a student's local quiz history never reaches
--     the cloud, so the overview reflects synced members;
--   * every function derives identity from auth.uid(); no user id is ever
--     accepted as a parameter.
--
-- All functions: SECURITY DEFINER, empty search_path, fully-qualified names,
-- SQLSTATE 22023 (mapped to HTTP 400) for validation failures, granted to
-- authenticated only.

-- ---------------------------------------------------------------------------
-- create_classroom: the inviting teacher's first act. v1 is single-teacher
-- (P5-D3 default): the owner IS the teacher; there are no member rows for
-- teachers.
-- ---------------------------------------------------------------------------
create or replace function public.create_classroom(p_name text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_name text;
  v_row public.classrooms%rowtype;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if char_length(v_name) < 1 or char_length(v_name) > 60 then
    raise exception using errcode = '22023', message = 'bad_name';
  end if;
  /* byte-identical to CODE_ALPHABET in js/classroom/schema.js - see 0003 */
  if p_code is null or p_code !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$' then
    raise exception using errcode = '22023', message = 'bad_code';
  end if;

  begin
    insert into public.classrooms (id, code, name, owner_id)
    values ('cl-' || lower(p_code), p_code, v_name, v_uid)
    returning * into v_row;
  exception when unique_violation then
    raise exception using errcode = '22023', message = 'code_taken';
  end;

  return jsonb_build_object(
    'status', 'created',
    'id', v_row.id,
    'code', v_row.code,
    'name', v_row.name,
    'created_at', v_row.created_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- join_classroom: the age matrix is enforced here AND at storage level
-- (0003 constraints) - under-13 can never become a row. Alias is sanitized
-- exactly like schema.js sanitizeAlias: control chars stripped, trimmed,
-- capped at 30. 13-17 requires recorded consent; 18+ attests.
-- ---------------------------------------------------------------------------
create or replace function public.join_classroom(
  p_code text,
  p_alias text,
  p_age_band text,
  p_parental_consent boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_class public.classrooms%rowtype;
  v_existing public.class_members%rowtype;
  v_alias text;
  v_active_count integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  v_alias := left(btrim(regexp_replace(coalesce(p_alias, ''), '[^[:print:]]', '', 'g')), 30);
  if char_length(v_alias) < 2 then
    raise exception using errcode = '22023', message = 'bad_alias';
  end if;

  if p_age_band = 'under-13' then
    raise exception using errcode = '22023', message = 'underage_rejected';
  elsif p_age_band = '13-17' and p_parental_consent is not true then
    raise exception using errcode = '22023', message = 'missing_consent';
  elsif p_age_band not in ('13-17', '18+') then
    raise exception using errcode = '22023', message = 'bad_age_band';
  end if;

  select * into v_class from public.classrooms where code = coalesce(p_code, '');
  if not found then
    raise exception using errcode = '22023', message = 'no_such_classroom';
  end if;

  select * into v_existing
    from public.class_members
   where classroom_id = v_class.id and user_id = v_uid;

  if found then
    if v_existing.active then
      return jsonb_build_object('status', 'already_member', 'classroom_id', v_class.id);
    end if;
    update public.class_members
       set alias = v_alias,
           age_band = p_age_band,
           parental_consent = case when p_age_band = '13-17' then true else null end,
           joined_at = now(),
           active = true
     where classroom_id = v_class.id and user_id = v_uid;
    return jsonb_build_object('status', 'rejoined', 'classroom_id', v_class.id);
  end if;

  -- Clean error before the trigger's backstop fires.
  select count(*) into v_active_count
    from public.class_members
   where classroom_id = v_class.id and active;
  if v_active_count >= 100 then
    raise exception using errcode = '22023', message = 'class_full';
  end if;

  insert into public.class_members
    (classroom_id, user_id, alias, age_band, parental_consent)
  values
    (v_class.id, v_uid, v_alias, p_age_band,
     case when p_age_band = '13-17' then true else null end);

  return jsonb_build_object(
    'status', 'joined',
    'classroom', jsonb_build_object(
      'id', v_class.id,
      'code', v_class.code,
      'name', v_class.name,
      'students_active', v_active_count + 1
    ),
    'me', jsonb_build_object('alias', v_alias, 'age_band', p_age_band)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- leave_classroom: deactivate the caller's own membership (history kept;
-- v1 has no hard member delete).
-- ---------------------------------------------------------------------------
create or replace function public.leave_classroom()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_n integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  update public.class_members
     set active = false
   where user_id = v_uid and active;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception using errcode = '22023', message = 'not_a_member';
  end if;

  return jsonb_build_object('status', 'left');
end;
$$;

-- ---------------------------------------------------------------------------
-- create_assignment: teacher-only (the caller must own the classroom).
-- Kind/target/due/note rules mirror schema.js validateAssignment.
-- ---------------------------------------------------------------------------
create or replace function public.create_assignment(
  p_classroom_id text,
  p_kind text,
  p_target_id text,
  p_due_in_hours integer,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.assignments%rowtype;
  v_n integer;
  v_id text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  if not exists (
    select 1 from public.classrooms
     where id = p_classroom_id and owner_id = v_uid
  ) then
    raise exception using errcode = '22023', message = 'not_teacher';
  end if;

  if p_kind not in ('lesson', 'sim', 'quiz-topic', 'free') then
    raise exception using errcode = '22023', message = 'bad_kind';
  end if;

  if p_kind = 'free' then
    if p_target_id is not null and btrim(p_target_id) <> '' then
      raise exception using errcode = '22023', message = 'free_has_target';
    end if;
    p_target_id := null;
    if p_due_in_hours is not null
       and (p_due_in_hours < 1 or p_due_in_hours > 720) then
      raise exception using errcode = '22023', message = 'bad_due';
    end if;
  else
    if p_target_id is null or p_target_id !~ '^[A-Za-z0-9_.-]{1,64}$' then
      raise exception using errcode = '22023', message = 'missing_target';
    end if;
    if p_due_in_hours is null or p_due_in_hours < 1 or p_due_in_hours > 720 then
      raise exception using errcode = '22023', message = 'bad_due';
    end if;
  end if;

  if p_note is not null and char_length(p_note) > 200 then
    raise exception using errcode = '22023', message = 'bad_note';
  end if;

  select count(*) into v_n from public.assignments where classroom_id = p_classroom_id;
  if v_n >= 50 then
    raise exception using errcode = '22023', message = 'assignment_limit';
  end if;

  v_id := 'as-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.assignments
    (id, classroom_id, kind, target_id, due_in_hours, note, created_by)
  values
    (v_id, p_classroom_id, p_kind, p_target_id, p_due_in_hours, p_note, v_uid)
  returning * into v_row;

  return jsonb_build_object('status', 'created', 'assignment', to_jsonb(v_row));
end;
$$;

-- ---------------------------------------------------------------------------
-- complete_assignment: an active member marks their own completion. Idempotent.
-- ---------------------------------------------------------------------------
create or replace function public.complete_assignment(p_assignment_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_class text;
  v_ins integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  select classroom_id into v_class
    from public.assignments where id = p_assignment_id;
  if v_class is null then
    raise exception using errcode = '22023', message = 'no_such_assignment';
  end if;

  if not exists (
    select 1 from public.class_members
     where classroom_id = v_class and user_id = v_uid and active
  ) then
    raise exception using errcode = '22023', message = 'not_a_member';
  end if;

  insert into public.assignment_completions (assignment_id, student_id)
  values (p_assignment_id, v_uid)
  on conflict (assignment_id, student_id) do nothing;
  get diagnostics v_ins = row_count;

  return jsonb_build_object(
    'status', case when v_ins > 0 then 'completed' else 'already_completed' end,
    'assignment_id', p_assignment_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- teacher_roster: the teacher's single overview. ALIASES ONLY - no user_id
-- is selected anywhere in this function. Completions appear as counts per
-- assignment (de-duplicated, active members only), never as who-did-what.
-- ---------------------------------------------------------------------------
create or replace function public.teacher_roster(p_classroom_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_class public.classrooms%rowtype;
  v_total integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  select * into v_class from public.classrooms where id = p_classroom_id;
  if not found then
    raise exception using errcode = '22023', message = 'no_such_classroom';
  end if;
  if v_class.owner_id <> v_uid then
    raise exception using errcode = '22023', message = 'not_teacher';
  end if;

  select count(*) into v_total
    from public.class_members
   where classroom_id = p_classroom_id and active;

  return jsonb_build_object(
    'classroom', jsonb_build_object(
      'id', v_class.id,
      'code', v_class.code,
      'name', v_class.name,
      'created_at', v_class.created_at
    ),
    'students_active', v_total,
    'roster', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'alias', m.alias,
               'age_band', m.age_band,
               'joined_at', m.joined_at,
               'active', m.active
             ) order by m.joined_at), '[]'::jsonb)
      from public.class_members m
      where m.classroom_id = p_classroom_id
    ),
    'assignments', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', a.id,
               'kind', a.kind,
               'target_id', a.target_id,
               'due_in_hours', a.due_in_hours,
               'note', a.note,
               'created_at', a.created_at,
               'completed', co.completed,
               'total', v_total,
               'pct', case when v_total > 0
                           then round(100.0 * co.completed / v_total)
                           else 0 end
             ) order by a.created_at), '[]'::jsonb)
      from public.assignments a
      cross join lateral (
        select count(distinct c.student_id) as completed
        from public.assignment_completions c
        join public.class_members m2
          on m2.user_id = c.student_id
        where c.assignment_id = a.id
          and m2.classroom_id = p_classroom_id
          and m2.active
      ) co
      where a.classroom_id = p_classroom_id
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- class_topic_overview: k-anonymous topic aggregates for the teacher.
-- A topic is reported only when >= 3 distinct students (MIN_K_ANONYMY in
-- schema.js) have answers on it. Source is the SYNCED cloud data only
-- (user_progress.sections.quiz.perTopic): local-first means a student's
-- unsynced quiz history never reaches the cloud, so the overview reflects
-- synced members - and the k>=3 rule keeps a small class unidentifiable.
-- Per-student values are never selected; only group aggregates leave.
-- ---------------------------------------------------------------------------
create or replace function public.class_topic_overview(p_classroom_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  if not exists (
    select 1 from public.classrooms
     where id = p_classroom_id and owner_id = v_uid
  ) then
    raise exception using errcode = '22023', message = 'not_teacher';
  end if;

  return (
    select coalesce(jsonb_object_agg(t.topic, jsonb_build_object(
             'correct', t.correct,
             'total', t.total,
             'students', t.students,
             'pct', case when t.total > 0
                         then round(100.0 * t.correct / t.total)
                         else 0 end
           )), '{}'::jsonb)
    from (
      select x.topic,
             sum(x.correct) as correct,
             sum(x.total) as total,
             count(distinct x.user_id) as students
      from (
        select up.user_id,
               pt.key as topic,
               coalesce((pt.value ->> 'correct')::int, 0) as correct,
               coalesce((pt.value ->> 'total')::int, 0) as total
        from public.user_progress up
        join public.class_members m
          on m.user_id = up.user_id
         and m.classroom_id = p_classroom_id
         and m.active
        cross join lateral jsonb_each(
          coalesce(up.sections -> 'quiz' -> 'perTopic', '{}'::jsonb)
        ) as pt(key, value)
        where coalesce((pt.value ->> 'total')::int, 0) > 0
      ) x
      group by x.topic
      having count(distinct x.user_id) >= 3
    ) t
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- list_my_classrooms: the student's own view. Mirrors redactStudentView:
-- the member sees the classroom's public facts (id, code, name - members
-- may know the join code), their own alias, and the assignments with their
-- OWN completion state. Never another student's data.
-- ---------------------------------------------------------------------------
create or replace function public.list_my_classrooms()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id,
             'code', c.code,
             'name', c.name,
             'me', jsonb_build_object('alias', m.alias),
             'assignments', (
               select coalesce(jsonb_agg(jsonb_build_object(
                 'id', a.id,
                 'kind', a.kind,
                 'target_id', a.target_id,
                 'due_in_hours', a.due_in_hours,
                 'note', a.note,
                 'created_at', a.created_at,
                 'completed_by_me', exists (
                   select 1 from public.assignment_completions x
                    where x.assignment_id = a.id and x.student_id = v_uid
                 )
               ) order by a.created_at), '[]'::jsonb)
               from public.assignments a
              where a.classroom_id = c.id
             )
           ) order by c.created_at), '[]'::jsonb)
    from public.classrooms c
    join public.class_members m
      on m.classroom_id = c.id
     and m.user_id = v_uid
     and m.active
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants (blueprint 9.2 pattern): PUBLIC and anon get nothing; only
-- authenticated may execute, and only these functions.
-- ---------------------------------------------------------------------------
revoke execute on function public.create_classroom(text, text) from public, anon;
grant execute on function public.create_classroom(text, text) to authenticated;

revoke execute on function public.join_classroom(text, text, text, boolean) from public, anon;
grant execute on function public.join_classroom(text, text, text, boolean) to authenticated;

revoke execute on function public.leave_classroom() from public, anon;
grant execute on function public.leave_classroom() to authenticated;

revoke execute on function public.create_assignment(text, text, text, integer, text)
  from public, anon;
grant execute on function public.create_assignment(text, text, text, integer, text)
  to authenticated;

revoke execute on function public.complete_assignment(text) from public, anon;
grant execute on function public.complete_assignment(text) to authenticated;

revoke execute on function public.teacher_roster(text) from public, anon;
grant execute on function public.teacher_roster(text) to authenticated;

revoke execute on function public.class_topic_overview(text) from public, anon;
grant execute on function public.class_topic_overview(text) to authenticated;

revoke execute on function public.list_my_classrooms() from public, anon;
grant execute on function public.list_my_classrooms() to authenticated;
