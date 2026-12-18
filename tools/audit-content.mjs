#!/usr/bin/env node
/* PhysiX Academy — Content integrity audit (Phase 5, decision P5-D8).
 *
 * WHAT THIS IS
 * A static, dependency-free check of the curriculum, quiz bank, knowledge
 * graph and the chapter/level <-> quiz-topic bridge, run by the CI quality
 * gate on every push. It answers one question: does the authored content
 * still match the shapes the renderers and engines expect?
 *
 * WHY STATIC PARSING, NOT IMPORTS
 * The data-*.js files import js/utils.js, which touches `window` at module
 * scope, so a plain-Node import dies with ReferenceError (tools/audit-bridge
 * .mjs fell into exactly this trap and reported "quiz topics: 0"). This tool
 * instead replays the files in a node:vm context with the import lines
 * stripped and `export const` turned into `var` - the same evaluation order
 * js/main.js uses - and extracts the private literal maps (KG_EDGES,
 * SIM_MODULE_MAP, CHAPTER_TOPICS, LEVEL_TOPICS) by string-aware bracket
 * matching. Verified against the real repo on 2026-12-18: 16/16 files load,
 * 9 levels / 104 chapters / 111 lessons / 95 questions / 53 edges.
 *
 * WHAT FAILS THE GATE
 * Errors only. Warnings are reported but never fail: the unmapped-topic
 * warnings are by design (quiz topics outside the roadmap are "extra
 * practice", see js/mastery.js) and missing explanations are a style flag,
 * not a defect.
 *
 * NO PRODUCTION CODE IS TOUCHED. Nothing is installed, nothing is written;
 * the tool reads the repo and prints a report.
 */
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { validateCurriculum, validateQuizBank, validateKgEdges } from '../js/content/validate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/* The data files in the exact order js/main.js evaluates them: data-core
   declares CURRICULUM and the quiz bank; everything else pushes into them.
   A file missing from this list (or one appearing on disk that is not here
   and not in NON_CURRICULUM) fails the tool on purpose - a new data file
   must be consciously added here, not silently skipped. */
const DATA_ORDER = [
  'data-core.js',
  'data-ncert9.js',
  'data-ncert10.js',
  'data-ncert11.js',
  'data-ncert12.js',
  'data-slarora11.js',
  'data-l3a.js',
  'data-l3b.js',
  'data-l3c.js',
  'data-l3d.js',
  'data-l3e.js',
  'data-l4.js',
  'data-quiz-a.js',
  'data-quiz-b.js',
  'data-quiz-c.js',
  'data-quiz-meta.js'
];
const NON_CURRICULUM = new Set(['data-achievements.js']);

/* Strip the browser-module imports and turn exports into plain vars so the
   literal data code can run in a bare vm context. `$`/`esc` are stubbed
   defensively; the data files only use them inside string literals. */
function transform(src) {
  return src
    .split('\n')
    .filter((l) => !/^\s*import\s[^;]*from\s+'[^']+';\s*$/.test(l))
    .join('\n')
    .replace(/export\s+const\s+/g, 'var ')
    .replace(/export\s+function\s+/g, 'function ');
}

function loadDataFiles() {
  const onDisk = readdirSync(resolve(ROOT, 'js'))
    .filter((f) => f.startsWith('data-') && f.endsWith('.js'))
    .sort();
  const known = new Set([...DATA_ORDER, ...NON_CURRICULUM]);
  const drift = onDisk.filter((f) => !known.has(f));
  const missing = DATA_ORDER.filter((f) => !onDisk.includes(f));
  if (drift.length || missing.length) {
    throw new Error(
      'data-file drift: unlisted=' +
        JSON.stringify(drift) +
        ' absent=' +
        JSON.stringify(missing) +
        ' - update DATA_ORDER in tools/audit-content.mjs'
    );
  }
  const ctx = vm.createContext({
    $: (s) => s,
    esc: (s) => String(s),
    console: { log() {}, warn() {}, error() {} }
  });
  for (const f of DATA_ORDER) {
    vm.runInContext(transform(readFileSync(resolve(ROOT, 'js', f), 'utf8')), ctx, {
      filename: f
    });
  }
  if (!Array.isArray(ctx.CURRICULUM) || !Array.isArray(ctx.QUIZ_BANK)) {
    throw new Error('data replay produced no CURRICULUM/QUIZ_BANK');
  }
  return { curriculum: ctx.CURRICULUM, quizBank: ctx.QUIZ_BANK };
}

