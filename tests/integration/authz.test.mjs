/* Phase 4B Stage 2 PREP - authorization integration tests.
 *
 * Source of truth: docs/phase4b-blueprint.md Sections 7.4-7.6, 9.2 and 18.3.
 * These prove the invariants the whole cloud design rests on:
 *   - anon has zero table and function privileges
 *   - authenticated users see and touch only their own rows
 *   - every write goes through the RPCs, which derive identity from
 *     auth.uid() and never trust a client-supplied user id
 *   - a stale base revision never overwrites; it returns a conflict
 *   - the revision archive respects its 20-row budget
 *
 * RUN: only against a LOCAL Supabase stack (never a hosted project):
 *   supabase start
 *   supabase db reset                 (applies supabase/migrations)
 *   node --test tests/integration/authz.test.mjs
 * Environment (local defaults from `supabase status`):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY),
 *   SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY)
 * Without them every test SKIPS - these files are never run by the unit
 * gate (`npm run verify:4a` covers tests/unit only) and cannot fail CI.
 *
 * Stage 2 first-run note: assertions that depend on exact platform status
 * codes (PostgREST permission-denied mapping, auth admin responses) are
 * written to the documented contract and must be tightened against the real
 * local stack on the first run. */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.SUPABASE_URL || '';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const ANON = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
const SKIP = !BASE || !SERVICE || !ANON;
const SKIP_REASON =
  'local Supabase stack not configured (SUPABASE_URL / keys) - run `supabase start` first';
const it = (name, fn) => (SKIP ? test(name, { skip: SKIP_REASON }, fn) : test(name, fn));

/* One valid 64-char lowercase-hex hash for every key: the server checks the
 * format, not that hashes match content (the client owns hash correctness). */
const H = 'ab'.repeat(32);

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
  return { status: res.status, data };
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

let uidA = null;
let uidB = null;
let tokenA = null;

before(async () => {
  if (SKIP) return;
  const stamp = Date.now();
  const emailA = `authz-a-${stamp}@example.com`;
  const emailB = `authz-b-${stamp}@example.com`;
  const ua = await adminCreateUser(emailA, 'TestPass123!');
  const ub = await adminCreateUser(emailB, 'TestPass123!');
  uidA = ua.id;
  uidB = ub.id;
  tokenA = await signIn(emailA, 'TestPass123!');
});

it('anon cannot select user_progress', async () => {
  const res = await rest('/user_progress?select=user_id');
  assert.ok(
    res.status >= 400 || (Array.isArray(res.data) && res.data.length === 0),
    `anon select must be denied or empty, got ${res.status}: ${JSON.stringify(res.data)}`
  );
});

it('anon cannot execute create_progress', async () => {
  const res = await rpc('create_progress', {
    p_sections: {},
    p_section_hashes: {},
    p_client_id: 'anon-device'
  });
  assert.equal(res.status, 401);
});

it('a user cannot read another user’s row (RLS)', async () => {
  /* Plant B's row with the service key (bypasses RLS, as an attacker with a
   * leaked service key could - the point is that A still cannot see it). */
  const planted = await rest('/user_progress', {
    method: 'POST',
    key: SERVICE,
    token: SERVICE,
    body: {
      user_id: uidB,
      sections: { completed: { 'l1.secret': 1 } },
      section_hashes: { completed: H }
    }
  });
  assert.ok(planted.status < 300, `plant failed: ${planted.status}`);

  const asA = await rest('/user_progress?select=user_id', { token: tokenA });
  assert.equal(asA.status, 200);
  const ids = (asA.data || []).map((r) => r.user_id);
  assert.ok(!ids.includes(uidB), 'B’s row must not be visible to A');
});

it('create_progress requires a JWT', async () => {
  const res = await rpc('create_progress', {
    p_sections: { completed: {} },
    p_section_hashes: { completed: H },
    p_client_id: 'no-jwt'
  });
  assert.equal(res.status, 401);
});

it('create_progress rejects an unknown section key', async () => {
  const res = await rpc(
    'create_progress',
    {
      p_sections: { evil: { x: 1 } },
      p_section_hashes: { evil: H },
      p_client_id: 'dev-1'
    },
    { token: tokenA }
  );
  assert.equal(res.status, 400);
});

it('create_progress rejects a malformed hash', async () => {
  const res = await rpc(
    'create_progress',
    {
      p_sections: { completed: {} },
      p_section_hashes: { completed: 'not-a-hash' },
      p_client_id: 'dev-1'
    },
    { token: tokenA }
  );
  assert.equal(res.status, 400);
});

