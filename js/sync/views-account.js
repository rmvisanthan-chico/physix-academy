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
import { esc, toast, Store } from '../utils.js';
import { App } from '../core.js';
import {
  cloudEnabled,
  getSession,
  signIn,
  signUp,
  signOut,
  requestPasswordReset,
  updatePassword,
  mapAuthError,
  getCloudProgress,
  getCloudRevisions,
  deleteAccount,
  getClient
} from './auth-client.js';
import { bootSync } from './boot.js';
import { syncNow, flushBeforeSignOut, getEngineSnapshot, onEngineStatus } from './sync-engine.js';
import * as store from './sync-store.js';
import { collectSections, hashSections, canonicalize, isSectionKey } from './sync-schema.js';
import { mergeSections } from './merge.js';

const MIN_PW = 12; /* blueprint 8: enforced client-side and in settings */
const RECOVERY_FLAG = 'physix-auth-flow';
const RESET_AT_KEY = 'physix-reset-at';
const RESET_COOLDOWN_MS = 60000; /* blueprint 8: 60-second reset cooldown */
let unsubStatus = null;
let cooldownTimer = 0;
let renderGen = 0; /* render generation: stale renders must not touch the DOM */
let migrationBusy = false; /* a migration RPC is in flight: no Escape, no clicks */
let migrationAutoOpened = false; /* the dialog auto-opens at most once per page load */
let migrationClose = null; /* close fn of the open dialog, if any */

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
  /* A re-render (sign-in, sign-out, route change) must not leave the
     migration dialog orphaned on top of the new view. */
  if (migrationClose && !migrationBusy) {
    const close = migrationClose;
    migrationClose = null;
    close();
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
  /* The conflict badge reads Store.data (not IndexedDB), so refresh it
     first - a merge that archives new conflicts updates the number even
     if the status line's IndexedDB read hiccups. */
  refreshConflictBadge();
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
  const accountId = user.id || null;

  let st = null;
  try {
    st = await store.getState();
  } catch (e) {
    /* first run: no state yet */
  }
  /* The engine's bindAccount writes mode= migrationPending asynchronously
     after the sign-in event, so reading st.mode alone races the render.
     Derive "needs migration" from the race-free facts instead: signed in,
     no cloud base for THIS account, and no explicit local-only / bound
     decision yet. The session carries the user id, so no dependence on
     st.accountId (also written by bindAccount). */
  let base = null;
  if (accountId) {
    try {
      base = await store.getBase(accountId);
    } catch (e) {
      base = null;
    }
  }
  if (gen !== undefined && gen !== renderGen) return; /* stale render */
  const recovery = window.sessionStorage.getItem(RECOVERY_FLAG) === 'recovery';
  const mode = st && st.mode;
  const migrationPending =
    !!accountId && !base && mode !== 'localWithAccount' && mode !== 'syncBound';
  const localWithAccount = mode === 'localWithAccount';
  const conflictCount = unresolvedConflicts().length;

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
      migrationPending || localWithAccount
        ? `<div class="card acct-note" style="margin-bottom:1rem">
        <p style="margin:0 0 .6rem"><b>${
          migrationPending
            ? 'Cloud sync is not set up on this account yet.'
            : 'You are using this device without cloud sync.'
        }</b></p>
        <p class="small muted" style="margin:0 0 .7rem">${
          migrationPending
            ? 'Your progress stays safe on this device. Setting up takes one preview and one confirm - nothing uploads before you agree.'
            : 'Everything keeps saving on this device. You can link cloud sync whenever you like.'
        }</p>
        <button type="button" class="btn btn-primary" id="${
          migrationPending ? 'acct-mig-setup' : 'acct-mig-enable'
        }">${migrationPending ? 'Set up cloud sync…' : 'Enable cloud sync…'}</button>
      </div>`
        : ''
    }

    <div class="card acct-note" id="acct-conflicts-card" style="margin-bottom:1rem"${
      conflictCount === 0 ? ' hidden' : ''
    }>
      <p style="margin:0 0 .6rem"><b>Action needed: review
        <span id="acct-conflict-count">${conflictCount}</span> conflict<span
        id="acct-conflict-noun">${conflictCount === 1 ? '' : 's'}</span>.</b></p>
      <p class="small muted" style="margin:0 0 .7rem">Some values changed on two devices at
        once. Both versions are kept until you choose - nothing is lost.</p>
      <button type="button" class="btn btn-primary" id="acct-conflicts-open">Review conflicts</button>
    </div>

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

    <div class="card" style="margin-top:1rem">
      <h3 style="margin-top:0">Your data</h3>
      <p class="small muted" style="margin:.2rem 0 .8rem">Download a copy of your
        progress. The account export also includes your cloud snapshot and
        revision archive. Downloading never uploads or shares anything.</p>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap">
        <button type="button" class="btn" id="acct-export-progress">Progress backup (.json)</button>
        <button type="button" class="btn" id="acct-export-account">Account data export (.json)</button>
      </div>
      <p class="small muted" id="acct-export-msg" aria-live="polite" style="margin:.6rem 0 0"></p>
    </div>

    <div class="card acct-danger" style="margin-top:1rem">
      <h3 style="margin-top:0">Danger zone</h3>
      <p class="small muted" style="margin:.2rem 0 .8rem">Deleting your cloud account
        removes your login and all cloud data permanently. Your progress on this
        device is kept unless you choose to erase it.</p>
      <button type="button" class="btn" id="acct-delete-open"
        style="border-color:var(--bad);color:var(--bad)">Delete cloud account…</button>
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

  /* migration card: the explicit entry points back into the preview
     (blueprint 6.4: SignedInLocalOnly -> SyncBound is always explicit). */
  const migBtn =
    document.getElementById('acct-mig-setup') || document.getElementById('acct-mig-enable');
  if (migBtn) {
    migBtn.addEventListener('click', () => openMigrationDialogFlow(migBtn));
  }

  /* conflict review entry (12.4) */
  const confBtn = document.getElementById('acct-conflicts-open');
  if (confBtn) {
    confBtn.addEventListener('click', () => openConflictReview(confBtn));
  }

  /* data export (14.1) */
  const expProgress = document.getElementById('acct-export-progress');
  const expAccount = document.getElementById('acct-export-account');
  if (expProgress) expProgress.addEventListener('click', () => exportProgressBackup());
  if (expAccount) expAccount.addEventListener('click', () => exportAccountData());

  /* account deletion (14.2) */
  const delOpen = document.getElementById('acct-delete-open');
  if (delOpen) {
    delOpen.addEventListener('click', () => openDeleteDialog(delOpen));
  }

  /* 19.3 step 4: a fresh sign-in with no cloud binding opens the preview
     once per page load; declining or closing leaves the card above. */
  if (migrationPending && !migrationAutoOpened) {
    migrationAutoOpened = true;
    openMigrationDialogFlow(null);
  }
}

