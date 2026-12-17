/* Phase 5 Stage 1 - 5C content validator core (pure).
 *
 * Pure ES module: no imports, no DOM, no file I/O, no network. It validates
 * *parsed* content - a curriculum array in the CURRICULUM shape, a quiz bank
 * array, sim ids, KG edges and the chapter/level <-> topic bridge - so it runs
 * in Node unit tests and can be wrapped by a runner (tools/audit-content.mjs,
 * gated by P5-D8) that does the file parsing.
 *
 * The runner requirement is a hard design rule (docs/phase5-blueprint.md
 * Section 7.2, AC5C-2): data files must be parsed statically, never imported,
 * because js/utils.js touches `window` at module scope and an import under
 * plain Node dies (the exact trap tools/audit-bridge.mjs fell into - it reports
 * "quiz topics: 0"). This module has no such dependency.
 *
 * Block types are the 17 the renderer actually implements (verified in
 * js/blocks.js, Blocks object): h, p, ul, why, intuition, def, mistakes,
 * revise, formula, formulas, derive, example, table, svg, sim, quiz, video.
 * Quiz difficulties are the 4 DIFFS keys in js/utils.js.
 */

export const BLOCK_TYPES = Object.freeze([
  'h',
  'p',
  'ul',
  'why',
  'intuition',
  'def',
  'mistakes',
  'revise',
  'formula',
  'formulas',
  'derive',
  'example',
  'table',
  'svg',
  'sim',
  'quiz',
  'video'
]);

export const DIFFICULTIES = Object.freeze(['beginner', 'intermediate', 'advanced', 'expert']);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSet(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return null;
}

/* ---------- knowledge graph ---------- */

export function validateKgEdges(edges, chapterIds) {
  const errors = [];
  const warnings = [];
  const known = asSet(chapterIds);
  if (!Array.isArray(edges)) {
    return { ok: false, errors: ['edges_not_array'], warnings };
  }
  const seen = new Set();
  edges.forEach((e, i) => {
    if (!Array.isArray(e) || e.length !== 2) {
      errors.push(`edge[${i}]:not_pair`);
      return;
    }
    const [from, to] = e;
    if (typeof from !== 'string' || typeof to !== 'string') {
      errors.push(`edge[${i}]:not_strings`);
      return;
    }
    if (known) {
      if (!known.has(from)) errors.push(`edge[${i}]:unknown_from:${from}`);
      if (!known.has(to)) errors.push(`edge[${i}]:unknown_to:${to}`);
    }
    if (from === to) warnings.push(`edge[${i}]:self_loop:${from}`);
    const key = from + '->' + to;
    if (seen.has(key)) warnings.push(`edge[${i}]:duplicate:${key}`);
    seen.add(key);
  });
  return { ok: errors.length === 0, errors, warnings };
}

/* ---------- chapter/level <-> quiz-topic bridge ---------- */

