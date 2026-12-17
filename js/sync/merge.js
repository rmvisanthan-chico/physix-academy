/* Phase 4B Stage 1 - deterministic progress merge.
 *
 * Pure ES module: no imports of app code, no DOM, no network.
 * Implements the per-section rules in docs/phase4b-blueprint.md
 * Section 12.2. Guarantees (Section 12.1): no silent deletion,
 * no silent downgrade, deterministic output, every conflicting value
 * either merged or archived in the returned conflicts list.
 */

import { canonicalize, isPlainObject, SECTION_KEYS } from './sync-schema.js';

/* Verified in js/data-achievements.js: level = floor(sqrt(xp / 50)) + 1 */
function defaultXpToLevel(xp) {
  return Math.floor(Math.sqrt(xp / 50)) + 1;
}

const DELTA_COUNTER_KEYS = new Set([
  'lessonsCompleted',
  'weekendLessons',
  'questionsAnswered',
  'correctAnswers',
  'wrongAnswers',
  'sessionsCompleted',
  'simulationsOpened',
  'mistakesFixed',
  'pathChaptersMastered',
  'reviewQueueCleared'
]);
const LATEST_KEYS = new Set(['lastLessonTime']);
const MAX_KEYS = new Set(['maxStreak']);
const MAP_DELTA_KEYS = new Set(['difficulties', 'simulations']);

const QUIZ_HISTORY_CAP = 1000;
const STREAK_CAP = 400;
const PROCESSED_EVENTS_CAP = 1000;
const COUNTER_SESSIONS_CAP = 50;
const CONFLICTS_ARCHIVE_CAP = 50;

const PATH_STEP_STATUS_RANK = {
  mastered: 5,
  blocked: 4,
  'in-progress': 3,
  mistake: 2,
  weak: 1,
  ready: 0
};

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function fingerprint(value) {
  return canonicalize(value === undefined ? null : value);
}

function deltaAdd(baseValue, localValue, remoteValue) {
  const b = num(baseValue);
  const l = num(localValue);
  const r = num(remoteValue);
  return b + Math.max(0, l - b) + Math.max(0, r - b);
}

function maxMerge(localValue, remoteValue) {
  return Math.max(num(localValue), num(remoteValue));
}

function makeConflict(kind, key, localValue, remoteValue, now) {
  return {
    id: kind + ':' + String(key) + ':' + fingerprint(remoteValue).slice(0, 16),
    kind,
    key,
    local: localValue === undefined ? null : localValue,
    remote: remoteValue === undefined ? null : remoteValue,
    detectedAt: now,
    resolved: false
  };
}

/* ---------- per-section merges ---------- */

function mergeCompletedWithTombstones(b, l, r, tombstones) {
  const stones = (tombstones && tombstones.completed) || {};
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const id of keys) {
    const lt = num(l && l[id]);
    const rt = num(r && r[id]);
    const stone = stones[id];
    const stoneAt = stone ? num(stone.at) : 0;
    if (stoneAt) {
      // A tombstone removes the completion unless a device re-completed
      // the lesson after the un-complete (blueprint 12.2, completed row).
      const latest = Math.max(lt, rt);
      if (latest > stoneAt) out[id] = latest;
      continue;
    }
    if (lt && rt) out[id] = Math.min(lt, rt);
    else out[id] = lt || rt;
  }
  return out;
}

