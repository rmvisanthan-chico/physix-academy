/* Unit tests for js/insight/retention.js (Phase 5 Stage 1, 5A). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RETENTION_DEFAULTS,
  topicRetention,
  retentionReport,
  studyRhythm
} from '../../js/insight/retention.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 17); /* a fixed "today" so every test is reproducible */

function snap(overrides = {}) {
  return {
    quiz: { history: [], perTopic: {} },
    completed: {},
    streakDays: [],
    timeLog: {},
    ...overrides
  };
}

/* One answer on `topic` at `daysAgo` days before NOW. */
function ans(topic, daysAgo, correct) {
  return { topic, correct: !!correct, t: NOW - Math.round(daysAgo * DAY) };
}

test('empty snapshot: no topics, zero rhythm, zero index', () => {
  const r = retentionReport(snap(), NOW);
  assert.equal(r.topics.length, 0);
  assert.equal(r.weakest.length, 0);
  assert.equal(r.overall.retentionIndex, 0);
  assert.equal(r.rhythm.activeDays30, 0);
  assert.equal(r.rhythm.trend, 'no-data');
  assert.equal(r.model, 'retention-v1');
});

test('unknown topic returns null', () => {
  assert.equal(topicRetention(snap(), 'nope', NOW), null);
  assert.equal(topicRetention(snap(), '', NOW), null);
  assert.equal(topicRetention(snap(), 'x', Number.NaN), null);
});

test('cumulative from perTopic alone (history trimmed by the 1000-cap)', () => {
  const s = snap({ quiz: { history: [], perTopic: { waves: { correct: 3, total: 6 } } } });
  const r = topicRetention(s, 'waves', NOW);
  assert.equal(r.pctAll, 50);
  assert.equal(r.daysSince, null);
  assert.equal(r.freshness, 'no-data');
  assert.equal(r.decay, 1); /* unknown, not assumed lost */
  assert.equal(r.pctRecent, null);
  assert.equal(r.trend, 'insufficient');
  assert.equal(r.retentionScore, 50); /* (0.6+0.4) * 50 * (0.5+0.5*1) */
});

test('freshness boundaries: 1d fresh, 7d review, 21d stale, 60d lost', () => {
  for (const [days, want] of [
    [1, 'fresh'],
    [6.9, 'fresh'],
    [7, 'review'],
    [20.9, 'review'],
    [21, 'stale'],
    [59.9, 'stale'],
    [60, 'lost'],
    [400, 'lost']
  ]) {
    const s = snap({
      quiz: { history: [ans('waves', days, true)], perTopic: { waves: { correct: 1, total: 1 } } }
    });
    const r = topicRetention(s, 'waves', NOW);
    assert.equal(r.freshness, want, `daysSince=${days}`);
  }
});

test('future timestamp (clock skew) clamps to "now"', () => {
  const s = snap({
    quiz: {
      history: [{ topic: 'waves', correct: true, t: NOW + 5000 }],
      perTopic: { waves: { correct: 1, total: 1 } }
    }
  });
  const r = topicRetention(s, 'waves', NOW);
  assert.equal(r.daysSince, 0);
  assert.equal(r.freshness, 'fresh');
  assert.equal(r.decay, 1);
});

test('recency weighting: recent misses drag pctRecent below pctAll', () => {
  const s = snap({
    quiz: {
      history: [
        ans('waves', 25, true),
        ans('waves', 2, false),
        ans('waves', 1, false),
        ans('waves', 0, false)
      ],
      perTopic: { waves: { correct: 1, total: 4 } }
    }
  });
  const r = topicRetention(s, 'waves', NOW);
  assert.equal(r.pctAll, 25);
  assert.ok(r.pctRecent !== null);
  assert.ok(r.pctRecent < r.pctAll, `${r.pctRecent} should be below ${r.pctAll}`);
  assert.ok(r.retentionScore < r.pctAll, 'decay + weak recency should lower the score');
});

