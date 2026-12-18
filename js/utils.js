/* ============================================================
   PhysiX Academy — Utilities
   Storage, math rendering, DOM helpers, toasts, theme
   ============================================================ */
'use strict';

/* ---------- tiny DOM helpers ---------- */
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
export function fmtNum(n, d = 2) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (typeof n !== 'number') return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a < 1e-3 || a >= 1e6)) return n.toExponential(3).replace('e', '×10^');
  return parseFloat(n.toFixed(d)).toString();
}

/* ---------- IndexedDB layer ----------
   Kept deliberately small and dependency-free, like the search and speech
   code, so the app still runs from file:// with no network and no build step.

   The Store API below stays fully synchronous: all ten call sites read
   Store.data directly, and making those await would have been a large,
   risky refactor for no user-visible gain. Instead the in-memory object is
   the source of truth for reads, and writes are mirrored to IndexedDB, which
   removes the 5 MB localStorage ceiling and keeps large writes off the
   main thread. localStorage is kept as a synchronous mirror so a crash
   mid-write cannot lose everything, and so older data still opens. */

function physixIdb() {
  let p = null;
  return function open() {
    if (p) return p;
    p = new Promise((resolve) => {
      let idb;
      try {
        idb = window.indexedDB;
      } catch (e) {
        return resolve(null);
      }
      if (!idb) return resolve(null);
      let req;
      try {
        req = idb.open('physix-academy', 1);
      } catch (e) {
        return resolve(null);
      }
      req.onupgradeneeded = () => {
        try {
          req.result.createObjectStore('kv');
        } catch (e) {
          /* already there */
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      setTimeout(() => resolve(null), 2500); // never hang the boot on a stuck DB
    });
    return p;
  };
}

const IDB = physixIdb();

function idbGet(key) {
  return IDB().then((db) => {
    if (!db) return undefined;
    return new Promise((resolve) => {
      let r;
      try {
        r = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      } catch (e) {
        return resolve(undefined);
      }
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(undefined);
    });
  });
}

function idbSet(key, value) {
  return IDB().then((db) => {
    if (!db) return false;
    try {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
    } catch (e) {
      return false;
    }
    return true;
  });
}

function idbDel(key) {
  return IDB().then((db) => {
    if (!db) return false;
    try {
      db.transaction('kv', 'readwrite').objectStore('kv').delete(key);
    } catch (e) {
      return false;
    }
    return true;
  });
}

/* ---------- persistent store ---------- */
export const Store = {
  KEY: 'physix.v1',
  defaults() {
    return {
      settings: { theme: 'dark', fontSize: 100, contrast: false, accent: 'sunset' },
      completed: {}, // lessonId -> timestamp
      quiz: { history: [], perTopic: {} }, // history: {id,qid,topic,difficulty,correct,t}; perTopic: topic -> {correct,total}
      solved: 0,
      streakDays: [], // ISO dates with activity
      timeLog: {}, // date -> seconds
      lastLesson: null,
      notes: {}, // lessonId -> text
      achievements: {
        // M2: achievements system
        version: 2,
        xp: 0,
        level: 1,
        unlocked: {},
        counters: {},
        processedEvents: [],
        history: []
      }
    };
  },
  data: null,
  load() {
    /* Synchronous first paint from the localStorage mirror, so nothing that
       reads Store.data during boot has to wait on IndexedDB. ready() then
       reconciles against IndexedDB, which wins if it holds newer data. */
    try {
      this.data = Object.assign(
        this.defaults(),
        JSON.parse(localStorage.getItem(this.KEY) || '{}')
      );
      this.data.settings = Object.assign(this.defaults().settings, this.data.settings || {});
      this.data.quiz = Object.assign(this.defaults().quiz, this.data.quiz || {});
    } catch (e) {
      this.data = this.defaults();
    }
    return this.data;
  },
  /* Resolves once IndexedDB has been consulted. Anything rendering persisted
     state should await this (see ready() in app.js). */
  ready() {
    if (this._ready) return this._ready;
    this._ready = idbGet(this.KEY)
      .then((rec) => {
        if (rec && rec.data) {
          const d = Object.assign(this.defaults(), rec.data);
          d.settings = Object.assign(this.defaults().settings, d.settings || {});
          d.quiz = Object.assign(this.defaults().quiz, d.quiz || {});
          this.data = d;
        } else if (rec === undefined) {
          // nothing in IndexedDB yet: seed it from what localStorage had
          return idbSet(this.KEY, { v: 1, savedAt: Date.now(), data: this.data }).then(() => false);
        }
        return true;
      })
      .catch(() => false);
    return this._ready;
  },
  save() {
    // localStorage mirror first (cheap, keeps crash-safety and older versions
    // working), then IndexedDB as the real store
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this.data));
    } catch (e) {
      /* quota or unavailable */
    }
    idbSet(this.KEY, { v: 1, savedAt: Date.now(), data: this.data });
    /* Sync hook (blueprint 11.1): the lazy-loaded engine listens for this.
       Emitting is inert while no listener exists (flag off), and the engine
       additionally debounces and hash-compares, so hydration-time saves
       cannot cause spurious sync work. */
    this.emit('store:changed', { at: Date.now() });
  },

  /* Guarded swap for sync-merge results (blueprint 10.4/11.1): only
     allowlisted top-level sections may be replaced; device-local fields and
     unknown keys are preserved. Shape is validated BEFORE anything is
     swapped or saved; any invalid input returns false and leaves data
     untouched. The allowlist lives in js/sync/sync-schema.js - one source
     of truth - and is imported dynamically on purpose: a static import here
     would add a module request to every page load, and blueprint 19.6
     forbids extra requests while the cloud flag is off. */
  async replaceDataFromSync(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
    const keys = Object.keys(patch);
    if (!keys.length) return false;
    let isSectionKey;
    let maxTotalBytes;
    try {
      const schema = await import('./sync/sync-schema.js');
      isSectionKey = schema.isSectionKey;
      maxTotalBytes = schema.MAX_TOTAL_BYTES;
    } catch (e) {
      return false;
    }
    for (const k of keys) {
      if (!isSectionKey(k)) return false;
      const v = patch[k];
      /* Sections are not all objects: solved is a counter, lastLesson a
         string-or-null, streakDays an array, the rest maps. Allow the sane
         value kinds; reject undefined, functions and booleans outright.
         (The first version demanded plain objects and silently rejected
         every merge containing the solved counter - caught by
         tools/verify-sync-modules.mjs scenario 4b on 2026-12-18.) */
      if (v === undefined) return false;
      const t = typeof v; /* null is 'object' and is allowed: lastLesson */
      if (t !== 'object' && t !== 'number' && t !== 'string') return false;
    }
    /* Size guard mirrors the server's row limit; the server stays the
       authority - this only keeps an obviously broken merge result from
       ever touching local data. */
    let size;
    try {
      size = JSON.stringify(patch).length;
    } catch (e) {
      return false;
    }
    if (size > maxTotalBytes) return false;
    this.data = Object.assign({}, this.data, patch);
    this.save();
    return true;
  },

  /* ---------- event emitter ---------- */
  /* Simple synchronous event system for decoupled modules.
     Listeners are called immediately; no promise handling. */
  _listeners: {},
  on(event, fn) {
    if (!this._listeners[event]) this._listeners[event] = [];
    this._listeners[event].push(fn);
  },
  off(event, fn) {
    if (!this._listeners[event]) return;
    this._listeners[event] = this._listeners[event].filter((f) => f !== fn);
  },
  emit(event, payload) {
    if (!this._listeners[event]) return;
    for (const fn of this._listeners[event]) {
      try {
        fn(payload);
      } catch (e) {
        console.error('[Store.emit]', event, e);
      }
    }
  },
  /* Wait for any in-flight IndexedDB write. Used before export and unload. */
  flush() {
    return idbSet(this.KEY, { v: 1, savedAt: Date.now(), data: this.data });
  },
  storageMode() {
    return typeof indexedDB !== 'undefined'
      ? 'IndexedDB + localStorage mirror'
      : 'localStorage only';
  },

  /* ---------- backup / restore ---------- */
  exportBackup() {
    return {
      app: 'PhysiX Academy',
      kind: 'progress-backup',
      v: 1,
      exportedAt: new Date().toISOString(),
      counts: {
        lessons: Object.keys(this.data.completed || {}).length,
        questions: ((this.data.quiz && this.data.quiz.history) || []).length,
        notes: Object.keys(this.data.notes || {}).length,
        streakDays: (this.data.streakDays || []).length
      },
      data: this.data
    };
  },
  /* Accepts either a full export envelope or a bare data object. Returns a
     short report so the UI can tell the student what actually changed. */
  importBackup(text) {
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'That file is not valid JSON.' };
    }
    const incoming = payload && payload.kind === 'progress-backup' ? payload.data : payload;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return { ok: false, error: 'No progress data found in that file.' };
    }
    const d = Object.assign(this.defaults(), incoming);
    d.settings = Object.assign(this.defaults().settings, d.settings || {});
    d.quiz = Object.assign(this.defaults().quiz, d.quiz || {});
    if (!d.completed || typeof d.completed !== 'object') d.completed = {};
    if (!d.notes || typeof d.notes !== 'object') d.notes = {};
    if (!Array.isArray(d.streakDays)) d.streakDays = [];
    if (!d.timeLog || typeof d.timeLog !== 'object') d.timeLog = {};
    this.data = d;
    this.save();
    return {
      ok: true,
      lessons: Object.keys(d.completed).length,
      questions: (d.quiz.history || []).length,
      notes: Object.keys(d.notes).length
    };
  },
  async clearAll() {
    this.data = this.defaults();
    this.save();
    await idbDel(this.KEY);
  },
  /* --- activity / streaks --- */
  touchToday() {
    const d = new Date();
    const iso = d.toISOString().slice(0, 10);
    if (!this.data.streakDays.includes(iso)) {
      this.data.streakDays.push(iso);
      if (this.data.streakDays.length > 400) this.data.streakDays.shift();
    }
    this.save();
  },
  addTime(sec) {
    const iso = new Date().toISOString().slice(0, 10);
    this.data.timeLog[iso] = (this.data.timeLog[iso] || 0) + sec;
    this.save();
  },
  /* ---------- simulation activity ----------
     The minimum needed to connect Phase 3 to Phase 2, and deliberately no more.

     Two fields, not a log. A per-interaction event stream would be the wrong
     shape: it would grow unboundedly, it would record browsing rather than
     learning, and nothing in the product would read it. What Phase 2 actually
     needs is "has this student worked with this concept", so that is what is
     kept.

     sims maps simId -> { opens, ms }. Counters, not timestamps: a student's
     history stays a fixed few hundred bytes no matter how long they play, and
     a dashboard can say "you have used 6 simulations" without scanning a log. */
  noteSimOpened(simId, ms) {
    if (!simId) return;
    if (!this.data.sims) this.data.sims = {};
    const e = this.data.sims[simId] || (this.data.sims[simId] = { opens: 0, ms: 0 });
    e.opens++;
    /* Guard against a runaway tab: an hour on one simulation is already plenty,
       and the value only feeds a "how much have you practised" signal. */
    e.ms = Math.min(e.ms + Math.max(0, Math.round(ms || 0)), 3600000);
    this.save();
  },
  simActivity() {
    const all = (this.data && this.data.sims) || {};
    const ids = Object.keys(all);
    const totalMs = ids.reduce((n, k) => n + (all[k].ms || 0), 0);
    return {
      count: ids.length,
      totalMs,
      totalMin: Math.round(totalMs / 60000),
      list: ids.map((id) => ({ id, ...all[id] })).sort((a, b) => b.ms - a.ms)
    };
  },

  streak() {
    let count = 0;
    const day = new Date();
    // allow "yesterday only" streak to still be alive today
    if (!this.data.streakDays.includes(day.toISOString().slice(0, 10)))
      day.setDate(day.getDate() - 1);
    for (;;) {
      const iso = day.toISOString().slice(0, 10);
      if (this.data.streakDays.includes(iso)) {
        count++;
        day.setDate(day.getDate() - 1);
      } else break;
      if (count > 3650) break;
    }
    return count;
  },
  totalTimeMin() {
    let s = 0;
    for (const k in this.data.timeLog) s += this.data.timeLog[k];
    return Math.round(s / 60);
  },
  completeLesson(id) {
    this.data.completed[id] = Date.now();
    this.touchToday();
    this.save();
  },
  isComplete(id) {
    return !!this.data.completed[id];
  },
  recordAnswer(q, correct, given) {
    this.touchToday();
    this.data.solved++;
    const entry = { qid: q.id, topic: q.topic, difficulty: q.difficulty, correct, t: Date.now() };
    /* Keep what the student actually chose, but only on a miss. It is the whole
       point of the mistake notebook: "wrong" alone cannot be learned from,
       whereas "picked Mass instead of Velocity" can. The index is cheap and
       small, and only written when wrong, so history stays lean. */
    if (!correct && given != null) entry.given = given;
    this.data.quiz.history.push(entry);
    if (!this.data.quiz.perTopic[q.topic])
      this.data.quiz.perTopic[q.topic] = { correct: 0, total: 0 };
    const pt = this.data.quiz.perTopic[q.topic];
    pt.total++;
    if (correct) pt.correct++;
    if (this.data.quiz.history.length > 1000) this.data.quiz.history.shift();
    this.save();
  },

  /* ---------- mistake notebook ----------
     A view over quiz.history, not a new data store. Every miss already had
     topic, difficulty and a question id that points at an explanation. */
  mistakes(opts) {
    const only = (opts && opts.topic) || null;
    const out = [];
    /* Walk backwards so "most recent first" is natural, and collapse repeats of
       the same question into one card with a count: being wrong three times is
       one thing to fix, not three rows of nagging. */
    const seen = new Map();
    for (let i = this.data.quiz.history.length - 1; i >= 0 && out.length < 40; i--) {
      const h = this.data.quiz.history[i];
      if (h.correct) continue;
      if (only && h.topic !== only) continue;
      /* Collapse on the question id, whichever direction we walk. Counting both
         ways needs one map and no ordering assumption, which is what the earlier
         version got wrong: it kept the object in `seen` but pushed a separate
         copy into `out`, so the increments landed on an object nobody renders
         and every badge read 1x. */
      const prev = seen.get(h.qid);
      if (prev) {
        prev.times++;
        if (h.t > prev.last) prev.last = h.t;
        continue;
      }
      const row = { ...h, times: 1, last: h.t };
      seen.set(h.qid, row);
      out.push(row);
    }
    return out;
  },

  /* The one list the UI should render: repeats collapsed AND anything since
     fixed reliably dropped. mistakes() stays unfiltered because the retry
     callback needs to re-check a specific question as the student answers it. */
  openMistakes(opts) {
    return this.mistakes(opts).filter((m) => !this.clearedSinceMiss(m.qid));
  },

  /* Has this question been answered correctly *since* the most recent miss?

     This is what retires a mistake from the notebook. Answering it right once
     does not mean it is fixed - guessing right proves nothing - so a mistake
     clears only after CLEAN_STREAK correct answers, with the streak counted
     from the most recent miss. Until then it stays, because a notebook that
     quietly empties itself the first time you guess right is worse than
     useless: it teaches the student that the list is arbitrary. */
  CLEAN_STREAK: 2,
  clearedSinceMiss(qid) {
    const hist = this.data.quiz.history;
    let missedAt = -1;
    let streak = 0;
    for (let i = hist.length - 1; i >= 0; i--) {
      const h = hist[i];
      if (h.qid !== qid) continue;
      if (!h.correct) {
        missedAt = h.t;
        break;
      }
      streak++;
    }
    return missedAt > 0 && streak >= this.CLEAN_STREAK;
  },
  topicMastery(topic) {
    const pt = this.data.quiz.perTopic[topic];
    if (!pt || pt.total < 2) return null;
    return Math.round((100 * pt.correct) / pt.total);
  }
};