function mergeQuiz(b, l, r, ctx) {
  const lb = (l && l.history) || [];
  const rb = (r && r.history) || [];
  const seen = new Map();
  for (const rec of lb.concat(rb)) {
    const fp = fingerprint([rec && rec.qid, rec && rec.t, rec && rec.correct, rec && rec.given]);
    if (!seen.has(fp)) seen.set(fp, rec);
  }
  const all = Array.from(seen.values()).sort(
    (a, c) => num(a && a.t) - num(c && c.t) || fingerprint(a).localeCompare(fingerprint(c))
  );
  const overflow = all.length > QUIZ_HISTORY_CAP ? all.slice(0, all.length - QUIZ_HISTORY_CAP) : [];
  const history = all.slice(-QUIZ_HISTORY_CAP);
  if (overflow.length)
    ctx.conflicts.push(makeConflict('quizHistoryOverflow', 'history', null, overflow, ctx.now));

  const topics = new Set([
    ...Object.keys((b && b.perTopic) || {}),
    ...Object.keys((l && l.perTopic) || {}),
    ...Object.keys((r && r.perTopic) || {})
  ]);
  const perTopic = {};
  for (const topic of topics) {
    const bb = (b && b.perTopic && b.perTopic[topic]) || {};
    const ll = (l && l.perTopic && l.perTopic[topic]) || {};
    const rr = (r && r.perTopic && r.perTopic[topic]) || {};
    let total;
    let correct;
    if (b && b.perTopic && b.perTopic[topic]) {
      total = deltaAdd(bb.total, ll.total, rr.total);
      correct = deltaAdd(bb.correct, ll.correct, rr.correct);
    } else {
      total = Math.max(num(ll.total), num(rr.total));
      correct = Math.max(num(ll.correct), num(rr.correct));
      ctx.report.approximations.push('perTopic:' + topic);
    }
    if (correct > total) {
      correct = total;
      ctx.report.notes.push('clamped correct<=total for ' + topic);
    }
    perTopic[topic] = { total, correct };
  }
  return { history, perTopic };
}

function mergeScalarCounter(baseValue, localValue, remoteValue, key, ctx) {
  if (baseValue !== undefined && baseValue !== null)
    return deltaAdd(baseValue, localValue, remoteValue);
  ctx.report.approximations.push(key);
  return Math.max(num(localValue), num(remoteValue));
}

function mergeMapCounter(b, l, r, ctx) {
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const k of keys) {
    const bb = b && b[k];
    if (bb !== undefined && bb !== null) out[k] = deltaAdd(bb, l && l[k], r && r[k]);
    else {
      out[k] = Math.max(num(l && l[k]), num(r && r[k]));
      ctx.report.approximations.push('map:' + k);
    }
  }
  return out;
}

function mergeCounters(b, l, r, ctx) {
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const key of keys) {
    const lv = l && l[key];
    const rv = r && r[key];
    if (DELTA_COUNTER_KEYS.has(key)) {
      out[key] = mergeScalarCounter(b && b[key], lv, rv, key, ctx);
    } else if (LATEST_KEYS.has(key) || MAX_KEYS.has(key)) {
      out[key] = maxMerge(lv, rv);
    } else if (MAP_DELTA_KEYS.has(key)) {
      out[key] = mergeMapCounter(b && b[key], lv, rv, ctx);
    } else if (key === 'sessions') {
      const seen = new Map();
      for (const s of (Array.isArray(lv) ? lv : []).concat(Array.isArray(rv) ? rv : [])) {
        const fp = fingerprint(s);
        if (!seen.has(fp)) seen.set(fp, s);
      }
      const all = Array.from(seen.values()).sort(
        (a, c) =>
          num(a && a.timestamp) - num(c && c.timestamp) ||
          fingerprint(a).localeCompare(fingerprint(c))
      );
      if (all.length > COUNTER_SESSIONS_CAP) {
        const overflow = all.slice(0, all.length - COUNTER_SESSIONS_CAP);
        ctx.conflicts.push(
          makeConflict('achievementsSessionsOverflow', 'sessions', null, overflow, ctx.now)
        );
      }
      out[key] = all.slice(-COUNTER_SESSIONS_CAP);
    } else if (typeof lv === 'number' || typeof rv === 'number') {
      out[key] = mergeScalarCounter(b, lv, rv, key, ctx);
    } else {
      out[key] = lv === undefined ? rv : lv;
      if (lv !== undefined && rv !== undefined && fingerprint(lv) !== fingerprint(rv)) {
        ctx.conflicts.push(makeConflict('counter:' + key, key, lv, rv, ctx.now));
      }
    }
  }
  return out;
}

