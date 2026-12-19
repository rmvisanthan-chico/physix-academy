/* PhysiX Academy — sync engine (Phase 4B Stage 3).
 *
 * DARK BUILD: dynamically imported only when CLOUD_CONFIG.enabled is true
 * (boot.js or the account view). Nothing here runs for anonymous users with
 * the flag off.
 *
 * Implements blueprint §11.3 (triggers) and §11.4 (sync cycle):
 *   - store:changed -> 3 s debounce -> cycle; online / visible / focus
 *     (throttled 60 s) / 5-minute gentle pull / manual "Sync now";
 *   - a cycle pushes only sections whose canonical hash differs from the
 *     stored base, via the sync_progress RPC (optimistic concurrency on
 *     p_base_revision);
 *   - ok      -> base advances to the server's revision + merged hashes;
 *   - missing -> NEVER auto-create: state flips to migrationPending and the
 *     UI recovery flow decides (blueprint 10);
 *   - conflict -> three-way merge (merge.js), pre-merge backup, conflict
 *     archive, guarded local apply, bounded retry (5, jittered) against the
 *     new server state; a safety-assertion failure aborts without applying;
 *     past the retry cap: "Sync paused - retry" (manual syncNow resets);
 *   - network/unknown error -> dirty marked, exponential backoff
 *     5 s / 15 s / 60 s / 5 min; no data change.
 *   - one syncing tab at a time: a localStorage lease with heartbeat; a
 *     stale lease (> 15 s) is taken over, so a crashed tab cannot block.
 *
 * Status events for the UI: idle, syncing, synced, up-to-date, offline,
 * error, paused, missing-row, no-base, not-synced, signed-out, auth-changed,
 * merge-abort, stopped.
 */
import { Store } from '../utils.js';
import { collectSections, hashSections } from './sync-schema.js';
import { mergeSections } from './merge.js';
import * as store from './sync-store.js';
import { cloudEnabled, getClient, getSession, onAuthChange } from './auth-client.js';

const DEBOUNCE_MS = 3000;
const PULL_INTERVAL_MS = 5 * 60 * 1000;
const FOCUS_MIN_MS = 60 * 1000;
const MAX_RETRIES = 5;
const BACKOFF_MS = [5000, 15000, 60000, 300000];
const LEASE_KEY = 'physix-sync-lease';
const LEASE_STALE_MS = 15000;
const LEASE_HEARTBEAT_MS = 5000;

let started = false;
let running = false;
let rerunRequested = false;
let debounceTimer = 0;
let pullTimer = 0;
let leaseTimer = 0;
let backoffTimer = 0;
let lastFocusSync = 0;
let conflictRetries = 0;
let backoffIdx = 0;
let tabId = null;
let deviceId = null;
let unsubAuth = null;

const statusListeners = new Set();

export function onEngineStatus(cb) {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}

function noteStatus(status, detail = {}) {
  for (const cb of statusListeners) {
    try {
      cb({ status, detail, at: Date.now() });
    } catch (e) {
      /* a broken listener never breaks the engine */
    }
  }
  return status;
}

export function getEngineSnapshot() {
  return { started, running, conflictRetries, backoffIdx, deviceId, tabId };
}

/* ---------- device id (§11.2) ---------- */

