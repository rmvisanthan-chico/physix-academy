/* Unit tests for js/classroom/schema.js (Phase 5 Stage 1, 5B). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSROOM_VERSION,
  CODE_ALPHABET,
  MAX_STUDENTS,
  MAX_ASSIGNMENTS,
  MIN_K_ANONYMY,
  AGEBANDS,
  ASSIGNMENT_KINDS,
  isValidCode,
  codeFromNumber,
  sanitizeAlias,
  validateStudent,
  validateAssignment,
  validateClassroom,
  newClassroom,
  redactStudentView,
  redactTeacherView,
  aggregateTopics,
  completionCounts
} from '../../js/classroom/schema.js';

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

function student(id, over = {}) {
  return {
    id,
    alias: id.replace(/[^a-z]/g, '') + 'x',
    ageBand: '18+',
    joinedAt: T0,
    active: true,
    ...over
  };
}

function classroom(over = {}) {
  return {
    v: CLASSROOM_VERSION,
    id: 'cl-k7mn2p',
    code: 'K7MN2P',
    name: 'XII Physics',
    ownerId: 'teacher-1',
    createdAt: T0,
    students: [student('st-1'), student('st-2'), student('st-3')],
    assignments: [],
    ...over
  };
}

test('code alphabet is non-ambiguous and 32 symbols', () => {
  assert.equal(CODE_ALPHABET.length, 32);
  assert.equal(new Set(CODE_ALPHABET).size, 32);
  for (const bad of ['0', 'O', '1', 'I', 'o', 'l']) assert.ok(!CODE_ALPHABET.includes(bad));
});

test('isValidCode: shape, alphabet, length', () => {
  assert.ok(isValidCode('K7MN2P'));
  assert.ok(!isValidCode('K7MN2P0')); /* 0 not in alphabet */
  assert.ok(!isValidCode('K7MN2O')); /* O not in alphabet */
  assert.ok(!isValidCode('k7mn2p')); /* lowercase rejected */
  assert.ok(!isValidCode('K7MN2')); /* too short */
  assert.ok(!isValidCode('K7MN2PP')); /* too long */
  assert.ok(!isValidCode('K7MN2-'));
  assert.ok(!isValidCode(123456));
});

test('codeFromNumber: deterministic, in range, reversible', () => {
  assert.equal(codeFromNumber(0), 'AAAAAA');
  for (const n of [1, 31, 32, 1000, 999999, Math.pow(32, 6) - 1]) {
    const code = codeFromNumber(n);
    assert.ok(isValidCode(code), `code for ${n}`);
    /* base-32 decode back */
    let x = 0;
    for (const ch of code) x = x * 32 + CODE_ALPHABET.indexOf(ch);
    assert.equal(x, n, `round-trip ${n}`);
  }
  assert.equal(codeFromNumber(-1), null);
  assert.equal(codeFromNumber(Math.pow(32, 6)), null);
  assert.equal(codeFromNumber(0.5), null);
});

test('sanitizeAlias strips control chars, trims, caps at 30', () => {
  assert.equal(sanitizeAlias('  Ari\u0000an\u001f  '), 'Arian');
  assert.equal(sanitizeAlias('a'.repeat(40)).length, 30);
  assert.equal(sanitizeAlias('A'), 'A');
  assert.equal(sanitizeAlias(42), '');
});

test('age-band matrix: the consent truth table', () => {
  assert.ok(validateStudent(student('st-1', { ageBand: '18+' })).ok);
  assert.ok(validateStudent(student('st-1', { ageBand: '13-17', parentalConsent: true })).ok);
  const noConsent = validateStudent(student('st-1', { ageBand: '13-17' }));
  assert.ok(!noConsent.ok);
  assert.ok(noConsent.errors.includes('missing_consent'));
  const under = validateStudent(student('st-1', { ageBand: 'under-13', parentalConsent: true }));
  assert.ok(!under.ok);
  assert.ok(under.errors.includes('underage_rejected')); /* consent cannot override */
  const badBand = validateStudent(student('st-1', { ageBand: 'teen' }));
  assert.ok(badBand.errors.includes('bad_age_band'));
});

test('validateStudent: id, alias bounds, timestamps, active flag', () => {
  assert.ok(!validateStudent(null).ok);
  const noId = validateStudent(student('st-1', { id: '' }));
  assert.ok(noId.errors.includes('bad_student_id'));
  const shortAlias = validateStudent(student('st-1', { alias: 'A' }));
  assert.ok(shortAlias.errors.includes('bad_alias'));
  const ctrlAlias = validateStudent(student('st-1', { alias: 'A\u0000' }));
  assert.ok(ctrlAlias.errors.includes('bad_alias')); /* sanitizes to 'A' -> too short */
  const badTs = validateStudent(student('st-1', { joinedAt: 'soon' }));
  assert.ok(badTs.errors.includes('bad_joined_at'));
  const badActive = validateStudent(student('st-1', { active: 'yes' }));
  assert.ok(badActive.errors.includes('bad_active'));
});

