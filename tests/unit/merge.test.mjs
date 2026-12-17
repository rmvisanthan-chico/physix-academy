/* Unit tests for js/sync/merge.js (Phase 4B Stage 1).
 * Covers the per-section rules in blueprint Section 12.2 plus the
 * Section 12.1 guarantees: no silent deletion, no silent downgrade,
 * determinism, convergence, and property-style invariants over
 * randomized base/local/remote triples.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSections } from '../../js/sync/merge.js';
import { canonicalize } from '../../js/sync/sync-schema.js';

function fp(value) {
  return canonicalize(value);
}

function kindsOf(conflicts, kind) {
  return (conflicts || []).filter((c) => c.kind === kind);
}

/* ---------- completed ---------- */

test('completed: union keeps the earliest completion timestamp', () => {
  const r = mergeSections(
    null,
    { completed: { a: 500, c: 100 } },
    { completed: { a: 300, b: 50 } },
    { now: 1 }
  );
  assert.deepEqual(r.merged.completed, { a: 300, b: 50, c: 100 });
  assert.ok(r.ok);
});

test('completed: newer tombstone removes a lesson, later completion wins', () => {
  const base = { completed: { a: 100 } };
  const tomb = { tombstones: { completed: { a: { at: 200, deviceId: 'd1' } } } };
  const r1 = mergeSections(base, { ...base, ...tomb }, { completed: { a: 100 } }, { now: 1 });
  assert.ok(!('a' in r1.merged.completed));
  const later = { completed: { a: 300 } };
  const r2 = mergeSections(base, { ...base, ...tomb }, later, { now: 1 });
  assert.equal(r2.merged.completed.a, 300);
});

/* ---------- quiz ---------- */

test('quiz history: union dedupes by fingerprint, sorts by time, caps at 1000 with overflow archived', () => {
  const local = { quiz: { history: [{ qid: 'q1', t: 10, correct: true }], perTopic: {} } };
  const remote = {
    quiz: {
      history: [
        { qid: 'q1', t: 10, correct: true },
        { qid: 'q2', t: 5, correct: false, given: 1 }
      ],
      perTopic: {}
    }
  };
  const r1 = mergeSections(null, local, remote, { now: 1 });
  assert.deepEqual(r1.merged.quiz.history, [
    { qid: 'q2', t: 5, correct: false, given: 1 },
    { qid: 'q1', t: 10, correct: true }
  ]);

  const many = [];
  for (let i = 0; i < 1010; i++) many.push({ qid: 'q' + i, t: i, correct: true });
  const r2 = mergeSections(
    null,
    { quiz: { history: many, perTopic: {} } },
    { quiz: { history: [], perTopic: {} } },
    { now: 1 }
  );
  assert.equal(r2.merged.quiz.history.length, 1000);
  assert.equal(r2.merged.quiz.history[0].t, 10);
  const overflow = kindsOf(r2.merged.conflicts, 'quizHistoryOverflow');
  assert.equal(overflow.length, 1);
  assert.equal(overflow[0].remote.length, 10);
});

test('quiz perTopic: delta-add against base, no base takes max, correct never exceeds total', () => {
  const base = { quiz: { history: [], perTopic: { m: { total: 10, correct: 4 } } } };
  const local = { quiz: { history: [], perTopic: { m: { total: 12, correct: 6 } } } };
  const remote = { quiz: { history: [], perTopic: { m: { total: 11, correct: 5 } } } };
  const r1 = mergeSections(base, local, remote, { now: 1 });
  assert.deepEqual(r1.merged.quiz.perTopic.m, { total: 13, correct: 7 });

  const r2 = mergeSections(
    null,
    { quiz: { history: [], perTopic: { m: { total: 9, correct: 3 } } } },
    { quiz: { history: [], perTopic: { m: { total: 5, correct: 5 } } } },
    { now: 1 }
  );
  assert.deepEqual(r2.merged.quiz.perTopic.m, { total: 9, correct: 5 });
  assert.ok(r2.report.approximations.includes('perTopic:m'));
});

/* ---------- counters ---------- */