function mergeAchievements(b, l, r, ctx) {
  const unlocked = {};
  const ids = new Set([
    ...Object.keys((l && l.unlocked) || {}),
    ...Object.keys((r && r.unlocked) || {})
  ]);
  for (const id of ids) {
    const le = l && l.unlocked && l.unlocked[id];
    const re = r && r.unlocked && r.unlocked[id];
    if (le && re) unlocked[id] = num(le.unlockedAt) <= num(re.unlockedAt) ? le : re;
    else unlocked[id] = le || re;
  }

  const hSeen = new Map();
  for (const h of ((l && l.history) || []).concat((r && r.history) || [])) {
    const fp = fingerprint([h && h.achievementId, h && h.unlockedAt]);
    if (!hSeen.has(fp)) hSeen.set(fp, h);
  }
  const history = Array.from(hSeen.values()).sort(
    (a, c) =>
      num(a && a.unlockedAt) - num(c && c.unlockedAt) ||
      String(a && a.achievementId).localeCompare(String(c && c.achievementId))
  );

  let recomputed = 0;
  for (const entry of Object.values(unlocked)) recomputed += num(entry && entry.xpAwarded);
  const xp = Math.max(num(l && l.xp), num(r && r.xp), recomputed);
  const xpToLevel = ctx.xpToLevel || defaultXpToLevel;

  return {
    version: maxMerge(l && l.version, r && r.version),
    xp,
    level: xpToLevel(xp),
    unlocked,
    counters: mergeCounters(b && b.counters, l && l.counters, r && r.counters, ctx),
    processedEvents: Array.from(
      new Set(((l && l.processedEvents) || []).concat((r && r.processedEvents) || []))
    ).slice(-PROCESSED_EVENTS_CAP),
    history
  };
}

function mergeAssessment(b, l, r, ctx) {
  const byId = new Map();
  for (const s of ((l && l.sessions) || []).concat((r && r.sessions) || [])) {
    const id = s && s.id;
    if (id === undefined || id === null) continue;
    const prev = byId.get(id);
    if (!prev) byId.set(id, s);
    else if (fingerprint(prev) !== fingerprint(s)) {
      const keep = num(s.endedAt || s.startedAt) >= num(prev.endedAt || prev.startedAt) ? s : prev;
      const drop = keep === s ? prev : s;
      byId.set(id, keep);
      ctx.conflicts.push(makeConflict('assessmentSession', String(id), drop, keep, ctx.now));
    }
  }
  const sessions = Array.from(byId.values()).sort(
    (a, c) =>
      num(a && a.startedAt) - num(c && c.startedAt) ||
      String(a && a.id).localeCompare(String(c && c.id))
  );

  const ability = {};
  const topics = new Set([
    ...Object.keys((l && l.ability) || {}),
    ...Object.keys((r && r.ability) || {})
  ]);
  for (const topic of topics) {
    const le = l && l.ability && l.ability[topic];
    const re = r && r.ability && r.ability[topic];
    if (le && re) {
      ability[topic] = num(re.updatedAt || 0) > num(le.updatedAt || 0) ? re : le;
      if (
        num(re.updatedAt || 0) === num(le.updatedAt || 0) &&
        fingerprint(le) !== fingerprint(re)
      ) {
        ctx.report.notes.push('ability tie kept local for ' + topic);
      }
    } else ability[topic] = le || re;
  }

  return {
    version: maxMerge(l && l.version, r && r.version),
    ability,
    sessions
  };
}

function stepKey(step) {
  return String(step && step.kind) + '|' + String(step && step.lessonId);
}

function mergePath(l, r, ctx) {
  if (!isPlainObject(l)) return r;
  if (!isPlainObject(r)) return l;
  if (l.inputsHash !== r.inputsHash) {
    ctx.report.pathRegenerate = true;
    return num(r.updatedAt || 0) >= num(l.updatedAt || 0) ? r : l;
  }
  const newer = num(r.updatedAt || 0) >= num(l.updatedAt || 0) ? r : l;
  const older = newer === r ? l : r;
  const seen = new Set((newer.steps || []).map(stepKey));
  const missing = (older.steps || []).filter((s) => !seen.has(stepKey(s)));
  ctx.report.notes.push('path: added ' + missing.length + ' steps from older plan');
  return { ...newer, steps: (newer.steps || []).concat(missing) };
}

