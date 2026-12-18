/* PhysiX Academy — cloud feature flag (Phase 4B).
 *
 * Public values only: the publishable key is designed to be public and is
 * constrained by RLS; the secret key never appears in this file or anywhere
 * in the repo (blueprint 9.1).
 *
 * DARK BUILD: `enabled` stays false until a project exists (4B-D2/D5) and
 * the owner opens accounts (4B-D13). While false:
 *   - no module imports js/vendor/supabase/ or js/sync/auth-client.js,
 *   - no account UI or navigation entry appears,
 *   - no network call to any cloud origin happens,
 *   - app behaviour matches Phase 4A exactly.
 *
 * Values are updated in a dedicated owner-approved commit only. The unit
 * suite asserts this flag is false and frozen (tests/unit/cloud-config.test)
 * so an accidental flip cannot ride through a merge.
 */
export const CLOUD_CONFIG = Object.freeze({
  enabled: false,
  supabaseUrl: '',
  supabasePublishableKey: ''
});

export default CLOUD_CONFIG;
