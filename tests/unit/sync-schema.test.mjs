/* Unit tests for js/sync/sync-schema.js (Phase 4B Stage 1). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTION_KEYS,
  canonicalize,
  sha256Hex,
  hashSections,
  collectSections,
  sanitizeClientId,
  byteLength,
  validateSectionsForUpload,
  validateSyncPayload,
  MAX_CHANGED_BYTES
} from '../../js/sync/sync-schema.js';

test('canonicalize is stable across object key insertion order', () => {
  const a = { b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } };
  const b = { a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
});

test('canonicalize preserves array order and escapes strings', () => {
  assert.equal(canonicalize(['b', 'a']), '["b","a"]');
  assert.equal(canonicalize({ x: 'a"b' }), '{"x":"a\\"b"}');
});

test('sha256Hex matches the known test vector for abc', async () => {
  const hex = await sha256Hex('abc');
  assert.equal(hex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('hashSections ignores key order and nesting differences', async () => {
  const h1 = await hashSections({
    quiz: { history: [{ t: 1, qid: 'q' }], perTopic: { m: { total: 2, correct: 1 } } }
  });
  const h2 = await hashSections({
    quiz: { perTopic: { m: { correct: 1, total: 2 } }, history: [{ qid: 'q', t: 1 }] }
  });
  assert.equal(h1.quiz, h2.quiz);
  assert.match(h1.quiz, /^[0-9a-f]{64}$/);
});

test('collectSections picks only allowlisted keys and strips device-local fields', () => {
  const data = {
    settings: { theme: 'dark' },
    completed: { l1: 100 },
    quiz: { history: [], perTopic: {} },
    solved: 7,
    streakDays: ['2026-12-16'],
    timeLog: { '2026-12-16': 60 },
    lastLesson: 'l1',
    notes: { l1: 'hi' },
    achievements: { version: 2, xp: 10 },
    assessment: { version: 1, ability: {}, sessions: [1], currentSession: { q: 1 } },
    path: { version: 2, steps: [] },
    lab: {},
    sims: {},
    tombstones: {},
    conflicts: [],
    notAllowed: 'stay local',
    'physix-user': { name: 'x' }
  };
  const out = collectSections(data);
  assert.deepEqual(Object.keys(out).sort(), [...SECTION_KEYS].sort());
  assert.ok(!('notAllowed' in out));
  assert.ok(!('currentSession' in out.assessment));
  assert.deepEqual(out.assessment, { version: 1, ability: {}, sessions: [1] });
  assert.deepEqual(out.completed, { l1: 100 });
  // deep copy: mutating the output must not touch the source
  out.completed.l1 = 999;
  assert.equal(data.completed.l1, 100);
});

test('collectSections omits missing sections and tolerates bad shapes', () => {
  assert.deepEqual(collectSections({}), {});
  assert.deepEqual(collectSections(null), {});
  assert.deepEqual(collectSections({ assessment: 'bad' }), {});
});

test('sanitizeClientId trims, strips control characters and caps length', () => {
  assert.equal(sanitizeClientId('  abc  '), 'abc');
  assert.equal(sanitizeClientId('a\u0000b\u001fc'), 'a b c');
  assert.equal(sanitizeClientId('x'.repeat(100)), 'x'.repeat(64));
  assert.equal(sanitizeClientId(42), '');
  assert.equal(sanitizeClientId(null), '');
});

test('validateSectionsForUpload enforces allowlist and 1 MiB total', () => {
  const good = validateSectionsForUpload({ completed: {}, solved: 1 });
  assert.ok(good.ok);
  const bad = validateSectionsForUpload({ completed: {}, evil: {} });
  assert.ok(!bad.ok);
  assert.ok(bad.errors.includes('unknown_section:evil'));
  const big = validateSectionsForUpload({ notes: { k: 'a'.repeat(1048600) } });
  assert.ok(!big.ok);
  assert.ok(big.errors.includes('sections_too_large'));
});

test('validateSyncPayload accepts a good push and a pull-only call', () => {
  const good = validateSyncPayload({
    baseRevision: 3,
    baseHashes: { quiz: 'a'.repeat(64) },
    changedSections: { quiz: { history: [] } },
    changedHashes: { quiz: 'b'.repeat(64) },
    clientId: 'device-1',
    archiveAll: false
  });
  assert.deepEqual(good, { ok: true, errors: [], clientId: 'device-1' });

  const pull = validateSyncPayload({
    baseRevision: 3,
    changedSections: {},
    changedHashes: {},
    clientId: 'd'
  });
  assert.ok(pull.ok);

  const nullBase = validateSyncPayload({
    baseRevision: 1,
    baseHashes: null,
    changedSections: { completed: {} },
    changedHashes: { completed: 'c'.repeat(64) },
    clientId: 'd'
  });
  assert.ok(nullBase.ok);
});

test('validateSyncPayload rejects shape, key, hash and size violations', () => {
  const cases = [
    [
      { baseRevision: 0, changedSections: {}, changedHashes: {}, clientId: 'd' },
      'bad_base_revision'
    ],
    [
      { baseRevision: 1.5, changedSections: {}, changedHashes: {}, clientId: 'd' },
      'bad_base_revision'
    ],
    [
      {
        baseRevision: 1,
        changedSections: { quiz: {} },
        changedHashes: { completed: 'a'.repeat(64) },
        clientId: 'd'
      },
      'changed_keys_mismatch'
    ],
    [
      {
        baseRevision: 1,
        changedSections: { evil: {} },
        changedHashes: { evil: 'a'.repeat(64) },
        clientId: 'd'
      },
      'unknown_section:evil'
    ],
    [
      {
        baseRevision: 1,
        changedSections: { quiz: {} },
        changedHashes: { quiz: 'NOPE' },
        clientId: 'd'
      },
      'bad_hash:quiz'
    ],
    [{ baseRevision: 1, changedSections: {}, changedHashes: {}, clientId: '' }, 'bad_client_id'],
    [
      {
        baseRevision: 1,
        changedSections: { notes: { k: 'x'.repeat(MAX_CHANGED_BYTES) } },
        changedHashes: { notes: 'a'.repeat(64) },
        clientId: 'd'
      },
      'changed_too_large'
    ],
    [
      { baseRevision: 1, changedSections: {}, changedHashes: {}, clientId: 'd', archiveAll: 'yes' },
      'bad_archive_all'
    ]
  ];
  for (const [payload, expected] of cases) {
    const res = validateSyncPayload(payload);
    assert.ok(!res.ok, 'expected rejection for ' + expected);
    assert.ok(res.errors.includes(expected), expected + ' in ' + JSON.stringify(res.errors));
  }
});

test('byteLength counts UTF-8 bytes, not characters', () => {
  assert.equal(byteLength('a'), 1);
  assert.equal(byteLength('\u20b91'), 4); // rupee sign is 3 bytes + digit
});