/* ---------- migration preview and confirm (blueprint 10) ---------- */

/* "Meaningful" local progress for the decision matrix (10.3): any real
   learning signal at all. Used only to pick which options to show - the
   user always decides. */
function hasMeaningfulLocalProgress(secs) {
  const completed = Object.keys(secs.completed || {}).length;
  const solved = Number(secs.solved) || 0;
  const notes = Object.keys(secs.notes || {}).length;
  const questions = Array.isArray(secs.quiz && secs.quiz.history) ? secs.quiz.history.length : 0;
  return completed > 0 || solved > 0 || notes > 0 || questions > 0;
}

function migrationSummaryLines(secs) {
  const s = secs || {};
  return [
    ['Lessons completed', Object.keys(s.completed || {}).length],
    ['Questions answered', Array.isArray(s.quiz && s.quiz.history) ? s.quiz.history.length : 0],
    ['Notes', Object.keys(s.notes || {}).length],
    ['Problems solved', Number(s.solved) || 0]
  ];
}

/* A trial merge powers the "what happens" preview (10.2): per-section
   outcomes in words, counts only - never raw note or lab text. */
function mergePreviewLines(L0, R0sections) {
  const trial = mergeSections(null, L0, R0sections || {}, { now: Date.now() });
  const lines = [];
  if (!trial.ok) {
    return [{ text: 'A merge could not be computed - choose another option.', conflict: true }];
  }
  const canon = (v) => canonicalize(v === undefined ? null : v);
  for (const k of Object.keys(trial.merged || {})) {
    const mv = trial.merged[k];
    if (mv === undefined) continue;
    const lv = L0[k];
    const rv = (R0sections || {})[k];
    const ls = canon(lv);
    const rs = canon(rv);
    if (ls === rs) continue; /* identical on both sides: nothing to say */
    const ms = canon(mv);
    if (ms === ls) lines.push({ text: k + ': keeps this device\u2019s value', conflict: false });
    else if (ms === rs) lines.push({ text: k + ': takes the cloud value', conflict: false });
    else lines.push({ text: k + ': merges both sides', conflict: false });
  }
  const conflicts = (trial.conflicts || []).length;
  if (conflicts > 0) {
    lines.push({
      text:
        conflicts +
        ' value' +
        (conflicts === 1 ? '' : 's') +
        ' conflict' +
        (conflicts === 1 ? '' : 's') +
        ' - archived for review, nothing discarded',
      conflict: true
    });
  }
  if (!lines.length)
    lines.push({ text: 'Both sides already match - nothing to merge.', conflict: false });
  return lines;
}