function mergeThreeWayPerKey(b, l, r, kind, ctx) {
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const key of keys) {
    const lv = l && l[key];
    const rv = r && r[key];
    const lvAbsent = lv === undefined;
    const rvAbsent = rv === undefined;
    if (lvAbsent && rvAbsent) continue;
    if (!lvAbsent && !rvAbsent && fingerprint(lv) === fingerprint(rv)) {
      out[key] = lv;
      continue;
    }
    /* A prior conflict record (the conflicts section is synced) must win
       over plain base matching: the base already contains the prior winner,
       so base matching alone would flip the losing value back in. */
    const prior = getPriorRecord(ctx, kind, key);
    if (
      prior &&
      !prior.resolved &&
      !lvAbsent &&
      !rvAbsent &&
      fingerprint(prior.local) === fingerprint(lv) &&
      fingerprint(prior.remote) === fingerprint(rv)
    ) {
      out[key] = lv;
      ctx.report.notes.push('prior conflict kept for ' + kind + ':' + key);
      continue;
    }
    if (prior && prior.resolved && prior.winner !== undefined) {
      if (!lvAbsent && fingerprint(prior.winner) === fingerprint(lv)) {
        out[key] = lv;
        continue;
      }
      if (!rvAbsent && fingerprint(prior.winner) === fingerprint(rv)) {
        out[key] = rv;
        continue;
      }
    }
    const bv = b && b[key];
    if (bv === undefined) {
      if (lvAbsent || rvAbsent) {
        // pure one-sided addition against a section that never had the key
        out[key] = lvAbsent ? rv : lv;
        continue;
      }
    } else {
      // absence with a base value is "no change", never a deletion
      if (!lvAbsent && fingerprint(lv) === fingerprint(bv)) {
        out[key] = rvAbsent ? lv : rv;
        continue;
      }
      if (!rvAbsent && fingerprint(rv) === fingerprint(bv)) {
        out[key] = lvAbsent ? rv : lv;
        continue;
      }
    }
    out[key] = lvAbsent ? rv : lv;
    ctx.conflicts.push(makeConflict(kind, key, lv, rv, ctx.now));
  }
  return out;
}

function getPriorRecord(ctx, kind, key) {
  return ctx.priorConflicts ? ctx.priorConflicts.get(kind + '|' + String(key)) : null;
}

function fpEq(a, b) {
  return fingerprint(a) === fingerprint(b);
}

function mergeSims(b, l, r, ctx) {
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const sim of keys) {
    const bb = b && b[sim];
    const lv = l && l[sim];
    const rv = r && r[sim];
    if (bb !== undefined && bb !== null) {
      out[sim] = {
        opens: Math.max(0, deltaAdd(bb.opens, lv && lv.opens, rv && rv.opens)),
        ms: Math.max(0, deltaAdd(bb.ms, lv && lv.ms, rv && rv.ms))
      };
    } else {
      out[sim] = {
        opens: Math.max(num(lv && lv.opens), num(rv && rv.opens)),
        ms: Math.max(num(lv && lv.ms), num(rv && rv.ms))
      };
      ctx.report.approximations.push('sims:' + sim);
    }
  }
  return out;
}

function tombAt(value) {
  return value && typeof value === 'object' ? num(value.at) : 0;
}

function mergeTombstones(l, r) {
  const out = {};
  const keys = new Set([...Object.keys(l || {}), ...Object.keys(r || {})]);
  for (const key of keys) {
    const lv = l && l[key];
    const rv = r && r[key];
    if (lv === undefined) out[key] = rv;
    else if (rv === undefined) out[key] = lv;
    else if (isPlainObject(lv) && isPlainObject(rv) && lv.at === undefined && rv.at === undefined) {
      // nested marker map (e.g. tombstones.completed): newest marker per entry
      const inner = {};
      for (const ik of new Set([...Object.keys(lv), ...Object.keys(rv)])) {
        const a = lv[ik];
        const c = rv[ik];
        if (a === undefined) inner[ik] = c;
        else if (c === undefined) inner[ik] = a;
        else inner[ik] = tombAt(c) > tombAt(a) ? c : a;
      }
      out[key] = inner;
    } else {
      out[key] = tombAt(rv) > tombAt(lv) ? rv : lv;
    }
  }
  return out;
}

