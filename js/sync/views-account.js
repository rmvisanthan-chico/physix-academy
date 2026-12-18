/* PhysiX Academy — #/account view (Phase 4B Stage 3, dark build).
 *
 * DARK BUILD: the router only imports this module when
 * CLOUD_CONFIG.enabled is true; while the flag is off #/account renders
 * a static local-only page from views.js with zero network calls
 * (blueprint 19.3 step 2). Every auth call here also refuses on its own
 * while the flag is off, so a mistaken import cannot reach the network.
 *
 * What this view covers (blueprint 19.5):
 *   - signed out: Sign in / Create account / Forgot password tabs,
 *     generic error messages, 60s reset cooldown, password show toggle;
 *   - signed in: masked identity with reveal, sync status line
 *     (text + icon, never colour alone), Sync now, migration-pending
 *     note, sign out / sign out everywhere, and the recovery
 *     "set new password" form when the callback left its flag;
 *   - all user data rendered via textContent or esc() only.
 *
 * Stage 4/5 will extend this file with the migration preview dialog,
 * conflict review, backup/export and deletion UI.
 */
import { esc, toast } from '../utils.js';
import { App } from '../core.js';
import {
  cloudEnabled,
  getSession,
  signIn,
  signUp,
  signOut,
  requestPasswordReset,
  updatePassword,
  mapAuthError
} from './auth-client.js';
import { bootSync } from './boot.js';
import { syncNow, flushBeforeSignOut, getEngineSnapshot, onEngineStatus } from './sync-engine.js';
import * as store from './sync-store.js';

const MIN_PW = 12; /* blueprint 8: enforced client-side and in settings */
const RECOVERY_FLAG = 'physix-auth-flow';
const RESET_AT_KEY = 'physix-reset-at';
const RESET_COOLDOWN_MS = 60000; /* blueprint 8: 60-second reset cooldown */
let unsubStatus = null;
let cooldownTimer = 0;
let renderGen = 0; /* render generation: stale renders must not touch the DOM */

/* The SDK's auth methods RESOLVE with { error } on API failures - they
   do not throw (probe, 2026-12-18). Every call site must check the
   returned error or a failed sign-in silently renders as a success. */
function mustOk(result, what) {
  if (result && result.error) {
    const err = new Error(result.error.message || String(what));
    err.cause = result.error;
    throw err;
  }
  return result;
}

/* Seconds left on the reset cooldown (0 when free). */
function resetCoolingLeft() {
  const at = Number(window.sessionStorage.getItem(RESET_AT_KEY) || 0);
  if (!at) return 0;
  const left = Math.ceil((at + RESET_COOLDOWN_MS - Date.now()) / 1000);
  return left > 0 ? left : 0;
}

/* ---------- teardown between renders ---------- */

function cleanup() {
  if (unsubStatus) {
    unsubStatus();
    unsubStatus = null;
  }
  if (cooldownTimer) {
    clearInterval(cooldownTimer);
    cooldownTimer = 0;
  }
}

/* ---------- entry point ---------- */

export async function renderAccount() {
  const gen = ++renderGen;
  cleanup();
  App.el.innerHTML =
    '<div class="wrap wrap-narrow"><div class="card" style="padding:2rem;text-align:center">' +
    '<p class="muted" style="margin:0">Loading your account…</p></div></div>';

  /* The engine is nice-to-have for the view: a failed start must not
     brick the page, the status line simply shows a paused state. */
  try {
    await bootSync();
  } catch (e) {
    console.warn('[account] engine start failed', e);
  }
  if (gen !== renderGen) return; /* a newer render owns the DOM now */

  let session = null;
  try {
    session = await getSession();
  } catch (e) {
    /* offline or flag trouble: fall through to the signed-out forms */
  }
  if (gen !== renderGen) return;
  if (session) await renderSignedIn(session, gen);
  else renderSignedOut();
}

/* ---------- shared form helpers ---------- */

function field(id, label, type, opts = {}) {
  const extra = opts.minlength ? ` minlength="${opts.minlength}"` : '';
  const ac = opts.ac || 'off';
  return (
    '<div class="acct-field">' +
    `<label for="${id}">${esc(label)}</label>` +
    '<div class="acct-pw-row">' +
    `<input id="${id}" name="${id}" type="${type}" autocomplete="${ac}"` +
    ` maxlength="254"${extra} required />` +
    (opts.toggle
      ? ` <button type="button" class="acct-pw-toggle" data-target="${id}"` +
        ' aria-label="Show password" aria-pressed="false">Show</button>'
      : '') +
    '</div></div>'
  );
}

function errSlot(id) {
  return `<p class="acct-error" id="${id}" aria-live="polite" hidden></p>`;
}