export function validateBridge(chapterTopics, levelTopics, quizTopics) {
  const errors = [];
  const warnings = [];
  const topics = asSet(quizTopics);
  const covered = new Set();

  const check = (map, where) => {
    if (map === undefined || map === null) return;
    if (!isPlainObject(map)) {
      errors.push(where + ':not_object');
      return;
    }
    for (const [id, list] of Object.entries(map)) {
      if (!Array.isArray(list)) {
        errors.push(`${where}:${id}:not_array`);
        continue;
      }
      for (const t of list) {
        if (typeof t !== 'string' || !t) {
          errors.push(`${where}:${id}:bad_topic`);
          continue;
        }
        covered.add(t);
        if (topics && !topics.has(t)) errors.push(`${where}:${id}:unknown_topic:${t}`);
      }
    }
  };
  check(chapterTopics, 'chapter');
  check(levelTopics, 'level');

  if (topics) {
    for (const t of topics) {
      if (!covered.has(t)) warnings.push(`unmapped_topic:${t}`);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

/* ---------- lessons and content blocks ---------- */

function validateLesson(lesson, path, ctx, errors, _warnings) {
  if (!isPlainObject(lesson)) {
    errors.push(path + ':not_object');
    return;
  }
  if (typeof lesson.id !== 'string' || !lesson.id) errors.push(path + ':missing_id');
  if (typeof lesson.title !== 'string' || !lesson.title) errors.push(path + ':missing_title');

  const content = lesson.content;
  if (!Array.isArray(content) || content.length === 0) {
    errors.push(path + ':empty_content');
    return;
  }
  content.forEach((b, i) => {
    const p = `${path}:content[${i}]`;
    if (!isPlainObject(b) || Object.keys(b).length !== 1) {
      errors.push(p + ':bad_block');
      return;
    }
    const type = Object.keys(b)[0];
    const value = b[type];
    if (!BLOCK_TYPES.includes(type)) {
      errors.push(p + ':unknown_block:' + type);
      return;
    }
    if (type === 'h' || type === 'p' || type === 'svg' || type === 'video') {
      if (typeof value !== 'string' || !value) errors.push(p + ':bad_value');
    } else if (type === 'ul' || type === 'formulas' || type === 'mistakes' || type === 'revise') {
      if (!Array.isArray(value)) errors.push(p + ':bad_value');
    } else if (type === 'sim') {
      if (typeof value !== 'string' || !value) {
        errors.push(p + ':bad_value');
      } else if (ctx.simIds && !ctx.simIds.has(value)) {
        errors.push(p + ':unknown_sim:' + value);
      }
    } else if (type === 'quiz') {
      if (!Array.isArray(value) || !value.length) {
        errors.push(p + ':bad_value');
      } else if (ctx.quizIds) {
        for (const qid of value) {
          if (typeof qid !== 'string' || !ctx.quizIds.has(qid)) {
            errors.push(p + ':unknown_quiz:' + qid);
          }
        }
      }
    }
    /* The remaining types (why, intuition, def, formulas-of-objects, derive,
       example, table) carry richer shapes; they are renderer-tolerant
       (mdInline on strings), so only the top-level array-ness was worth
       asserting above. Deeper field checks would duplicate the renderer. */
  });
}

export function validateCurriculum(curriculum, ctx = {}) {
  const errors = [];
  const warnings = [];
  const c = {
    simIds: asSet(ctx.simIds),
    quizIds: asSet(ctx.quizIds)
  };

  if (!Array.isArray(curriculum) || curriculum.length === 0) {
    return { ok: false, errors: ['curriculum_not_array'], warnings };
  }

  const levelIds = new Set();
  const chapterIds = new Set();
  const lessonIds = new Set();
  const chapterList = [];

  curriculum.forEach((level, li) => {
    const lp = `level[${li}]`;
    if (!isPlainObject(level)) {
      errors.push(lp + ':not_object');
      return;
    }
    if (typeof level.id !== 'string' || !level.id) {
      errors.push(lp + ':missing_id');
    } else {
      if (levelIds.has(level.id)) errors.push(lp + ':duplicate_level_id:' + level.id);
      levelIds.add(level.id);
    }
    if (!Array.isArray(level.chapters) || level.chapters.length === 0) {
      errors.push(lp + ':no_chapters');
      return;
    }
    level.chapters.forEach((ch, ci) => {
      const cp = `${lp}:chapter[${ci}]`;
      if (!isPlainObject(ch)) {
        errors.push(cp + ':not_object');
        return;
      }
      if (typeof ch.id !== 'string' || !ch.id) {
        errors.push(cp + ':missing_id');
      } else {
        if (chapterIds.has(ch.id)) errors.push(cp + ':duplicate_chapter_id:' + ch.id);
        chapterIds.add(ch.id);
      }
      if (!Array.isArray(ch.lessons) || ch.lessons.length === 0) {
        errors.push(cp + ':no_lessons');
        return;
      }
      chapterList.push(ch.id);
      ch.lessons.forEach((ls, lsi) => {
        const lsp = `${cp}:lesson[${lsi}]`;
        if (isPlainObject(ls) && typeof ls.id === 'string' && ls.id) {
          if (lessonIds.has(ls.id)) errors.push(lsp + ':duplicate_lesson_id:' + ls.id);
          lessonIds.add(ls.id);
        }
        validateLesson(ls, lsp, c, errors, warnings);
      });
    });
  });

  if (ctx.kgEdges !== undefined) {
    const kg = validateKgEdges(ctx.kgEdges, chapterIds);
    errors.push(...kg.errors);
    warnings.push(...kg.warnings);
  }
  if (ctx.chapterTopics !== undefined || ctx.levelTopics !== undefined) {
    const bridge = validateBridge(ctx.chapterTopics, ctx.levelTopics, ctx.quizTopics);
    errors.push(...bridge.errors);
    warnings.push(...bridge.warnings);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts: { levels: levelIds.size, chapters: chapterIds.size, lessons: lessonIds.size }
  };
}

/* ---------- quiz bank ---------- */

export function validateQuizBank(quiz, ctx = {}) {
  const errors = [];
  const warnings = [];
  const topics = new Set();

  if (!Array.isArray(quiz) || quiz.length === 0) {
    return { ok: false, errors: ['quiz_not_array'], warnings, topics };
  }

  const ids = new Set();
  quiz.forEach((q, i) => {
    const p = `question[${i}]`;
    if (!isPlainObject(q)) {
      errors.push(p + ':not_object');
      return;
    }
    if (typeof q.id !== 'string' || !q.id) {
      errors.push(p + ':missing_id');
    } else {
      if (ids.has(q.id)) errors.push(p + ':duplicate_id:' + q.id);
      ids.add(q.id);
    }
    if (typeof q.topic !== 'string' || !q.topic) {
      errors.push(p + ':missing_topic');
    } else {
      topics.add(q.topic);
    }
    if (!DIFFICULTIES.includes(q.difficulty)) errors.push(p + ':bad_difficulty:' + q.difficulty);
    if (typeof q.q !== 'string' || !q.q) errors.push(p + ':missing_text');
    if (
      !Array.isArray(q.choices) ||
      q.choices.length !== 4 ||
      q.choices.some((c) => typeof c !== 'string' || !c)
    ) {
      errors.push(p + ':bad_choices');
    }
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) errors.push(p + ':bad_answer');
    if (typeof q.why !== 'string' || !q.why) warnings.push(p + ':missing_why');
    if (ctx.existingIds) {
      /* When the bank is split across data files, ids must not collide with
         the other files' ids passed in by the runner. */
      if (ctx.existingIds.has(q.id)) errors.push(p + ':cross_file_duplicate_id:' + q.id);
    }
  });

  return { ok: errors.length === 0, errors, warnings, topics };
}