function buildMigrationHtml(ctx) {
  const { L0, R0 } = ctx;
  const cloudHas = !!R0;
  const localMeaningful = hasMeaningfulLocalProgress(L0);

  const col = (title, secs, meta) =>
    '<div class="acct-mig-col"><h4>' +
    esc(title) +
    '</h4><ul class="acct-mig-list">' +
    migrationSummaryLines(secs)
      .map((row) => '<li><span>' + esc(row[0]) + '</span><b>' + Number(row[1]) + '</b></li>')
      .join('') +
    '</ul>' +
    (meta ? '<p class="small muted" style="margin:.4rem 0 0">' + esc(meta) + '</p>' : '') +
    '</div>';

  const cloudMeta = cloudHas
    ? 'Revision ' +
      Number(R0.revision) +
      (R0.updated_at ? ' - updated ' + String(R0.updated_at).slice(0, 10) : '')
    : null;

  let preview =
    '<div class="acct-mig-cols">' +
    col('This device', L0, null) +
    col(
      cloudHas ? 'Your cloud account' : 'Your cloud account',
      cloudHas ? R0.sections : {},
      cloudMeta
    ) +
    '</div>';
  if (!cloudHas) {
    preview +=
      '<p class="small muted" style="margin:.6rem 0 0">Your cloud account has no progress ' +
      'row yet - uploading simply creates it.</p>';
  } else if (localMeaningful) {
    const lines = mergePreviewLines(L0, R0.sections || {});
    preview +=
      '<div class="acct-mig-merge"><h4>If you choose Merge</h4><ul class="acct-mig-list">' +
      lines
        .map(
          (l) =>
            '<li class="' +
            (l.conflict ? 'acct-mig-conflict' : '') +
            '"><span>' +
            esc(l.text) +
            '</span></li>'
        )
        .join('') +
      '</ul></div>';
  }

  /* Decision matrix (10.3): explicit choices, sensible defaults, nothing
     executes without its own button. */
  let options;
  if (!cloudHas) {
    options = localMeaningful
      ? [
          { id: 'upload', label: 'Upload this device to my account', primary: true },
          { id: 'not-now', label: 'Not now - stay local-only' }
        ]
      : [{ id: 'not-now', label: 'Not now - nothing to sync yet', primary: true }];
  } else if (localMeaningful) {
    options = [
      { id: 'merge', label: 'Merge this device with the cloud (recommended)', primary: true },
      { id: 'use-cloud', label: 'Use the cloud progress on this device' },
      { id: 'replace', label: 'Replace the cloud with this device' },
      { id: 'not-now', label: 'Not now' }
    ];
  } else {
    options = [
      { id: 'use-cloud', label: 'Use the cloud progress on this device', primary: true },
      { id: 'merge', label: 'Merge' },
      { id: 'not-now', label: 'Not now' }
    ];
  }

  ctx.optionsHtml = options
    .map(
      (o) =>
        '<button type="button" class="btn ' +
        (o.primary ? 'btn-primary' : '') +
        '" data-mig-choice="' +
        esc(o.id) +
        '" id="acct-mig-' +
        esc(o.id) +
        '">' +
        esc(o.label) +
        '</button>'
    )
    .join('');
  ctx.previewHtml = preview;
  return ctx;
}

/* Modal dialog with the 19.5 guarantees: focus trap, Escape closes
   (unless a migration RPC is in flight), focus restored to the trigger,
   labelled for screen readers. Lives on document.body so a view
   re-render cannot destroy it mid-flow. */