test('pctRecent is null when the window has fewer than minEvidence answers', () => {
  const r = topicRetention(
    snap({
      quiz: {
        history: [ans('waves', 2, true), ans('waves', 0, false)],
        perTopic: { waves: { correct: 1, total: 2 } }
      }
    }),
    'waves',
    NOW
  );
  assert.equal(r.pctRecent, null);
  assert.equal(r.retentionScore, r.pctAll); /* decay is 1 (answered "now"), so score = accAll */
});

test('trend: improving, declining, stable, insufficient', () => {
  const mk = (earlier, later) =>
    snap({
      quiz: {
        history: [
          ...earlier.map((c, i) => ans('waves', 20 + i * 0.1, c)),
          ...later.map((c, i) => ans('waves', i * 0.1, c))
        ],
        perTopic: {}
      }
    });
  assert.equal(
    topicRetention(mk([false, false, false], [true, true, true]), 'waves', NOW).trend,
    'improving'
  );
  assert.equal(
    topicRetention(mk([true, true, true], [false, false, false]), 'waves', NOW).trend,
    'declining'
  );
  assert.equal(
    topicRetention(mk([true, true, false], [true, false, true]), 'waves', NOW).trend,
    'stable'
  );
  assert.equal(
    topicRetention(mk([true, true], [true, true]), 'waves', NOW).trend,
    'insufficient'
  ); /* 2 per half */
});

test('trend ignores the index and splits by median time', () => {
  /* 6 answers, three old three new, listed in reverse time order. */
  const s = snap({
    quiz: {
      history: [
        ans('waves', 0.2, true),
        ans('waves', 0.1, true),
        ans('waves', 0, true),
        ans('waves', 20.2, false),
        ans('waves', 20.1, false),
        ans('waves', 20, false)
      ],
      perTopic: {}
    }
  });
  assert.equal(topicRetention(s, 'waves', NOW).trend, 'improving');
});

test('history entries without a numeric t are skipped for temporal math', () => {
  const s = snap({
    quiz: {
      history: [
        { topic: 'waves', correct: true, t: 'not-a-time' },
        { topic: 'waves', correct: false }
      ],
      perTopic: { waves: { correct: 1, total: 2 } }
    }
  });
  const r = topicRetention(s, 'waves', NOW);
  assert.equal(r.total, 2); /* perTopic still the cumulative truth */
  assert.equal(r.freshness, 'no-data');
  assert.equal(r.trend, 'insufficient');
});

test('report is deterministic: reordered history, streaks and timeLog give identical output', () => {
  const history = [
    ans('waves', 1, true),
    ans('waves', 2, false),
    ans('waves', 3, true),
    ans('waves', 4, true),
    ans('light', 1, false),
    ans('light', 2, false)
  ];
  const base = snap({
    quiz: {
      history,
      perTopic: {
        waves: { correct: 3, total: 4 },
        light: { correct: 0, total: 2 }
      }
    },
    streakDays: ['2026-12-16', '2026-12-15', '2026-12-14', '2026-12-10'],
    timeLog: { '2026-12-16': 1200, '2026-12-15': 300, '2026-12-08': 900 }
  });
  const reordered = snap({
    quiz: {
      history: [...history].reverse(),
      perTopic: {
        light: { total: 2, correct: 0 },
        waves: { total: 4, correct: 3 }
      }
    },
    streakDays: ['2026-12-10', '2026-12-14', '2026-12-15', '2026-12-16'],
    timeLog: { '2026-12-08': 900, '2026-12-15': 300, '2026-12-16': 1200 }
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(retentionReport(reordered, NOW))),
    JSON.parse(JSON.stringify(retentionReport(base, NOW)))
  );
});