function showErr(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

function clearErr(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = '';
  el.hidden = true;
}

/* Show/hide toggles for every password field in the view (19.5). */
function wireToggles(host) {
  host.querySelectorAll('.acct-pw-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById(btn.dataset.target);
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });
}

/* ---------- signed-out view ---------- */

function renderSignedOut() {
  App.el.innerHTML = `
  <div class="wrap wrap-narrow">
    <div class="page-head">
      <h1>Account</h1>
      <p class="sub">Accounts are optional. Everything already works without one —
        your progress saves itself in this browser. An account only adds
        cloud sync across your devices.</p>
    </div>

    <div class="card">
      <div class="acct-tabs" role="tablist" aria-label="Account options">
        <button type="button" role="tab" id="tab-signin" aria-selected="true" aria-controls="panel-signin">Sign in</button>
        <button type="button" role="tab" id="tab-signup" aria-selected="false" aria-controls="panel-signup" tabindex="-1">Create account</button>
        <button type="button" role="tab" id="tab-reset" aria-selected="false" aria-controls="panel-reset" tabindex="-1">Forgot password</button>
      </div>

      <div id="panel-signin" role="tabpanel" aria-labelledby="tab-signin">
        <form id="acct-signin" novalidate>
          ${field('acct-si-email', 'Email', 'email', { ac: 'email' })}
          ${field('acct-si-pw', 'Password', 'password', { ac: 'current-password', toggle: true })}
          ${errSlot('acct-si-err')}
          <button type="submit" class="btn btn-primary" id="acct-si-btn">Sign in</button>
        </form>
      </div>

      <div id="panel-signup" role="tabpanel" aria-labelledby="tab-signup" hidden>
        <form id="acct-signup" novalidate>
          ${field('acct-su-email', 'Email', 'email', { ac: 'email' })}
          ${field('acct-su-pw', 'Password', 'password', {
            ac: 'new-password',
            toggle: true,
            minlength: MIN_PW
          })}
          <p class="small muted" style="margin:-.4rem 0 .8rem">At least ${MIN_PW} characters.</p>
          ${errSlot('acct-su-err')}
          <button type="submit" class="btn btn-primary" id="acct-su-btn">Create account</button>
        </form>
      </div>

      <div id="panel-reset" role="tabpanel" aria-labelledby="tab-reset" hidden>
        <form id="acct-reset" novalidate>
          ${field('acct-rs-email', 'Email', 'email', { ac: 'email' })}
          ${errSlot('acct-rs-err')}
          <p class="small muted" style="margin:-.2rem 0 .8rem">We send the same message whether or not
            the address has an account, so nobody can probe who is registered.</p>
          <button type="submit" class="btn btn-primary" id="acct-rs-btn"${
            resetCoolingLeft() > 0 ? ' disabled' : ''
          }>${
            resetCoolingLeft() > 0 ? 'Wait ' + resetCoolingLeft() + 's' : 'Send reset link'
          }</button>
        </form>
      </div>
    </div>
  </div>`;

  const host = App.el;
  wireToggles(host);

  /* tab switching */
  const tabs = ['signin', 'signup', 'reset'];
  const selectTab = (name) => {
    tabs.forEach((t) => {
      const btn = document.getElementById('tab-' + t);
      const panel = document.getElementById('panel-' + t);
      const on = t === name;
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
    });
    const first = host.querySelector(`#panel-${name} input`);
    if (first) first.focus();
  };
  tabs.forEach((t) => {
    document.getElementById('tab-' + t).addEventListener('click', () => selectTab(t));
  });

  /* sign in */
  document.getElementById('acct-signin').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('acct-si-btn');
    btn.disabled = true;
    clearErr('acct-si-err');
    try {
      mustOk(
        await signIn({
          email: document.getElementById('acct-si-email').value.trim(),
          password: document.getElementById('acct-si-pw').value
        }),
        'sign-in'
      );
      toast('Signed in.');
      await renderAccount();
    } catch (e) {
      showErr('acct-si-err', mapAuthError(e));
      btn.disabled = false;
    }
  });

  /* sign up: ALWAYS the same inbox confirmation, registered or not
     (blueprint 8: reduces email probing) */
  document.getElementById('acct-signup').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = document.getElementById('acct-su-email').value.trim();
    const pw = document.getElementById('acct-su-pw').value;
    if (pw.length < MIN_PW) {
      showErr('acct-su-err', `Use at least ${MIN_PW} characters for the password.`);
      return;
    }
    const btn = document.getElementById('acct-su-btn');
    btn.disabled = true;
    clearErr('acct-su-err');
    try {
      /* the result error is deliberately ignored: the inbox confirmation
         is shown whether or not the address exists (blueprint 8), and a
         thrown transport error must not reveal anything either */
      await signUp({
        email,
        password: pw,
        emailRedirectTo: window.location.origin + '/auth-callback.html?flow=confirm'
      });
    } catch (e) {
      /* same generic confirmation either way */
    }
    document.getElementById('panel-signup').innerHTML =
      '<div class="acct-sent">' +
      '<p style="margin:0 0 .4rem"><b>Check your inbox</b> to confirm your email.</p>' +
      '<p class="small muted" style="margin:0">The link signs you in and brings you ' +
      'straight back here. If it does not arrive, check spam, or use a different ' +
      'address — nothing is lost by waiting.</p></div>';
  });

  /* reset: generic confirmation + 60s cooldown (blueprint 8). The
     timestamp lives in sessionStorage, so the cooldown survives
     re-renders and tab switches within this tab session; Supabase's own
     rate limits stay the backstop. */
  const rsBtn = document.getElementById('acct-rs-btn');
  if (resetCoolingLeft() > 0) {
    cooldownTimer = setInterval(() => {
      const left = resetCoolingLeft();
      if (left <= 0) {
        clearInterval(cooldownTimer);
        cooldownTimer = 0;
        if (rsBtn.isConnected) {
          rsBtn.disabled = false;
          rsBtn.textContent = 'Send reset link';
        }
        return;
      }
      if (rsBtn.isConnected) rsBtn.textContent = 'Wait ' + left + 's';
    }, 1000);
  }
  document.getElementById('acct-reset').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (resetCoolingLeft() > 0) return;
    const email = document.getElementById('acct-rs-email').value.trim();
    const btn = document.getElementById('acct-rs-btn');
    clearErr('acct-rs-err');
    btn.disabled = true;
    try {
      await requestPasswordReset(
        email,
        window.location.origin + '/auth-callback.html?flow=recovery'
      );
    } catch (e) {
      /* same reason as sign-up: identical message either way */
    }
    window.sessionStorage.setItem('physix-reset-at', String(Date.now()));
    document.getElementById('panel-reset').innerHTML =
      '<div class="acct-sent"><p style="margin:0">If that email has an account, ' +
      'a reset link is on its way. The link opens a page here to set a new ' +
      'password.</p></div>';
  });

  selectTab('signin');
}