function openMigrationDialog(ctx, trigger) {
  if (migrationClose) {
    const old = migrationClose;
    migrationClose = null;
    old();
  }
  migrationBusy = false;
  const bd = document.createElement('div');
  bd.className = 'acct-dialog-backdrop';
  bd.id = 'acct-mig-backdrop';
  bd.innerHTML =
    '<div class="acct-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-mig-title">' +
    '<h3 id="acct-mig-title">Set up cloud sync</h3>' +
    '<div id="acct-mig-body">' +
    ctx.previewHtml +
    '</div>' +
    '<div class="acct-dialog-actions" id="acct-mig-actions">' +
    ctx.optionsHtml +
    '</div>' +
    '<p class="acct-error" id="acct-mig-err" aria-live="polite" hidden></p>' +
    '</div>';
  document.body.appendChild(bd);

  const prevFocus = trigger && trigger.focus ? trigger : null;
  const onHash = () => {
    if (!String(window.location.hash || '').startsWith('#/account') && migrationClose) {
      const close = migrationClose;
      migrationClose = null;
      close();
    }
  };
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('hashchange', onHash);
    bd.remove();
    if (migrationClose === close) migrationClose = null;
    if (prevFocus) prevFocus.focus();
  };
  function onKey(e) {
    if (e.key === 'Escape') {
      if (migrationBusy) return; /* a destructive request is in flight */
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(
      bd.querySelectorAll('button, [href], input, select, textarea')
    ).filter((el) => !el.disabled);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('hashchange', onHash);
  migrationClose = close;

  bd.querySelectorAll('[data-mig-choice]').forEach((btn) => {
    btn.addEventListener('click', () => runMigration(btn.dataset.migChoice, ctx));
  });
  const firstBtn = bd.querySelector('button:not([disabled])');
  if (firstBtn) firstBtn.focus();
  return close;
}

/* Fetch the cloud row, build the preview, open the dialog. An offline or
   failed fetch changes nothing (10.4 step 2): the user simply hears why. */
async function openMigrationDialogFlow(trigger) {
  /* Never rejects: the auto-open call site is fire-and-forget, and a
     rejected promise there would surface as an unhandled rejection. */
  try {
    const session = await getSession().catch(() => null);
    if (!session || !session.user) return;
    const accountId = session.user.id;
    const L0 = collectSections(Store.data);
    const L0hashes = await hashSections(L0);
    const st = (await store.getState().catch(() => null)) || {};
    const deviceId = st.deviceId || 'dev-' + Date.now().toString(36);

    const { row, error } = await getCloudProgress();
    if (error) {
      toast('Could not reach your cloud progress. Nothing was changed.');
      return;
    }
    const ctx = buildMigrationHtml({ L0, L0hashes, R0: row, accountId, deviceId });
    openMigrationDialog(ctx, trigger);
  } catch (e) {
    console.warn('[migration] could not open the preview', e);
    toast('Could not open the cloud sync preview. Nothing was changed.');
  }
}

/* Execute the confirmed choice (10.4): backup first, then the action,
   validate, and only on success bind the device. Any failure restores
   local data from the backup taken at the start and leaves the cloud at
   its last revision. */
async function runMigration(choice, ctx) {
  const bd = document.getElementById('acct-mig-backdrop');
  if (!bd) return;
  const errEl = document.getElementById('acct-mig-err');
  const setBusy = (on) => {
    migrationBusy = on;
    bd.querySelectorAll('button').forEach((b) => {
      b.disabled = on;
    });
  };
  const fail = (msg) => {
    migrationBusy = false;
    bd.querySelectorAll('[data-mig-choice]').forEach((b) => {
      b.disabled = false;
    });
    if (errEl) {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  };
  setBusy(true);
  if (errEl) errEl.hidden = true;

  let localTouched = false;
  try {
    if (choice === 'not-now') {
      /* Explicit decline: local-only, zero cloud writes (10.3). */
      await store.setState({ mode: 'localWithAccount' });
      if (migrationClose) {
        const close = migrationClose;
        migrationClose = null;
        close();
      }
      toast('Staying local-only. Nothing was uploaded.');
      await renderAccount();
      return;
    }

    /* 10.4 step 4a: a local backup before ANY migration action. */
    await store.addBackup({
      user_id: ctx.accountId,
      reason: 'pre-migration-' + choice,
      payload: Store.exportBackup(),
      meta: { at: Date.now() }
    });

    const client = await getClient();

    if (choice === 'upload') {
      const { data, error } = await client.rest.rpc('create_progress', {
        p_sections: ctx.L0,
        p_section_hashes: ctx.L0hashes,
        p_client_id: ctx.deviceId
      });
      if (error) throw error;
      if (!data || data.status !== 'created') {
        throw new Error(
          'the cloud already has progress for this account - reopen the preview to merge it'
        );
      }
      await store.setBase(ctx.accountId, {
        revision: 1,
        sections: ctx.L0,
        section_hashes: ctx.L0hashes
      });
    } else if (choice === 'merge') {
      const merged = mergeSections(null, ctx.L0, ctx.R0.sections || {}, { now: Date.now() });
      if (!merged.ok) throw new Error(String(merged.error || 'the merge failed'));
      for (const c of merged.conflicts || []) {
        await store
          .addConflict({
            user_id: ctx.accountId,
            section: String(c.section || c.kind || 'unknown'),
            value: c
          })
          .catch(() => {});
      }
      const patch = {};
      for (const k of Object.keys(merged.merged || {})) {
        if (merged.merged[k] !== undefined) patch[k] = merged.merged[k];
      }
      const applied = Object.keys(patch).length ? await Store.replaceDataFromSync(patch) : true;
      if (!applied) throw new Error('the merged data was rejected by the local store');
      localTouched = true;

      /* Push only what differs from the cloud copy (11.5: small payloads). */
      const mergedHashes = await hashSections(merged.merged);
      const cloudHashes = (ctx.R0 && ctx.R0.section_hashes) || {};
      const changed = {};
      const changedHashes = {};
      for (const k of Object.keys(merged.merged)) {
        if (mergedHashes[k] !== cloudHashes[k]) {
          changed[k] = merged.merged[k];
          changedHashes[k] = mergedHashes[k];
        }
      }
      let revision = ctx.R0.revision;
      if (Object.keys(changed).length) {
        const { data, error } = await client.rest.rpc('sync_progress', {
          p_base_revision: ctx.R0.revision,
          p_changed_sections: changed,
          p_changed_hashes: changedHashes,
          p_base_hashes: ctx.R0.section_hashes,
          p_client_id: ctx.deviceId,
          p_archive_all: false
        });
        if (error) throw error;
        if (!data || data.status !== 'ok') {
          throw new Error(
            'the cloud rejected the merge: ' + String((data && data.status) || 'unknown')
          );
        }
        if (typeof data.revision === 'number') revision = data.revision;
      }
      await store.setBase(ctx.accountId, {
        revision,
        sections: merged.merged,
        section_hashes: mergedHashes
      });
    } else if (choice === 'use-cloud') {
      const patch = {};
      const sections = (ctx.R0 && ctx.R0.sections) || {};
      for (const k of Object.keys(sections)) {
        if (sections[k] !== undefined) patch[k] = sections[k];
      }
      const applied = Object.keys(patch).length ? await Store.replaceDataFromSync(patch) : true;
      if (!applied) throw new Error('the cloud data was rejected by the local store');
      localTouched = true;
      await store.setBase(ctx.accountId, {
        revision: ctx.R0.revision,
        sections: ctx.R0.sections,
        section_hashes: ctx.R0.section_hashes
      });
    } else if (choice === 'replace') {
      /* 10.3: prior cloud values are archived server-side within budget;
         the client keeps its own pre-replace cloud snapshot. */
      await store.addBackup({
        user_id: ctx.accountId,
        reason: 'pre-replace-cloud',
        payload: ctx.R0,
        meta: { revision: ctx.R0.revision, at: Date.now() }
      });
      const { data, error } = await client.rest.rpc('sync_progress', {
        p_base_revision: ctx.R0.revision,
        p_changed_sections: ctx.L0,
        p_changed_hashes: ctx.L0hashes,
        p_base_hashes: ctx.R0.section_hashes,
        p_client_id: ctx.deviceId,
        p_archive_all: true
      });
      if (error) throw error;
      if (!data || data.status !== 'ok') {
        throw new Error(
          'the cloud rejected the replace: ' + String((data && data.status) || 'unknown')
        );
      }
      await store.setBase(ctx.accountId, {
        revision: typeof data.revision === 'number' ? data.revision : ctx.R0.revision,
        sections: ctx.L0,
        section_hashes: ctx.L0hashes
      });
    } else {
      throw new Error('unknown migration choice');
    }

    /* 10.4 step 6: only on success does the device become syncBound. */
    const base = await store.getBase(ctx.accountId);
    await store.setState({
      mode: 'syncBound',
      accountId: ctx.accountId,
      lastRevision: base ? base.revision : null,
      dirty: false,
      lastSyncAt: Date.now(),
      lastErrorCode: null
    });
    if (migrationClose) {
      const close = migrationClose;
      migrationClose = null;
      close();
    }
    toast('Cloud sync is set up. Your progress will sync from now on.');
    await renderAccount();
  } catch (e) {
    /* 10.4 step 5: restore local data from the backup taken at the start
       if the migration had already changed it; the cloud stays put. */
    if (localTouched) {
      try {
        const backups = await store.listBackups();
        const fresh = backups.find((b) => b.reason === 'pre-migration-' + choice);
        if (fresh && fresh.payload && fresh.payload.data) {
          const restore = {};
          for (const k of Object.keys(fresh.payload.data)) {
            if (isSectionKey(k) && fresh.payload.data[k] !== undefined) {
              restore[k] = fresh.payload.data[k];
            }
          }
          if (Object.keys(restore).length) await Store.replaceDataFromSync(restore);
        }
      } catch (restoreErr) {
        console.warn('[migration] restore from backup failed', restoreErr);
      }
    }
    await store.setState({ mode: 'migrationPending' }).catch(() => {});
    fail(mapAuthError(e));
  }
}

/* ---------- conflict review (blueprint 12.4) ---------- */

/* The synced Store.data.conflicts archive is the source of truth: it is
   what the merge reads for cross-device stability and what resolves sync
   to other devices. A resolution updates the active section AND marks the
   record resolved (kept as history) in one guarded swap; nothing is
   discarded - the remote value always stays inside the archive record. */

function unresolvedConflicts() {
  const list = Array.isArray(Store.data.conflicts) ? Store.data.conflicts : [];
  return list.filter((c) => c && !c.resolved && c.id);
}

function formatConflictValue(v) {
  if (v === null || v === undefined) return '(none)';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch (e) {
    return '(value)';
  }
}

function conflictKindLabel(kind) {
  const k = String(kind || '');
  if (k === 'note') return 'Note';
  if (k === 'lab') return 'Lab observation';
  if (k === 'lastLesson') return 'Last lesson';
  if (k.indexOf('counter:') === 0) return 'Counter: ' + k.slice(8);
  if (k === 'quizHistoryOverflow') return 'Quiz history overflow';
  if (k === 'achievementsSessionsOverflow') return 'Session overflow';
  if (k === 'assessmentSession') return 'Assessment session';
  if (k === 'other') return 'Other';
  return k;
}

/* Which actions a conflict kind offers. Notes get the full set including
   edit; lab/counters/lastLesson get the three value choices; informational
   kinds (overflow, duplicate session, unknown key) are acknowledge-only -
   the merge already made a deterministic, non-destructive choice and the
   record stays in the archive. */
function conflictActions(conflict) {
  const kind = String((conflict && conflict.kind) || '');
  if (kind === 'note') return ['local', 'remote', 'both', 'edit'];
  if (kind === 'lab' || kind === 'lastLesson' || kind.indexOf('counter:') === 0) {
    return ['local', 'remote', 'both'];
  }
  return ['acknowledge'];
}

const CONFLICT_ACTION_LABEL = {
  local: 'Keep local',
  remote: 'Use cloud version',
  both: 'Keep both',
  edit: 'Edit',
  acknowledge: 'Mark reviewed'
};

/* Compute the active-section change for a choice, or null when the choice
   is acknowledge-only. Returns a FRESH section value (never mutates the
   live Store.data) so the guarded swap stays atomic. */
function computeSectionChange(conflict, choice, edited) {
  const kind = String(conflict.kind || '');
  const key = conflict.key;
  const local = conflict.local;
  const remote = conflict.remote;
  const data = Store.data;
  if (kind === 'note') {
    const notes = Object.assign({}, data.notes);
    if (choice === 'local') notes[key] = local;
    else if (choice === 'remote') notes[key] = remote;
    else if (choice === 'both') notes[key] = local; /* remote stays archived */
    else if (choice === 'edit') notes[key] = edited;
    else return null;
    return { section: 'notes', newValue: notes };
  }
  if (kind === 'lab') {
    const lab = Object.assign({}, data.lab);
    if (choice === 'local') lab[key] = local;
    else if (choice === 'remote') lab[key] = remote;
    else if (choice === 'both') lab[key] = local;
    else return null;
    return { section: 'lab', newValue: lab };
  }
  if (kind === 'lastLesson') {
    let v = data.lastLesson;
    if (choice === 'local') v = local;
    else if (choice === 'remote') v = remote;
    else if (choice === 'both') v = local;
    else return null;
    return { section: 'lastLesson', newValue: v };
  }
  if (kind.indexOf('counter:') === 0) {
    const counters = Object.assign({}, (data.achievements && data.achievements.counters) || {});
    if (choice === 'local') counters[key] = local;
    else if (choice === 'remote') counters[key] = remote;
    else if (choice === 'both') {
      counters[key] = Math.max(Number(local) || 0, Number(remote) || 0);
    } else return null;
    return {
      section: 'achievements',
      newValue: Object.assign({}, data.achievements, { counters })
    };
  }
  return null;
}

async function resolveConflict(conflict, choice, edited) {
  const patch = {};
  const change = computeSectionChange(conflict, choice, edited);
  if (change) patch[change.section] = change.newValue;
  const conflicts = (Array.isArray(Store.data.conflicts) ? Store.data.conflicts : []).map((c) =>
    c && c.id === conflict.id
      ? Object.assign({}, c, { resolved: true, winner: choice, resolvedAt: Date.now() })
      : c
  );
  patch.conflicts = conflicts;
  const applied = await Store.replaceDataFromSync(patch);
  if (!applied) {
    toast('Could not apply that resolution.');
    return false;
  }
  toast('Conflict resolved.');
  return true;
}

/* The badge count, refreshed on engine status events so a merge that
   archives new conflicts updates the number without a full re-render. */
function refreshConflictBadge() {
  const el = document.getElementById('acct-conflict-count');
  if (!el) return;
  const n = unresolvedConflicts().length;
  el.textContent = String(n);
  const noun = document.getElementById('acct-conflict-noun');
  if (noun) noun.textContent = n === 1 ? '' : 's';
  const wrap = document.getElementById('acct-conflicts-card');
  if (wrap) wrap.hidden = n === 0;
  const btn = document.getElementById('acct-conflicts-open');
  if (btn) btn.disabled = n === 0;
}

let editingConflictId = null;
let reviewClose = null;

function renderConflictList(body, conflicts) {
  body.innerHTML = '';
  if (!conflicts.length) {
    const p = document.createElement('p');
    p.className = 'small muted';
    p.style.margin = '0';
    p.textContent = 'No conflicts need review. Everything merged cleanly.';
    body.appendChild(p);
    return;
  }
  conflicts.forEach((conflict) => {
    const card = document.createElement('div');
    card.className = 'acct-conflict';
    card.dataset.conflictId = String(conflict.id);
    card.dataset.conflictKind = String(conflict.kind || '');
    const head = document.createElement('div');
    head.className = 'acct-conflict-head';
    head.textContent =
      conflictKindLabel(conflict.kind) + (conflict.key !== undefined ? ' - ' + conflict.key : '');
    card.appendChild(head);

    const sides = document.createElement('div');
    sides.className = 'acct-conflict-sides';
    const fmt = (label, value) => {
      const div = document.createElement('div');
      div.className = 'acct-conflict-side';
      const lab = document.createElement('span');
      lab.className = 'small muted';
      lab.textContent = label;
      const val = document.createElement('span');
      const text = formatConflictValue(value);
      val.textContent = text.length > 220 ? text.slice(0, 220) + '…' : text;
      div.appendChild(lab);
      div.appendChild(val);
      return div;
    };
    sides.appendChild(fmt('This device', conflict.local));
    sides.appendChild(fmt('Cloud', conflict.remote));
    card.appendChild(sides);

    if (editingConflictId === conflict.id) {
      const ta = document.createElement('textarea');
      ta.className = 'acct-conflict-edit';
      ta.value =
        typeof conflict.local === 'string' ? conflict.local : formatConflictValue(conflict.local);
      ta.rows = 3;
      card.appendChild(ta);
      const row = document.createElement('div');
      row.className = 'acct-conflict-actions';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn btn-primary btn-sm';
      save.dataset.conflictAction = 'save-edit';
      save.textContent = 'Save';
      save.addEventListener('click', async () => {
        editingConflictId = null;
        const done = await resolveConflict(conflict, 'edit', ta.value);
        if (done) reopenConflictReview();
      });
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn btn-sm';
      cancel.dataset.conflictAction = 'cancel-edit';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => {
        editingConflictId = null;
        reopenConflictReview();
      });
      row.appendChild(save);
      row.appendChild(cancel);
      card.appendChild(row);
    } else {
      const row = document.createElement('div');
      row.className = 'acct-conflict-actions';
      conflictActions(conflict).forEach((action) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm' + (action === 'local' ? ' btn-primary' : '');
        btn.dataset.conflictAction = action;
        btn.textContent = CONFLICT_ACTION_LABEL[action] || action;
        btn.addEventListener('click', async () => {
          if (action === 'edit') {
            editingConflictId = conflict.id;
            reopenConflictReview();
            return;
          }
          const done = await resolveConflict(conflict, action);
          if (done) reopenConflictReview();
        });
        row.appendChild(btn);
      });
      card.appendChild(row);
    }
    body.appendChild(card);
  });
}