/* Extract a top-level array/object literal after a declaration match, with
   string-aware bracket matching, and evaluate it in a bare context (the
   literals are pure data). */
function extractLiteral(file, declRe) {
  const src = readFileSync(resolve(ROOT, 'js', file), 'utf8');
  const m = src.match(declRe);
  if (!m) return { ok: false, why: 'declaration not found in ' + file };
  let i = m.index + m[0].length;
  while (i < src.length && /\s/.test(src[i])) i++;
  const open = src[i];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (inStr) {
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        return { ok: true, value: vm.runInNewContext('(' + src.slice(i, j + 1) + ')') };
      }
    }
  }
  return { ok: false, why: 'unbalanced literal in ' + file };
}

export function auditContent() {
  const { curriculum, quizBank } = loadDataFiles();

  const kg = extractLiteral('graph.js', /export\s+const\s+KG_EDGES\s*=\s*/);
  const sims = extractLiteral('sims-loader.js', /const\s+SIM_MODULE_MAP\s*=\s*/);
  const chapterTopics = extractLiteral('mastery.js', /const\s+CHAPTER_TOPICS\s*=\s*/);
  const levelTopics = extractLiteral('mastery.js', /const\s+LEVEL_TOPICS\s*=\s*/);
  for (const [name, r] of [
    ['KG_EDGES', kg],
    ['SIM_MODULE_MAP', sims],
    ['CHAPTER_TOPICS', chapterTopics],
    ['LEVEL_TOPICS', levelTopics]
  ]) {
    if (!r.ok) throw new Error(name + ' extraction failed: ' + r.why);
  }

  const quizResult = validateQuizBank(quizBank);
  const curResult = validateCurriculum(curriculum, {
    simIds: new Set(Object.keys(sims.value)),
    quizIds: new Set(quizBank.map((q) => q.id)),
    quizTopics: quizResult.topics,
    kgEdges: kg.value,
    chapterTopics: chapterTopics.value,
    levelTopics: levelTopics.value
  });

  return {
    files: DATA_ORDER.length,
    curriculum,
    quizBank,
    kg,
    sims,
    chapterTopics,
    levelTopics,
    quizResult,
    curResult
  };
}

/* Failure diagnostics must point at the content, not just a position: every
   curriculum error is resolved to its lesson id/title, every quiz error to
   its question id (consultation decision, 2026-12-18). */
function diagnoseCurriculumError(err, curriculum) {
  const m = err.match(/^level\[(\d+)\]:chapter\[(\d+)\]:lesson\[(\d+)\]/);
  if (!m) return '';
  const level = curriculum[Number(m[1])];
  const ch = level && Array.isArray(level.chapters) ? level.chapters[Number(m[2])] : null;
  const ls = ch && Array.isArray(ch.lessons) ? ch.lessons[Number(m[3])] : null;
  if (!ls) return '';
  return `  [at lesson ${ls.id} "${ls.title}"]`;
}
function diagnoseQuizError(err, quizBank) {
  const m = err.match(/^question\[(\d+)\]/);
  if (!m) return '';
  const q = quizBank[Number(m[1])];
  return q && q.id ? `  [at question ${q.id}]` : '';
}