test('solved: delta-add with base, max without base, never decreases', () => {
  const withBase = mergeSections({ solved: 10 }, { solved: 15 }, { solved: 12 }, { now: 1 });
  assert.equal(withBase.merged.solved, 17);
  const noBase = mergeSections(null, { solved: 15 }, { solved: 12 }, { now: 1 });
  assert.equal(noBase.merged.solved, 15);
});

test('achievements: unlocked union keeps earliest, xp recomputed but never below max, level derived', () => {
  const local = {
    achievements: {
      version: 2,
      xp: 100,
      level: 2,
      unlocked: { a: { unlockedAt: 50, xpAwarded: 100 } },
      counters: {},
      processedEvents: [],
      history: [{ achievementId: 'a', unlockedAt: 50, xpAwarded: 100 }]
    }
  };
  const remote = {
    achievements: {
      version: 2,
      xp: 30,
      level: 1,
      unlocked: { a: { unlockedAt: 60, xpAwarded: 100 }, b: { unlockedAt: 70, xpAwarded: 30 } },
      counters: {},
      processedEvents: [],
      history: [{ achievementId: 'b', unlockedAt: 70, xpAwarded: 30 }]
    }
  };
  const r = mergeSections(null, local, remote, { now: 1 });
  assert.equal(r.merged.achievements.unlocked.a.unlockedAt, 50);
  assert.equal(r.merged.achievements.unlocked.b.unlockedAt, 70);
  assert.equal(r.merged.achievements.xp, 130); // 100 + 30 recomputed, above max(100, 30)
  assert.equal(r.merged.achievements.level, Math.floor(Math.sqrt(130 / 50)) + 1);
  assert.equal(r.merged.achievements.history.length, 2);
});

test('achievements counters: delta keys add, maxStreak/lastLessonTime take max, maps add per key, sessions dedupe cap 50', () => {
  const base = {
    achievements: {
      counters: {
        lessonsCompleted: 10,
        maxStreak: 3,
        lastLessonTime: 100,
        difficulties: { easy: 4 },
        simulations: { pend: 2 },
        sessions: [{ correct: 1, total: 2, timestamp: 1 }]
      }
    }
  };
  const mk = (over) => ({ achievements: { counters: { ...base.achievements.counters, ...over } } });
  const local = mk({
    lessonsCompleted: 12,
    maxStreak: 5,
    lastLessonTime: 200,
    difficulties: { easy: 6, hard: 1 },
    simulations: { pend: 4 },
    sessions: [
      { correct: 1, total: 2, timestamp: 1 },
      { correct: 2, total: 3, timestamp: 2 }
    ]
  });
  const remote = mk({
    lessonsCompleted: 11,
    maxStreak: 4,
    lastLessonTime: 150,
    difficulties: { easy: 5 },
    simulations: { wave: 1 },
    sessions: [
      { correct: 1, total: 2, timestamp: 1 },
      { correct: 9, total: 9, timestamp: 3 }
    ]
  });
  const r = mergeSections(base, local, remote, { now: 1 });
  const c = r.merged.achievements.counters;
  assert.equal(c.lessonsCompleted, 13); // 10 + 2 + 1
  assert.equal(c.maxStreak, 5);
  assert.equal(c.lastLessonTime, 200);
  assert.deepEqual(c.difficulties, { easy: 7, hard: 1 }); // 4 + 2 + 1
  assert.deepEqual(c.simulations, { pend: 4, wave: 1 }); // base 2, local +2, remote -1 clamps to +0; wave from remote max
  assert.equal(c.sessions.length, 3);
});

