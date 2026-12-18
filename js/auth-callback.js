/* PhysiX Academy — analytics-free PKCE callback (Phase 4B, blueprint
 * 8.4 / 19.4). Loaded ONLY by auth-callback.html, which carries no
 * analytics and no third-party scripts, so the single-use PKCE code in
 * the query string can never reach an analytics page URL.
 *
 * DARK BUILD: while CLOUD_CONFIG.enabled is false no project can send
 * email links for this page, and exchangeCodeForSession refuses to run
 * (auth-client throws 'cloud disabled'), so even a hand-crafted URL
 * lands on the friendly error path without a single network call.
 *
 * Flow (blueprint 19.4):
 *   1. path guard - only /auth-callback.html may process codes;
 *   2. read `code` + `flow` (confirm|recovery), then IMMEDIATELY strip
 *      the query string from the URL and history;
 *   3. exchange the code for a session via the SDK (manual PKCE, the
 *      client runs with detectSessionInUrl:false);
 *   4. recovery links set a one-time sessionStorage flag the account
 *      view turns into a "set new password" form;
 *   5. location.replace('/#/account') - the code never stays in the
 *      address bar, history or a Referer header.
 */
import { exchangeCodeForSession, mapAuthError } from './sync/auth-client.js';

const statusEl = document.getElementById('cb-status');
const errEl = document.getElementById('cb-error');
const backEl = document.getElementById('cb-back');

function show(status, err) {
  statusEl.textContent = status;
  if (err) {
    errEl.textContent = err;
    errEl.hidden = false;
    backEl.hidden = false;
  }
}

if (!/\/auth-callback\.html$/.test(window.location.pathname)) {
  /* Not this page's job: nothing else may ever handle a PKCE code. */
  show('This page cannot process sign-in links.', null);
} else {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const flow = params.get('flow');

  /* Strip before any await: the code must not outlive this tick in the
     URL, history stack or any request this page might make. */
  if (params.toString()) {
    window.history.replaceState(null, '', window.location.pathname);
  }

  (async () => {
    if (!code || (flow !== null && flow !== 'confirm' && flow !== 'recovery')) {
      show(
        'That link is not valid or has already been used.',
        'Open the account page and request a fresh link.'
      );
      return;
    }
    try {
      /* The SDK RESOLVES with { error } on exchange failures - it does
         not throw for them (probe, 2026-12-18). Checking only for a
         throw would treat a failed exchange as a success. */
      const result = await exchangeCodeForSession(code);
      if (result && result.error) throw result.error;
      if (flow === 'recovery') {
        window.sessionStorage.setItem('physix-auth-flow', 'recovery');
      }
      show('Signed in. Taking you to your account…', null);
      window.location.replace('/#/account');
    } catch (e) {
      /* mapAuthError keeps SDK detail, any email echo and tokens out of
         the DOM - only generic strings are ever rendered here. */
      show('That link could not be completed. It may have expired.', mapAuthError(e));
    }
  })();
}
