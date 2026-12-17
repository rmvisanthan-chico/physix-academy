/* Phase 4B Stage 1 - pure sync schema helpers.
 *
 * Dependency-free ES module usable in the browser and in Node tests.
 * No imports, no DOM, no network, no side effects at module scope.
 * Implements the section allowlist, canonical hashing and payload
 * validation defined in docs/phase4b-blueprint.md Sections 7.2/7.4.
 */

/** Top-level sections that may ever be synced to the cloud row. */
export const SECTION_KEYS = Object.freeze([
  'completed',
  'quiz',
  'solved',
  'streakDays',
  'timeLog',
  'lastLesson',
  'notes',
  'achievements',
  'assessment',
  'path',
  'lab',
  'sims',
  'tombstones',
  'conflicts'
]);

const SECTION_KEY_SET = new Set(SECTION_KEYS);

/** Sections that carry user-authored text; archived on every change. */
export const ARCHIVE_DEFAULT_KEYS = Object.freeze(['notes', 'lab']);

/** Store.data fields that never leave the device. */
export const DEVICE_LOCAL_KEYS = Object.freeze([
  'settings',
  'physix-user',
  'physix-sniper',
  'physix-tutor-history',
  'physix-consent'
]);

export const MAX_TOTAL_BYTES = 1048576; // 1 MiB stored row check
export const MAX_CHANGED_BYTES = 262144; // 256 KB per-request changed sections
export const MAX_ARCHIVE_BYTES = 262144; // 256 KB per-user archive budget
export const MAX_CLIENT_ID_CHARS = 64;
export const MAX_REVISION_ROWS = 20;

const HASH_RE = /^[0-9a-f]{64}$/;
/* TextEncoder/crypto.subtle are globals in every supported browser and Node 19+. */
const encoder = new globalThis.TextEncoder();

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidHash(value) {
  return typeof value === 'string' && HASH_RE.test(value);
}

export function isSectionKey(key) {
  return SECTION_KEY_SET.has(key);
}

export function byteLength(text) {
  return encoder.encode(text).length;
}

/** Deterministic JSON: object keys sorted recursively, arrays untouched. */
export function canonicalize(value) {
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ',';
      out += canonicalize(value[i]);
    }
    return out + ']';
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    let out = '{';
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) out += ',';
      out += JSON.stringify(keys[i]) + ':' + canonicalize(value[keys[i]]);
    }
    return out + '}';
  }
  return JSON.stringify(value);
}

/** SHA-256 of a string as lowercase hex via WebCrypto (Node 19+ compatible). */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

/**
 * Collect only the allowlisted sections from Store.data for upload.
 * Device-local fields are stripped here; unknown top-level keys are
 * preserved on the client and never silently uploaded.
 */
export function collectSections(data) {
  const out = {};
  if (!isPlainObject(data)) return out;
  for (const key of SECTION_KEYS) {
    if (!(key in data)) continue;
    if (key === 'assessment') {
      const a = data.assessment;
      if (!isPlainObject(a)) continue;
      const rest = structuredClone(a);
      delete rest.currentSession; // stays device-local
      out[key] = rest;
      continue;
    }
    out[key] = structuredClone(data[key]);
  }
  return out;
}

/** Hash every section of a sections object; returns { key: hex }. */
export async function hashSections(sections) {
  const hashes = {};
  for (const key of Object.keys(sections)) {
    hashes[key] = await sha256Hex(canonicalize(sections[key]));
  }
  return hashes;
}

/** Trim and bound a client id; never throws on bad input. */
export function sanitizeClientId(id) {
  if (typeof id !== 'string') return '';
  const cleaned = id.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return cleaned.slice(0, MAX_CLIENT_ID_CHARS);
}

/** Sections destined for create_progress: allowlist + 1 MiB total check. */
export function validateSectionsForUpload(sections) {
  const errors = [];
  if (!isPlainObject(sections)) return { ok: false, errors: ['sections_not_object'], bytes: 0 };
  const bytes = byteLength(canonicalize(sections));
  for (const key of Object.keys(sections)) {
    if (!isSectionKey(key)) errors.push('unknown_section:' + key);
  }
  if (bytes > MAX_TOTAL_BYTES) errors.push('sections_too_large');
  return { ok: errors.length === 0, errors, bytes };
}

/**
 * Validate a sync_progress request body shape. Pull-only calls are
 * allowed: an empty changed map with an empty changed-hash map.
 */
export function validateSyncPayload(payload) {
  const errors = [];
  const p = isPlainObject(payload) ? payload : {};
  const baseRevision = p.baseRevision;
  if (!Number.isInteger(baseRevision) || baseRevision < 1) errors.push('bad_base_revision');

  const baseHashes = p.baseHashes;
  if (baseHashes !== null && baseHashes !== undefined) {
    if (!isPlainObject(baseHashes)) {
      errors.push('base_hashes_not_object');
    } else {
      for (const key of Object.keys(baseHashes)) {
        if (!isSectionKey(key)) errors.push('unknown_section:' + key);
        else if (!isValidHash(baseHashes[key])) errors.push('bad_hash:' + key);
      }
    }
  }

  const changed = p.changedSections;
  const changedHashes = p.changedHashes;
  if (!isPlainObject(changed) || !isPlainObject(changedHashes)) {
    errors.push('changed_maps_not_object');
  } else {
    const changedKeys = Object.keys(changed).sort();
    const hashKeys = Object.keys(changedHashes).sort();
    if (changedKeys.length !== hashKeys.length || changedKeys.some((k, i) => k !== hashKeys[i])) {
      errors.push('changed_keys_mismatch');
    }
    for (const key of changedKeys) {
      if (!isSectionKey(key)) errors.push('unknown_section:' + key);
      else if (!isValidHash(changedHashes[key])) errors.push('bad_hash:' + key);
    }
    if (changedKeys.length > 0) {
      const bytes = byteLength(canonicalize(changed));
      if (bytes > MAX_CHANGED_BYTES) errors.push('changed_too_large');
    }
  }

  const clientId = sanitizeClientId(p.clientId);
  if (!clientId) errors.push('bad_client_id');
  if (p.archiveAll !== undefined && typeof p.archiveAll !== 'boolean')
    errors.push('bad_archive_all');

  return { ok: errors.length === 0, errors, clientId };
}