it('create_progress never overwrites an existing row', async () => {
  /* The row carries the notes key from the start: a real client creates
     rows with the full synced section set (sync-schema collects every
     key), and sync_progress archives only keys that EXIST on the old row
     - there is no previous value to recover for a key that was never
     there. The first real-stack run (CI 50330639666) caught this test
     planting an unrealistically partial row. */
  const first = await rpc(
    'create_progress',
    {
      p_sections: { completed: { 'l1.a': 1 }, notes: {} },
      p_section_hashes: { completed: H, notes: H },
      p_client_id: 'dev-1'
    },
    { token: tokenA }
  );
  assert.equal(first.status, 200);
  assert.equal(first.data?.status, 'created');
  assert.equal(first.data?.revision, 1);

  const second = await rpc(
    'create_progress',
    {
      p_sections: { completed: { 'l1.zzz': 999 } },
      p_section_hashes: { completed: H },
      p_client_id: 'dev-2'
    },
    { token: tokenA }
  );
  assert.equal(second.status, 200);
  assert.equal(second.data?.status, 'exists');
  assert.equal(second.data?.revision, 1);
  assert.ok(second.data?.sections, 'exists must hand back the stored sections');
  assert.ok(!JSON.stringify(second.data?.sections).includes('l1.zzz'), 'overwrite attempted');
});

it('sync_progress reports missing for a user without a row', async () => {
  const stamp = Date.now();
  const emailC = `authz-c-${stamp}@example.com`;
  await adminCreateUser(emailC, 'TestPass123!');
  const tokenC = await signIn(emailC, 'TestPass123!');
  const res = await rpc(
    'sync_progress',
    {
      p_base_revision: 1,
      p_base_hashes: {},
      p_changed_sections: {},
      p_changed_hashes: {},
      p_client_id: 'dev-c',
      p_archive_all: false
    },
    { token: tokenC }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data?.status, 'missing');
});

it('sync_progress with a stale base revision conflicts and writes nothing', async () => {
  const res = await rpc(
    'sync_progress',
    {
      p_base_revision: 99,
      p_base_hashes: {},
      p_changed_sections: { notes: { 'l1.a': 'should not land' } },
      p_changed_hashes: { notes: H },
      p_client_id: 'dev-stale',
      p_archive_all: false
    },
    { token: tokenA }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data?.status, 'conflict');
  assert.equal(res.data?.revision, 1);

  /* The row must be untouched. */
  const row = await rest('/user_progress?select=revision,sections', { token: tokenA });
  assert.equal(row.data?.[0]?.revision, 1);
  assert.ok(!JSON.stringify(row.data?.[0]?.sections).includes('should not land'));
});

it('sync_progress applies a valid write, bumps the revision, archives notes', async () => {
  const res = await rpc(
    'sync_progress',
    {
      p_base_revision: 1,
      p_base_hashes: { completed: H },
      p_changed_sections: { notes: { 'l1.a': 'hello' } },
      p_changed_hashes: { notes: H },
      p_client_id: 'dev-1',
      p_archive_all: false
    },
    { token: tokenA }
  );
  assert.equal(res.status, 200);
  assert.equal(res.data?.status, 'ok');
  assert.equal(res.data?.revision, 2);
  assert.equal(res.data?.archive_skipped, false);

  const row = await rest('/user_progress?select=revision,sections', { token: tokenA });
  assert.equal(row.data?.[0]?.revision, 2);
  assert.equal(row.data?.[0]?.sections?.notes?.['l1.a'], 'hello');
  assert.ok(row.data?.[0]?.sections?.completed, 'existing sections merge, not replace');

  const revs = await rest('/progress_revisions?select=id,previous_sections', { token: tokenA });
  assert.equal(revs.status, 200);
  assert.ok((revs.data || []).length >= 1, 'notes change must be archived');
});

it('sync_progress rejects an unknown section key', async () => {
  const res = await rpc(
    'sync_progress',
    {
      p_base_revision: 2,
      p_base_hashes: {},
      p_changed_sections: { evil: {} },
      p_changed_hashes: { evil: H },
      p_client_id: 'dev-1',
      p_archive_all: false
    },
    { token: tokenA }
  );
  assert.equal(res.status, 400);
});

it('the revision archive stays within its 20-row budget', async () => {
  let revision = 2;
  for (let i = 0; i < 22; i++) {
    const res = await rpc(
      'sync_progress',
      {
        p_base_revision: revision,
        p_base_hashes: {},
        p_changed_sections: { notes: { 'l1.a': `note-${i}` } },
        p_changed_hashes: { notes: H },
        p_client_id: 'dev-1',
        p_archive_all: false
      },
      { token: tokenA }
    );
    assert.equal(res.status, 200, `iteration ${i}: ${JSON.stringify(res.data)}`);
    assert.equal(res.data?.status, 'ok');
    revision = res.data?.revision;
  }
  const revs = await rest('/progress_revisions?select=id', { token: tokenA });
  assert.equal(revs.status, 200);
  assert.ok(
    (revs.data || []).length <= 20,
    `archive must prune to <= 20 rows, got ${(revs.data || []).length}`
  );
});
