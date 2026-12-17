/* Phase 5 Stage 1 - 5B classroom data model, validation and privacy redaction.
 *
 * Pure ES module: no imports, no DOM, no clock (timestamps are parameters).
 *
 * The whole shape a cloud row will carry is defined here first, so the Phase
 * 4B Stage 3 RLS/RPC design (docs/phase4b-blueprint.md) and the Phase 5
 * blueprint (docs/phase5-blueprint.md Section 6) are written against one
 * validated shape on both sides of the network.
 *
 * Privacy is a schema rule, not a convention:
 *   - the classroom object holds aliases only. Real names, emails and phones
 *     never appear in this shape, so there is nothing to "forget" to redact;
 *   - the age-band matrix is enforced here for every join: under-13 is
 *     rejected, 13-17 requires recorded parental consent, 18+ is fine;
 *   - class-level topic aggregates are k-anonymous (>= 3 students), so a
 *     small class cannot be re-identified from its pattern;
 *   - redactStudentView / redactTeacherView return the exact allowed output
 *     shapes - unit tests assert nothing else leaks.
 */

export const CLASSROOM_VERSION = 1;

/* Non-ambiguous alphabet: no 0/O, no 1/I. 32 symbols (24 letters + 8 digits),
   6 chars = 1,073,741,824 possible codes. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const MAX_STUDENTS = 100;
export const MAX_ASSIGNMENTS = 50;
export const AGEBANDS = Object.freeze(['under-13', '13-17', '18+']);
export const ASSIGNMENT_KINDS = Object.freeze(['lesson', 'sim', 'quiz-topic', 'free']);
export const MIN_K_ANONYMY = 3;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/* Targets may be lesson/chapter ids, which are dotted (e.g. "l2.motion.intro"). */
const TARGET_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const CLASSROOM_ID_RE = /^cl-[a-z0-9]{6,12}$/;
const ALIAS_MIN = 2;
const ALIAS_MAX = 30;
const NAME_MAX = 60;
const NOTE_MAX = 200;
const DUE_MIN_HOURS = 1;
const DUE_MAX_HOURS = 720;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEpochMs(value) {
  return Number.isInteger(value) && value >= 0 && value <= 4102444800000; /* 2100-01-01 */
}

export function isValidCode(code) {
  if (typeof code !== 'string' || code.length !== 6) return false;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return false;
  return true;
}

/* Deterministic code from a non-negative integer in [0, 32^6). Server-side
   code generation uses a real CSPRNG; this exists for tests and fixtures. */
export function codeFromNumber(n) {
  if (!Number.isInteger(n) || n < 0 || n >= Math.pow(32, 6)) return null;
  let out = '';
  let x = n;
  for (let i = 0; i < 6; i++) {
    out = CODE_ALPHABET[x % 32] + out;
    x = Math.floor(x / 32);
  }
  return out;
}

export function sanitizeAlias(value) {
  if (typeof value !== 'string') return '';
  /* Strip control characters entirely (not space-substitute): an alias with a
     stray NUL from a paste should read as the word the student meant. */
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  return cleaned.slice(0, ALIAS_MAX);
}

export function validateStudent(s) {
  const errors = [];
  if (!isPlainObject(s)) return { ok: false, errors: ['student_not_object'] };

  if (typeof s.id !== 'string' || !ID_RE.test(s.id)) errors.push('bad_student_id');
  const alias = sanitizeAlias(s.alias);
  if (alias.length < ALIAS_MIN) errors.push('bad_alias');

  if (!AGEBANDS.includes(s.ageBand)) {
    errors.push('bad_age_band');
  } else if (s.ageBand === 'under-13') {
    /* Hard rule: under-13 students cannot be in a classroom at all. */
    errors.push('underage_rejected');
  } else if (s.ageBand === '13-17' && s.parentalConsent !== true) {
    errors.push('missing_consent');
  }

  if (!isEpochMs(s.joinedAt)) errors.push('bad_joined_at');
  if (s.active !== undefined && typeof s.active !== 'boolean') errors.push('bad_active');

  return { ok: errors.length === 0, errors };
}

