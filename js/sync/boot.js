/* PhysiX Academy — cloud boot entry (Phase 4B Stage 3, dark build).
 *
 * DARK BUILD: this module is only ever imported while
 * CLOUD_CONFIG.enabled is true (the #/account route checks the flag
 * before importing anything from js/sync/). While the flag is off no
 * page load reaches this file, so no extra request is made and app
 * behaviour matches Phase 4A exactly (blueprint 19.3, 19.6).
 *
 * Responsibilities (blueprint 19.3 step 3):
 *   - start the sync engine at most once per page load, sharing one
 *     promise so concurrent callers do not double-start it;
 *   - a failed start clears the cache so a later attempt can retry;
 *   - refuse to do anything while the flag is off.
 */
import { cloudEnabled } from './auth-client.js';

let bootPromise = null;

/* Resolves to the running engine module, or null when the cloud flag is
   off. Never throws for the flag-off case; a real start failure rejects
   so callers can decide how visible to make it. */
export function bootSync() {
  if (!cloudEnabled()) return Promise.resolve(null);
  if (!bootPromise) {
    bootPromise = (async () => {
      const eng = await import('./sync-engine.js');
      await eng.startEngine();
      return eng;
    })().catch((err) => {
      bootPromise = null; /* a failed start must not poison later retries */
      throw err;
    });
  }
  return bootPromise;
}

/* Test/teardown hook: drop the cached boot promise. */
export function resetBootCache() {
  bootPromise = null;
}
