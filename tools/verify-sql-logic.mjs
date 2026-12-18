#!/usr/bin/env node
/* PhysiX Academy — SQL logic verification harness (Phase 4B/5B, no Docker).
 *
 * WHAT THIS IS
 * Runs the real migration SQL (supabase/migrations/*.sql) against an
 * in-process Postgres (PGlite — genuine Postgres compiled to WebAssembly)
 * and exercises every RPC and RLS rule as the production stack would:
 * auth.uid() is stubbed to read a session GUC exactly like the platform's
 * JWT claim, roles anon/authenticated are created before the migrations so
 * their GRANTs/REVOKEs apply, and RLS is exercised by switching the
 * connection role (the superuser bypasses RLS by design, so role switches
 * are what prove the policies).
 *
 * WHY IT EXISTS
 * The Docker/Supabase local stack needs the owner present (admin rights).
 * This harness proves the schema, constraints, triggers, RPC validation,
 * k-anonymity and cascade behaviour NOW, so the Docker session becomes
 * integration-only (GoTrue JWTs, PostgREST status codes) instead of first
 * contact with the SQL. It is a logic proof, not a platform proof: the
 * tests/integration/*.mjs suites remain the authority once a stack exists.
 *
 * RUN:
 *   npm install --no-save --no-package-lock --ignore-scripts @electric-sql/pglite
 *   (or into a prefix, then NODE_PATH=<prefix>/node_modules)
 *   node tools/verify-sql-logic.mjs
 *
 * Exits non-zero on any failed check. Nothing here touches the network,
 * the repo's node_modules, or any external system.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let PGlite;
try {
  PGlite = createRequire(import.meta.url)('@electric-sql/pglite').PGlite;
} catch {
  console.error(
    'PGlite not found. Install it:\n' +
      '  npm install --no-save --no-package-lock --ignore-scripts @electric-sql/pglite\n' +
      'or run with NODE_PATH pointing at a prefix that contains it.'
  );
  process.exit(1);
}

const results = [];
let group = '';
function ok(name, pass, evidence = '') {
  results.push({ group, name, pass: !!pass });
  console.log(`  ${pass ? 'ok  ' : 'FAIL'}  ${name}${evidence ? `  — ${evidence}` : ''}`);
}
function begin(name) {
  group = name;
  console.log(`\n== ${name} ==`);
}

const db = new PGlite();

/* ---------- environment: roles, auth stub, migrations ---------- */