async function ensureDeviceId() {
  if (deviceId) return deviceId;
  const st = (await store.getState()) || {};
  if (st.deviceId) {
    deviceId = st.deviceId;
    return deviceId;
  }
  let id;
  try {
    id = crypto.randomUUID();
  } catch (e) {
    id = 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  deviceId = id;
  await store.setState({ deviceId });
  return deviceId;
}

/* ---------- tab lease ---------- */

function readLease() {
  try {
    const raw = localStorage.getItem(LEASE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function isLeaseHolder() {
  const l = readLease();
  if (!l) return true;
  return l.tabId === tabId || Date.now() - l.at > LEASE_STALE_MS;
}

function heartbeatLease() {
  const l = readLease();
  if (!l || l.tabId === tabId || Date.now() - l.at > LEASE_STALE_MS) {
    try {
      localStorage.setItem(LEASE_KEY, JSON.stringify({ tabId, at: Date.now() }));
    } catch (e) {
      /* storage unavailable: syncing continues without the lease */
    }
  }
}

/* ---------- lifecycle ---------- */

export async function startEngine() {
  if (started || !cloudEnabled()) return false;
  started = true;
  tabId = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  await ensureDeviceId();
  heartbeatLease();
  leaseTimer = setInterval(heartbeatLease, LEASE_HEARTBEAT_MS);
  Store.on('store:changed', onStoreChanged);
  window.addEventListener('online', onConnectivity);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  pullTimer = setInterval(gentlePull, PULL_INTERVAL_MS);
  try {
    unsubAuth = await onAuthChange(onAuthState);
  } catch (e) {
    /* auth wiring failure must not block local-only status */
  }
  noteStatus('idle');
  return true;
}

export function stopEngine() {
  if (!started) return;
  started = false;
  clearInterval(leaseTimer);
  leaseTimer = 0;
  clearInterval(pullTimer);
  pullTimer = 0;
  clearTimeout(debounceTimer);
  debounceTimer = 0;
  clearTimeout(backoffTimer);
  backoffTimer = 0;
  Store.off('store:changed', onStoreChanged);
  window.removeEventListener('online', onConnectivity);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('focus', onFocus);
  if (unsubAuth) {
    try {
      unsubAuth();
    } catch (e) {
      /* already gone */
    }
    unsubAuth = null;
  }
  try {
    const l = readLease();
    if (l && l.tabId === tabId) localStorage.removeItem(LEASE_KEY);
  } catch (e) {
    /* ignore */
  }
  noteStatus('stopped');
}

/* ---------- triggers (§11.3) ---------- */

function onStoreChanged() {
  if (!started) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = 0;
    scheduleCycle({});
  }, DEBOUNCE_MS);
}

function scheduleCycle(opts) {
  if (backoffTimer) return; /* a backoff retry is already scheduled */
  cycle(opts);
}

function onConnectivity() {
  if (!started) return;
  scheduleCycle({ pull: true });
}

function onVisibility() {
  if (!started || document.visibilityState !== 'visible') return;
  const now = Date.now();
  if (now - lastFocusSync < FOCUS_MIN_MS) return;
  lastFocusSync = now;
  scheduleCycle({ pull: true });
}

function onFocus() {
  onVisibility();
}

function gentlePull() {
  if (!started || document.visibilityState !== 'visible') return;
  scheduleCycle({ pull: true });
}

/* Bind the device to the signed-in account (blueprint 11.2 state) and
   work out the sync state: an account with no cloud base and no explicit
   local-only decision is migrationPending - the engine writes NOTHING in
   that state until the user confirms a migration preview (10.1, 19.3
   step 4). The cycle gate below only ever runs for syncBound. */
async function bindAccount(session) {
  const uid = session && session.user ? session.user.id : null;
  if (!uid) return;
  const st = (await store.getState().catch(() => null)) || {};
  if (st.accountId && st.accountId !== uid) {
    /* A DIFFERENT account is signing in on this device. Drop the previous
       account's cloud base so its progress cannot linger on a shared
       device (privacy). Same-user re-sign-in is untouched. */
    await store.clearBase(st.accountId).catch(() => {});
  }
  if (st.accountId !== uid) {
    await store.setState({ accountId: uid }).catch(() => {});
  }
  const base = await store.getBase(uid).catch(() => null);
  const st2 = (await store.getState().catch(() => null)) || {};
  const keepState = st2.mode === 'syncBound' || st2.mode === 'localWithAccount';
  if (!base && !keepState && st2.mode !== 'migrationPending') {
    await store.setState({ mode: 'migrationPending' }).catch(() => {});
  }
}

/* True once this engine instance has seen a session. The sign-out cleanup
   below must run only on a genuine signed-in -> signed-out transition:
   INITIAL_SESSION(null) also fires when the engine starts on a page load
   where nobody is signed in YET, and wiping the base there would discard a
   valid binding (and, in tests, a seeded one). Gating on hadSession keeps
   the cleanup for real sign-outs while leaving cold loads untouched. */
let hadSession = false;

function onAuthState(session) {
  if (!session) {
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    noteStatus('signed-out');
    if (!hadSession) return; /* never signed in on this instance: not a sign-out */
    hadSession = false;
    /* Sign-out cleanup (blueprint 11.2): drop this device's cloud base
       and reset the binding. Backups and conflict archives stay - they
       are the recovery net until the user clears them. */
    (async () => {
      const st = await store.getState().catch(() => null);
      if (st && st.accountId) {
        await store.clearBase(st.accountId).catch(() => {});
        await store
          .setState({
            accountId: null,
            mode: 'localOnly',
            lastRevision: null,
            dirty: false,
            lastErrorCode: null
          })
          .catch(() => {});
      }
    })();
    return;
  }
  hadSession = true;
  noteStatus('auth-changed', { accountId: session.user ? session.user.id : null });
  bindAccount(session).finally(() => scheduleCycle({ pull: true }));
}

/* ---------- the sync cycle (§11.4) ---------- */

async function cycle(opts = {}) {
  if (!started || !cloudEnabled()) return 'stopped';
  if (!isLeaseHolder()) return 'no-lease';
  if (running) {
    rerunRequested = true;
    return 'coalesced';
  }
  running = true;
  try {
    const st = (await store.getState()) || {};
    /* Read the mode from local state BEFORE touching the session. getSession
       acquires the SDK's auth lock (it shares _acquireLock with updateUser),
       and a cycle that cannot sync anyway - mode is not syncBound - must not
       hold that lock: doing so could starve a concurrent updateUser (the
       account recovery flow) until its lock acquire times out. The CI-only
       recovery flake on 2c7de58 traced to exactly this contention. */
    if (st.mode !== 'syncBound') {
      return noteStatus('not-synced', { mode: st.mode || null });
    }
    const session = await getSession().catch(() => null);
    if (!session || !session.user || !session.user.id) {
      return noteStatus('signed-out');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await store.setState({ dirty: true }).catch(() => {});
      return noteStatus('offline');
    }
    if (st.accountId !== session.user.id) {
      return noteStatus('not-synced', { mode: st.mode || null });
    }
    const base = await store.getBase(session.user.id);
    if (!base || !base.section_hashes) {
      return noteStatus('no-base');
    }

    const local = collectSections(Store.data);
    const localHashes = await hashSections(local);
    const changed = {};
    const changedHashes = {};
    for (const key of Object.keys(local)) {
      if (base.section_hashes[key] !== localHashes[key]) {
        changed[key] = local[key];
        changedHashes[key] = localHashes[key];
      }
    }
    const hasChanges = Object.keys(changed).length > 0;
    if (!hasChanges && !opts.pull) {
      await store.setState({ dirty: false, last_checked_at: Date.now() }).catch(() => {});
      return noteStatus('up-to-date', { revision: base.revision });
    }

    noteStatus('syncing', { changed: Object.keys(changed) });
    let result;
    try {
      const client = await getClient();
      const resp = await client.rest.rpc('sync_progress', {
        p_base_revision: base.revision,
        p_changed_sections: hasChanges ? changed : {},
        p_changed_hashes: hasChanges ? changedHashes : {},
        p_base_hashes: base.section_hashes,
        p_client_id: deviceId,
        p_archive_all: false
      });
      if (resp.error) throw resp.error;
      result = resp.data;
    } catch (err) {
      return await onCycleError(err);
    }

    if (result && result.status === 'ok') {
      return await onOk(session.user.id, base, changed, changedHashes, result);
    }
    if (result && result.status === 'missing') {
      /* The row vanished externally. NEVER auto-create (blueprint 10):
         recovery is a deliberate UI decision. */
      await store
        .setState({ mode: 'migrationPending', lastErrorCode: 'missing-row' })
        .catch(() => {});
      return noteStatus('missing-row');
    }
    if (result && result.status === 'conflict') {
      return await onConflict(session.user.id, base, local, result);
    }
    return await onCycleError(new Error('unknown sync status: ' + String(result && result.status)));
  } finally {
    running = false;
    if (rerunRequested) {
      rerunRequested = false;
      if (started) cycle({ pull: true });
    }
  }
}

async function onOk(userId, base, changed, changedHashes, result) {
  /* Binding guard: the cycle captured the mode at its start, but the
     account can be unbound while the RPC is in flight - account deletion
     or sign-out clears the base and resets accountId. Never write a base
     for an account this device no longer belongs to, or an in-flight
     cycle would resurrect the binding the deletion flow just cleared. */
  const now = (await store.getState().catch(() => null)) || {};
  if (now.accountId !== userId) {
    return noteStatus('not-synced', { mode: now.mode || null });
  }
  const newSections = Object.assign({}, base.sections || {}, changed);
  const newHashes = Object.assign({}, base.section_hashes || {}, changedHashes);
  const serverHashes = result.section_hashes;
  if (serverHashes && typeof serverHashes === 'object') {
    /* the server's merged hash map is authoritative */
    for (const k of Object.keys(serverHashes)) newHashes[k] = serverHashes[k];
  }
  const revision = typeof result.revision === 'number' ? result.revision : base.revision;
  await store.setBase(userId, {
    revision,
    sections: newSections,
    section_hashes: newHashes
  });
  await store
    .setState({
      dirty: false,
      lastSyncAt: Date.now(),
      lastRevision: revision,
      lastErrorCode: null
    })
    .catch(() => {});
  conflictRetries = 0;
  backoffIdx = 0;
  return noteStatus('synced', { revision });
}

async function onConflict(userId, base, local, result) {
  /* Binding guard, same as onOk: the account can be unbound while the RPC
     was in flight (deletion, sign-out). Never merge-write for an account
     this device no longer belongs to. */
  const now = (await store.getState().catch(() => null)) || {};
  if (now.accountId !== userId) {
    return noteStatus('not-synced', { mode: now.mode || null });
  }
  if (conflictRetries >= MAX_RETRIES) {
    await store.setState({ lastErrorCode: 'conflict-limit' }).catch(() => {});
    return noteStatus('paused', { retries: conflictRetries });
  }
  conflictRetries++;

  const remote = Object.assign({}, base.sections || {}, result.changed_sections || {});
  const merged = mergeSections(base.sections || {}, local, remote, { now: Date.now() });
  if (!merged.ok) {
    /* A safety assertion failed: never apply a destructive merge (10.5).
       Back up, abort, surface - the cloud keeps its state. */
    await store
      .addBackup({
        user_id: userId,
        reason: 'merge-abort',
        payload: Store.exportBackup(),
        meta: { error: String(merged.error || '') }
      })
      .catch(() => {});
    await store.setState({ lastErrorCode: 'merge-abort' }).catch(() => {});
    return noteStatus('merge-abort', { error: String(merged.error || '') });
  }

  /* Pre-merge local backup: the merge may change local data. */
  await store
    .addBackup({
      user_id: userId,
      reason: 'pre-merge',
      payload: Store.exportBackup(),
      meta: { conflicts: (merged.conflicts || []).length }
    })
    .catch(() => {});

  /* Archive conflict records for the review UI. */
  for (const c of merged.conflicts || []) {
    await store
      .addConflict({
        user_id: userId,
        section: String(c.section || c.kind || 'unknown'),
        value: c
      })
      .catch(() => {});
  }

  /* Apply the merge locally (guarded swap). A section the merge produced
     no value for (undefined) must NOT overwrite local data - filter those
     out; replaceDataFromSync stays strict about everything it accepts.
     (The unfiltered version rejected whole patches containing one
     undefined section - caught by verify-sync-modules scenario 4b.) */
  const patch = {};
  for (const k of Object.keys(merged.merged || {})) {
    if (merged.merged[k] !== undefined) patch[k] = merged.merged[k];
  }
  const applied = Object.keys(patch).length ? await Store.replaceDataFromSync(patch) : false;
  if (!applied) {
    await store.setState({ lastErrorCode: 'merge-apply-failed' }).catch(() => {});
    return noteStatus('merge-abort', { error: 'replaceDataFromSync rejected the merged sections' });
  }

  /* Retry the push against the new server state (§11.4 step 6). */
  const postLocal = collectSections(Store.data);
  const postHashes = await hashSections(postLocal);
  const serverHashes =
    result.section_hashes && typeof result.section_hashes === 'object' ? result.section_hashes : {};
  const retryChanged = {};
  const retryHashes = {};
  for (const key of Object.keys(postLocal)) {
    if (serverHashes[key] !== postHashes[key]) {
      retryChanged[key] = postLocal[key];
      retryHashes[key] = postHashes[key];
    }
  }
  const newBase = {
    revision: typeof result.revision === 'number' ? result.revision : base.revision,
    section_hashes: serverHashes,
    sections: remote
  };
  await store.setBase(userId, newBase);

  /* Small jittered delay before the retry (blueprint 11.4). */
  await new Promise((r) => setTimeout(r, 150 + Math.random() * 250));

  try {
    const client = await getClient();
    const resp = await client.rest.rpc('sync_progress', {
      p_base_revision: newBase.revision,
      p_changed_sections: retryChanged,
      p_changed_hashes: retryHashes,
      p_base_hashes: newBase.section_hashes,
      p_client_id: deviceId,
      p_archive_all: false
    });
    if (resp.error) throw resp.error;
    const r2 = resp.data;
    if (r2 && r2.status === 'ok') {
      const rev = typeof r2.revision === 'number' ? r2.revision : newBase.revision;
      await store.setBase(userId, {
        revision: rev,
        sections: Object.assign({}, newBase.sections || {}, retryChanged),
        section_hashes: Object.assign(
          {},
          newBase.section_hashes || {},
          r2.section_hashes || retryHashes
        )
      });
      await store
        .setState({
          dirty: false,
          lastSyncAt: Date.now(),
          lastRevision: rev,
          lastErrorCode: null,
          mode: 'syncBound'
        })
        .catch(() => {});
      conflictRetries = 0;
      backoffIdx = 0;
      return noteStatus('synced', {
        revision: rev,
        mergedConflicts: (merged.conflicts || []).length
      });
    }
    if (r2 && r2.status === 'conflict') {
      return await onConflict(userId, newBase, postLocal, r2);
    }
    if (r2 && r2.status === 'missing') {
      await store
        .setState({ mode: 'migrationPending', lastErrorCode: 'missing-row' })
        .catch(() => {});
      return noteStatus('missing-row');
    }
    return await onCycleError(new Error('unknown sync status: ' + String(r2 && r2.status)));
  } catch (err) {
    return await onCycleError(err);
  }
}

async function onCycleError(err) {
  const wait = BACKOFF_MS[Math.min(backoffIdx, BACKOFF_MS.length - 1)];
  backoffIdx++;
  const message = String((err && err.message) || err).slice(0, 120);
  await store.setState({ dirty: true, lastErrorCode: message }).catch(() => {});
  noteStatus('error', { backoffMs: wait, message });
  clearTimeout(backoffTimer);
  backoffTimer = setTimeout(() => {
    backoffTimer = 0;
    if (started && isLeaseHolder()) cycle({ pull: true });
  }, wait);
  return 'error';
}

/* ---------- manual + pre-signout hooks ---------- */

/* "Sync now": a user-initiated retry clears the pause counters. */
export async function syncNow() {
  conflictRetries = 0;
  backoffIdx = 0;
  clearTimeout(backoffTimer);
  backoffTimer = 0;
  return cycle({ pull: true });
}

/* Blueprint 11.3: a bounded final flush before sign-out. Local data is
   never discarded; if the flush cannot finish in time the UI warns that
   unsynced changes remain and will sync next sign-in. */
export async function flushBeforeSignOut(timeoutMs = 5000) {
  let timer = 0;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ flushed: false, reason: 'timeout' }), timeoutMs);
  });
  const work = cycle({ pull: true }).then((status) => ({
    flushed: status === 'synced' || status === 'up-to-date',
    status
  }));
  const out = await Promise.race([work, timeout]);
  clearTimeout(timer);
  return out;
}