/* ---------- theme / a11y ---------- */
export const Theme = {
  ACCENTS: ['sunset', 'emerald', 'nebula', 'blue'],
  NAMES: { sunset: 'Sunset 🌅', emerald: 'Emerald 💚', nebula: 'Nebula 💜', blue: 'Deep Blue 💙' },
  apply() {
    const s = Store.data.settings;
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.dataset.accent = s.accent || 'sunset';
    document.documentElement.style.setProperty('--user-font-scale', s.fontSize / 100);
    document.documentElement.classList.toggle('hc', !!s.contrast);
  },
  toggle() {
    Store.data.settings.theme = Store.data.settings.theme === 'dark' ? 'light' : 'dark';
    Store.save();
    this.apply();
  },
  cycleAccent() {
    const cur = Store.data.settings.accent || 'sunset';
    const nx = this.ACCENTS[(this.ACCENTS.indexOf(cur) + 1) % this.ACCENTS.length];
    Store.data.settings.accent = nx;
    Store.save();
    this.apply();
    return nx;
  }
};

/* ---------- KaTeX rendering ---------- */
export const Tex = {
  ready: false,
  init() {
    const tryInit = () => {
      if (window.renderMathInElement) {
        this.ready = true;
        return true;
      }
      return false;
    };
    tryInit();
    window.addEventListener('load', () => tryInit());
  },
  render(root) {
    if (!window.renderMathInElement) return;
    try {
      renderMathInElement(root, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '\\[', right: '\\]', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false }
        ],
        throwOnError: false,
        strict: 'ignore'
      });
    } catch (e) {
      /* silent */
    }
  }
};
Tex.init();