export function validateAssignment(a) {
  const errors = [];
  if (!isPlainObject(a)) return { ok: false, errors: ['assignment_not_object'] };

  if (typeof a.id !== 'string' || !ID_RE.test(a.id)) errors.push('bad_assignment_id');
  if (!ASSIGNMENT_KINDS.includes(a.kind)) {
    errors.push('bad_kind');
    return { ok: false, errors }; /* later checks assume a known kind */
  }

  if (a.kind === 'free') {
    if (a.targetId !== undefined && a.targetId !== '') errors.push('free_has_target');
    if (a.dueInHours !== undefined && a.dueInHours !== null) {
      if (
        !Number.isInteger(a.dueInHours) ||
        a.dueInHours < DUE_MIN_HOURS ||
        a.dueInHours > DUE_MAX_HOURS
      ) {
        errors.push('bad_due');
      }
    }
  } else {
    if (typeof a.targetId !== 'string' || !TARGET_RE.test(a.targetId))
      errors.push('missing_target');
    if (
      !Number.isInteger(a.dueInHours) ||
      a.dueInHours < DUE_MIN_HOURS ||
      a.dueInHours > DUE_MAX_HOURS
    ) {
      errors.push('bad_due');
    }
  }

  if (a.note !== undefined) {
    if (typeof a.note !== 'string' || a.note.length > NOTE_MAX) errors.push('bad_note');
  }
  if (!isEpochMs(a.createdAt)) errors.push('bad_created_at');

  return { ok: errors.length === 0, errors };
}

export function validateClassroom(c) {
  const errors = [];
  if (!isPlainObject(c)) return { ok: false, errors: ['classroom_not_object'] };

  if (c.v !== CLASSROOM_VERSION) errors.push('bad_version');
  if (typeof c.id !== 'string' || !CLASSROOM_ID_RE.test(c.id)) errors.push('bad_classroom_id');
  if (!isValidCode(c.code)) errors.push('bad_code');
  if (typeof c.name !== 'string' || c.name.trim().length < 1 || c.name.trim().length > NAME_MAX) {
    errors.push('bad_name');
  }
  if (typeof c.ownerId !== 'string' || !ID_RE.test(c.ownerId)) errors.push('bad_owner_id');
  if (!isEpochMs(c.createdAt)) errors.push('bad_created_at');

  const students = c.students;
  if (!Array.isArray(students)) {
    errors.push('students_not_array');
  } else {
    if (students.length > MAX_STUDENTS) errors.push('too_many_students');
    const seen = new Set();
    students.forEach((s, i) => {
      const r = validateStudent(s);
      if (!r.ok) errors.push(`student[${i}]:` + r.errors.join(','));
      if (isPlainObject(s) && typeof s.id === 'string') {
        if (seen.has(s.id)) errors.push(`student[${i}]:duplicate_id`);
        seen.add(s.id);
      }
    });
  }

  const assignments = c.assignments;
  if (!Array.isArray(assignments)) {
    errors.push('assignments_not_array');
  } else {
    if (assignments.length > MAX_ASSIGNMENTS) errors.push('too_many_assignments');
    const seen = new Set();
    assignments.forEach((a, i) => {
      const r = validateAssignment(a);
      if (!r.ok) errors.push(`assignment[${i}]:` + r.errors.join(','));
      if (isPlainObject(a) && typeof a.id === 'string') {
        if (seen.has(a.id)) errors.push(`assignment[${i}]:duplicate_id`);
        seen.add(a.id);
      }
    });
  }

  return { ok: errors.length === 0, errors };
}

/* Build a fresh, valid classroom from minimal inputs. `id` defaults to the
   code-derived id so (id, code) can never disagree. */
export function newClassroom({ name, ownerId, code, createdAt, students = [], assignments = [] }) {
  if (!isValidCode(code)) throw new Error('bad code');
  return {
    v: CLASSROOM_VERSION,
    id: 'cl-' + code.toLowerCase(),
    code,
    name: name.trim(),
    ownerId,
    createdAt,
    students,
    assignments
  };
}