/* Re-render the open review dialog against the CURRENT unresolved set
   (after a resolution, or an edit toggle). Closes when none remain. */
function reopenConflictReview() {
  const body = document.getElementById('acct-review-body');
  if (!body) {
    if (reviewClose) {
      const close = reviewClose;
      reviewClose = null;
      close();
    }
    return;
  }
  const remaining = unresolvedConflicts();
  renderConflictList(body, remaining);
  const title = document.getElementById('acct-review-title');
  if (title) title.textContent = 'Review conflicts (' + remaining.length + ')';
  if (!remaining.length && reviewClose) {
    const close = reviewClose;
    reviewClose = null;
    close();
    refreshConflictBadge();
  }
}

function openConflictReview(trigger) {
  if (reviewClose) {
    const old = reviewClose;
    reviewClose = null;
    old();
  }
  editingConflictId = null;
  const bd = document.createElement('div');
  bd.className = 'acct-dialog-backdrop';
  bd.id = 'acct-review-backdrop';
  bd.innerHTML =
    '<div class="acct-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-review-title">' +
    '<h3 id="acct-review-title">Review conflicts</h3>' +
    '<p class="small muted" style="margin-top:-.4rem">Both versions are preserved until you ' +
    'choose. Nothing is discarded automatically.</p>' +
    '<div id="acct-review-body"></div>' +
    '<div class="acct-dialog-actions"><button type="button" class="btn" id="acct-review-close">Close</button></div>' +
    '</div>';
  document.body.appendChild(bd);

  const prevFocus = trigger && trigger.focus ? trigger : null;
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    bd.remove();
    if (reviewClose === close) reviewClose = null;
    if (prevFocus) prevFocus.focus();
  };
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(bd.querySelectorAll('button, [href], input, textarea')).filter(
      (el) => !el.disabled
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  document.addEventListener('keydown', onKey, true);
  reviewClose = close;

  document.getElementById('acct-review-close').addEventListener('click', close);
  renderConflictList(document.getElementById('acct-review-body'), unresolvedConflicts());
  const firstBtn = bd.querySelector('button:not([disabled])');
  if (firstBtn) firstBtn.focus();
}