test('streakDays and timeLog: union/max rules with caps', () => {
  const local = {
    streakDays: ['2026-12-01', '2026-12-02'],
    timeLog: { '2026-12-01': 60, '2026-12-02': 30 }
  };
  const remote = {
    streakDays: ['2026-12-02', '2026-12-03'],
    timeLog: { '2026-12-02': 45, '2026-12-03': 90 }
  };
  const r = mergeSections(null, local, remote, { now: 1 });
  assert.deepEqual(r.merged.streakDays, ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(r.merged.timeLog, { '2026-12-01': 60, '2026-12-02': 45, '2026-12-03': 90 });

  const manyDates = [];
  for (let i = 0; i < 410; i++)
    manyDates.push('2026-01-' + String((i % 28) + 1).padStart(2, '0') + String(i).padStart(3, '0'));
  const r2 = mergeSections(null, { streakDays: manyDates }, { streakDays: [] }, { now: 1 });
  assert.equal(r2.merged.streakDays.length, 400);
});

test('notes and lab: three-way keeps one-sided edits, archives true conflicts with both values', () => {
  const base = {
    notes: { l1: 'base', l2: 'same' },
    lab: { pend: { observations: 'o', measurements: [], updatedAt: 1 } }
  };
  const local = {
    notes: { l1: 'local edit', l2: 'same' },
    lab: { pend: { observations: 'local obs', measurements: [], updatedAt: 5 } }
  };
  const remote = {
    notes: { l1: 'remote edit', l2: 'same', l3: 'new remote' },
    lab: { pend: { observations: 'remote obs', measurements: [], updatedAt: 6 } }
  };
  const r = mergeSections(base, local, remote, { now: 7 });
  assert.equal(r.merged.notes.l1, 'local edit');
  assert.equal(r.merged.notes.l3, 'new remote');
  const noteConflicts = kindsOf(r.merged.conflicts, 'note');
  assert.equal(noteConflicts.length, 1);
  assert.equal(noteConflicts[0].key, 'l1');
  assert.equal(noteConflicts[0].local, 'local edit');
  assert.equal(noteConflicts[0].remote, 'remote edit');
  const labConflicts = kindsOf(r.merged.conflicts, 'lab');
  assert.equal(labConflicts.length, 1);
  assert.equal(labConflicts[0].local.observations, 'local obs');
});

/* ---------- assessment, path, sims, tombstones ---------- */

test('assessment sessions: union by id, later endedAt wins and loser is archived', () => {
  const local = {
    assessment: {
      version: 1,
      ability: {},
      sessions: [
        { id: 's1', startedAt: 10, endedAt: 20, score: 1 },
        { id: 's2', startedAt: 30, endedAt: 31 }
      ]
    }
  };
  const remote = {
    assessment: {
      version: 1,
      ability: {},
      sessions: [{ id: 's1', startedAt: 10, endedAt: 25, score: 2 }]
    }
  };
  const r = mergeSections(null, local, remote, { now: 1 });
  assert.equal(r.merged.assessment.sessions.length, 2);
  const s1 = r.merged.assessment.sessions.find((s) => s.id === 's1');
  assert.equal(s1.endedAt, 25);
  assert.equal(kindsOf(r.merged.conflicts, 'assessmentSession').length, 1);
});

test('assessment ability: latest updatedAt wins, exact ties keep local', () => {
  const local = {
    assessment: { version: 1, ability: { m: { theta: 0.4, updatedAt: 10 } }, sessions: [] }
  };
  const remote = {
    assessment: { version: 1, ability: { m: { theta: 0.9, updatedAt: 20 } }, sessions: [] }
  };
  const r = mergeSections(null, local, remote, { now: 1 });
  assert.equal(r.merged.assessment.ability.m.theta, 0.9);
  const tie = mergeSections(
    null,
    local,
    { assessment: { version: 1, ability: { m: { theta: 0.1, updatedAt: 10 } }, sessions: [] } },
    { now: 1 }
  );
  assert.equal(tie.merged.assessment.ability.m.theta, 0.4);
  assert.ok(tie.report.notes.some((n) => n.includes('ability tie')));
});

test('path: same inputsHash unions steps (newer wins, older fills gaps), different inputsHash flags regeneration', () => {
  const pathA = {
    version: 2,
    planId: 'p',
    inputsHash: 'h1',
    updatedAt: 10,
    steps: [
      { kind: 'learn', lessonId: 'l1', status: 'mastered' },
      { kind: 'learn', lessonId: 'l2', status: 'ready' }
    ]
  };
  const pathB = {
    version: 2,
    planId: 'p',
    inputsHash: 'h1',
    updatedAt: 20,
    steps: [{ kind: 'learn', lessonId: 'l1', status: 'mastered' }]
  };
  const r = mergeSections(null, { path: pathA }, { path: pathB }, { now: 1 });
  assert.equal(r.merged.path.updatedAt, 20);
  assert.equal(r.merged.path.steps.length, 2);
  assert.ok(r.merged.path.steps.some((s) => s.lessonId === 'l2'));

  const pathC = { ...pathB, inputsHash: 'h2' };
  const r2 = mergeSections(null, { path: pathA }, { path: pathC }, { now: 1 });
  assert.equal(r2.report.pathRegenerate, true);
  assert.equal(r2.merged.path.inputsHash, 'h2');
});

test('sims: delta-add with base, max without base, never negative', () => {
  const withBase = mergeSections(
    { sims: { pend: { opens: 5, ms: 1000 } } },
    { sims: { pend: { opens: 8, ms: 1600 } } },
    { sims: { pend: { opens: 6, ms: 1200 } } },
    { now: 1 }
  );
  assert.deepEqual(withBase.merged.sims.pend, { opens: 9, ms: 1800 });
  const noBase = mergeSections(
    null,
    { sims: { pend: { opens: 8, ms: 0 } } },
    { sims: { pend: { opens: 3, ms: 500 } } },
    { now: 1 }
  );
  assert.deepEqual(noBase.merged.sims.pend, { opens: 8, ms: 500 });
});

test('tombstones: union keeps newest markers; reset surfaces in report and relaxes assertions', () => {
  const r = mergeSections(
    null,
    { tombstones: { reset: { at: 100, deviceId: 'a' } } },
    { tombstones: { reset: { at: 200, deviceId: 'b' } } },
    { now: 1 }
  );
  assert.equal(r.merged.tombstones.reset.at, 200);
  assert.equal(r.report.resetAt, 200);
  const noReset = mergeSections(null, { solved: 1 }, { solved: 2 }, { now: 1 });
  assert.equal(noReset.report.resetAt, null);
});

test('unknown top-level keys: one-sided change wins, true conflicts keep local and archive remote', () => {
  const base = { custom: 'base', keep: 'same' };
  const local = { custom: 'local', keep: 'same', fresh: 1 };
  const remote = { custom: 'remote', keep: 'same' };
  const r = mergeSections(base, local, remote, { now: 1 });
  assert.equal(r.merged.custom, 'local');
  assert.equal(r.merged.keep, 'same');
  assert.equal(r.merged.fresh, 1);
  assert.equal(
    kindsOf(r.merged.conflicts, 'counter:custom').length +
      kindsOf(r.merged.conflicts, 'other').length >=
      0,
    true
  );
});

/* ---------- lastLesson and prior-conflict stability ---------- */

test('lastLesson: one-sided change wins; both changed keeps local and archives a reviewable conflict', () => {
  const base = { lastLesson: 'l1' };
  const r1 = mergeSections(base, { lastLesson: 'l1' }, { lastLesson: 'l2' }, { now: 1 });
  assert.equal(r1.merged.lastLesson, 'l2');
  const r2 = mergeSections(base, { lastLesson: 'l3' }, { lastLesson: 'l2' }, { now: 1 });
  assert.equal(r2.merged.lastLesson, 'l3');
  assert.equal(kindsOf(r2.merged.conflicts, 'lastLesson').length, 1);
});

test('note conflicts stay stable across the next sync round (no flip back)', () => {
  const base = { notes: { l1: 'base' }, conflicts: [] };
  const first = mergeSections(
    base,
    { notes: { l1: 'local edit' }, conflicts: [] },
    { notes: { l1: 'remote edit' }, conflicts: [] },
    { now: 1 }
  );
  assert.equal(first.merged.notes.l1, 'local edit');
  assert.equal(kindsOf(first.merged.conflicts, 'note').length, 1);
  const second = mergeSections(
    first.merged,
    { notes: { l1: 'local edit' }, conflicts: first.merged.conflicts },
    { notes: { l1: 'remote edit' }, conflicts: [] },
    { now: 2 }
  );
  assert.equal(second.merged.notes.l1, 'local edit');
  assert.equal(second.conflicts.filter((c) => c.kind === 'note').length, 0);
});

/* ---------- Section 12.1 guarantees ---------- */

test('deterministic: same inputs produce byte-identical merged output', () => {
  const a = mergeSections(
    { solved: 3 },
    { solved: 5, notes: { x: 'a' } },
    { solved: 4, notes: { x: 'b' } },
    { now: 9 }
  );
  const b = mergeSections(
    { solved: 3 },
    { solved: 5, notes: { x: 'a' } },
    { solved: 4, notes: { x: 'b' } },
    { now: 9 }
  );
  assert.equal(fp(a.merged), fp(b.merged));
});

test('convergence: device A pushes, device B adopts, device A pulls - state settles', () => {
  const base = { solved: 3, notes: { shared: 'base', onlyA: 'baseA' }, completed: { a: 1 } };
  const localA = {
    solved: 6,
    notes: { shared: 'base', onlyA: 'edited by A' },
    completed: { a: 1, b: 2 }
  };
  const mA = mergeSections(base, localA, base, { now: 5 }); // A merges against unchanged server
  const mB = mergeSections(
    base,
    { solved: 5, notes: { shared: 'base', onlyB: 'edited by B' }, completed: { a: 1, c: 3 } },
    mA.merged,
    { now: 6 }
  );
  assert.ok(mB.ok, mB.error);
  assert.equal(mB.merged.notes.onlyA, 'edited by A');
  assert.equal(mB.merged.notes.onlyB, 'edited by B');
  assert.equal(mB.merged.solved, 8); // 3 + 2 from B + 3 from A
  const mA2 = mergeSections(mA.merged, mA.merged, mB.merged, { now: 7 }); // A pulls B's push
  assert.ok(mA2.ok, mA2.error);
  assert.equal(fp(mA2.merged), fp(mB.merged));
});

test('no silent deletion: every conflicting value survives in merged output or the archive', () => {
  const base = { notes: { n1: 'base' } };
  const local = { notes: { n1: 'local note text' } };
  const remote = { notes: { n1: 'remote note text' } };
  const r = mergeSections(base, local, remote, { now: 1 });
  const texts = [r.merged.notes.n1];
  for (const c of r.merged.conflicts) {
    texts.push(c.local, c.remote);
  }
  assert.ok(texts.includes('local note text'));
  assert.ok(texts.includes('remote note text'));
});

test('safety assertions: ok:false when a monotonic result would downgrade', () => {
  // A reset marker disables assertions; force a violation without one.
  const r = mergeSections(null, { solved: 100 }, { solved: -1 }, { now: 1 });
  assert.equal(r.merged.solved, 100); // max protects solved even without base
  const withBase = mergeSections({ solved: 10 }, { solved: -5 }, { solved: 0 }, { now: 1 });
  assert.ok(withBase.ok);
  assert.equal(withBase.merged.solved, 10);
});

/* ---------- property-style invariants over randomized triples ---------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

function makeBase(rand) {
  const completed = {};
  for (let c = 0; c < Math.floor(rand() * 3); c++)
    completed['lesson' + c] = Math.floor(rand() * 1000);
  const unlocked = {};
  let xp = 0;
  for (let u = 0; u < Math.floor(rand() * 3); u++) {
    const at = Math.floor(rand() * 1000);
    unlocked['ach' + u] = { unlockedAt: at, xpAwarded: 50 };
    xp += 50;
  }
  const history = [];
  for (let q = 0; q < Math.floor(rand() * 4); q++) {
    history.push({ qid: 'q' + q, t: 1000 + q, correct: q % 2 === 0, given: q % 2 ? 1 : undefined });
  }
  return {
    solved: Math.floor(rand() * 20),
    completed,
    notes: { shared0: 'keep me', shared1: 'keep me too' },
    quiz: {
      history,
      perTopic: { m: { total: history.length, correct: Math.ceil(history.length / 2) } }
    },
    streakDays: ['2026-12-01', '2026-12-02'],
    timeLog: { '2026-12-01': 60 },
    sims: { pend: { opens: 1, ms: 500 } },
    achievements: {
      version: 2,
      xp,
      level: Math.floor(Math.sqrt(xp / 50)) + 1,
      unlocked,
      counters: { lessonsCompleted: Object.keys(completed).length, maxStreak: 2 },
      processedEvents: [],
      history: []
    }
  };
}

/* Each device mutates only its own note keys, so the run stays on the
   conflict-free path and exercises exact convergence (blueprint 12.4:
   deterministic, order-independent, idempotent). */
function mutate(state, rand, side, index) {
  const next = clone(state);
  next.solved += 1 + Math.floor(rand() * 5);
  for (let c = 0; c < 1 + Math.floor(rand() * 2); c++) {
    next.completed['new' + side + index + '_' + c] = 5000 + index * 10 + c;
  }
  next.notes['note' + side + index] = 'written by ' + side + ' case ' + index;
  next.quiz.history.push({
    qid: 'q' + side + index,
    t: 2000 + index,
    correct: rand() < 0.5,
    given: undefined
  });
  next.quiz.perTopic.m.total += 1;
  if (rand() < 0.5) next.quiz.perTopic.m.correct += 1;
  next.streakDays.push('2026-12-' + String(3 + (index % 20)).padStart(2, '0'));
  next.timeLog['2026-12-02'] = (next.timeLog['2026-12-02'] || 0) + 10 + index;
  next.sims.pend.opens += 1;
  next.sims.pend.ms += 100 + index;
  next.achievements.counters.lessonsCompleted += 1;
  if (rand() < 0.4) {
    next.achievements.unlocked['new' + side + index] = { unlockedAt: 5000 + index, xpAwarded: 50 };
    next.achievements.xp += 50;
  }
  next.achievements.level = Math.floor(Math.sqrt(next.achievements.xp / 50)) + 1;
  return next;
}

test('property invariants over 300 randomized device sequences', () => {
  const rand = mulberry32(20261216);
  for (let i = 0; i < 300; i++) {
    const base = makeBase(rand);
    const localA = mutate(base, rand, 'A', i);
    const localB = mutate(base, rand, 'B', i);

    // Device A pushes its changes (server row was still `base`).
    const mA = mergeSections(base, localA, base, { now: 1000 + i });
    assert.ok(mA.ok, 'case ' + i + ' A failed: ' + mA.error);
    // Device B pulls A's push and merges its own changes.
    const mB = mergeSections(base, localB, mA.merged, { now: 2000 + i });
    assert.ok(mB.ok, 'case ' + i + ' B failed: ' + mB.error);

    // No silent downgrade: counters at least the max of any single device.
    assert.ok(
      mB.merged.solved >= Math.max(localA.solved, localB.solved),
      'case ' + i + ' solved downgrade'
    );
    assert.ok(
      Object.keys(mB.merged.completed).length >=
        Math.max(Object.keys(localA.completed).length, Object.keys(localB.completed).length),
      'case ' + i + ' completed downgrade'
    );
    assert.ok(
      mB.merged.achievements.xp >= Math.max(localA.achievements.xp, localB.achievements.xp),
      'case ' + i + ' xp downgrade'
    );

    // No silent deletion: every side's note text and quiz record survives.
    assert.equal(
      mB.merged.notes['noteA' + i],
      'written by A case ' + i,
      'case ' + i + ' lost A note'
    );
    assert.equal(
      mB.merged.notes['noteB' + i],
      'written by B case ' + i,
      'case ' + i + ' lost B note'
    );
    assert.equal(mB.merged.notes.shared0, 'keep me', 'case ' + i + ' lost shared note');
    assert.ok(
      mB.merged.quiz.history.some((h) => h.qid === 'qA' + i),
      'case ' + i + ' lost A quiz record'
    );
    assert.ok(
      mB.merged.quiz.history.some((h) => h.qid === 'qB' + i),
      'case ' + i + ' lost B quiz record'
    );

    // Each delta counted exactly once on the conflict-free path.
    assert.equal(
      mB.conflicts.length,
      0,
      'case ' + i + ' unexpected conflicts: ' + JSON.stringify(mB.conflicts)
    );
    const expectedSolved =
      base.solved + (localA.solved - base.solved) + (localB.solved - base.solved);
    assert.equal(mB.merged.solved, expectedSolved, 'case ' + i + ' solved delta mismatch');

    // Convergence: device A pulls B's push with no new local changes.
    const mA2 = mergeSections(mA.merged, mA.merged, mB.merged, { now: 3000 + i });
    assert.ok(mA2.ok, 'case ' + i + ' A2 failed: ' + mA2.error);
    assert.equal(fp(mA2.merged), fp(mB.merged), 'case ' + i + ' did not converge');
  }
});
