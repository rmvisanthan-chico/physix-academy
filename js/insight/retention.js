/* Phase 5 Stage 1 - 5A temporal mastery engine ("retention-v1").
 *
 * Pure ES module: no imports, no DOM, no network, no side effects at module
 * scope, no Date.now() (every "now" is a parameter). Companion to
 * js/mastery.js: that engine measures cumulative state ("what is true"),
 * this one measures time ("how stale is it, and where is it going").
 *
 * Input is a snapshot of Store.data sections, passed explicitly so the module
 * runs in Node tests and across devices without importing the app:
 *   {
 *     quiz:      { history: [{topic, correct, t, ...}], perTopic: {topic: {correct,total}} },
 *     completed: { lessonId: epochMs },
 *     streakDays: ['YYYY-MM-DD', ...],
 *     timeLog:   { 'YYYY-MM-DD': seconds }
 *   }
 *
 * Model (docs/phase5-blueprint.md Section 5.2; deliberately simple, every
 * constant named and overridable):
 *   weight(ageDays) = exp(-ageDays / halfLifeDays)
 *   pctRecent       = sum(w * correct) / sum(w) over answers inside windowDays
 *                     (null when fewer than minEvidence answers are in window -
 *                     not enough recent signal to say anything)
 *   decay           = exp(-daysSince / halfLifeDays)
 *   freshness       = fresh (< freshDays) / review / stale / lost, by daysSince
 *   retentionScore  = 100 * (0.6*accAll + 0.4*accRecentEff) * (0.5 + 0.5*decay)
 *                     accRecentEff = pctRecent ?? accAll
 *   trend           = split the topic's answers at the median answer time;
 *                     both halves need minEvidence answers; delta >= +trendBand
 *                     points -> improving, <= -trendBand -> declining, else stable
 *
 * Honesty rules:
 *   - quiz.history is capped by the app (1000 entries), so a topic can have
 *     perTopic counts with no surviving history. Cumulative accuracy then
 *     comes from perTopic; the temporal parts report null / 'no-data' and
 *     decay is 1 (unknown, not assumed lost).
 *   - history entries without a numeric `t` are skipped for temporal math
 *     (they still count toward nothing here: perTopic is the cumulative
 *     source of truth, maintained by the app).
 *   - date-only strings are parsed as UTC midnights, so results are
 *     timezone-independent and deterministic for the same input.
 */

const DAY_MS = 86400000;

export const RETENTION_DEFAULTS = Object.freeze({
  halfLifeDays: 30,
  windowDays: 30,
  minEvidence: 3,
  freshDays: 7,
  reviewDays: 21,
  staleDays: 60,
  trendBand: 10,
  weakestCount: 5
});

const FRESHNESS_ORDER = ['fresh', 'review', 'stale', 'lost', 'no-data'];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isoToUtcMs(iso) {
  if (typeof iso !== 'string') return null;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  /* Reject impossible dates like 2026-13-40 (Date would roll them over). */
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1) {
    return null;
  }
  return ms;
}

/* Start of the UTC day containing `ms`. */
function startOfUtcDay(ms) {
  return ms - (ms % DAY_MS);
}

const clampPct = (n) => Math.max(0, Math.min(100, Math.round(n)));

function historyOf(snapshot) {
  const h =
    snapshot && snapshot.quiz && Array.isArray(snapshot.quiz.history) ? snapshot.quiz.history : [];
  return h.filter((x) => isPlainObject(x) && typeof x.topic === 'string');
}

function perTopicOf(snapshot) {
  const pt =
    snapshot && snapshot.quiz && isPlainObject(snapshot.quiz.perTopic)
      ? snapshot.quiz.perTopic
      : {};
  return pt;
}

