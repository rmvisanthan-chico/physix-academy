/* Phase 5B PREP - classroom RPC integration tests.
 *
 * Source of truth: js/classroom/schema.js (the validated shape) and
 * supabase/migrations/0003_classroom.sql + 0004_classroom_rpc.sql.
 * These prove the privacy contract is structural, not aspirational:
 *   - the age matrix rejects under-13 and unconsented 13-17 at the RPC;
 *   - the roster exposes aliases and NEVER user ids;
 *   - completions surface as counts only (P5-D5 default);
 *   - topic aggregates require >= 3 distinct students (k-anonymity);
 *   - students see only their own classroom data;
 *   - the 100-student cap holds even when the RPC pre-check is bypassed
 *     (the trigger backstop fires on direct service-key inserts).
 *
 * RUN: only against a LOCAL Supabase stack (never a hosted project):
 *   supabase start && supabase db reset   (applies 0001-0004)
 *   node --test tests/integration/classroom.test.mjs
 * Environment (local defaults from `supabase status`):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY),
 *   SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY)
 * Without them every test SKIPS - never run by the unit gate, cannot fail CI.
 *
 * NOTE: 'the capacity backstop' creates 100 throwaway local users; it is
 * slow by design and local-only. Tighten platform-status assertions against
 * the real stack on first run (same policy as authz.test.mjs). */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.SUPABASE_URL || '';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const ANON = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
const SKIP = !BASE || !SERVICE || !ANON;
const SKIP_REASON =
  'local Supabase stack not configured - run `supabase start` + `supabase db reset` first';
const it = (name, fn) => (SKIP ? test(name, { skip: SKIP_REASON }, fn) : test(name, fn));

async function rest(path, { method = 'GET', token, key, body } = {}) {
  const headers = { 'content-type': 'application/json', apikey: key || ANON };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}/rest/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

const rpc = (name, body, opts = {}) => rest(`/rpc/${name}`, { method: 'POST', body, ...opts });