/* ---------- data export (blueprint 14.1) ---------- */

/* Browser-side download: Blob + temporary object URL, revoked after.
   No server endpoint, no upload - the file is assembled entirely here. */
function downloadJson(filename, obj) {
  const payload = JSON.stringify(obj, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportMsg(text) {
  const el = document.getElementById('acct-export-msg');
  if (el) el.textContent = text || '';
}

/* Progress backup: always available, the existing envelope, unchanged so
   the current import and the Phase 4A tests keep working. */
async function exportProgressBackup() {
  exportMsg('');
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson('physix-academy-progress-' + stamp + '.json', Store.exportBackup());
    toast('Progress backup downloaded.');
  } catch (e) {
    exportMsg('Could not create the backup file.');
  }
}

/* Account data export: the 14.1 envelope - account + cloud snapshot +
   revisions + local backup. Never includes a token, key or password hash.
   Offline: the local backup still downloads and the message says the cloud
   part needs a connection (retry = press the button again). */
async function exportAccountData() {
  exportMsg('Preparing your export…');
  const session = await getSession().catch(() => null);
  const user = (session && session.user) || {};
  const account = {
    email: user.email || null,
    userId: user.id || null,
    createdAt: user.created_at || null
  };

  let cloud = null;
  let cloudNote = null;
  try {
    const { row, error } = await getCloudProgress();
    if (error) throw error;
    if (row) {
      const { rows, error: revErr } = await getCloudRevisions();
      if (revErr) throw revErr;
      cloud = {
        schemaVersion: 1,
        revision: row.revision,
        updatedAt: row.updated_at,
        sections: row.sections,
        revisions: rows
      };
    }
  } catch (e) {
    cloudNote =
      'Cloud data needs a connection and was not included. Your local backup is in this file - press the button again once you are online to add the cloud snapshot.';
  }

  try {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson('physix-account-export-' + stamp + '.json', {
      app: 'PhysiX Academy',
      kind: 'account-export',
      v: 1,
      exportedAt: new Date().toISOString(),
      account,
      cloud,
      local: Store.exportBackup()
    });
    exportMsg(cloudNote || 'Account data export downloaded.');
    if (cloudNote) toast('Export downloaded - local data only.');
    else toast('Account data export downloaded.');
  } catch (e) {
    exportMsg('Could not create the export file.');
  }
}

/* ---------- account deletion (blueprint 14.2) ---------- */

let deleteClose = null;
let deleteBusy = false;

/* Local erase, owner-confirmed scope (blueprint 14.2): progress, both
   IndexedDB stores, and the three local UX keys. physix-consent and
   analytics cookies are NOT touched - withdrawing analytics consent stays
   a separate cookie-banner action. */
async function eraseLocalData() {
  const keys = [Store.KEY, 'physix-user', 'physix-tutor-history', 'physix-sniper'];
  for (const k of keys) {
    try {
      window.localStorage.removeItem(k);
    } catch (e) {
      /* private mode / unavailable: best effort */
    }
  }
  try {
    await store.clearAllSyncData();
  } catch (e) {
    /* best effort */
  }
  await new Promise((resolve) => {
    try {
      const req = window.indexedDB.deleteDatabase('physix-academy');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
      setTimeout(resolve, 2000); /* never hang on a blocked delete */
    } catch (e) {
      resolve();
    }
  });
}

function showDeletionComplete(eraseLocal, wasAlreadyGone) {
  App.el.innerHTML = `
  <div class="wrap wrap-narrow">
    <div class="page-head"><h1>Account deleted</h1></div>
    <div class="card">
      <p style="margin:.2rem 0 .8rem">${
        wasAlreadyGone
          ? 'This account was already deleted. You have been signed out.'
          : 'Your cloud account and all of its cloud data have been permanently deleted.'
      }</p>
      <p class="small muted" style="margin:.2rem 0 1rem">${
        eraseLocal
          ? 'All PhysiX data on this device has been erased.'
          : 'Your progress on this device is untouched - you can keep using PhysiX without an account.'
      }</p>
      <button type="button" class="btn btn-primary" id="acct-deleted-done">${
        eraseLocal ? 'Start fresh' : 'Back to PhysiX'
      }</button>
    </div>
  </div>`;
  const done = document.getElementById('acct-deleted-done');
  if (done) {
    done.addEventListener('click', () => {
      if (eraseLocal) window.location.replace('/');
      else window.location.hash = '#/';
    });
    done.focus();
  }
}

/* Clear this device's cloud binding and sign out. Backups and conflict
   archives stay unless the user chose the local erase. */
async function completeDeletion(eraseLocal, wasAlreadyGone) {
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
  await signOut('local').catch(() => {});
  if (eraseLocal) {
    await eraseLocalData();
  }
  showDeletionComplete(eraseLocal, wasAlreadyGone);
}

function showDelErr(el, msg) {
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
}

/* The full failure matrix (14.2): offline blocks, 500 keeps everything
   and offers retry, 401 retries once then treats an already-gone account
   as deleted. Nothing is removed unless the cloud says it is. */
async function runDeleteAccount(password, eraseLocal, els) {
  const errEl = els.errEl;
  const btn = els.deleteBtn;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showDelErr(errEl, 'Deleting your account needs an internet connection.');
    return;
  }
  deleteBusy = true;
  btn.disabled = true;
  btn.textContent = 'Deleting…';
  showDelErr(errEl, '');
  errEl.hidden = true;
  const restore = () => {
    deleteBusy = false;
    btn.disabled = false;
    btn.textContent = 'Delete my account';
  };
  try {
    const session = await getSession().catch(() => null);
    const email = session && session.user ? session.user.email : '';
    const reauth = await signIn({ email, password });
    if (reauth.error) {
      showDelErr(errEl, mapAuthError(reauth.error));
      restore();
      return;
    }
    let result = await deleteAccount();
    if (result.status === 401) result = await deleteAccount(); /* one refresh-retry */
    if (result.status === 200 && result.body && result.body.deleted === true) {
      await completeDeletion(eraseLocal, false);
      return;
    }
    if (result.status === 401) {
      await completeDeletion(eraseLocal, true); /* already gone elsewhere */
      return;
    }
    if (result.status === 0) {
      showDelErr(errEl, 'Connection problem. Check your network and try again.');
    } else {
      showDelErr(errEl, 'We could not delete the account. Nothing was removed - please try again.');
    }
    restore();
  } catch (e) {
    showDelErr(errEl, 'Something went wrong. Nothing was removed - please try again.');
    restore();
  }
}