function answersFor(history, topic) {
  const out = [];
  for (const h of history) {
    if (h.topic !== topic) continue;
    if (!Number.isFinite(h.t)) continue;
    out.push({ t: h.t, correct: h.correct === true || h.correct === 1 });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

function accuracy(answers) {
  if (!answers.length) return null;
  const c = answers.filter((a) => a.correct).length;
  return 100 * (c / answers.length);
}

/* Recency-weighted accuracy inside a window. null = not enough evidence. */
function weightedRecent(answers, now, windowDays, halfLifeDays, minEvidence) {
  const cut = now - windowDays * DAY_MS;
  let wSum = 0;
  let cSum = 0;
  let n = 0;
  for (const a of answers) {
    if (a.t < cut) continue;
    const ageDays = (now - a.t) / DAY_MS;
    const w = Math.exp(-Math.max(0, ageDays) / halfLifeDays);
    wSum += w;
    if (a.correct) cSum += w;
    n++;
  }
  if (n < minEvidence || wSum === 0) return null;
  return clampPct(100 * (cSum / wSum));
}

function freshnessOf(daysSince, o) {
  if (daysSince === null) return 'no-data';
  if (daysSince < o.freshDays) return 'fresh';
  if (daysSince < o.reviewDays) return 'review';
  if (daysSince < o.staleDays) return 'stale';
  return 'lost';
}

function trendOf(answers, minEvidence, band) {
  if (answers.length < 2 * minEvidence) return 'insufficient';
  /* Median split point by time (not index): the two halves each get a fair
     share of the time span, even if one side was answered in a burst. */
  const mid = answers[Math.floor(answers.length / 2)].t;
  const first = answers.filter((a) => a.t < mid);
  const second = answers.filter((a) => a.t >= mid);
  if (first.length < minEvidence || second.length < minEvidence) return 'insufficient';
  const delta = accuracy(second) - accuracy(first);
  if (delta >= band) return 'improving';
  if (delta <= -band) return 'declining';
  return 'stable';
}

export function topicRetention(snapshot, topic, now, rawOpts) {
  const o = Object.assign({}, RETENTION_DEFAULTS, isPlainObject(rawOpts) ? rawOpts : {});
  if (typeof topic !== 'string' || !topic) return null;
  if (!Number.isFinite(now)) return null;

  const pt = perTopicOf(snapshot);
  const entry = pt[topic];
  let correct = null;
  let total = null;
  if (entry && Number.isFinite(entry.total) && entry.total > 0 && Number.isFinite(entry.correct)) {
    correct = entry.correct;
    total = entry.total;
  }
  const answers = answersFor(historyOf(snapshot), topic);
  if (correct === null) {
    /* No perTopic row: derive the cumulative from whatever history survives. */
    if (!answers.length) return null;
    correct = answers.filter((a) => a.correct).length;
    total = answers.length;
  }

  const accAll = clampPct(100 * (correct / total));
  const last = answers.length ? answers[answers.length - 1].t : null;
  /* Clamp at 0: a future timestamp (device clock skew) means "now", not "-1 day". */
  const daysSince = last === null ? null : Math.max(0, (now - last) / DAY_MS);
  const decay = daysSince === null ? 1 : Math.exp(-Math.max(0, daysSince) / o.halfLifeDays);
  const pctRecent = weightedRecent(answers, now, o.windowDays, o.halfLifeDays, o.minEvidence);
  const accRecentEff = pctRecent === null ? accAll : pctRecent;
  const score = clampPct(
    100 * (0.6 * (accAll / 100) + 0.4 * (accRecentEff / 100)) * (0.5 + 0.5 * decay)
  );

  return {
    model: 'retention-v1',
    version: 1,
    topic,
    correct,
    total,
    pctAll: accAll,
    pctRecent,
    lastAnsweredAt: last,
    daysSince: daysSince === null ? null : Math.round(daysSince * 10) / 10,
    freshness: freshnessOf(daysSince, o),
    decay: Math.round(decay * 1000) / 1000,
    trend: trendOf(answers, o.minEvidence, o.trendBand),
    retentionScore: score
  };
}

export function retentionReport(snapshot, now, rawOpts) {
  const o = Object.assign({}, RETENTION_DEFAULTS, isPlainObject(rawOpts) ? rawOpts : {});
  const topics = new Set();
  for (const t of Object.keys(perTopicOf(snapshot))) topics.add(t);
  for (const h of historyOf(snapshot)) topics.add(h.topic);

  const list = [];
  for (const t of topics) {
    const r = topicRetention(snapshot, t, now, o);
    if (r) list.push(r);
  }
  /* Weakest first, with stable tie-breaks so the output is deterministic. */
  list.sort(
    (a, b) =>
      a.retentionScore - b.retentionScore ||
      a.pctAll - b.pctAll ||
      b.total - a.total ||
      (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0)
  );

  const weakest = list.filter((r) => r.total >= o.minEvidence).slice(0, o.weakestCount);

  /* Weighted mean of retentionScore, capped so one topic cannot dominate
     (same cap convention as overallMastery in js/mastery.js). */
  let num = 0;
  let den = 0;
  for (const r of list) {
    const w = Math.min(r.total, 20);
    num += w * r.retentionScore;
    den += w;
  }

  return {
    model: 'retention-v1',
    version: 1,
    now,
    topics: list,
    weakest,
    rhythm: studyRhythm(snapshot, now, o),
    overall: { retentionIndex: den ? clampPct(num / den) : 0 }
  };
}

export function studyRhythm(snapshot, now) {
  const day0 = startOfUtcDay(now);
  const dayAge = (iso) => {
    const ms = isoToUtcMs(iso);
    return ms === null ? null : Math.round((day0 - ms) / DAY_MS);
  };

  const streak = Array.isArray(snapshot && snapshot.streakDays) ? snapshot.streakDays : [];
  const daysSet = new Set();
  for (const iso of streak) {
    const age = dayAge(iso);
    if (age !== null) daysSet.add(age);
  }
  const activeDays30 = [...daysSet].filter((a) => a >= 0 && a < 30).length;
  const activeDays7 = [...daysSet].filter((a) => a >= 0 && a < 7).length;

  const log = snapshot && isPlainObject(snapshot.timeLog) ? snapshot.timeLog : {};
  let minutes30 = 0;
  let minutes7 = 0;
  let lastWeek = 0;
  let prevWeek = 0;
  for (const [iso, secs] of Object.entries(log)) {
    if (!Number.isFinite(secs) || secs < 0) continue;
    const age = dayAge(iso);
    if (age === null) continue;
    const mins = secs / 60;
    if (age >= 0 && age < 30) minutes30 += mins;
    if (age >= 0 && age < 7) {
      minutes7 += mins;
      lastWeek += mins;
    } else if (age >= 7 && age < 14) {
      prevWeek += mins;
    }
  }

  let trend;
  if (lastWeek === 0 && prevWeek === 0) trend = 'no-data';
  else if (prevWeek === 0 && lastWeek > 0) trend = 'increasing';
  else if (lastWeek === 0) trend = 'decreasing';
  else if (lastWeek >= prevWeek * 1.25) trend = 'increasing';
  else if (lastWeek <= prevWeek * 0.75) trend = 'decreasing';
  else trend = 'steady';

  return {
    activeDays30,
    activeDays7,
    minutes30: Math.round(minutes30),
    minutes7: Math.round(minutes7),
    trend,
    currentStreak: streakLength(daysSet),
    bestStreak: bestStreak(daysSet),
    freshnessOrder: FRESHNESS_ORDER
  };
}

/* Longest run of consecutive day-ages ending at 0 (today) or 1 (yesterday):
   a streak that ended today is still the current streak. */
function streakLength(daysSet) {
  let n = 0;
  if (daysSet.has(1) && !daysSet.has(0)) {
    /* Yesterday was active, today not yet: the streak is still alive. */
    for (let a = 1; daysSet.has(a); a++) n++;
    return n;
  }
  for (let a = 0; daysSet.has(a); a++) n++;
  return n;
}

function bestStreak(daysSet) {
  if (!daysSet.size) return 0;
  let best = 1;
  let run = 1;
  let prev = null;
  for (const a of [...daysSet].sort((x, y) => x - y)) {
    if (prev !== null && a === prev + 1) run++;
    else run = 1;
    if (run > best) best = run;
    prev = a;
  }
  return best;
}

export { FRESHNESS_ORDER };