test('weakest-first ordering with stable tie-breaks', () => {
  const per = {
    a: { correct: 1, total: 3 } /* 33% */,
    b: { correct: 1, total: 3 } /* 33% - same score, same total: topic asc */,
    z: { correct: 9, total: 10 } /* 90% */
  };
  const r = retentionReport(snap({ quiz: { history: [], perTopic: per } }), NOW);
  assert.deepEqual(
    r.topics.map((t) => t.topic),
    ['a', 'b', 'z']
  );
  /* weakest = top 5 of the topics with >= minEvidence answers, weakest first */
  assert.deepEqual(
    r.weakest.map((t) => t.topic),
    ['a', 'b', 'z']
  );
});

test('retentionIndex caps weight at 20 per topic (mastery.js convention)', () => {
  const per = {
    big: { correct: 90, total: 100 } /* 90%, weight capped 20 */,
    tiny: { correct: 0, total: 3 } /* 0%, weight 3 */
  };
  const r = retentionReport(snap({ quiz: { history: [], perTopic: per } }), NOW);
  const want = Math.round((20 * 90 + 3 * 0) / 23);
  assert.equal(r.overall.retentionIndex, want);
});

test('studyRhythm: streaks, active days, minutes', () => {
  const s = snap({
    streakDays: [
      '2026-12-17',
      '2026-12-16',
      '2026-12-15',
      '2026-12-14',
      '2026-12-13' /* current streak: 5 (today..13th) */,
      '2026-12-01',
      '2026-11-30',
      '2026-11-29',
      '2026-11-28',
      '2026-11-27',
      '2026-11-26',
      '2026-11-25',
      '2026-11-24',
      '2026-11-23',
      '2026-11-22' /* earlier run of 10 (22nd..1st) */
    ],
    timeLog: {
      '2026-12-16': 1800,
      '2026-12-15': 600,
      '2026-12-08': 3600,
      '2026-12-20': 9999 /* future date: ignored */
    }
  });
  const r = studyRhythm(s, NOW);
  assert.equal(r.currentStreak, 5);
  assert.equal(r.bestStreak, 10);
  assert.equal(r.activeDays7, 5); /* 13th..17th */
  assert.equal(r.activeDays30, 15); /* 5 recent + 9 Nov + Dec 1 */
  assert.equal(r.minutes7, 40); /* 1800+600 s = 40 min */
  assert.equal(r.minutes30, 100); /* +3600 s = 60 min */
});

test('studyRhythm: streak alive when yesterday active but today not yet', () => {
  const s = snap({ streakDays: ['2026-12-16', '2026-12-15', '2026-12-14'] });
  assert.equal(studyRhythm(s, NOW).currentStreak, 3);
});

test('studyRhythm: trend increasing / decreasing / steady / no-data', () => {
  const mk = (lastWeek, prevWeek) =>
    studyRhythm(
      snap({ timeLog: { '2026-12-15': lastWeek * 60, '2026-12-08': prevWeek * 60 } }),
      NOW
    ).trend;
  assert.equal(mk(60, 10), 'increasing'); /* +250% */
  assert.equal(mk(5, 60), 'decreasing'); /* ~-92% */
  assert.equal(mk(50, 50), 'steady');
  assert.equal(mk(0, 0), 'no-data');
  assert.equal(mk(0, 60), 'decreasing');
  assert.equal(mk(30, 0), 'increasing'); /* started this week */
});

test('studyRhythm: invalid ISO dates are rejected, not rolled over', () => {
  const s = snap({
    streakDays: ['2026-13-40', '2026-12-16'],
    timeLog: { '2026-02-30': 3600, '2026-12-16': 60 }
  });
  const r = studyRhythm(s, NOW);
  assert.equal(r.activeDays7, 1);
  assert.equal(r.minutes7, 1); /* only the valid 60 s */
});

test('defaults are exported and frozen', () => {
  assert.equal(RETENTION_DEFAULTS.halfLifeDays, 30);
  assert.equal(RETENTION_DEFAULTS.windowDays, 30);
  assert.equal(RETENTION_DEFAULTS.minEvidence, 3);
  assert.throws(() => {
    RETENTION_DEFAULTS.halfLifeDays = 1;
  });
});
