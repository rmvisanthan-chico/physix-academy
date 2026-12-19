/* PhysiX Academy — cloud feature flag (Phase 4B).
 *
 * Public values only: the publishable key is designed to be public and is
 * constrained by RLS; the secret key never appears in this file or anywhere
 * in the repo (blueprint 9.1).
 *
 * The hosted project is live and verified (2026-12-19). The switch stays off
 * (`enabled: false`) until the owner-approved launch commit flips it after the
 * pre-launch gates (D4 SMTP, legal publish, D8/D13). While false:
 *   - no module imports js/vendor/supabase/ or js/sync/auth-client.js,
 *   - no account UI or navigation entry appears,
 *   - no network call to any cloud origin happens,
 *   - app behaviour matches Phase 4A exactly.
 *
 * Values are updated in a dedicated owner-approved commit only. The unit
 * suite (tests/unit/cloud-config.test.mjs) pins the shape, the public values
 * and the off flag while launch is pending, so an accidental flip cannot
 * ride through a merge.
 */
export const CLOUD_CONFIG = Object.freeze({
  enabled: false,
  supabaseUrl: 'https://mnxwdipqtbjklgcjrqke.supabase.co',
  supabasePublishableKey: 'sb_publishable_pYSlZFYmRKr-70yzjMLltw_AeSdP5Rc'
});

export default CLOUD_CONFIG;
