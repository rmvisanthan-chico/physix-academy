/* Unit tests for js/content/validate.js (Phase 5 Stage 1, 5C). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_TYPES,
  DIFFICULTIES,
  validateKgEdges,
  validateBridge,
  validateCurriculum,
  validateQuizBank
} from '../../js/content/validate.js';

function curriculum() {
  return [
    {
      id: 'l1',
      name: 'Level 1',
      chapters: [
        {
          id: 'l1.a',
          title: 'Chapter A',
          lessons: [
            {
              id: 'l1.a.one',
              title: 'One',
              content: [{ h: 'Title' }, { p: 'Body' }, { sim: 'newton' }, { quiz: ['q1'] }]
            },
            {
              id: 'l1.a.two',
              title: 'Two',
              content: [{ table: { head: ['x'], rows: [['1']] } }, { ul: ['a', 'b'] }]
            }
          ]
        }
      ]
    }
  ];
}

const CTX = {
  simIds: new Set(['newton', 'wave']),
  quizIds: new Set(['q1', 'q2']),
  quizTopics: new Set(['units', 'vectors']),
  kgEdges: [['l1.a', 'l1.a']]
};

test('block types match the 17 renderer types exactly', () => {
  assert.deepEqual([...BLOCK_TYPES].sort(), [
    'def',
    'derive',
    'example',
    'formula',
    'formulas',
    'h',
    'intuition',
    'mistakes',
    'p',
    'quiz',
    'revise',
    'sim',
    'svg',
    'table',
    'ul',
    'video',
    'why'
  ]);
});

test('a valid curriculum passes with correct counts', () => {
  const r = validateCurriculum(curriculum(), CTX);
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.counts, { levels: 1, chapters: 1, lessons: 2 });
});

test('duplicate ids are each coded by level/chapter/lesson', () => {
  const bad = curriculum();
  bad[0].id = 'l1';
  bad[0].chapters[0].lessons[1].id = bad[0].chapters[0].lessons[0].id;
  const r = validateCurriculum(bad, CTX);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('duplicate_lesson_id')));
});

test('unknown block type and empty content are errors', () => {
  const bad = curriculum();
  bad[0].chapters[0].lessons[0].content.push({ nonsense: 1 });
  bad[0].chapters[0].lessons[1].content = [];
  const r = validateCurriculum(bad, CTX);
  assert.ok(r.errors.some((e) => e.includes('unknown_block:nonsense')));
  assert.ok(r.errors.some((e) => e.includes('empty_content')));
});

test('block value shapes: h/p must be strings, ul an array, svg a string', () => {
  const bad = curriculum();
  bad[0].chapters[0].lessons[0].content = [{ h: 7 }, { p: '' }, { ul: 'nope' }];
  const r = validateCurriculum(bad, CTX);
  assert.equal(r.errors.filter((e) => e.includes('bad_value')).length, 3);
});

test('sim block referencing an unregistered sim is an error; omitted ctx allows it', () => {
  const bad = curriculum();
  bad[0].chapters[0].lessons[0].content = [{ sim: 'warp-drive' }];
  assert.ok(validateCurriculum(bad, CTX).errors.some((e) => e.includes('unknown_sim:warp-drive')));
  const lenient = validateCurriculum(bad, { simIds: undefined });
  assert.ok(lenient.ok, JSON.stringify(lenient.errors));
});

test('quiz block with an unknown question id is an error when the bank is given', () => {
  const bad = curriculum();
  bad[0].chapters[0].lessons[0].content = [{ quiz: ['q1', 'q-ghost'] }];
  const r = validateCurriculum(bad, CTX);
  assert.ok(r.errors.some((e) => e.includes('unknown_quiz:q-ghost')));
  assert.ok(!r.errors.some((e) => e.includes('unknown_quiz:q1')));
});

test('chapter with no lessons is an error', () => {
  const bad = curriculum();
  bad[0].chapters[0].lessons = [];
  const r = validateCurriculum(bad, CTX);
  assert.ok(r.errors.some((e) => e.includes('no_lessons')));
});

test('non-array or empty curriculum is an error', () => {
  assert.ok(!validateCurriculum('nope').ok);
  assert.ok(!validateCurriculum([]).ok);
});

test('validateKgEdges: unknown endpoints, self loops, duplicates', () => {
  const ids = new Set(['a', 'b']);
  const r = validateKgEdges(
    [['a', 'b'], ['a', 'ghost'], ['b', 'b'], ['a', 'b'], ['pair-only']],
    ids
  );
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('unknown_to:ghost')));
  assert.ok(r.errors.some((e) => e.includes('not_pair')));
  assert.ok(r.warnings.some((w) => w.includes('self_loop:b')));
  assert.ok(r.warnings.some((w) => w.includes('duplicate:a->b')));
  assert.ok(validateKgEdges([['a', 'b']], ids).ok);
});

test('validateKgEdges: without known ids, only shape is checked', () => {
  const r = validateKgEdges([['a', 'b']], null);
  assert.ok(r.ok, JSON.stringify(r.errors));
});

test('validateBridge: mapped topic must exist; unmapped topics are warnings', () => {
  const r = validateBridge(
    { 'l1.a': ['units', 'ghost-topic'] },
    { l1: ['vectors'] },
    new Set(['units', 'vectors'])
  );
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('unknown_topic:ghost-topic')));

  const w = validateBridge({ 'l1.a': ['units'] }, null, new Set(['units', 'leftover']));
  assert.ok(w.ok);
  assert.ok(w.warnings.some((x) => x.includes('unmapped_topic:leftover')));
});

test('quiz bank: shape, difficulty, choices, answer index', () => {
  const q = {
    id: 'q1',
    topic: 'units',
    difficulty: 'beginner',
    q: 'Text?',
    choices: ['a', 'b', 'c', 'd'],
    answer: 2,
    why: 'Because'
  };
  assert.ok(validateQuizBank([q]).ok);

  const r = validateQuizBank([
    { ...q, choices: ['a', 'b', 'c'] },
    { ...q, id: 'q2', answer: 4 },
    { ...q, id: 'q3', difficulty: 'genius' },
    { ...q, id: 'q4', q: '' },
    { ...q, id: 'q5', why: '' } /* missing why: warning, not error */
  ]);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => e.includes('bad_choices')));
  assert.ok(r.errors.some((e) => e.includes('bad_answer')));
  assert.ok(r.errors.some((e) => e.includes('bad_difficulty:genius')));
  assert.ok(r.errors.some((e) => e.includes('missing_text')));
  assert.ok(r.warnings.some((w) => w.includes('missing_why')));
});

test('quiz bank: duplicate ids and cross-file duplicates', () => {
  const q = {
    id: 'q1',
    topic: 't',
    difficulty: 'advanced',
    q: 'Q',
    choices: ['a', 'b', 'c', 'd'],
    answer: 0,
    why: 'w'
  };
  const r = validateQuizBank([{ ...q }, { ...q }]);
  assert.ok(r.errors.some((e) => e.includes('duplicate_id:q1')));

  const c = validateQuizBank([{ ...q }], { existingIds: new Set(['q1']) });
  assert.ok(c.errors.some((e) => e.includes('cross_file_duplicate_id:q1')));
});

test('DIFFICULTIES match the four DIFFS keys in js/utils.js', () => {
  assert.deepEqual([...DIFFICULTIES], ['beginner', 'intermediate', 'advanced', 'expert']);
});