/* ---------- signed-in view ---------- */

function maskEmail(email) {
  const at = String(email || '').indexOf('@');
  if (at <= 1) return 'your account';
  const name = email.slice(0, Math.min(2, at));
  const domain = email.slice(at);
  return name + '•••' + domain;
}

function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' h ago';
  return new Date(ts).toLocaleDateString();
}

/* Status line states (blueprint 19.5): text + icon, never colour alone. */
function statusLine(snap, st, base) {
  if (!navigator.onLine) return ['◌', 'Offline — everything stays saved on this device'];
  if (!snap || !snap.started) return ['◌', 'Sync is starting…'];
  if (snap.running) return ['↻', 'Syncing…'];
  if (st && st.lastErrorCode) return ['!', 'Sync paused — we retry automatically'];
  if (!base) return ['·', 'Not synced yet — your next change will upload'];
  if (st && st.dirty) return ['·', 'Changes pending — syncing shortly'];
  return ['✓', 'Synced' + (base.synced_at ? ' — last sync ' + ago(base.synced_at) : '')];
}

async function refreshStatusLine() {
  const el = document.getElementById('acct-status-line');
  if (!el) return; /* view replaced */
  let st = null;
  let base = null;
  try {
    st = await store.getState();
    if (st && st.accountId) base = await store.getBase(st.accountId);
  } catch (e) {
    /* IndexedDB hiccup: keep the previous line */
    return;
  }
  const [icon, text] = statusLine(getEngineSnapshot(), st, base);
  el.textContent = icon + '  ' + text;
}