test('validateAssignment: kinds, targets, due windows, notes', () => {
  const base = {
    id: 'as-1',
    kind: 'lesson',
    targetId: 'l2.motion.intro',
    dueInHours: 48,
    createdAt: T0
  };
  assert.ok(validateAssignment(base).ok);
  assert.ok(
    validateAssignment({ ...base, kind: 'free', targetId: undefined, dueInHours: null }).ok
  );
  assert.ok(!validateAssignment({ ...base, kind: 'homework' }).ok);
  const freeWithTarget = validateAssignment({ ...base, kind: 'free', targetId: 'l1' });
  assert.ok(freeWithTarget.errors.includes('free_has_target'));
  const noTarget = validateAssignment({ ...base, targetId: '' });
  assert.ok(noTarget.errors.includes('missing_target'));
  for (const due of [0, 721, 48.5, '48']) {
    assert.ok(
      validateAssignment({ ...base, dueInHours: due }).errors.includes('bad_due'),
      `due=${due}`
    );
  }
  const longNote = validateAssignment({ ...base, note: 'x'.repeat(201) });
  assert.ok(longNote.errors.includes('bad_note'));
  assert.ok(!validateAssignment({ id: 'as-1', kind: 'lesson' }).ok); /* missing createdAt */
});

test('validateClassroom: a fully valid room passes', () => {
  const r = validateClassroom(classroom());
  assert.ok(r.ok, JSON.stringify(r.errors));
});

test('validateClassroom: structural defects each produce a coded error', () => {
  const c = classroom();
  assert.ok(validateClassroom({ ...c, v: 99 }).errors.includes('bad_version'));
  assert.ok(validateClassroom({ ...c, id: 'cl-abc' }).errors.includes('bad_classroom_id'));
  assert.ok(validateClassroom({ ...c, id: 'room-1' }).errors.includes('bad_classroom_id'));
  assert.ok(validateClassroom({ ...c, code: 'TOO-LONG' }).errors.includes('bad_code'));
  assert.ok(validateClassroom({ ...c, name: '   ' }).errors.includes('bad_name'));
  assert.ok(validateClassroom({ ...c, name: 'x'.repeat(61) }).errors.includes('bad_name'));
  assert.ok(validateClassroom({ ...c, ownerId: 7 }).errors.includes('bad_owner_id'));
  assert.ok(validateClassroom({ ...c, createdAt: 'now' }).errors.includes('bad_created_at'));
  assert.ok(validateClassroom({ ...c, students: 'nope' }).errors.includes('students_not_array'));
  assert.ok(
    validateClassroom({ ...c, assignments: 'nope' }).errors.includes('assignments_not_array')
  );
});

test('validateClassroom: caps and duplicate ids', () => {
  const many = Array.from({ length: MAX_STUDENTS + 1 }, (_, i) => student('st-' + i));
  assert.ok(validateClassroom(classroom({ students: many })).errors.includes('too_many_students'));

  const dupStudents = classroom({ students: [student('st-1'), student('st-1')] });
  assert.ok(validateClassroom(dupStudents).errors.some((e) => e.includes('duplicate_id')));

  const asg = { id: 'as-1', kind: 'lesson', targetId: 'l1', dueInHours: 24, createdAt: T0 };
  const dupAsg = classroom({ assignments: [asg, { ...asg }] });
  assert.ok(validateClassroom(dupAsg).errors.some((e) => e.includes('duplicate_id')));

  const manyAsg = Array.from({ length: MAX_ASSIGNMENTS + 1 }, (_, i) => ({
    ...asg,
    id: 'as-' + i
  }));
  assert.ok(
    validateClassroom(classroom({ assignments: manyAsg })).errors.includes('too_many_assignments')
  );
});

test('validateClassroom: nested student errors are indexed', () => {
  const c = classroom({ students: [student('st-1'), student('st-2', { ageBand: '13-17' })] });
  const r = validateClassroom(c);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.startsWith('student[1]:') && e.includes('missing_consent')));
});

test('newClassroom derives the id from the code and rejects bad codes', () => {
  const c = newClassroom({ name: '  Nine A ', ownerId: 't-1', code: 'K7MN2P', createdAt: T0 });
  assert.equal(c.id, 'cl-k7mn2p');
  assert.equal(c.name, 'Nine A');
  assert.equal(c.v, CLASSROOM_VERSION);
  assert.throws(() => newClassroom({ name: 'x', ownerId: 't', code: 'nope!', createdAt: T0 }));
});

test('redactStudentView: a member sees self + class size, never others', () => {
  const c = classroom({
    students: [
      student('st-1', { alias: 'Alpha' }),
      student('st-2', { alias: 'Beta' }),
      student('st-3', { alias: 'Gamma' })
    ],
    assignments: [{ id: 'as-1', kind: 'lesson', targetId: 'l1', dueInHours: 24, createdAt: T0 }]
  });
  const v = redactStudentView(c, 'st-2');
  assert.equal(v.member, true);
  assert.equal(v.me.alias, 'Beta');
  assert.equal(v.classroom.studentsActive, 3);
  assert.equal(v.assignments.length, 1);
  const json = JSON.stringify(v);
  assert.ok(!json.includes('Alpha') && !json.includes('Gamma'), 'other aliases must not leak');
});