function printReport(a) {
  const cur = a.curResult;
  const quiz = a.quizResult;
  console.log('===== CONTENT AUDIT =====');
  console.log('data files loaded:      ' + a.files + '/' + a.files);
  console.log(
    'curriculum:              ' +
      cur.counts.levels +
      ' levels, ' +
      cur.counts.chapters +
      ' chapters, ' +
      cur.counts.lessons +
      ' lessons'
  );
  console.log(
    'quiz bank:               ' + a.quizBank.length + ' questions, ' + quiz.topics.size + ' topics'
  );
  console.log('kg edges checked:       ' + a.kg.value.length);
  console.log('sim ids registered:     ' + Object.keys(a.sims.value).length);
  console.log(
    'bridge maps:             ' +
      Object.keys(a.chapterTopics.value).length +
      ' chapter, ' +
      Object.keys(a.levelTopics.value).length +
      ' level'
  );
  console.log('curriculum errors:      ' + cur.errors.length);
  cur.errors.forEach((e) => console.log('  ERROR ' + e + diagnoseCurriculumError(e, a.curriculum)));
  console.log('curriculum warnings:    ' + cur.warnings.length);
  cur.warnings.forEach((w) => console.log('  warn  ' + w));
  console.log('quiz errors:            ' + quiz.errors.length);
  quiz.errors.forEach((e) => console.log('  ERROR ' + e + diagnoseQuizError(e, a.quizBank)));
  console.log('quiz warnings:          ' + quiz.warnings.length);
  quiz.warnings.forEach((w) => console.log('  warn  ' + w));
  const failed = !cur.ok || !quiz.ok;
  console.log(
    'RESULT: ' +
      (failed ? 'FAIL' : 'PASS') +
      ' (' +
      (cur.errors.length + quiz.errors.length) +
      ' errors, ' +
      (cur.warnings.length + quiz.warnings.length) +
      ' warnings)'
  );
  return failed;
}

/* Self-test: prove the checker still detects breakage on fixtures it knows
   are broken - the same philosophy as tools/audit-sims.mjs --self-test. */
function selfTest() {
  const good = [
    {
      id: 't1',
      chapters: [
        {
          id: 't1.a',
          lessons: [{ id: 't1.a.l1', title: 'T', content: [{ h: 'x' }, { p: 'y' }] }]
        }
      ]
    }
  ];
  assert.ok(validateCurriculum(good, { simIds: new Set(['s']) }).ok, 'healthy fixture must pass');

  const bad = JSON.parse(JSON.stringify(good));
  bad[0].chapters[0].lessons.push({ ...bad[0].chapters[0].lessons[0] }); /* dup id */
  bad[0].chapters[0].lessons[0].content = [
    { h: 'x' },
    { nonsense: 1 } /* unknown block */,
    { p: '' } /* empty string */,
    { sim: 'ghost-sim' } /* unregistered sim */,
    { quiz: ['ghost-q'] } /* unknown quiz id */
  ];
  bad[0].chapters[0].lessons[1].content = []; /* empty content */
  const badRes = validateCurriculum(bad, { simIds: new Set(['s']), quizIds: new Set(['q1']) });
  assert.ok(!badRes.ok, 'broken fixture must fail');
  for (const want of [
    'duplicate_lesson_id',
    'unknown_block:nonsense',
    'unknown_sim:ghost-sim',
    'unknown_quiz:ghost-q',
    'empty_content',
    'bad_value'
  ]) {
    assert.ok(
      badRes.errors.some((e) => e.includes(want)),
      'expected error containing ' + want + ', got ' + JSON.stringify(badRes.errors)
    );
  }

  const kgRes = validateKgEdges([['a', 'ghost']], new Set(['a']));
  assert.ok(!kgRes.ok && kgRes.errors.some((e) => e.includes('unknown_to:ghost')), 'kg dangling');

  const quizRes = validateQuizBank([
    { id: 'q', topic: 't', difficulty: 'nope', q: 'Q', choices: ['a', 'b'], answer: 5 }
  ]);
  assert.ok(!quizRes.ok, 'broken quiz must fail');
  for (const want of ['bad_difficulty:nope', 'bad_choices', 'bad_answer']) {
    assert.ok(
      quizRes.errors.some((e) => e.includes(want)),
      'quiz expected ' + want
    );
  }

  console.log('SELF-TEST PASSED');
}

const SELF_TEST = process.argv.includes('--self-test');
if (SELF_TEST) {
  try {
    selfTest();
  } catch (e) {
    console.error('SELF-TEST FAILED:', e.message);
    process.exit(1);
  }
} else {
  try {
    const failed = printReport(auditContent());
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error('CONTENT AUDIT CRASHED:', e.message);
    process.exit(1);
  }
}