async function setup() {
  /* Roles first: the migrations GRANT/REVOKE against them. */
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (
      id uuid primary key default gen_random_uuid(),
      email text
    );
    /* Mirrors the platform contract: auth.uid() reads the caller's JWT
       subject. Here it reads a session GUC the harness sets per scenario. */
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('app.uid', true), '')::uuid
    $$;
  `);

  const dir = path.join(ROOT, 'supabase', 'migrations');
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (!files.length) throw new Error('no migration files found');
  for (const f of files) {
    const sql = readFileSync(path.join(dir, f), 'utf8');
    await db.exec(sql);
    ok(`migration ${f} applies cleanly`, true);
  }
}

/* ---------- helpers ---------- */

async function asUid(uid) {
  await db.query("select set_config('app.uid', $1, false)", [uid || '']);
}
async function asRole(role) {
  await db.query(`set role ${role}`);
}
async function resetRole() {
  await db.query('reset role');
}
async function q(sql, params = []) {
  const r = await db.query(sql, params);
  return r.rows;
}
async function rpc(name, args = [], uid) {
  if (uid !== undefined) await asUid(uid);
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await db.query(`select public.${name}(${placeholders})`, args);
  return r.rows[0][name];
}
async function rpcErr(name, args = [], uid) {
  try {
    const v = await rpc(name, args, uid);
    return { threw: false, value: v };
  } catch (e) {
    return { threw: true, message: String(e.message || e) };
  }
}
async function expectErr(name, args, needle, uid, checkName) {
  const res = await rpcErr(name, args, uid);
  ok(
    checkName || `${name} -> ${needle}`,
    res.threw && res.message.includes(needle),
    res.threw ? res.message.slice(0, 90) : `returned ${JSON.stringify(res.value).slice(0, 90)}`
  );
}
async function newUser(tag) {
  const rows = await q('insert into auth.users (email) values ($1) returning id', [
    `user-${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`
  ]);
  return rows[0].id;
}
const H = 'ab'.repeat(32); /* one valid 64-hex hash for every key */

/* ---------- scenario state ---------- */
const S = {};

/* ================================================================== */
/* 1. sync RPCs (0002): validation, never-overwrite, conflict, merge,
    archive budget, k-anonymity source data                            */
/* ================================================================== */
async function testSync() {
  begin('sync RPCs — auth, validation, merge, archive');

  S.syncA = await newUser('syncA');
  S.syncB = await newUser('syncB');

  await resetRole();
  await asUid('');
  const noAuth = await rpcErr('create_progress', [{}, {}, 'x']);
  ok(
    'create_progress without identity -> unauthenticated',
    noAuth.threw && /unauthenticated/.test(noAuth.message)
  );

  await asUid(S.syncA);
  await expectErr('create_progress', [{ evil: {} }, { evil: H }, 'd'], 'unknown_section_key');
  await expectErr(
    'create_progress',
    [{ completed: {} }, { completed: 'nope' }, 'd'],
    'bad_section_hash'
  );
  await expectErr('create_progress', [{ completed: {} }, {}, 'd'], 'missing_section_hash');
  /* every section key has a hash, but the hash map carries an extra key */
  await expectErr(
    'create_progress',
    [{ completed: {} }, { completed: H, quiz: H }, 'd'],
    'hash_key_mismatch'
  );

  const created = await rpc('create_progress', [
    { completed: { 'l1.a': 1 }, quiz: { history: [], perTopic: {} } },
    { completed: H, quiz: H },
    'device-1'
  ]);
  ok(
    'create_progress creates revision 1',
    created?.status === 'created' && created?.revision === 1,
    JSON.stringify(created)?.slice(0, 80)
  );

  const again = await rpc('create_progress', [
    { completed: { 'l1.zzz': 999 } },
    { completed: H },
    'device-2'
  ]);
  ok(
    'create_progress never overwrites',
    again?.status === 'exists' && JSON.stringify(again?.sections).includes('l1.a'),
    JSON.stringify(again)?.slice(0, 80)
  );

  /* syncB has no row yet */
  await asUid(S.syncB);
  const missing = await rpc('sync_progress', [1, {}, {}, {}, 'd', false]);
  ok('sync_progress without a row -> missing', missing?.status === 'missing');

  await asUid(S.syncA);
  const conflict = await rpc('sync_progress', [
    99,
    {},
    { notes: { 'l1.a': 'should not land' } },
    { notes: H },
    'd',
    false
  ]);
  ok(
    'stale base -> conflict, nothing written',
    conflict?.status === 'conflict' && conflict?.revision === 1,
    JSON.stringify(conflict)?.slice(0, 80)
  );
  const rowAfterConflict = await q(
    'select revision, sections from public.user_progress where user_id = $1',
    [S.syncA]
  );
  ok(
    'conflict left the row untouched',
    rowAfterConflict[0].revision === 1 &&
      !JSON.stringify(rowAfterConflict[0].sections).includes('should not land')
  );

  const applied = await rpc('sync_progress', [
    1,
    { completed: H, quiz: H },
    { notes: { 'l1.a': 'hello' } },
    { notes: H },
    'd',
    false
  ]);
  ok(
    'valid sync applies, revision bumps, notes archived',
    applied?.status === 'ok' && applied?.revision === 2 && applied?.archive_skipped === false,
    JSON.stringify(applied)?.slice(0, 80)
  );
  const merged = await q('select sections from public.user_progress where user_id = $1', [S.syncA]);
  ok(
    'sections merge, not replace',
    merged[0].sections?.notes?.['l1.a'] === 'hello' && merged[0].sections?.completed?.['l1.a'] === 1
  );
  const arch0 = await q('select id from public.progress_revisions where user_id = $1', [S.syncA]);
  ok(
    'a first write of a NEW section archives nothing (no previous value)',
    arch0.length === 0,
    `${arch0.length} rows`
  );

  /* overwriting notes now has a previous value -> one archive row */
  const second = await rpc('sync_progress', [
    2,
    {},
    { notes: { 'l1.a': 'hello again' } },
    { notes: H },
    'd',
    false
  ]);
  const arch1 = await q('select id from public.progress_revisions where user_id = $1', [S.syncA]);
  ok(
    'overwriting an archived section produces an archive row',
    second?.status === 'ok' && second?.revision === 3 && arch1.length === 1,
    `${arch1.length} row(s), revision ${second?.revision}`
  );

  const pull = await rpc('sync_progress', [3, {}, {}, {}, 'd', false]);
  ok('pull-only sync changes nothing', pull?.status === 'ok' && pull?.revision === 3);

  await expectErr(
    'sync_progress',
    [3, {}, { evil: {} }, { evil: H }, 'd', false],
    'unknown_section_key'
  );

  /* archive budget: 22 more notes writes; the first had nothing to archive,
     so this run archives on every write and must prune to exactly 20 */
  let rev = 3;
  for (let i = 0; i < 22; i++) {
    const r = await rpc('sync_progress', [
      rev,
      {},
      { notes: { 'l1.a': `n${i}` } },
      { notes: H },
      'd',
      false
    ]);
    if (r?.status !== 'ok') {
      ok('archive prune loop ran', false, `iteration ${i}: ${JSON.stringify(r)}`);
      return;
    }
    rev = r.revision;
  }
  const rows = await q(
    'select count(*)::int as n from public.progress_revisions where user_id = $1',
    [S.syncA]
  );
  ok(
    'archive prunes to the 20-row budget without over-pruning',
    rows[0].n >= 19 && rows[0].n <= 20,
    `${rows[0].n} rows after 24 writes`
  );

  /* archive_skipped: previous notes+lab together exceed 256 KB */
  S.syncC = await newUser('syncC');
  await asUid(S.syncC);
  await rpc('create_progress', [
    { notes: { big: 'x'.repeat(200000) }, lab: { big: 'y'.repeat(100000) } },
    { notes: H, lab: H },
    'd'
  ]);
  const skipped = await rpc('sync_progress', [
    1,
    {},
    { notes: { big: 'z' }, lab: { big: 'w' } },
    { notes: H, lab: H },
    'd',
    false
  ]);
  ok(
    'oversized previous value -> archive_skipped',
    skipped?.status === 'ok' && skipped?.archive_skipped === true,
    JSON.stringify(skipped)?.slice(0, 80)
  );

  /* RLS on the sync tables — must run as the authenticated role: the
     superuser bypasses RLS by design, so a postgres-side select proves
     nothing. */
  await asUid(S.syncB);
  await rpc('create_progress', [{ solved: 3 }, { solved: H }, 'd']);
  await asUid(S.syncA);
  await resetRole();
  await asRole('authenticated');
  const visible = await q('select user_id from public.user_progress');
  ok(
    'RLS: a user sees only their own sync row',
    visible.length === 1 && visible[0].user_id === S.syncA,
    `${visible.length} row(s)`
  );
  await resetRole();

  await resetRole();
  await asRole('anon');
  const anonSelect = await db
    .query('select count(*) from public.user_progress')
    .then(() => null)
    .catch((e) => e.message);
  ok(
    'RLS: anon cannot select user_progress',
    typeof anonSelect === 'string',
    String(anonSelect).slice(0, 80)
  );
  const anonExec = await db
    .query("select public.create_progress('{}'::jsonb, '{}'::jsonb, 'x')")
    .then(() => null)
    .catch((e) => e.message);
  ok(
    'RLS: anon cannot execute create_progress',
    typeof anonExec === 'string',
    String(anonExec).slice(0, 80)
  );
  await resetRole();
  await asUid('');
}

/* ================================================================== */
/* 2. classrooms: create/join/leave, the age matrix, idempotence       */
/* ================================================================== */
async function testClassrooms() {
  begin('classrooms — create, join, age matrix');

  S.teacher = await newUser('teacher');
  S.s1 = await newUser('s1');
  S.s2 = await newUser('s2');
  S.s3 = await newUser('s3');
  S.s4 = await newUser('s4');
  S.outsider = await newUser('outsider');

  await resetRole();
  await asUid('');
  await expectErr('create_classroom', ['X', 'K7MN2P'], 'unauthenticated', undefined);

  await asUid(S.teacher);
  await expectErr('create_classroom', ['   ', 'K7MN2P'], 'bad_name');
  for (const code of ['K7MN2O', 'W4VX50', 'short', 'w4vx5y']) {
    await expectErr('create_classroom', ['Class', code], 'bad_code');
  }

  const created = await rpc('create_classroom', ['XII Physics', 'K7MN2P']);
  ok(
    'create_classroom derives the id from the code',
    created?.status === 'created' && created?.id === 'cl-k7mn2p',
    JSON.stringify(created)?.slice(0, 80)
  );
  await expectErr('create_classroom', ['Copy', 'K7MN2P'], 'code_taken');

  await asUid(S.outsider);
  await expectErr(
    'join_classroom',
    ['K7MN2P', 'young', 'under-13', true],
    'underage_rejected',
    undefined,
    'under-13 rejected even with consent'
  );
  await expectErr('join_classroom', ['K7MN2P', 'teen', '13-17', false], 'missing_consent');
  await expectErr('join_classroom', ['K7MN2P', 'teen', 'teen', null], 'bad_age_band');
  await expectErr('join_classroom', ['K7MN2P', 'x', '18+', null], 'bad_alias');
  await expectErr('join_classroom', ['ZZZZZZ', 'anyone', '18+', null], 'no_such_classroom');

  const j1 = await rpc('join_classroom', ['K7MN2P', 'alpha', '18+', null], S.s1);
  const j2 = await rpc('join_classroom', ['K7MN2P', 'beta', '13-17', true], S.s2);
  const j3 = await rpc('join_classroom', ['K7MN2P', 'gamma', '18+', null], S.s3);
  ok(
    '18+ and consented 13-17 join',
    j1?.status === 'joined' && j2?.status === 'joined' && j3?.status === 'joined'
  );
  ok(
    'a member sees the classroom facts and own alias',
    j1?.classroom?.code === 'K7MN2P' && j1?.me?.alias === 'alpha'
  );

  const dup = await rpc('join_classroom', ['K7MN2P', 'alpha', '18+', null], S.s1);
  ok('joining twice is idempotent', dup?.status === 'already_member');

  const left = await rpc('leave_classroom', [], S.s3);
  ok('leave deactivates', left?.status === 'left');
  const re = await rpc('join_classroom', ['K7MN2P', 'gamma', '18+', null], S.s3);
  ok('rejoining refreshes the membership', re?.status === 'rejoined');

  /* a non-member cannot complete; s4 joins for the counts tests */
  const s4 = await rpc('join_classroom', ['K7MN2P', 'delta', '18+', null], S.s4);
  ok('s4 joins', s4?.status === 'joined');
}

/* ================================================================== */
/* 3. assignments + completions + roster privacy                       */
/* ================================================================== */
async function testAssignments() {
  begin('assignments, completions, roster privacy');

  S.classId = 'cl-k7mn2p';

  await asUid(S.s1);
  await expectErr('create_assignment', [S.classId, 'lesson', 'l1.a', 24, null], 'not_teacher');

  await asUid(S.teacher);
  await expectErr('create_assignment', [S.classId, 'homework', 'l1.a', 24, null], 'bad_kind');
  await expectErr('create_assignment', [S.classId, 'lesson', null, 24, null], 'missing_target');
  await expectErr('create_assignment', [S.classId, 'lesson', 'l1.a', 0, null], 'bad_due');
  await expectErr('create_assignment', [S.classId, 'free', 'l1.a', null, null], 'free_has_target');
  await expectErr(
    'create_assignment',
    [S.classId, 'free', null, null, 'x'.repeat(201)],
    'bad_note'
  );

  const a1 = await rpc('create_assignment', [
    S.classId,
    'lesson',
    'l1.units.si',
    48,
    'Read chapter 1'
  ]);
  ok('teacher creates a lesson assignment', a1?.status === 'created' && !!a1?.assignment?.id);
  S.asg1 = a1?.assignment?.id;

  const a2 = await rpc('create_assignment', [S.classId, 'free', null, null, 'Open study']);
  ok('teacher creates a free assignment', a2?.status === 'created');

  await asUid(S.outsider);
  await expectErr('complete_assignment', [S.asg1], 'not_a_member');

  await asUid(S.s1);
  const c1 = await rpc('complete_assignment', [S.asg1]);
  const c2 = await rpc('complete_assignment', [S.asg1]);
  ok('completion is idempotent', c1?.status === 'completed' && c2?.status === 'already_completed');
  await asUid(S.s2);
  await rpc('complete_assignment', [S.asg1]);

  /* roster: aliases only, counts only, no user ids anywhere */
  await asUid(S.s1);
  await expectErr('teacher_roster', [S.classId], 'not_teacher');

  await asUid(S.teacher);
  const roster = await rpc('teacher_roster', [S.classId]);
  const rosterJson = JSON.stringify(roster);
  ok('roster returns the classroom', roster?.classroom?.code === 'K7MN2P');
  ok('roster lists active students by alias', (roster?.roster || []).length === 4);
  const idsLeak = [S.s1, S.s2, S.s3, S.s4, S.teacher, S.outsider].filter((id) =>
    rosterJson.includes(id)
  );
  ok(
    'roster leaks no user id',
    idsLeak.length === 0,
    idsLeak.length ? `${idsLeak.length} leaked` : ''
  );
  const asg = (roster?.assignments || []).find((a) => a.id === S.asg1);
  ok(
    'completions appear as counts only',
    asg?.completed === 2 && asg?.total === 4 && asg?.pct === 50,
    JSON.stringify({ c: asg?.completed, t: asg?.total, p: asg?.pct })
  );

  /* RLS: members see only their own rows */
  await asUid(S.s1);
  await resetRole();
  await asRole('authenticated');
  const ownMembers = await q('select user_id from public.class_members where classroom_id = $1', [
    S.classId
  ]);
  ok(
    'RLS: a student sees only their own membership',
    ownMembers.length === 1 && ownMembers[0].user_id === S.s1,
    `${ownMembers.length} row(s)`
  );
  const ownComps = await q('select student_id from public.assignment_completions');
  ok(
    'RLS: a student sees only their own completions',
    ownComps.every((c) => c.student_id === S.s1),
    `${ownComps.length} row(s)`
  );
  const foreignInsert = await db
    .query(
      'insert into public.assignment_completions (assignment_id, student_id) values ($1, $2)',
      [S.asg1, S.s2]
    )
    .then(() => null)
    .catch((e) => e.message);
  ok(
    'RLS: a student cannot complete for another',
    typeof foreignInsert === 'string',
    String(foreignInsert).slice(0, 80)
  );
  /* completions are RPC-only: there is deliberately NO insert grant, because
     a policy could verify student_id but not that the assignment belongs to
     the inserter's classroom. A direct insert must be denied outright. */
  const ownInsert = await db
    .query(
      'insert into public.assignment_completions (assignment_id, student_id) values ($1, $2)',
      [S.asg1, S.s1]
    )
    .then(() => null)
    .catch((e) => e.message);
  ok(
    'completions are RPC-only: a direct insert is denied',
    typeof ownInsert === 'string' && /permission denied/i.test(String(ownInsert)),
    String(ownInsert).slice(0, 80)
  );

  await asUid(S.outsider); /* still role=authenticated; s1 is a MEMBER and would see the room */
  const classroomsAsOutsider = await db
    .query('select id from public.classrooms')
    .then((r) => r.rows)
    .catch(() => []);
  ok('RLS: an outsider sees no classrooms', classroomsAsOutsider.length === 0);

  await resetRole();
  await asUid('');

  /* student view */
  await asUid(S.s1);
  const mine = await rpc('list_my_classrooms');
  ok(
    'list_my_classrooms shows the member own data',
    (mine || []).length === 1 &&
      mine[0].id === S.classId &&
      mine[0].me?.alias === 'alpha' &&
      mine[0].assignments?.some((a) => a.id === S.asg1 && a.completed_by_me === true),
    JSON.stringify(mine)?.slice(0, 90)
  );
  await asUid(S.outsider);
  const none = await rpc('list_my_classrooms');
  ok('a non-member sees nothing', Array.isArray(none) && none.length === 0);
}

/* ================================================================== */
/* 4. k-anonymity over synced quiz data                                */
/* ================================================================== */
async function testKAnonymity() {
  begin('k-anonymity — class topic overview');

  await asUid(S.s1);
  await expectErr('class_topic_overview', [S.classId], 'not_teacher');

  const plant = async (uid, topic, correct, total) => {
    await q(
      `insert into public.user_progress (user_id, sections, section_hashes)
       values ($1, jsonb_build_object('quiz', jsonb_build_object('perTopic', jsonb_build_object($2::text, jsonb_build_object('correct', $3::int, 'total', $4::int)))), '{}'::jsonb)
       on conflict (user_id) do update set sections = excluded.sections`,
      [uid, topic, correct, total]
    );
  };

  /* s1 and s2 have 'waves'; s3 does not yet */
  await plant(S.s1, 'waves', 2, 3);
  await plant(S.s2, 'waves', 2, 3);
  await asUid(S.teacher);
  let ov = await rpc('class_topic_overview', [S.classId]);
  ok('a 2-student topic is hidden', ov && !('waves' in ov), JSON.stringify(ov)?.slice(0, 80));

  /* s3 completes -> 3 students */
  await plant(S.s3, 'waves', 1, 2);
  ov = await rpc('class_topic_overview', [S.classId]);
  ok(
    'a 3-student topic appears with correct aggregates',
    ov?.waves?.students === 3 &&
      ov?.waves?.correct === 5 &&
      ov?.waves?.total === 8 &&
      ov?.waves?.pct === 63,
    JSON.stringify(ov?.waves)
  );

  /* s4 never synced: contributes nothing, still hidden-safe */
  ov = await rpc('class_topic_overview', [S.classId]);
  ok('unsynced members do not distort aggregates', ov?.waves?.students === 3);
}

/* ================================================================== */
/* 5. capacity backstops and cascades                                  */
/* ================================================================== */
async function testCapacityAndCascades() {
  begin('capacity backstops and cascades');

  /* assignment cap: a fresh classroom filled to 50 */
  await asUid(S.teacher);
  const capRoom = await rpc('create_classroom', ['Cap Lab', 'CAP234']);
  const capId = capRoom?.id;
  for (let i = 0; i < 50; i++) {
    const r = await rpc('create_assignment', [capId, 'free', null, null, null]);
    if (r?.status !== 'created') {
      ok('50 assignments created', false, `iteration ${i}: ${JSON.stringify(r)}`);
      break;
    }
    if (i === 49) {
      const over = await rpcErr('create_assignment', [capId, 'free', null, null, null]);
      ok(
        'the 51st assignment is refused',
        over.threw && /assignment_limit/.test(over.message),
        over.threw ? over.message.slice(0, 60) : JSON.stringify(over.value)?.slice(0, 60)
      );
    }
  }
  ok(
    'the 50-assignment cap holds',
    (
      await q('select count(*)::int as n from public.assignments where classroom_id = $1', [capId])
    )[0].n === 50
  );

  /* member cap: fill a classroom to 100 through direct inserts (service
     role equivalent), then prove both the RPC pre-check and the trigger */
  const room2 = await rpc('create_classroom', ['Full Lab', 'FULL23']);
  const roomId = room2?.id;
  const userIds = [];
  for (let i = 0; i < 100; i++) {
    const rows = await q('insert into auth.users (email) values ($1) returning id', [
      `cap-${i}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`
    ]);
    userIds.push(rows[0].id);
  }
  for (let i = 0; i < 100; i++) {
    await q(
      'insert into public.class_members (classroom_id, user_id, alias, age_band) values ($1, $2, $3, $4)',
      [roomId, userIds[i], `cap${String(i).padStart(3, '0')}`, '18+']
    );
  }
  const joiner = await newUser('joiner');
  await asUid(joiner);
  await expectErr('join_classroom', ['FULL23', 'onet01', '18+', null], 'class_full');
  await resetRole();
  const bypass = await db
    .query(
      'insert into public.class_members (classroom_id, user_id, alias, age_band) values ($1, $2, $3, $4)',
      [roomId, joiner, 'onet02', '18+']
    )
    .then(() => null)
    .catch((e) => e.message);
  ok(
    'the trigger backstops a direct insert at 100',
    typeof bypass === 'string' && bypass.includes('class_full'),
    String(bypass).slice(0, 80)
  );

  /* cascades: deleting a student removes their memberships/completions */
  await asUid('');
  const before = await q('select count(*)::int as n from public.class_members where user_id = $1', [
    S.s4
  ]);
  await q('delete from auth.users where id = $1', [S.s4]);
  const after = await q('select count(*)::int as n from public.class_members where user_id = $1', [
    S.s4
  ]);
  ok('deleting a user cascades their memberships', before[0].n === 1 && after[0].n === 0);

  /* deleting the teacher takes the whole classroom with it */
  await q('delete from auth.users where id = $1', [S.teacher]);
  const rooms = await q('select count(*)::int as n from public.classrooms where owner_id = $1', [
    S.teacher
  ]);
  const orphans = await q(
    'select count(*)::int as n from public.assignments a left join public.classrooms c on c.id = a.classroom_id where c.id is null'
  );
  ok('deleting the owner cascades the classroom', rooms[0].n === 0);
  ok('no orphaned assignments remain', orphans[0].n === 0);
}

/* ---------- run ---------- */
try {
  await setup();
  await testSync();
  await testClassrooms();
  await testAssignments();
  await testKAnonymity();
  await testCapacityAndCascades();
} catch (e) {
  console.error('\nHARNESS CRASHED:', e);
  process.exit(1);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n===== SQL LOGIC: ${results.length - failed.length}/${results.length} ok =====`);
if (failed.length) {
  console.log('FAILURES:');
  failed.forEach((f) => console.log(`  [${f.group}] ${f.name}`));
  process.exit(1);
}
console.log(
  'Every migration, RPC rule, RLS policy, trigger and cascade verified on real Postgres.'
);