/* ---------- top-level merge ---------- */

/**
 * Merge local and remote section objects against an optional base.
 * Returns { ok, merged, conflicts, report } or { ok:false, error } when a
 * safety assertion fails. Deterministic: same inputs always produce the
 * same merged output (pass opts.now explicitly for stable conflict ids).
 */
export function mergeSections(base, local, remote, opts = {}) {
  const ctx = {
    now: typeof opts.now === 'number' ? opts.now : 0,
    xpToLevel: typeof opts.xpToLevel === 'function' ? opts.xpToLevel : null,
    conflicts: [],
    report: { notes: [], approximations: [], pathRegenerate: false }
  };
  const b = isPlainObject(base) ? base : null;
  const l = isPlainObject(local) ? local : {};
  const r = isPlainObject(remote) ? remote : {};

  /* Prior conflict records (the conflicts section is synced) stabilize
     earlier conflict winners across devices and sync rounds. */
  const priorMap = new Map();
  for (const src of [b && b.conflicts, l.conflicts, r.conflicts]) {
    for (const c of Array.isArray(src) ? src : []) {
      if (!c || !c.kind) continue;
      const mapKey = c.kind + '|' + String(c.key);
      const prev = priorMap.get(mapKey);
      if (!prev || num(c.detectedAt) >= num(prev.detectedAt)) priorMap.set(mapKey, c);
    }
  }
  ctx.priorConflicts = priorMap;

  const merged = {};

  merged.tombstones = mergeTombstones(
    mergeTombstones(b && b.tombstones, l.tombstones),
    r.tombstones
  );
  const tombstones = merged.tombstones;
  const resetAt = tombstones && tombstones.reset && num(tombstones.reset.at);
  const resetActive = !!resetAt;
  /* A reset marker never half-resets inside merge: the engine compares it
     against its base revision and applies a full local reset itself after
     taking a pre-reset backup (blueprint Section 12.3). Merge only skips
     its monotonic assertions while a reset is in play. */
  ctx.report.resetAt = resetActive ? resetAt : null;

  merged.completed = mergeCompletedWithTombstones(
    b && b.completed,
    l.completed,
    r.completed,
    tombstones
  );
  merged.quiz = mergeQuiz(b && b.quiz, l.quiz, r.quiz, ctx);
  merged.solved = mergeScalarCounter(b && b.solved, l.solved, r.solved, 'solved', ctx);

  const streaks = Array.from(new Set((l.streakDays || []).concat(r.streakDays || []))).sort();
  if (streaks.length > STREAK_CAP) ctx.report.notes.push('streakDays capped at ' + STREAK_CAP);
  merged.streakDays = streaks.slice(-STREAK_CAP);

  merged.timeLog = mergeMapCounter(b && b.timeLog, l.timeLog, r.timeLog, ctx);

  const llLast = l.lastLesson === undefined ? null : l.lastLesson;
  const rrLast = r.lastLesson === undefined ? null : r.lastLesson;
  const hasB = !!(b && 'lastLesson' in b);
  const bbLast = hasB ? (b.lastLesson === undefined ? null : b.lastLesson) : undefined;
  const priorLL = getPriorRecord(ctx, 'lastLesson', 'lastLesson');
  if (llLast === rrLast) merged.lastLesson = llLast;
  else if (
    priorLL &&
    !priorLL.resolved &&
    fpEq(priorLL.local, llLast) &&
    fpEq(priorLL.remote, rrLast)
  ) {
    merged.lastLesson = llLast;
    ctx.report.notes.push('lastLesson: prior conflict kept');
  } else if (
    priorLL &&
    priorLL.resolved &&
    priorLL.winner !== undefined &&
    (fpEq(priorLL.winner, llLast) || fpEq(priorLL.winner, rrLast))
  ) {
    merged.lastLesson = fpEq(priorLL.winner, llLast) ? llLast : rrLast;
  } else if (hasB && llLast === bbLast) merged.lastLesson = rrLast;
  else if (hasB && rrLast === bbLast) merged.lastLesson = llLast;
  else {
    merged.lastLesson = llLast;
    ctx.conflicts.push(makeConflict('lastLesson', 'lastLesson', llLast, rrLast, ctx.now));
    ctx.report.notes.push('lastLesson: both changed, kept local');
  }

  merged.notes = mergeThreeWayPerKey(b && b.notes, l.notes, r.notes, 'note', ctx);
  merged.lab = mergeThreeWayPerKey(b && b.lab, l.lab, r.lab, 'lab', ctx);
  merged.achievements = mergeAchievements(b && b.achievements, l.achievements, r.achievements, ctx);
  merged.assessment = mergeAssessment(b && b.assessment, l.assessment, r.assessment, ctx);
  merged.path = mergePath(l.path, r.path, ctx);
  merged.sims = mergeSims(b && b.sims, l.sims, r.sims, ctx);

  /* Unknown top-level keys: never silently dropped (blueprint 12.2 last
     row). One-sided change wins; true conflicts keep local and archive
     remote under conflicts.other. */
  const knownKeys = new Set([...SECTION_KEYS, 'tombstones', 'conflicts']);
  for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
    if (knownKeys.has(key)) continue;
    const lv = l[key];
    const rv = r[key];
    if (fpEq(lv, rv)) {
      merged[key] = lv;
      continue;
    }
    const bv = b && b[key];
    if (bv !== undefined && fpEq(lv, bv)) merged[key] = rv;
    else if (bv !== undefined && fpEq(rv, bv)) merged[key] = lv;
    else if (lv === undefined || rv === undefined) merged[key] = lv === undefined ? rv : lv;
    else {
      merged[key] = lv;
      ctx.conflicts.push(makeConflict('other', key, lv, rv, ctx.now));
    }
  }

  const seenConflictIds = new Set();
  const archiveConflicts = [];
  const archiveSources = [
    (b && b.conflicts) || [],
    l.conflicts || [],
    r.conflicts || [],
    ctx.conflicts
  ];
  for (const c of [].concat(...archiveSources)) {
    if (!c || !c.id || seenConflictIds.has(c.id)) continue;
    seenConflictIds.add(c.id);
    archiveConflicts.push(c);
  }
  archiveConflicts.sort(
    (a, c) => num(c.detectedAt) - num(a.detectedAt) || String(c.id).localeCompare(String(a.id))
  );
  merged.conflicts = archiveConflicts.slice(0, CONFLICTS_ARCHIVE_CAP);

  /* safety assertions (Section 12.1 guarantee 2). Skipped while a reset or
     per-lesson tombstone is in play: those are explicit deletions, not
     accidental downgrades. */
  const lessonTombstones =
    tombstones && tombstones.completed && Object.keys(tombstones.completed).length > 0;
  if (!resetActive && !lessonTombstones) {
    const lCompleted = Object.keys(l.completed || {}).length;
    const rCompleted = Object.keys(r.completed || {}).length;
    if (Object.keys(merged.completed).length < Math.max(lCompleted, rCompleted)) {
      return { ok: false, error: 'completed_downgrade' };
    }
    if (num(merged.solved) < Math.max(num(l.solved), num(r.solved)))
      return { ok: false, error: 'solved_downgrade' };
    if (
      num(merged.achievements.xp) <
      Math.max(num(l.achievements && l.achievements.xp), num(r.achievements && r.achievements.xp))
    ) {
      return { ok: false, error: 'xp_downgrade' };
    }
  }

  return { ok: true, merged, conflicts: ctx.conflicts, report: ctx.report };
}

export { SECTION_KEYS, PATH_STEP_STATUS_RANK };