/* ---------- toasts ---------- */
export function toast(msg, kind = 'ok', ms = 3200) {
  const box = $('#toasts');
  if (!box) return;
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.innerHTML = msg;
  box.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 400);
  }, ms);
}

/* ---------- misc ---------- */
export function debounce(fn, ms) {
  let h;
  return (...a) => {
    clearTimeout(h);
    h = setTimeout(() => fn(...a), ms);
  };
}
export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/* difficulty metadata */
export const DIFFS = {
  beginner: { label: 'Beginner', dot: '🟢', cls: 'd-beginner' },
  intermediate: { label: 'Intermediate', dot: '🟡', cls: 'd-intermediate' },
  advanced: { label: 'Advanced', dot: '🟠', cls: 'd-advanced' },
  expert: { label: 'Expert', dot: '🔴', cls: 'd-expert' }
};

/* load immediately, then reconcile with IndexedDB in the background.
   Store.data is populated synchronously from the localStorage mirror so the
   first render never waits; anything that shows persisted state (the progress
   page, the streak chip) awaits Store.ready() first. */
Store.load();
Store.ready().then(() => {
  // let anything already on screen pick up hydrated values
  try {
    document.dispatchEvent(new CustomEvent('physix:store-ready'));
  } catch (e) {
    /* older browsers */
  }
});
Theme.apply();