async function openDeleteDialog(trigger) {
  if (deleteClose) {
    const old = deleteClose;
    deleteClose = null;
    old();
  }
  deleteBusy = false;
  const st = await store.getState().catch(() => null);
  const unsynced = !!(st && st.dirty);
  const bd = document.createElement('div');
  bd.className = 'acct-dialog-backdrop';
  bd.id = 'acct-delete-backdrop';
  bd.innerHTML = `
    <div class="acct-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-del-title">
      <h3 id="acct-del-title">Delete cloud account</h3>
      <p class="small muted" style="margin-top:-.4rem">This permanently deletes your
        email and login, your cloud progress and archive, and signs your account out
        on all devices. This cannot be undone.</p>
      <p class="small muted">Your progress on this device is kept unless you choose
        to erase it below.</p>
      ${
        unsynced
          ? `<div class="acct-note" style="margin:.6rem 0"><p style="margin:0">You have local
             changes that have not synced yet.
             <button type="button" class="acct-link" id="acct-del-export">Export them first</button>.</p></div>`
          : ''
      }
      <form id="acct-delete-form" novalidate>
        <div class="acct-field">
          <label for="acct-del-pw">Your password</label>
          <input id="acct-del-pw" type="password" autocomplete="current-password" required>
        </div>
        <div class="acct-field">
          <label for="acct-del-confirm">Type DELETE to confirm</label>
          <input id="acct-del-confirm" type="text" autocomplete="off" autocapitalize="characters" required>
        </div>
        <label style="display:flex;gap:.5rem;align-items:flex-start;margin:.2rem 0 .8rem;cursor:pointer">
          <input type="checkbox" id="acct-del-erase" style="margin-top:.2rem">
          <span class="small">Also erase all PhysiX local data on this device</span>
        </label>
        <p class="acct-error" id="acct-del-err" aria-live="polite" hidden></p>
        <div class="acct-dialog-actions">
          <button type="submit" class="btn" id="acct-del-btn" disabled
            style="border-color:var(--bad);color:var(--bad)">Delete my account</button>
          <button type="button" class="btn btn-ghost" id="acct-del-cancel">Cancel</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(bd);

  const prevFocus = trigger && trigger.focus ? trigger : null;
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    bd.remove();
    if (deleteClose === close) deleteClose = null;
    if (prevFocus) prevFocus.focus();
  };
  function onKey(e) {
    if (e.key === 'Escape') {
      if (deleteBusy) return; /* a delete request is in flight */
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(
      bd.querySelectorAll('button, [href], input, select, textarea')
    ).filter((el) => !el.disabled);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
  document.addEventListener('keydown', onKey, true);
  deleteClose = close;

  const pwInp = bd.querySelector('#acct-del-pw');
  const confInp = bd.querySelector('#acct-del-confirm');
  const eraseChk = bd.querySelector('#acct-del-erase');
  const delBtn = bd.querySelector('#acct-del-btn');
  const errEl = bd.querySelector('#acct-del-err');
  const upd = () => {
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    delBtn.disabled =
      deleteBusy || pwInp.value.length === 0 || confInp.value !== 'DELETE' || !online;
  };
  pwInp.addEventListener('input', upd);
  confInp.addEventListener('input', upd);
  upd();

  const expBtn = bd.querySelector('#acct-del-export');
  if (expBtn) expBtn.addEventListener('click', () => exportAccountData());

  bd.querySelector('#acct-del-cancel').addEventListener('click', close);
  bd.querySelector('#acct-delete-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (deleteBusy) return;
    runDeleteAccount(pwInp.value, eraseChk.checked, { errEl, deleteBtn: delBtn });
  });
  pwInp.focus();
}

/* Defensive: the router checks the flag before importing this module,
   but a direct call must never reach the network while it is off. */
if (!cloudEnabled() && typeof window !== 'undefined') {
  console.warn('[account] views-account loaded while the cloud flag is off');
}
