/* PhysiX Academy — physix-sync IndexedDB layer (Phase 4B Stage 3).
 *
 * DARK BUILD: loaded only behind CLOUD_CONFIG.enabled (boot.js lazily
 * imports this when the flag is open; nothing else does). The database
 * never holds auth tokens, secrets or PII - only sync state, the
 * last-synced base snapshot, pre-action backups and conflict archives, all
 * of it the user's own data and regenerable from the cloud row.
 *
 * Stores (blueprint 19.2 / 11.2):
 *   state     - one device-level record: mode, binding, status, timestamps
 *   base      - one record PER USER (keyPath user_id): the last-synced
 *               sections, hashes and revision - the three-way merge base
 *   backups   - pre-action snapshots (migration, replace-cloud, reset):
 *               {id auto, user_id, timestamp, reason, payload, meta};
 *               newest BACKUP_KEEP are retained, older are pruned
 *   conflicts - archived divergent values awaiting user review
 *
 * IndexedDB discipline: a transaction auto-commits when it has no pending
 * requests, so no `await` ever sits between requests of one transaction -
 * dependent operations chain through request callbacks instead. Every
 * export returns a promise that rejects cleanly; nothing here throws
 * synchronously into caller code.
 */

export const DB_NAME = 'physix-sync';
export const DB_VERSION = 1;
export const BACKUP_KEEP = 5;
const STATE_ID = 'syncState';

let dbPromise = null;

export function openSyncDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('state')) {
        db.createObjectStore('state', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('base')) {
        db.createObjectStore('base', { keyPath: 'user_id' });
      }
      if (!db.objectStoreNames.contains('backups')) {
        db.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('conflicts')) {
        db.createObjectStore('conflicts', { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('physix-sync blocked by another open connection'));
  }).catch((err) => {
    dbPromise = null; /* a failed open must not poison later retries */
    throw err;
  });
  return dbPromise;
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- state ---------- */

export async function getState() {
  const db = await openSyncDb();
  const tx = db.transaction('state', 'readonly');
  const row = await reqPromise(tx.objectStore('state').get(STATE_ID));
  await txDone(tx);
  return row || null;
}

export async function setState(patch) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('state', 'readwrite');
    const store = tx.objectStore('state');
    const getReq = store.get(STATE_ID);
    getReq.onsuccess = () => {
      const existing = getReq.result || { id: STATE_ID };
      store.put(Object.assign({}, existing, patch, { id: STATE_ID, updated_at: Date.now() }));
    };
    getReq.onerror = () => reject(getReq.error);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- base (the three-way merge base, one record per user) ---------- */

export async function getBase(userId) {
  const db = await openSyncDb();
  const tx = db.transaction('base', 'readonly');
  const row = await reqPromise(tx.objectStore('base').get(userId));
  await txDone(tx);
  return row || null;
}

export async function setBase(userId, { revision, sections, section_hashes }) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('base', 'readwrite');
    tx.objectStore('base').put({
      user_id: userId,
      revision,
      sections,
      section_hashes,
      synced_at: Date.now()
    });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearBase(userId) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('base', 'readwrite');
    tx.objectStore('base').delete(userId);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- backups (pre-action snapshots, newest 5 kept) ---------- */

export async function listBackups() {
  const db = await openSyncDb();
  const tx = db.transaction('backups', 'readonly');
  const all = (await reqPromise(tx.objectStore('backups').getAll())) || [];
  await txDone(tx);
  return all.sort((a, b) => b.timestamp - a.timestamp);
}

export async function addBackup({ user_id, reason, payload, meta }) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('backups', 'readwrite');
    tx.objectStore('backups').add({
      user_id,
      timestamp: Date.now(),
      reason,
      payload,
      meta: meta || null
    });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
  await pruneBackups();
}

async function pruneBackups() {
  const all = await listBackups();
  if (all.length <= BACKUP_KEEP) return;
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('backups', 'readwrite');
    const store = tx.objectStore('backups');
    for (const b of all.slice(BACKUP_KEEP)) store.delete(b.id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getBackup(id) {
  const db = await openSyncDb();
  const tx = db.transaction('backups', 'readonly');
  const row = await reqPromise(tx.objectStore('backups').get(id));
  await txDone(tx);
  return row || null;
}

export async function clearBackups() {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('backups', 'readwrite');
    tx.objectStore('backups').clear();
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- conflicts (archived divergent values awaiting review) ---------- */

export async function addConflict({ user_id, section, value }) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('conflicts', 'readwrite');
    tx.objectStore('conflicts').add({
      user_id,
      section,
      value,
      created_at: Date.now()
    });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listConflicts(userId) {
  const db = await openSyncDb();
  const tx = db.transaction('conflicts', 'readonly');
  const all = (await reqPromise(tx.objectStore('conflicts').getAll())) || [];
  await txDone(tx);
  return all
    .filter((c) => (userId === undefined ? true : c.user_id === userId))
    .sort((a, b) => b.created_at - a.created_at);
}

export async function deleteConflict(id) {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('conflicts', 'readwrite');
    tx.objectStore('conflicts').delete(id);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- wipe + introspection ---------- */

/* The "also erase local" flow (blueprint 8.4 step 6) clears this database
   entirely; account deletion must leave no cloud-bound residue behind. */
export async function clearAllSyncData() {
  const db = await openSyncDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['state', 'base', 'backups', 'conflicts'], 'readwrite');
    for (const name of ['state', 'base', 'backups', 'conflicts']) {
      tx.objectStore(name).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function syncDbInfo() {
  const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
  const present = dbs.some((d) => d.name === DB_NAME);
  if (!present) return { present: false, stores: null };
  const db = await openSyncDb();
  const counts = {};
  for (const name of ['state', 'base', 'backups', 'conflicts']) {
    const tx = db.transaction(name, 'readonly');
    counts[name] = (await reqPromise(tx.objectStore(name).count())) || 0;
    await txDone(tx);
  }
  return { present: true, version: db.version, stores: counts };
}