async function adminCreateUser(email, password) {
  const res = await fetch(`${BASE}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: SERVICE,
      Authorization: `Bearer ${SERVICE}`
    },
    body: JSON.stringify({ email, password, email_confirm: true })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`adminCreateUser ${res.status}: ${data?.msg || 'failed'}`);
  }
  return data;
}

async function signIn(email, password) {
  const res = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`signIn ${res.status}: ${data?.error_description || data?.msg || 'failed'}`);
  }
  return data.access_token;
}

/* Plant a synced perTopic quiz section (service key bypasses RLS) for the
 * k-anonymity tests: mirrors what a real sync of quiz.perTopic stores. */
async function plantPerTopic(userId, topic, correct, total) {
  const res = await rest('/user_progress', {
    method: 'POST',
    key: SERVICE,
    token: SERVICE,
    body: {
      user_id: userId,
      sections: { quiz: { perTopic: { [topic]: { correct, total } } } },
      section_hashes: {}
    }
  });
  assert.ok(res.status < 300, `plant failed: ${res.status} ${res.text}`);
}

const S = {}; /* scenario state */

before(async () => {
  if (SKIP) return;
  const stamp = Date.now();
  const mk = async (tag, ageBand, consent) => {
    const email = `cls-${tag}-${stamp}@example.com`;
    const user = await adminCreateUser(email, 'TestPass123!');
    const token = await signIn(email, 'TestPass123!');
    return { id: user.id, email, token, ageBand, consent };
  };

  S.teacher = await mk('teacher');
  S.s1 = await mk('s1');
  S.s2 = await mk('s2');
  S.s3 = await mk('s3');
  S.s4 = await mk('s4');
  S.outsider = await mk('outsider');

  /* Teacher creates the main classroom. */
  const created = await rpc(
    'create_classroom',
    { p_name: 'XII Physics', p_code: 'K7MN2P' },
    { token: S.teacher.token }
  );
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data?.status, 'created');
  assert.equal(created.data?.id, 'cl-k7mn2p');
  S.classId = created.data.id;

  /* Three students join: 18+, 13-17 with consent, 18+. */
  for (const [who, band, consent] of [
    [S.s1, '18+', null],
    [S.s2, '13-17', true],
    [S.s3, '18+', null]
  ]) {
    const joined = await rpc(
      'join_classroom',
      {
        p_code: 'K7MN2P',
        p_alias: `alias-${who.id.slice(0, 6)}`,
        p_age_band: band,
        p_parental_consent: consent
      },
      { token: who.token }
    );
    assert.equal(joined.status, 200, JSON.stringify(joined.data));
    assert.equal(joined.data?.status, 'joined');
  }

  /* One assignment; s1 and s2 complete it (s3 does not). */
  const asg = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'lesson',
      p_target_id: 'l1.units.si',
      p_due_in_hours: 48,
      p_note: null
    },
    { token: S.teacher.token }
  );
  assert.equal(asg.status, 200, JSON.stringify(asg.data));
  S.asg1 = asg.data?.assignment?.id;
  for (const who of [S.s1, S.s2]) {
    const done = await rpc(
      'complete_assignment',
      { p_assignment_id: S.asg1 },
      { token: who.token }
    );
    assert.equal(done.data?.status, 'completed');
  }
});

it('create_classroom requires a JWT', async () => {
  const res = await rpc('create_classroom', { p_name: 'X', p_code: 'W4VX5Y' });
  assert.equal(res.status, 401);
});

it('create_classroom rejects bad names and codes', async () => {
  const badName = await rpc(
    'create_classroom',
    { p_name: '   ', p_code: 'W4VX5Y' },
    { token: S.teacher.token }
  );
  assert.equal(badName.status, 400);
  /* the alphabet excludes 0/O/1/I - these are invalid codes */
  for (const code of ['K7MN2O', 'W4VX50', 'short', 'w4vx5y']) {
    const res = await rpc(
      'create_classroom',
      { p_name: 'Class', p_code: code },
      { token: S.teacher.token }
    );
    assert.equal(res.status, 400, `code ${code} must be rejected`);
  }
});

it('create_classroom derives the id from the code', async () => {
  const res = await rpc(
    'create_classroom',
    { p_name: 'Evening Batch', p_code: 'W4VX5Y' },
    { token: S.teacher.token }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data?.id, 'cl-w4vx5y');
});

it('codes using every allowed symbol class are accepted', async () => {
  /* L is allowed (the alphabet excludes only I, O, 0, 1) - the SQL side
     once dropped it and rejected client-valid codes. */
  const res = await rpc(
    'create_classroom',
    { p_name: 'Alphabet Check', p_code: 'L4B3NC' },
    { token: S.teacher.token }
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data?.id, 'cl-l4b3nc');
});

it('duplicate codes are rejected', async () => {
  const res = await rpc(
    'create_classroom',
    { p_name: 'Copy', p_code: 'W4VX5Y' },
    { token: S.teacher.token }
  );
  assert.equal(res.status, 400);
  assert.match(res.text, /code_taken/);
});

it('the age matrix is enforced at join', async () => {
  const underage = await rpc(
    'join_classroom',
    { p_code: 'K7MN2P', p_alias: 'young', p_age_band: 'under-13', p_parental_consent: true },
    { token: S.outsider.token }
  );
  assert.equal(underage.status, 400);
  assert.match(underage.text, /underage_rejected/);

  const noConsent = await rpc(
    'join_classroom',
    { p_code: 'K7MN2P', p_alias: 'teen', p_age_band: '13-17', p_parental_consent: false },
    { token: S.outsider.token }
  );
  assert.equal(noConsent.status, 400);
  assert.match(noConsent.text, /missing_consent/);

  const badBand = await rpc(
    'join_classroom',
    { p_code: 'K7MN2P', p_alias: 'teen', p_age_band: 'teen', p_parental_consent: null },
    { token: S.outsider.token }
  );
  assert.equal(badBand.status, 400);
  assert.match(badBand.text, /bad_age_band/);

  const shortAlias = await rpc(
    'join_classroom',
    { p_code: 'K7MN2P', p_alias: 'x', p_age_band: '18+', p_parental_consent: null },
    { token: S.outsider.token }
  );
  assert.equal(shortAlias.status, 400);
  assert.match(shortAlias.text, /bad_alias/);
});

it('joining an unknown code fails cleanly', async () => {
  const res = await rpc(
    'join_classroom',
    { p_code: 'ZZZZZZ', p_alias: 'anyone', p_age_band: '18+', p_parental_consent: null },
    { token: S.outsider.token }
  );
  assert.equal(res.status, 400);
  assert.match(res.text, /no_such_classroom/);
});

it('joining twice is idempotent', async () => {
  const res = await rpc(
    'join_classroom',
    { p_code: 'K7MN2P', p_alias: 'again', p_age_band: '18+', p_parental_consent: null },
    { token: S.s1.token }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data?.status, 'already_member');
});

it('only the teacher can read the roster', async () => {
  const asStudent = await rpc(
    'teacher_roster',
    { p_classroom_id: S.classId },
    { token: S.s1.token }
  );
  assert.equal(asStudent.status, 400);
  assert.match(asStudent.text, /not_teacher/);
  const asOutsider = await rpc(
    'teacher_roster',
    { p_classroom_id: S.classId },
    { token: S.outsider.token }
  );
  assert.equal(asOutsider.status, 400);
});

it('the roster exposes aliases, never user ids', async () => {
  const res = await rpc(
    'teacher_roster',
    { p_classroom_id: S.classId },
    { token: S.teacher.token }
  );
  assert.equal(res.status, 200);
  const json = JSON.stringify(res.data);
  const roster = res.data?.roster || [];
  assert.equal(roster.length, 3, 'three active students');
  assert.ok(roster.every((m) => typeof m.alias === 'string' && m.alias.length >= 2));
  /* the hard privacy assertion: no user id of any member appears anywhere */
  for (const who of [S.s1, S.s2, S.s3, S.teacher, S.outsider, S.s4]) {
    assert.ok(!json.includes(who.id), `user id ${who.id} must never appear in the roster`);
  }
});

it('assignment rules are enforced', async () => {
  const asStudent = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'lesson',
      p_target_id: 'l1.units.si',
      p_due_in_hours: 24,
      p_note: null
    },
    { token: S.s1.token }
  );
  assert.equal(asStudent.status, 400);
  assert.match(asStudent.text, /not_teacher/);

  const badKind = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'homework',
      p_target_id: 'l1',
      p_due_in_hours: 24,
      p_note: null
    },
    { token: S.teacher.token }
  );
  assert.equal(badKind.status, 400);
  assert.match(badKind.text, /bad_kind/);

  const noTarget = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'lesson',
      p_target_id: null,
      p_due_in_hours: 24,
      p_note: null
    },
    { token: S.teacher.token }
  );
  assert.equal(noTarget.status, 400);
  assert.match(noTarget.text, /missing_target/);

  const badDue = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'lesson',
      p_target_id: 'l1',
      p_due_in_hours: 0,
      p_note: null
    },
    { token: S.teacher.token }
  );
  assert.equal(badDue.status, 400);
  assert.match(badDue.text, /bad_due/);

  const freeWithTarget = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'free',
      p_target_id: 'l1',
      p_due_in_hours: null,
      p_note: null
    },
    { token: S.teacher.token }
  );
  assert.equal(freeWithTarget.status, 400);
  assert.match(freeWithTarget.text, /free_has_target/);

  const free = await rpc(
    'create_assignment',
    {
      p_classroom_id: S.classId,
      p_kind: 'free',
      p_target_id: null,
      p_due_in_hours: null,
      p_note: 'Open study time'
    },
    { token: S.teacher.token }
  );
  assert.equal(free.status, 200);
  assert.equal(free.data?.status, 'created');
});

it('completions are membership-gated and idempotent', async () => {
  /* s4 joins LATE, here: the roster test above ran while s4 was still
     outside and correctly saw three active students; the completion gate
     must see the new member from this point on. (The first real-stack
     run - CI 50330639666 - caught this test expecting s4 to complete an
     assignment without ever joining.) */
  const s4joined = await rpc(
    'join_classroom',
    {
      p_code: 'K7MN2P',
      p_alias: 'alias-' + S.s4.id.slice(0, 6),
      p_age_band: '18+',
      p_parental_consent: null
    },
    { token: S.s4.token }
  );
  assert.equal(s4joined.status, 200, JSON.stringify(s4joined.data));

  const outsiderDone = await rpc(
    'complete_assignment',
    { p_assignment_id: S.asg1 },
    { token: S.outsider.token }
  );
  assert.equal(outsiderDone.status, 400);
  assert.match(outsiderDone.text, /not_a_member/);

  const first = await rpc(
    'complete_assignment',
    { p_assignment_id: S.asg1 },
    { token: S.s4.token }
  );
  assert.equal(first.status, 200);
  assert.equal(first.data?.status, 'completed');

  const again = await rpc(
    'complete_assignment',
    { p_assignment_id: S.asg1 },
    { token: S.s4.token }
  );
  assert.equal(again.status, 200);
  assert.equal(again.data?.status, 'already_completed');
});

it('completion counts appear in the roster as counts only', async () => {
  const res = await rpc(
    'teacher_roster',
    { p_classroom_id: S.classId },
    { token: S.teacher.token }
  );
  assert.equal(res.status, 200);
  const asg = (res.data?.assignments || []).find((a) => a.id === S.asg1);
  assert.ok(asg, 'the seeded assignment must be in the roster');
  /* s1 + s2 completed in setup, s4 in the previous test; s3 did not */
  assert.equal(asg.completed, 3);
  assert.equal(asg.total, 4);
  assert.equal(asg.pct, 75);
  /* counts only: no completion rows, no student identity per assignment */
  const json = JSON.stringify(res.data);
  for (const who of [S.s1, S.s2, S.s3, S.s4]) {
    assert.ok(!json.includes(who.id), 'no member user id in the roster');
  }
});

it('k-anonymity hides class topics below three students', async () => {
  await plantPerTopic(S.s1.id, 'waves', 2, 3);
  await plantPerTopic(S.s2.id, 'waves', 2, 3);
  const two = await rpc(
    'class_topic_overview',
    { p_classroom_id: S.classId },
    { token: S.teacher.token }
  );
  assert.equal(two.status, 200);
  assert.ok(!('waves' in (two.data || {})), 'a 2-student topic must be hidden');

  await plantPerTopic(S.s3.id, 'waves', 1, 2);
  const three = await rpc(
    'class_topic_overview',
    { p_classroom_id: S.classId },
    { token: S.teacher.token }
  );
  assert.equal(three.status, 200);
  const waves = three.data?.waves;
  assert.ok(waves, 'a 3-student topic must appear');
  assert.equal(waves.students, 3);
  assert.equal(waves.correct, 5);
  assert.equal(waves.total, 8);
  assert.equal(waves.pct, 63);
});

it('list_my_classrooms shows only the member own data', async () => {
  const mine = await rpc('list_my_classrooms', {}, { token: S.s1.token });
  assert.equal(mine.status, 200);
  const list = mine.data || [];
  assert.equal(list.length, 1);
  assert.equal(list[0].id, S.classId);
  assert.equal(list[0].code, 'K7MN2P');
  assert.equal(typeof list[0].me?.alias, 'string');
  const a1 = (list[0].assignments || []).find((a) => a.id === S.asg1);
  assert.equal(a1?.completed_by_me, true);

  const none = await rpc('list_my_classrooms', {}, { token: S.outsider.token });
  assert.equal(none.status, 200);
  assert.deepEqual(none.data, []);
});

it('the capacity backstop holds at 100 even against the service key', async () => {
  /* A second classroom, filled to the cap through direct service inserts
   * (bypassing the RPC pre-check) - the trigger must refuse the 101st. */
  const created = await rpc(
    'create_classroom',
    { p_name: 'Capacity Lab', p_code: 'CAP234' },
    { token: S.teacher.token }
  );
  assert.equal(created.status, 200);
  const classId = created.data?.id;

  const stamp = Date.now();
  for (let i = 0; i < 100; i++) {
    const email = `cap-${stamp}-${i}@example.com`;
    const user = await adminCreateUser(email, 'TestPass123!');
    const ins = await rest('/class_members', {
      method: 'POST',
      key: SERVICE,
      token: SERVICE,
      body: {
        classroom_id: classId,
        user_id: user.id,
        alias: `cap${String(i).padStart(3, '0')}`,
        age_band: '18+',
        parental_consent: null
      }
    });
    assert.ok(ins.status < 300, `plant ${i}: ${ins.status} ${ins.text}`);
  }

  /* RPC path: the pre-check refuses cleanly. */
  const joiner = await adminCreateUser(`cap-join-${stamp}@example.com`, 'TestPass123!');
  const joinToken = await signIn(`cap-join-${stamp}@example.com`, 'TestPass123!');
  const viaRpc = await rpc(
    'join_classroom',
    { p_code: 'CAP234', p_alias: 'onet01', p_age_band: '18+', p_parental_consent: null },
    { token: joinToken }
  );
  assert.equal(viaRpc.status, 400);
  assert.match(viaRpc.text, /class_full/);

  /* Bypass path: the trigger itself refuses the service-key insert. */
  const viaService = await rest('/class_members', {
    method: 'POST',
    key: SERVICE,
    token: SERVICE,
    body: {
      classroom_id: classId,
      user_id: joiner.id,
      alias: 'onet02',
      age_band: '18+',
      parental_consent: null
    }
  });
  assert.ok(viaService.status >= 400, 'the trigger must refuse the 101st member');
  assert.match(viaService.text, /class_full/);
});
