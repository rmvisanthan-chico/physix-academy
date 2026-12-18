-- 0002_progress_rpc.sql — Phase 4B Stage 2: the only write path.
--
-- Source of truth: docs/phase4b-blueprint.md Sections 7.4, 7.6 and 18.3.
-- The client-side mirror is js/sync/sync-schema.js (section allowlist, hash
-- format, size limits) - the two lists MUST change together.
--
-- Error contract (blueprint 18.1/18.3): validation failures raise SQLSTATE
-- 22023 (invalid_parameter_value), which PostgREST maps to HTTP 400 with a
-- generic message. A missing or invalid JWT is rejected by the platform with
-- 401 before the function body runs; auth.uid() is re-checked inside as
-- defence in depth. Raw database errors never reach the browser.
--
-- Both functions are SECURITY DEFINER with an empty search_path and
-- fully-qualified names, per blueprint 7.5 hardening.

-- ---------------------------------------------------------------------------
-- create_progress: initial cloud row. Never overwrites an existing row.
--   POST /rest/v1/rpc/create_progress
--   { p_sections, p_section_hashes, p_client_id }
--   -> { status: created, revision: 1, section_hashes, updated_at }
--   -> { status: exists, revision, sections, section_hashes, updated_at }
-- ---------------------------------------------------------------------------
create or replace function public.create_progress(
  p_sections jsonb,
  p_section_hashes jsonb,
  p_client_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.user_progress%rowtype;
  v_key text;
  v_client text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  if jsonb_typeof(p_sections) is distinct from 'object'
     or jsonb_typeof(p_section_hashes) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'malformed_json';
  end if;

  -- Section allowlist + per-section hash validation (blueprint 7.4).
  for v_key in select jsonb_object_keys(p_sections) loop
    if not (
      v_key = any (
        array[
          'completed', 'quiz', 'solved', 'streakDays', 'timeLog', 'lastLesson',
          'notes', 'achievements', 'assessment', 'path', 'lab', 'sims',
          'tombstones', 'conflicts'
        ]
      )
    ) then
      raise exception using errcode = '22023', message = 'unknown_section_key';
    end if;
    if not (p_section_hashes ? v_key) then
      raise exception using errcode = '22023', message = 'missing_section_hash';
    end if;
    if (p_section_hashes ->> v_key) !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = '22023', message = 'bad_section_hash';
    end if;
  end loop;

  if (select count(*) from jsonb_object_keys(p_section_hashes))
     <> (select count(*) from jsonb_object_keys(p_sections)) then
    raise exception using errcode = '22023', message = 'hash_key_mismatch';
  end if;

  if octet_length(p_sections::text) > 1048576 then
    raise exception using errcode = '22023', message = 'sections_too_large';
  end if;

  -- Sanitize the device id: printable characters only, capped at 64 chars.
  v_client := left(regexp_replace(coalesce(p_client_id, ''), '[^[:print:]]', '', 'g'), 64);

  insert into public.user_progress
    (user_id, sections, section_hashes, last_device_id, client_updated_at)
  values (v_uid, p_sections, p_section_hashes, v_client, now())
  on conflict (user_id) do nothing
  returning * into v_row;

  if found then
    return jsonb_build_object(
      'status', 'created',
      'revision', v_row.revision,
      'section_hashes', v_row.section_hashes,
      'updated_at', v_row.updated_at
    );
  end if;

  -- A row already exists: hand the client everything it needs for the
  -- migration preview / merge flow. Never overwrite (blueprint 7.6 step 4).
  select * into v_row from public.user_progress where user_id = v_uid;
  return jsonb_build_object(
    'status', 'exists',
    'revision', v_row.revision,
    'sections', v_row.sections,
    'section_hashes', v_row.section_hashes,
    'updated_at', v_row.updated_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- sync_progress: push changed sections against a base revision, pull remote
-- changes, archive permitted sections within budget.
--   POST /rest/v1/rpc/sync_progress
--   { p_base_revision, p_base_hashes, p_changed_sections, p_changed_hashes,
--     p_client_id, p_archive_all }
--   -> { status: ok, revision, section_hashes, updated_at, archive_skipped }
--   -> { status: conflict, revision, section_hashes, changed_sections, updated_at }
--   -> { status: missing }
-- ---------------------------------------------------------------------------
create or replace function public.sync_progress(
  p_base_revision bigint,
  p_base_hashes jsonb,
  p_changed_sections jsonb,
  p_changed_hashes jsonb,
  p_client_id text,
  p_archive_all boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_row public.user_progress%rowtype;
  v_key text;
  v_client text;
  v_conflict jsonb;
  v_archive_keys text[];
  v_previous jsonb := '{}'::jsonb;
  v_payload_bytes integer;
  v_archive_skipped boolean := false;
  v_pruned integer;
  v_merged bigint;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception using errcode = '22023', message = 'unauthenticated';
  end if;

  if p_base_revision is null or p_base_revision < 1 then
    raise exception using errcode = '22023', message = 'bad_base_revision';
  end if;
  if p_archive_all is null then
    p_archive_all := false;
  end if;

  if jsonb_typeof(p_changed_sections) is distinct from 'object'
     or jsonb_typeof(p_changed_hashes) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'malformed_json';
  end if;
  if p_base_hashes is not null
     and jsonb_typeof(p_base_hashes) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'malformed_base_hashes';
  end if;

  -- Allowlist + hash validation on the changed pair (blueprint 7.4): the two
  -- maps must cover exactly the same keys, every hash a 64-char lowercase hex.
  for v_key in select jsonb_object_keys(p_changed_sections) loop
    if not (
      v_key = any (
        array[
          'completed', 'quiz', 'solved', 'streakDays', 'timeLog', 'lastLesson',
          'notes', 'achievements', 'assessment', 'path', 'lab', 'sims',
          'tombstones', 'conflicts'
        ]
      )
    ) then
      raise exception using errcode = '22023', message = 'unknown_section_key';
    end if;
    if not (p_changed_hashes ? v_key) then
      raise exception using errcode = '22023', message = 'missing_section_hash';
    end if;
    if (p_changed_hashes ->> v_key) !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = '22023', message = 'bad_section_hash';
    end if;
  end loop;

  if (select count(*) from jsonb_object_keys(p_changed_hashes))
     <> (select count(*) from jsonb_object_keys(p_changed_sections)) then
    raise exception using errcode = '22023', message = 'hash_key_mismatch';
  end if;

  if octet_length(p_changed_sections::text) > 262144 then
    raise exception using errcode = '22023', message = 'changed_too_large';
  end if;

  v_client := left(regexp_replace(coalesce(p_client_id, ''), '[^[:print:]]', '', 'g'), 64);

  -- Lock the row: validation and the update happen in one transaction
  -- (blueprint 7.6 step 3).
  select * into v_row from public.user_progress where user_id = v_uid for update;
  if not found then
    -- No progress row exists; the client offers the initial create flow
    -- rather than having a row auto-created (blueprint 7.6 step 3).
    return jsonb_build_object('status', 'missing');
  end if;

  -- Stale base revision: report the server sections whose current hash
  -- differs from the client's base hashes (all of them when base hashes are
  -- null) and write nothing (blueprint 7.6 step 4).
  if v_row.revision <> p_base_revision then
    select coalesce(jsonb_object_agg(t.key::text, t.value), '{}'::jsonb)
      into v_conflict
      from jsonb_each(v_row.sections) as t
     where p_base_hashes is null
        or (v_row.section_hashes ->> t.key::text)
           is distinct from (p_base_hashes ->> t.key::text);
    return jsonb_build_object(
      'status', 'conflict',
      'revision', v_row.revision,
      'section_hashes', v_row.section_hashes,
      'changed_sections', v_conflict,
      'updated_at', v_row.updated_at
    );
  end if;

  -- Pull-only call with a current base: nothing to write, no revision bump
  -- (blueprint 7.6 step 5).
  if p_changed_sections = '{}'::jsonb then
    return jsonb_build_object(
      'status', 'ok',
      'revision', v_row.revision,
      'section_hashes', v_row.section_hashes,
      'updated_at', v_row.updated_at,
      'archive_skipped', false
    );
  end if;

  -- Merged size guard: the DB constraint is the backstop, this gives the
  -- client a clean 400 instead of a constraint violation (blueprint 7.4).
  v_merged := octet_length((v_row.sections || p_changed_sections)::text);
  if v_merged > 1048576 then
    raise exception using errcode = '22023', message = 'merged_row_too_large';
  end if;

  -- Archive keys (blueprint 7.3/7.6 step 6): notes + lab by default,
  -- everything the client changed when p_archive_all is set.
  if p_archive_all then
    select coalesce(array_agg(t.k), array[]::text[])
      into v_archive_keys
      from jsonb_object_keys(p_changed_sections) as t(k);
  else
    select coalesce(array_agg(t.k), array[]::text[])
      into v_archive_keys
      from jsonb_object_keys(p_changed_sections) as t(k)
     where t.k = any (array['notes', 'lab']);
  end if;

  -- previous_sections: only keys that actually exist on the old row.
  for v_key in select unnest(v_archive_keys) loop
    if v_row.sections ? v_key then
      v_previous := v_previous || jsonb_build_object(v_key, v_row.sections -> v_key);
    end if;
  end loop;

  update public.user_progress
     set sections = v_row.sections || p_changed_sections,
         section_hashes = v_row.section_hashes || p_changed_hashes,
         revision = v_row.revision + 1,
         last_device_id = v_client,
         client_updated_at = now(),
         updated_at = now()
   where user_id = v_uid;

  -- Archive insert + budget prune (blueprint 7.6 steps 8): 256 KB and 20 rows
  -- per user, oldest first, never the row just inserted (it always fits on
  -- its own - it passed the 256 KB check above).
  if v_previous <> '{}'::jsonb then
    v_payload_bytes := octet_length(v_previous::text)::integer;
    if v_payload_bytes <= 262144 then
      insert into public.progress_revisions
        (user_id, replaced_revision, previous_sections, payload_bytes, client_id)
      values (v_uid, p_base_revision, v_previous, v_payload_bytes, v_client);

      loop
        -- Budget check FIRST: within budget means no pruning at all. (The
        -- first version deleted before checking and over-pruned the archive
        -- down to one row per user - caught by tools/verify-sql-logic.mjs
        -- on 2026-12-18, the reason that harness exists.)
        exit when (select count(*) from public.progress_revisions where user_id = v_uid) <= 20
             and (select coalesce(sum(payload_bytes), 0)
                    from public.progress_revisions where user_id = v_uid) <= 262144;
        delete from public.progress_revisions
         where id = (
           select min(id)
             from public.progress_revisions
            where user_id = v_uid
              and id <> (
                select max(id) from public.progress_revisions where user_id = v_uid
              )
         );
        get diagnostics v_pruned = row_count;
        exit when v_pruned = 0; /* only the newest row remains; it always fits */
      end loop;
    else
      -- Previous value too large to archive: skip, report, and let the client
      -- rely on its own pre-sync local backup (blueprint 7.3).
      v_archive_skipped := true;
    end if;
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'revision', v_row.revision + 1,
    'section_hashes', v_row.section_hashes || p_changed_hashes,
    'updated_at', now(),
    'archive_skipped', v_archive_skipped
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants (blueprint 7.5 hardening): PUBLIC and anon get nothing; only
-- authenticated may execute, and only these two functions.
-- ---------------------------------------------------------------------------
revoke execute on function public.create_progress(jsonb, jsonb, text) from public, anon;
grant execute on function public.create_progress(jsonb, jsonb, text) to authenticated;

revoke execute on function public.sync_progress(bigint, jsonb, jsonb, jsonb, text, boolean)
  from public, anon;
grant execute on function public.sync_progress(bigint, jsonb, jsonb, jsonb, text, boolean)
  to authenticated;
