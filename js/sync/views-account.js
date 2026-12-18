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

  /* migration card: the explicit entry points back into the preview
     (blueprint 6.4: SignedInLocalOnly -> SyncBound is always explicit). */
  const migBtn =
    document.getElementById('acct-mig-setup') || document.getElementById('acct-mig-enable');
  if (migBtn) {
    migBtn.addEventListener('click', () => openMigrationDialogFlow(migBtn));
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

/* Defensive: the router checks the flag before importing this module,
   but a direct call must never reach the network while it is off. */
if (!cloudEnabled() && typeof window !== 'undefined') {
  console.warn('[account] views-account loaded while the cloud flag is off');
}