/* What a member student sees: own alias, the assignments, and the class size.
   Never another student's alias or any per-student data. */
export function redactStudentView(c, studentId) {
  const room = isPlainObject(c) ? c : {};
  const students = Array.isArray(room.students) ? room.students : [];
  const me = students.find((s) => isPlainObject(s) && s.id === studentId);
  const assignments = Array.isArray(room.assignments) ? room.assignments : [];
  if (!me) {
    /* Non-members see nothing but the classroom's public name. */
    return { member: false, classroom: { id: room.id, name: room.name }, assignments: [] };
  }
  return {
    member: true,
    classroom: {
      id: room.id,
      code: room.code,
      name: room.name,
      studentsActive: students.filter((s) => isPlainObject(s) && s.active !== false).length
    },
    me: { alias: sanitizeAlias(me.alias) },
    assignments
  };
}

/* What the teacher sees: the roster as aliases, join dates, age bands and
   active flags. Aliases are the identity - there is no deeper data in the
   shape to leak. */
export function redactTeacherView(c) {
  const room = isPlainObject(c) ? c : {};
  const students = Array.isArray(room.students) ? room.students : [];
  return {
    classroom: {
      id: room.id,
      code: room.code,
      name: room.name,
      createdAt: room.createdAt,
      students: students
        .filter((s) => isPlainObject(s))
        .map((s) => ({
          alias: sanitizeAlias(s.alias),
          ageBand: AGEBANDS.includes(s.ageBand) ? s.ageBand : null,
          joinedAt: isEpochMs(s.joinedAt) ? s.joinedAt : null,
          active: s.active !== false
        }))
    },
    assignments: Array.isArray(room.assignments) ? room.assignments : []
  };
}

/* K-anonymous class aggregate over per-student topic counters.
 * entries: [{ studentId, topic, correct, total }]. A topic is reported only
 * when at least MIN_K_ANONYMY distinct students have answers on it, so a small
 * class cannot be re-identified from its pattern. */
export function aggregateTopics(entries, minK = MIN_K_ANONYMY) {
  const byTopic = new Map();
  if (!Array.isArray(entries)) return {};
  for (const e of entries) {
    if (!isPlainObject(e) || typeof e.topic !== 'string') continue;
    if (!Number.isFinite(e.total) || e.total <= 0) continue;
    if (!Number.isFinite(e.correct)) continue;
    let t = byTopic.get(e.topic);
    if (!t) {
      t = { correct: 0, total: 0, students: new Set() };
      byTopic.set(e.topic, t);
    }
    t.correct += e.correct;
    t.total += e.total;
    if (typeof e.studentId === 'string' && e.studentId) t.students.add(e.studentId);
  }
  const out = {};
  for (const [topic, t] of byTopic) {
    if (t.students.size < minK) continue; /* k-anonymity: do not report */
    out[topic] = {
      correct: t.correct,
      total: t.total,
      students: t.students.size,
      pct: Math.round((100 * t.correct) / t.total)
    };
  }
  return out;
}

/* Per-assignment completion counts. `progress` maps assignmentId to an array
 * of student ids that completed it; counts are de-duplicated and limited to
 * the classroom's active members. */
export function completionCounts(c, progress) {
  const room = isPlainObject(c) ? c : {};
  const assignments = Array.isArray(room.assignments) ? room.assignments : [];
  const students = Array.isArray(room.students) ? room.students : [];
  const activeIds = new Set(
    students
      .filter((s) => isPlainObject(s) && s.active !== false && typeof s.id === 'string')
      .map((s) => s.id)
  );
  const total = activeIds.size;
  return assignments.map((a) => {
    const list = isPlainObject(progress) && Array.isArray(progress[a.id]) ? progress[a.id] : [];
    const completed = new Set(list.filter((id) => typeof id === 'string' && activeIds.has(id)))
      .size;
    return {
      id: a.id,
      kind: a.kind,
      targetId: a.targetId,
      dueInHours: a.dueInHours,
      completed,
      total,
      pct: total ? Math.round((100 * completed) / total) : 0
    };
  });
}