test('redactStudentView: non-members see nothing but the name', () => {
  const c = classroom();
  const v = redactStudentView(c, 'st-999');
  assert.equal(v.member, false);
  assert.deepEqual(v.assignments, []);
  assert.ok(v.me === undefined);
  assert.deepEqual(v.classroom, { id: 'cl-k7mn2p', name: 'XII Physics' });
  assert.ok(!JSON.stringify(v).includes('K7MN2P'), 'join code must not leak to non-members');
});

test('redactTeacherView: roster as aliases, age bands, no PII fields', () => {
  const c = classroom({
    students: [
      student('st-1', { alias: 'Alpha', ageBand: '13-17', parentalConsent: true }),
      student('st-2', { alias: 'Beta', active: false })
    ]
  });
  const v = redactTeacherView(c);
  assert.equal(v.classroom.students.length, 2);
  assert.deepEqual(v.classroom.students[0], {
    alias: 'Alpha',
    ageBand: '13-17',
    joinedAt: T0,
    active: true
  });
  assert.equal(v.classroom.students[1].active, false);
  const json = JSON.stringify(v);
  for (const banned of ['email', 'parentalConsent', 'phone', 'st-1', 'st-2']) {
    assert.ok(!json.includes(banned), `must not contain ${banned}`);
  }
});

test('aggregateTopics: k-anonymity at the 2 vs 3 boundary', () => {
  const e = [
    { studentId: 's1', topic: 'waves', correct: 2, total: 3 },
    { studentId: 's2', topic: 'waves', correct: 1, total: 2 },
    { studentId: 's1', topic: 'light', correct: 1, total: 1 },
    { studentId: 's2', topic: 'light', correct: 0, total: 1 },
    { studentId: 's3', topic: 'light', correct: 1, total: 2 },
    { studentId: 's1', topic: 'quiet', correct: 0, total: 0 } /* zero answers: ignored */
  ];
  const agg = aggregateTopics(e);
  assert.ok(!('waves' in agg), 'waves has only 2 students - below k-anonymity, must be hidden');
  assert.ok(!('quiet' in agg));
  /* light has exactly MIN_K_ANONYMY students: reported */
  assert.deepEqual(agg.light, { correct: 2, total: 4, students: 3, pct: 50 });
  assert.equal(MIN_K_ANONYMY, 3);
  /* drop one student: light falls below k and vanishes, and waves is still hidden */
  const agg2 = aggregateTopics(e.filter((x) => x.studentId !== 's3'));
  assert.deepEqual(agg2, {});
});

test('aggregateTopics: garbage entries are ignored, empty input is safe', () => {
  const agg = aggregateTopics([
    null,
    'x',
    { topic: 'waves' } /* no total */,
    { topic: 'waves', correct: 'many', total: 2 }
  ]);
  assert.deepEqual(agg, {});
  assert.deepEqual(aggregateTopics('nope'), {});
});

test('completionCounts: dedupe, non-members and inactive excluded', () => {
  const c = classroom({
    students: [student('st-1'), student('st-2'), student('st-3', { active: false })],
    assignments: [
      { id: 'as-1', kind: 'lesson', targetId: 'l1', dueInHours: 24, createdAt: T0 },
      { id: 'as-2', kind: 'quiz-topic', targetId: 'waves', dueInHours: 72, createdAt: T0 }
    ]
  });
  const progress = {
    'as-1': ['st-1', 'st-1', 'st-2', 'st-999'] /* dedupe + outsider */,
    'as-2': ['st-3'] /* inactive member: not counted */
  };
  const r = completionCounts(c, progress);
  assert.equal(r.length, 2);
  assert.deepEqual(
    { completed: r[0].completed, total: r[0].total, pct: r[0].pct },
    { completed: 2, total: 2, pct: 100 }
  );
  assert.deepEqual(
    { completed: r[1].completed, total: r[1].total, pct: r[1].pct },
    { completed: 0, total: 2, pct: 0 }
  );
  assert.deepEqual(completionCounts(c, {}), [
    { id: 'as-1', kind: 'lesson', targetId: 'l1', dueInHours: 24, completed: 0, total: 2, pct: 0 },
    {
      id: 'as-2',
      kind: 'quiz-topic',
      targetId: 'waves',
      dueInHours: 72,
      completed: 0,
      total: 2,
      pct: 0
    }
  ]);
});

test('exported constants are frozen and consistent', () => {
  assert.throws(() => {
    AGEBANDS.push('any');
  });
  assert.throws(() => {
    ASSIGNMENT_KINDS.push('homework');
  });
  assert.deepEqual([...AGEBANDS], ['under-13', '13-17', '18+']);
  assert.deepEqual([...ASSIGNMENT_KINDS], ['lesson', 'sim', 'quiz-topic', 'free']);
});
