/* Unit tests for js/cloud-config.js — the dark-build guard.
 *
 * These exist so an accidental flip of `enabled` (or a pasted secret) cannot
 * ride through a merge: while accounts are not launched the flag must be
 * false and frozen, the shape must hold, and only the public hosted-project
 * values may appear (blueprint 9.1/19.1).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLOUD_CONFIG } from '../../js/cloud-config.js';

test('the cloud flag is off and frozen', () => {
  assert.equal(CLOUD_CONFIG.enabled, false);
  assert.ok(Object.isFrozen(CLOUD_CONFIG));
});

test('config holds only the public hosted-project values', () => {
  assert.deepEqual(Object.keys(CLOUD_CONFIG).sort(), [
    'enabled',
    'supabasePublishableKey',
    'supabaseUrl'
  ]);
  assert.equal(CLOUD_CONFIG.supabaseUrl, 'https://mnxwdipqtbjklgcjrqke.supabase.co');
  assert.match(CLOUD_CONFIG.supabasePublishableKey, /^sb_publishable_[A-Za-z0-9_-]{20,}$/);
  assert.ok(!CLOUD_CONFIG.supabasePublishableKey.startsWith('sb_secret_'));
});

test('the flag cannot be mutated by a stray assignment', () => {
  /* non-strict mode: silent no-op; strict mode (all repo modules): throws */
  assert.throws(() => {
    'use strict';
    CLOUD_CONFIG.enabled = true;
  }, TypeError);
});