async function renderSignedIn(session, gen) {
  const user = (session && session.user) || {};
  const email = String(user.email || '');

  let st = null;
  try {
    st = await store.getState();
  } catch (e) {
    /* first run: no state yet */
  }
  if (gen !== undefined && gen !== renderGen) return; /* stale render */
  const recovery = window.sessionStorage.getItem(RECOVERY_FLAG) === 'recovery';
  const migrationPending = st && st.mode === 'migrationPending';

  App.el.innerHTML = `
  <div class="wrap wrap-narrow">
    <div class="page-head">
      <h1>Account</h1>
      <p class="sub">Signed in. Your progress syncs to the cloud automatically;
        this page shows what is happening and gives you the controls.</p>
    </div>

    ${
      recovery
        ? `<div class="card acct-recovery" style="margin-bottom:1rem">
        <h3 style="margin-top:0">Set a new password</h3>
        <p class="small muted" style="margin-top:0">You arrived from a reset link.
          Choose a new password to finish.</p>
        <form id="acct-recover" novalidate>
          ${field('acct-rp-pw', 'New password', 'password', {
            ac: 'new-password',
            toggle: true,
            minlength: MIN_PW
          })}
          ${errSlot('acct-rp-err')}
          <button type="submit" class="btn btn-primary" id="acct-rp-btn">Update password</button>
        </form>
      </div>`
        : ''
    }

    ${
      migrationPending
        ? `<div class="card acct-note" style="margin-bottom:1rem">
        <p style="margin:0"><b>Cloud sync is not linked yet.</b>
          <span class="muted">Your progress stays safe on this device.
          Linking completes in an upcoming update — nothing you do in the
          meantime is lost.</span></p>
      </div>`
        : ''
    }

    <div class="card">
      <h3 style="margin-top:0">Identity</h3>
      <p style="margin:.2rem 0 .8rem">
        <span id="acct-email-masked">${esc(maskEmail(email))}</span>
        <button type="button" class="acct-link" id="acct-email-reveal" aria-pressed="false">Show</button>
      </p>

      <h3>Sync</h3>
      <p style="margin:.2rem 0 .8rem">
        <span id="acct-status-line" aria-live="polite">◌&nbsp; Loading…</span>
      </p>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap">
        <button type="button" class="btn" id="acct-sync-now">Sync now</button>
        <button type="button" class="btn" id="acct-signout">Sign out</button>
        <button type="button" class="btn btn-ghost" id="acct-signout-all">Sign out everywhere</button>
      </div>
      <p class="small muted" style="margin:.8rem 0 0">Signing out never touches the
        progress saved on this device.</p>
    </div>
  </div>`;

  const host = App.el;
  if (gen !== undefined && gen !== renderGen) return; /* stale render */

  /* masked identity with reveal (19.5) */
  const revealBtn = document.getElementById('acct-email-reveal');
  const maskedEl = document.getElementById('acct-email-masked');
  if (!revealBtn || !maskedEl) return;
  revealBtn.addEventListener('click', () => {
    const shown = revealBtn.getAttribute('aria-pressed') === 'true';
    maskedEl.textContent = shown ? maskEmail(email) : email || 'your account';
    revealBtn.textContent = shown ? 'Show' : 'Hide';
    revealBtn.setAttribute('aria-pressed', String(!shown));
  });

  /* live status line */
  await refreshStatusLine();
  if (gen !== undefined && gen !== renderGen) return; /* stale render */
  unsubStatus = onEngineStatus(() => refreshStatusLine());

  /* sync now */
  const syncBtn = document.getElementById('acct-sync-now');
  if (!syncBtn) return;
  syncBtn.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      await syncNow();
    } catch (e) {
      toast('Sync did not run. Your data is safe on this device.');
    }
    await refreshStatusLine();
    btn.disabled = false;
  });

  /* recovery form */
  const recForm = document.getElementById('acct-recover');
  if (recForm) {
    wireToggles(host);
    recForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pw = document.getElementById('acct-rp-pw').value;
      if (pw.length < MIN_PW) {
        showErr('acct-rp-err', `Use at least ${MIN_PW} characters.`);
        return;
      }
      const btn = document.getElementById('acct-rp-btn');
      btn.disabled = true;
      clearErr('acct-rp-err');
      try {
        mustOk(await updatePassword(pw), 'update-password');
        window.sessionStorage.removeItem(RECOVERY_FLAG);
        toast('Password updated.');
        await renderAccount();
      } catch (e) {
        showErr('acct-rp-err', mapAuthError(e));
        btn.disabled = false;
      }
    });
  }

  /* sign out (local / everywhere) */
  const outBtn = document.getElementById('acct-signout');
  const outAllBtn = document.getElementById('acct-signout-all');
  if (!outBtn || !outAllBtn) return;
  const doSignOut = async (everywhere) => {
    if (everywhere && !window.confirm('Sign out on ALL devices? This device signs out too.')) {
      return;
    }
    outBtn.disabled = true;
    outAllBtn.disabled = true;
    try {
      await flushBeforeSignOut();
    } catch (e) {
      /* a hung flush must not trap the user signed in */
    }
    try {
      mustOk(await signOut(everywhere ? 'global' : 'local'), 'sign-out');
      toast('Signed out. Your progress on this device is untouched.');
    } catch (e) {
      toast(mapAuthError(e));
    }
    await renderAccount();
  };
  outBtn.addEventListener('click', () => doSignOut(false));
  outAllBtn.addEventListener('click', () => doSignOut(true));
}

/* Defensive: the router checks the flag before importing this module,
   but a direct call must never reach the network while it is off. */
if (!cloudEnabled() && typeof window !== 'undefined') {
  console.warn('[account] views-account loaded while the cloud flag is off');
}
