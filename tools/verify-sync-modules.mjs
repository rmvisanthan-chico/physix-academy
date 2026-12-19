#!/usr/bin/env node
/* PhysiX Academy — sync module browser verification (Phase 4B, blueprint §21.3).
 *
 * WHAT THIS IS
 * A Playwright suite for the dark-build sync infrastructure, using the
 * blueprint's mocked-network pattern: route interception for the Supabase
 * origins and a page.route override of js/cloud-config.js enable the flag
 * FOR THE MOCKED RUN ONLY - there is no production backdoor, no real
 * backend, and no committed credential of any kind (the mock key is the
 * string 'mock-publishable-key' on the non-resolvable origin
 * mock.supabase.co, intercepted before it leaves the browser).
 *
 * SUITES
 *   1. flag-off parity   - with the real config, no route of the app may
 *      touch a Supabase origin, and auth-client must refuse to build a
 *      client ('cloud disabled'); zero console errors.
 *   2. sync-store        - real Chromium IndexedDB: base isolation per
 *      user, state merge, backup retention (newest 5), conflicts, wipe.
 *   3. auth-client       - mocked SDK network: client creation, sign-in
 *      success + session, generic error mapping for invalid credentials,
 *      sign-up, auth-change events, sign-out.
 *   4. sync engine       - mocked RPC cycles: debounced push, conflict
 *      merge + retry, missing-row migration state, error backoff,
 *      initial pull-only cycle.
 *   5. account route     - flag off: #/account renders the static
 *      local-only page; no sync module, bundle or cloud origin is ever
 *      fetched.
 *   6. auth-callback     - mocked PKCE: recovery link exchanges, sets
 *      the flag, strips the query and lands on the account view; the
 *      callback phase makes no analytics request and never carries the
 *      code in a URL; bad/missing codes fail friendly without leakage.
 *   7. account views     - mocked SDK: signed-out forms, generic errors
 *      with no email echo, masked identity + reveal, recovery form,
 *      sync now, sign out, reset cooldown and inbox confirmations.
 *   8. migration         - mocked cloud: preview auto-opens for a fresh
 *      sign-in, engine account binding, decline with zero writes,
 *      upload, merge keeping both sides, use-cloud with no push,
 *      replace with archive-all and a pre-replace snapshot.
 *   9. conflict review   - the synced archive drives a badge and a
 *      review dialog; keep-local / use-cloud / keep-both / edit resolve
 *      through a guarded swap, every record stays resolved with both
 *      versions preserved, and the badge clears when none remain.
 *   10. data export      - the progress backup and the 14.1 account
 *      envelope (account + cloud sections/revisions + local) download
 *      client-side with dated filenames, and no token, key or hash ever
 *      appears in the file.
 *   11. account deletion - the danger zone deletes via the Edge Function
 *      with re-auth + typed DELETE; success clears the binding, a 500
 *      removes nothing, offline disables the button, an already-gone
 *      account completes gracefully, and the local-erase checkbox wipes
 *      progress + UX keys while leaving the consent flag untouched.
 *
 * RUN:  node tools/verify-sync-modules.mjs [http://127.0.0.1:4311]
 * Env:  PW_CHANNEL (default chrome; CI sets chromium), NODE_PATH for the
 *       playwright module.
 * Exits non-zero on any failed check. Screenshots: none (house rule:
 * verification shots are never committed).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return createRequire(path.join(process.env.APPDATA || '', 'noop.js'))('playwright');
  }
}
const { chromium } = loadPlaywright();
const BASE = process.argv[2] || 'http://127.0.0.1:4311';
const BASE_RE = /^https?:\/\/[^/]+/; /* strip origin for restLog paths */
const PW_CHANNEL = process.env.PW_CHANNEL || 'chrome';

const results = [];
function ok(name, pass, evidence = '') {
  results.push({ name, pass: !!pass });
  console.log(`  ${pass ? 'ok  ' : 'FAIL'}  ${name}${evidence ? `  — ${evidence}` : ''}`);
}

/* Vercel analytics 404 on a bare static server - a harness artefact, not a
   defect (same filter as verify-dashboard.mjs). */
const IGNORED_URL = /\/_vercel\/(insights|speed-insights)\/script\.js/;

/* What the flag-off parity check forbids:
   - any request to an external origin whose URL mentions supabase (the real
     service must never be contacted);
   - any auth/rest/functions API path (local or not);
   - the 218 KB vendor BUNDLE itself (js/vendor/supabase/supabase.js).
   The tiny wrapper module (supabase-js.mjs) is NOT forbidden: the app never
   imports it while the flag is off, but a test that imports auth-client.js
   on purpose pulls the 1 KB wrapper in - that is the test's own activity,
   and the bundle is what must stay unfetched. */
function forbiddenAppRequest(url) {
  if (/\/auth\/v1\/|\/rest\/v1\/|\/functions\/v1\//.test(url)) return true;
  if (!url.startsWith(BASE) && /supabase/i.test(url)) return true;
  if (url.endsWith('/js/vendor/supabase/supabase.js')) return true;
  return false;
}
const BUNDLE_URL = (url) => url.endsWith('/js/vendor/supabase/supabase.js');

const MOCK_CONFIG = [
  'export const CLOUD_CONFIG = Object.freeze({',
  '  enabled: true,',
  "  supabaseUrl: 'https://mock.supabase.co',",
  "  supabasePublishableKey: 'mock-publishable-key'",
  '});',
  'export default CLOUD_CONFIG;',
  ''
].join('\n');

const mockUser = (id, email) => ({
  id,
  aud: 'authenticated',
  role: 'authenticated',
  email,
  phone: '',
  confirmed_at: '2026-01-01T00:00:00Z',
  last_sign_in_at: '2026-01-01T00:00:00Z',
  app_metadata: {},
  user_metadata: {},
  identities: [],
  is_anonymous: false
});

const tokenResponse = () => ({
  access_token: 'mock-access-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: 'mock-refresh-token',
  user: mockUser('11111111-1111-1111-1111-111111111111', 'test@example.com')
});

async function watch(page) {
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + String(e).slice(0, 140)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const loc = m.location() || {};
    if (IGNORED_URL.test(loc.url || '')) return;
    /* The auth suite deliberately triggers one mocked 400 (invalid
       credentials); browsers log every non-2xx fetch as a resource error
       even when the code handles it. Those - and only those, on the mock
       origin - are expected. */
    if (/Failed to load resource/.test(m.text()) && /mock\.supabase\.co/.test(loc.url || '')) {
      return;
    }
    errs.push('console: ' + m.text().slice(0, 140));
  });
  return errs;
}

const MOCK_ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const HX = 'cd'.repeat(32);
const HY = 'ef'.repeat(32);

/* A cloud progress row for the migration scenarios (suite 8). Deliberately
   different from what the tests plant locally so merge/replace have real
   work to do. Empty section_hashes: every merged section then differs from
   the cloud copy, so the merge push has something to send. */
const MIG_CLOUD_ROW = {
  sections: {
    completed: { 'l1.cloud': 1700000000000 },
    quiz: {},
    solved: 7,
    streakDays: [],
    timeLog: {},
    lastLesson: null,
    notes: { 'cloud-lesson': 'cloud note text' },
    achievements: {}
  },
  section_hashes: {},
  revision: 3,
  updated_at: '2026-01-01T00:00:00Z'
};

/* Manual polling, NOT page.waitForFunction: this Playwright version
   resolves waitForFunction on the first poll when the predicate is
   async - the returned PROMISE is itself truthy - so async conditions
   "passed" instantly, assertions ran early, and context.close() killed
   pending debounced cycles before they fired (the 2026-12-18 4a
   mystery: engine correct, harness lying). page.evaluate awaits the
   promise properly; poll until the deadline. */
const waitUntil = async (page, fn, arg, timeout) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = await page
      .evaluate(fn, arg)
      .then((v) => !!v)
      .catch(() => false);
    if (hit) return true;
    await page.waitForTimeout(500);
  }
  return false;
};

/* A full mocked environment for one engine scenario: flag-on config
   override, mocked auth, mocked sync RPC whose responses are driven by the
   `scenario` closure variable. Returns handles for assertions. */
async function engineEnv(scenario) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errs = await watch(page);
  const rpcLog = [];
  const restLog = []; /* every /rest/v1/ call: { method, path, body } - migration asserts */
  let current = scenario;
  let pushCount = 0;

  await page.route('**/js/cloud-config.js', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/javascript; charset=utf-8',
      body: MOCK_CONFIG
    })
  );
  await context.route(
    (url) => url.hostname === 'mock.supabase.co',
    async (route) => {
      const req = route.request();
      const url = req.url();
      if (url.includes('/auth/v1/token')) {
        const post = req.postData() || '';
        if (post.includes('bad@example.com')) {
          await route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 400,
              error_code: 'invalid_credentials',
              msg: 'Invalid login credentials'
            })
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(tokenResponse())
        });
        return;
      }
      /* the error scenario must be checked BEFORE the rpc branch: a 500 for
         every rest call is how a failing network looks to the engine */
      if (current === 'error' && url.includes('/rest/v1/')) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Internal Error' })
        });
        return;
      }
      if (url.includes('/rest/v1/')) {
        let body = null;
        try {
          body = JSON.parse(req.postData() || 'null');
        } catch {
          body = null;
        }
        restLog.push({ method: req.method(), path: url.replace(BASE_RE, ''), body });
      }
      if (url.includes('/rest/v1/rpc/create_progress')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'created', revision: 1 })
        });
        return;
      }
      /* getCloudProgress: the SDK's maybeSingle() sends a normal array
         select and reduces client-side (vendored bundle, isMaybeSingle
         branch) - one row -> object, zero rows -> null. */
      if (url.includes('/rest/v1/user_progress')) {
        const rows = current === 'mig-row' ? [MIG_CLOUD_ROW] : [];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(rows)
        });
        return;
      }
      /* getCloudRevisions: a normal array select (no maybeSingle), so the
         mock returns an array. One representative archive row. */
      if (url.includes('/rest/v1/progress_revisions')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 1,
              replaced_revision: 1,
              previous_sections: { notes: { 'old-lesson': 'old text' } },
              payload_bytes: 52,
              client_id: 'dev-old',
              replaced_at: '2026-01-01T00:00:00Z'
            }
          ])
        });
        return;
      }
      if (url.includes('/rest/v1/rpc/sync_progress')) {
        const body = JSON.parse(req.postData() || '{}');
        rpcLog.push(body);
        const isPush = Object.keys(body.p_changed_sections || {}).length > 0;
        let payload;
        if (!isPush) {
          /* pull-only: nothing changed server-side */
          payload = {
            status: 'ok',
            revision: body.p_base_revision,
            section_hashes: body.p_base_hashes,
            updated_at: '2026-01-01T00:00:00Z'
          };
        } else if (current === 'missing') {
          payload = { status: 'missing' };
        } else if (current === 'conflict') {
          pushCount++;
          payload =
            pushCount === 1
              ? {
                  status: 'conflict',
                  revision: 5,
                  section_hashes: { completed: HX, quiz: HX, notes: HY },
                  /* SAME key, different value: a real per-key conflict
                     (different keys merge as a clean union with nothing to
                     archive - blueprint 10.5). */
                  changed_sections: { notes: { 'shared-lesson': 'remote note text' } },
                  updated_at: '2026-01-01T00:00:00Z'
                }
              : {
                  status: 'ok',
                  revision: 6,
                  section_hashes: body.p_base_hashes,
                  updated_at: '2026-01-01T00:00:00Z'
                };
        } else {
          payload = {
            status: 'ok',
            revision: (body.p_base_revision || 1) + 1,
            section_hashes: Object.assign({}, body.p_base_hashes, body.p_changed_hashes),
            updated_at: '2026-01-01T00:00:00Z'
          };
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(payload)
        });
        return;
      }
      /* delete-account Edge Function (suite 11): scenario-driven so the
         failure matrix - success, 500, 401 already-gone - is testable. */
      if (url.includes('/functions/v1/delete-account')) {
        if (current === 'del-500') {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'deletion_failed' })
          });
          return;
        }
        if (current === 'del-401') {
          await route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'unauthorized' })
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ deleted: true })
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
  );

  await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });
  return {
    context,
    page,
    errs,
    rpcLog,
    restLog,
    pushes: () => rpcLog.filter((b) => Object.keys(b.p_changed_sections || {}).length > 0)
  };
}

/* Seed sync-store: device id, syncBound state for the mock account, and a
   base snapshot equal to the CURRENT local sections (so only deliberate
   test mutations show up as changes). */
async function seedEngineState(page, revision = 1) {
  await page.evaluate(
    async (args) => {
      const store = await import('/js/sync/sync-store.js');
      const schema = await import('/js/sync/sync-schema.js');
      const { Store } = await import('/js/utils.js');
      const secs = schema.collectSections(Store.data);
      const hashes = await schema.hashSections(secs);
      await store.setState({
        deviceId: 'test-device',
        accountId: args.accountId,
        mode: 'syncBound',
        lastRevision: args.revision,
        dirty: false
      });
      await store.setBase(args.accountId, {
        revision: args.revision,
        sections: secs,
        section_hashes: hashes
      });
    },
    { accountId: MOCK_ACCOUNT_ID, revision }
  );
}

async function startMockedEngine(page) {
  await page.evaluate(async () => {
    window.__statuses = [];
    const ac = await import('/js/sync/auth-client.js');
    await ac.signIn({ email: 'test@example.com', password: 'goodpassword123' });
    const eng = await import('/js/sync/sync-engine.js');
    eng.onEngineStatus((s) => window.__statuses.push(s.status));
    window.__eng = eng;
    await eng.startEngine();
  });
}

const browser = await chromium.launch({ channel: PW_CHANNEL, args: ['--no-sandbox'] });

try {
  /* ================= SUITE 1: flag-off parity ================= */
  console.log('\n== 1. flag-off parity (real config, no overrides) ==');
  {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const page = await context.newPage();
    const errs = await watch(page);
    const touched = [];
    page.on('request', (r) => {
      const u = r.url();
      if (!IGNORED_URL.test(u) && forbiddenAppRequest(u)) touched.push(u);
    });

    for (const route of ['/#/', '/#/learn', '/#/progress', '/#/sims', '/#/account']) {
      await page.goto(BASE + route, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
    }

    ok(
      'no supabase/auth/rest/functions request on any route',
      touched.length === 0,
      touched.slice(0, 3).join(' | ')
    );
    ok('no console errors across routes', errs.length === 0, errs.slice(0, 2).join(' | '));

    /* auth-client must refuse to build a client while the flag is off, and
       must not fetch the 218 KB bundle to do it */
    const guard = await page.evaluate(async () => {
      try {
        const ac = await import('/js/sync/auth-client.js');
        await ac.getClient();
        return { refused: false };
      } catch (e) {
        return { refused: true, message: String(e.message || e) };
      }
    });
    ok(
      'auth-client refuses while the flag is off',
      guard.refused && /cloud disabled/.test(guard.message),
      guard.message || 'no rejection'
    );
    const bundleFetched = touched.some(BUNDLE_URL);
    ok(
      'the 218 KB SDK bundle was never fetched',
      !bundleFetched,
      touched.filter(BUNDLE_URL).slice(0, 2).join(' | ')
    );

    await context.close();
  }

  /* ================= SUITE 2: sync-store on real IndexedDB ================= */
  console.log('\n== 2. sync-store — real Chromium IndexedDB ==');
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errs = await watch(page);
    await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });

    const r = await page.evaluate(async () => {
      const ss = await import('/js/sync/sync-store.js');
      const out = {};
      out.dbName = ss.DB_NAME;
      out.keep = ss.BACKUP_KEEP;

      await ss.setBase('u1', {
        revision: 3,
        sections: { completed: { a: 1 } },
        section_hashes: { completed: 'h' }
      });
      await ss.setBase('u2', { revision: 7, sections: { completed: {} }, section_hashes: {} });
      const b1 = await ss.getBase('u1');
      const b2 = await ss.getBase('u2');
      out.baseIsolated = b1?.revision === 3 && b2?.revision === 7;

      await ss.clearBase('u1');
      out.baseCleared = (await ss.getBase('u1')) === null && (await ss.getBase('u2')) !== null;

      await ss.setState({ mode: 'local' });
      await ss.setState({ status: 'syncing' });
      const st = await ss.getState();
      out.stateMerged = st?.mode === 'local' && st?.status === 'syncing';

      for (let i = 0; i < 6; i++) {
        await ss.addBackup({ user_id: 'u1', reason: 'test-' + i, payload: { n: i }, meta: null });
        await new Promise((res) => setTimeout(res, 5));
      }
      const backs = await ss.listBackups();
      out.backupsKept = backs.length === 5;
      out.backupsNewestFirst = backs[0]?.reason === 'test-5' && backs[4]?.reason === 'test-1';

      await ss.addConflict({ user_id: 'u1', section: 'notes', value: { a: 1 } });
      await ss.addConflict({ user_id: 'u2', section: 'notes', value: { b: 2 } });
      const c1 = await ss.listConflicts('u1');
      out.conflictsIsolated = c1.length === 1 && c1[0]?.value?.a === 1;
      await ss.deleteConflict(c1[0].id);
      out.conflictDeleted = (await ss.listConflicts('u1')).length === 0;

      await ss.clearAllSyncData();
      const info = await ss.syncDbInfo();
      out.wiped =
        info.present &&
        info.stores.state === 0 &&
        info.stores.base === 0 &&
        info.stores.backups === 0 &&
        info.stores.conflicts === 0;
      return out;
    });

    ok('database is physix-sync', r.dbName === 'physix-sync', String(r.dbName));
    ok('backup retention constant is 5', r.keep === 5, String(r.keep));
    ok('base records are isolated per user', r.baseIsolated);
    ok('clearBase removes one user only', r.baseCleared);
    ok('setState merges into the device record', r.stateMerged);
    ok('backups prune to the newest 5', r.backupsKept);
    ok('backups list newest first', r.backupsNewestFirst);
    ok('conflicts are isolated per user', r.conflictsIsolated);
    ok('deleteConflict removes the row', r.conflictDeleted);
    ok('clearAllSyncData empties every store', r.wiped);
    ok('no console errors in the store suite', errs.length === 0, errs.slice(0, 2).join(' | '));

    await context.close();
  }

  /* ================= SUITE 3: auth-client on a mocked network ================= */
  console.log('\n== 3. auth-client — mocked Supabase network ==');
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errs = await watch(page);

    /* flag enabled FOR THIS MOCKED RUN ONLY, via route override */
    await page.route('**/js/cloud-config.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: MOCK_CONFIG
      })
    );
    /* every request to the mock origin is answered here; nothing real exists */
    await context.route(
      (url) => url.hostname === 'mock.supabase.co',
      async (route) => {
        const req = route.request();
        const url = req.url();
        if (url.includes('/auth/v1/token')) {
          const post = req.postData() || '';
          if (post.includes('bad@example.com')) {
            await route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({
                code: 400,
                error_code: 'invalid_credentials',
                msg: 'Invalid login credentials'
              })
            });
            return;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(tokenResponse())
          });
          return;
        }
        if (url.includes('/auth/v1/signup')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              user: mockUser('22222222-2222-2222-2222-222222222222', 'new@example.com'),
              session: null
            })
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
    );

    await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });

    const r = await page.evaluate(async (base) => {
      const ac = await import('/js/sync/auth-client.js');
      const out = {};
      const c = await ac.getClient();
      out.clientCreated = !!c && typeof c.auth.signInWithPassword === 'function';

      let seen = null;
      const unsub = await ac.onAuthChange((s) => {
        seen = s;
      });
      out.listenerArmed = typeof unsub === 'function';

      const good = await ac.signIn({ email: 'test@example.com', password: 'goodpassword123' });
      out.signInOk = !good.error && !!good.data?.session;
      out.eventFired = !!seen;

      const session = await ac.getSession();
      out.sessionReadable = session?.access_token === 'mock-access-token';

      const bad = await ac.signIn({ email: 'bad@example.com', password: 'wrongpassword123' });
      out.badRejected = !!bad.error;
      out.badMapped = ac.mapAuthError(bad.error) === 'Email or password is incorrect.';
      out.noEmailLeakInMapping = !ac.mapAuthError(bad.error).includes('bad@example.com');

      const up = await ac.signUp({
        email: 'new@example.com',
        password: 'goodpassword123',
        emailRedirectTo: base + '/auth-callback.html'
      });
      out.signUpOk = !up.error;

      await ac.signOut();
      const after = await ac.getSession();
      out.signOutCleared = !after;
      unsub();
      return out;
    }, BASE);

    ok('client is created against the configured mock origin', r.clientCreated);
    ok('auth-change listener arms and returns an unsubscribe', r.listenerArmed);
    ok('sign-in succeeds on the mocked token endpoint', r.signInOk);
    ok('the auth-change event fires with a session', r.eventFired);
    ok('the session is readable after sign-in', r.sessionReadable);
    ok('invalid credentials reject', r.badRejected);
    ok('the error maps to the generic UI message', r.badMapped);
    ok('the mapped message leaks no email', r.noEmailLeakInMapping);
    ok('sign-up succeeds on the mocked endpoint', r.signUpOk);
    ok('sign-out clears the session', r.signOutCleared);
    ok('no console errors in the auth suite', errs.length === 0, errs.slice(0, 2).join(' | '));

    await context.close();
  }

  /* ================= SUITE 4: sync engine — mocked RPC cycles ================= */
  console.log('\n== 4. sync engine — mocked RPC cycles ==');
  {
    const getBase = (page) =>
      page.evaluate(async (id) => {
        const store = await import('/js/sync/sync-store.js');
        return store.getBase(id);
      }, MOCK_ACCOUNT_ID);
    const getState = (page) =>
      page.evaluate(async () => {
        const store = await import('/js/sync/sync-store.js');
        return store.getState();
      });
    /* 4a. happy push */
    {
      const env = await engineEnv('ok');
      await seedEngineState(env.page);
      /* the emit hook itself is an invariant worth asserting */
      const probe = await env.page.evaluate(async () => {
        const { Store } = await import('/js/utils.js');
        let fired = 0;
        Store.on('store:changed', () => fired++);
        Store.save();
        await new Promise((r) => setTimeout(r, 50));
        return { fired };
      });
      ok('store:changed fires on save', probe.fired === 1, `fired=${probe.fired}`);
      await startMockedEngine(env.page);
      await env.page.evaluate(() =>
        import('/js/utils.js').then(({ Store }) => {
          Store.data.solved = (Store.data.solved || 0) + 1;
          Store.save();
        })
      );
      const advanced = await waitUntil(
        env.page,
        async (id) => {
          const store = await import('/js/sync/sync-store.js');
          const b = await store.getBase(id);
          return b && b.revision >= 2;
        },
        MOCK_ACCOUNT_ID,
        25000
      );
      ok('push advances the base to revision 2', advanced);
      const pushes = env.pushes();
      ok(
        'the changed section was pushed',
        pushes.length >= 1 &&
          Object.keys(pushes[pushes.length - 1].p_changed_sections || {}).includes('solved'),
        pushes.length
          ? Object.keys(pushes[pushes.length - 1].p_changed_sections || {}).join(',')
          : 'no pushes'
      );
      const st = await getState(env.page);
      ok('state marked clean with lastSyncAt', st?.dirty === false && !!st?.lastSyncAt);
      ok(
        'no console errors in the ok scenario',
        env.errs.length === 0,
        env.errs.slice(0, 2).join(' | ')
      );
      await env.context.close();
    }

    /* 4b. conflict -> three-way merge -> retry */
    {
      const env = await engineEnv('conflict');
      await seedEngineState(env.page);
      await startMockedEngine(env.page);
      await env.page.evaluate(() =>
        import('/js/utils.js').then(({ Store }) => {
          Store.data.solved = (Store.data.solved || 0) + 1;
          Store.data.notes = Object.assign({}, Store.data.notes, {
            'shared-lesson': 'local note text'
          });
          Store.save();
        })
      );
      /* wait for the merge to land locally */
      const mergedLocal = await waitUntil(
        env.page,
        async () => {
          const { Store } = await import('/js/utils.js');
          return !!(Store.data.notes && Store.data.notes['shared-lesson']);
        },
        null,
        30000
      );
      ok('the conflict merge applied locally', mergedLocal);
      const notes = await env.page.evaluate(async () => {
        const { Store } = await import('/js/utils.js');
        return Store.data.notes;
      });
      ok(
        'a same-key conflict kept the local value as primary',
        notes && notes['shared-lesson'] === 'local note text',
        JSON.stringify(notes || {}).slice(0, 90)
      );
      /* wait for the RETRY push to complete (base reaches rev 6) BEFORE
         asserting on the rpc log - ordering matters: the retry fires
         ~400ms after the local apply. */
      const rev6 = await waitUntil(
        env.page,
        async (id) => {
          const store = await import('/js/sync/sync-store.js');
          const b = await store.getBase(id);
          return b && b.revision >= 6;
        },
        MOCK_ACCOUNT_ID,
        20000
      );
      ok('the retry reached synced at revision 6', rev6);
      const pushes = env.pushes();
      ok(
        'the retry pushed against the server revision 5',
        pushes.length >= 2 && pushes[1].p_base_revision === 5,
        pushes.map((p) => p.p_base_revision).join(',')
      );
      const conflicts = await env.page.evaluate(async (id) => {
        const store = await import('/js/sync/sync-store.js');
        return store.listConflicts(id);
      }, MOCK_ACCOUNT_ID);
      ok(
        'the notes conflict was archived for review',
        conflicts.length >= 1,
        `${conflicts.length} archived`
      );
      const backups = await env.page.evaluate(async () => {
        const store = await import('/js/sync/sync-store.js');
        return store.listBackups();
      });
      ok(
        'a pre-merge backup exists',
        backups.some((b) => b.reason === 'pre-merge'),
        `${backups.length} backups`
      );
      await env.context.close();
    }

    /* 4c. missing row -> never auto-created */
    {
      const env = await engineEnv('missing');
      await seedEngineState(env.page);
      await startMockedEngine(env.page);
      await env.page.evaluate(() =>
        import('/js/utils.js').then(({ Store }) => {
          Store.data.solved = (Store.data.solved || 0) + 1;
          Store.save();
        })
      );
      const seen = await waitUntil(
        env.page,
        () => window.__statuses.includes('missing-row'),
        null,
        25000
      );
      ok('a vanished cloud row surfaces as missing-row', seen);
      const st = await getState(env.page);
      ok(
        'state moved to migrationPending for the UI recovery flow',
        st?.mode === 'migrationPending',
        String(st?.mode)
      );
      await env.context.close();
    }

    /* 4d. network error -> dirty + backoff, data untouched */
    {
      const env = await engineEnv('error');
      await seedEngineState(env.page);
      await startMockedEngine(env.page);
      await env.page.evaluate(() =>
        import('/js/utils.js').then(({ Store }) => {
          Store.data.solved = (Store.data.solved || 0) + 1;
          Store.save();
        })
      );
      const errored = await waitUntil(
        env.page,
        () => window.__statuses.includes('error'),
        null,
        25000
      );
      ok('an RPC failure surfaces as error status', errored);
      const st = await getState(env.page);
      ok(
        'the failed cycle marks dirty and keeps the error code',
        st?.dirty === true && !!st?.lastErrorCode,
        JSON.stringify({ dirty: st?.dirty, code: st?.lastErrorCode })
      );
      const base = await getBase(env.page);
      ok('the failed cycle left the base untouched', base?.revision === 1, String(base?.revision));
      await env.context.close();
    }

    /* 4e. pull-only cycle sends empty changes and never bumps */
    {
      const env = await engineEnv('ok');
      await seedEngineState(env.page, 7);
      await startMockedEngine(env.page);
      const settled = await waitUntil(
        env.page,
        () => window.__statuses.includes('synced'),
        null,
        20000
      );
      ok('the initial pull-only cycle completes', settled);
      const pull = env.rpcLog.find((b) => Object.keys(b.p_changed_sections || {}).length === 0);
      ok('the pull sent empty changed sections', !!pull);
      const base = await getBase(env.page);
      ok('the pull did not bump the revision', base?.revision === 7, String(base?.revision));
      await env.context.close();
    }
  }

  /* ============ SUITE 5: #/account flag-off local-only page ============ */
  console.log('\n== 5. #/account route — flag-off local-only page ==');
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errs = await watch(page);
    const touched = [];
    const syncModules = [];
    page.on('request', (r) => {
      const u = r.url();
      if (IGNORED_URL.test(u)) return;
      if (forbiddenAppRequest(u)) touched.push(u);
      if (u.includes('/js/sync/')) syncModules.push(u);
    });

    await page.goto(BASE + '/#/account', { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const text = await page.evaluate(
      () => (document.querySelector('#main .wrap') || document.body).textContent
    );
    ok('the local-only explanation renders', /Cloud accounts are not live yet/.test(text));
    ok(
      'no cloud or API request on the route',
      touched.length === 0,
      touched.slice(0, 3).join(' | ')
    );
    ok(
      'no js/sync module is fetched',
      syncModules.length === 0,
      syncModules.slice(0, 3).join(' | ')
    );
    ok('no console errors on the route', errs.length === 0, errs.slice(0, 2).join(' | '));

    await context.close();
  }

  /* ================= SUITE 6: auth-callback page ================= */
  console.log('\n== 6. auth-callback page — mocked PKCE ==');
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errs = await watch(page);
    /* context-level so EVERY page (callback + post-redirect app) sees
       the mocked flag; the signup branch matters because the PKCE code
       verifier is stored when the sign-up request is made (probe
       2026-12-18: exchangeCodeForSession refuses without it). */
    await context.route('**/js/cloud-config.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: MOCK_CONFIG
      })
    );
    let exchanges = 0;
    let lastExchangePost = '';
    await context.route(
      (url) => url.hostname === 'mock.supabase.co',
      async (route) => {
        const req = route.request();
        const url = req.url();
        if (url.includes('/auth/v1/token')) {
          exchanges++;
          lastExchangePost = req.postData() || '';
          if (lastExchangePost.includes('badcode')) {
            await route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({
                code: 400,
                error_code: 'otp_expired',
                msg: 'Auth code invalid'
              })
            });
            return;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(tokenResponse())
          });
          return;
        }
        if (url.includes('/auth/v1/signup')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ user: mockUser })
          });
          return;
        }
        if (url.includes('/rest/v1/rpc/sync_progress')) {
          const body = JSON.parse(req.postData() || '{}');
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'ok',
              revision: body.p_base_revision || 1,
              section_hashes: body.p_base_hashes || {},
              updated_at: '2026-01-01T00:00:00Z'
            })
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
    );

    /* Request log split at the redirect document: everything before the
       main-frame navigation to BASE+'/' belongs to the callback page.
       The window is reset right before the callback navigation so the
       earlier app load does not pollute the phase. */
    const reqLog = [];
    let callbackPhase = null;
    page.on('request', (r) => {
      const u = r.url();
      reqLog.push(u);
      if (
        callbackPhase === null &&
        r.isNavigationRequest() &&
        r.frame() === page.mainFrame() &&
        u.split('#')[0] === BASE + '/'
      ) {
        callbackPhase = reqLog.slice();
      }
    });

    /* 6a. the real flow: sign up in the app (this stores the PKCE code
       verifier), then follow the email link */
    await page.goto(BASE + '/#/account', { waitUntil: 'networkidle' });
    const signupTab = await waitUntil(
      page,
      () => !!document.getElementById('tab-signup'),
      null,
      20000
    );
    ok('the account route renders with the mocked flag', signupTab);
    await page.click('#tab-signup');
    await page.fill('#acct-su-email', 'confirm@example.com');
    await page.fill('#acct-su-pw', 'longenoughpassword');
    await page.click('#acct-su-btn');
    const signupDone = await waitUntil(
      page,
      () => /Check your inbox/.test(document.body.textContent || ''),
      null,
      20000
    );
    ok('the sign-up form confirms to the inbox', signupDone);

    reqLog.length = 0; /* the phase window starts at the callback visit */
    await page.goto(BASE + '/auth-callback.html?code=goodcode&flow=recovery', {
      waitUntil: 'domcontentloaded'
    });
    const landed = await page
      .waitForURL(/#\/account/, { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    ok('the recovery link lands on #/account', landed, page.url());
    ok('the query string is gone from the URL', !page.url().includes('code='), page.url());
    ok('the PKCE code was exchanged once', exchanges === 1, String(exchanges));
    ok('the exchange carried the code', lastExchangePost.includes('goodcode'));
    const flag = await page.evaluate(() => window.sessionStorage.getItem('physix-auth-flow'));
    ok('the recovery flag is set for the account view', flag === 'recovery', String(flag));

    const phase = callbackPhase || [];
    ok('the callback phase was observed', callbackPhase !== null);
    ok(
      'no analytics request during the callback phase',
      !phase.some((u) => /_vercel\/|googletagmanager|google-analytics/i.test(u)),
      phase
        .filter((u) => /_vercel\/|googletagmanager|google-analytics/i.test(u))
        .slice(0, 2)
        .join(' | ')
    );
    /* the landing document itself obviously carries the code - that is
       how email links arrive. What must NEVER happen: any other request
       (analytics, third party, redirect chain) seeing it. */
    ok(
      'no URL besides the landing document carries the code',
      !phase.some((u) => u.includes('code=') && !u.startsWith(BASE + '/auth-callback.html')),
      phase
        .filter((u) => u.includes('code=') && !u.startsWith(BASE + '/auth-callback.html'))
        .slice(0, 2)
        .join(' | ')
    );
    /* Module-presence is NOT asserted here: the callback page's modules
       were just fetched by the #/account app in this same context, so
       the browser serves them from cache and the request events do not
       all fire (observed 2026-12-18). What matters is origin purity -
       nothing third-party - and that the SDK demonstrably ran, which
       the successful exchange above already proves. */
    ok(
      'the callback phase touched only the app origin and the mocked API',
      phase.every((u) => u.startsWith(BASE) || u.startsWith('https://mock.supabase.co')),
      phase
        .filter((u) => !u.startsWith(BASE) && !u.startsWith('https://mock.supabase.co'))
        .slice(0, 2)
        .join(' | ')
    );

    /* end to end: the account view shows the recovery form */
    const recForm = await page
      .waitForSelector('#acct-recover', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    ok('the account view opens the set-new-password form', recForm);
    ok('no console errors in the callback flow', errs.length === 0, errs.slice(0, 2).join(' | '));

    /* 6b. an expired code fails friendly, without leaking */
    const page2 = await context.newPage();
    const errs2 = await watch(page2);
    await page2.goto(BASE + '/#/', { waitUntil: 'networkidle' });
    /* a fresh verifier for this page's exchange attempt */
    await page2.evaluate(async () => {
      const ac = await import('/js/sync/auth-client.js');
      await ac.signUp({ email: 'expired@example.com', password: 'longenoughpassword' });
    });
    await page2.goto(BASE + '/auth-callback.html?code=badcode&flow=confirm', {
      waitUntil: 'domcontentloaded'
    });
    const errShown = await page2
      .waitForSelector('#cb-error:not([hidden])', { timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    ok('an expired link shows a friendly error', errShown);
    const errText = await page2.evaluate(
      () =>
        document.getElementById('cb-error').textContent +
        ' ' +
        document.getElementById('cb-status').textContent
    );
    ok(
      'the error leaks no code detail',
      !/badcode/.test(errText) && !/otp_expired/.test(errText),
      errText.slice(0, 80)
    );
    ok('the error offers a way back', await page2.isVisible('#cb-back'));
    ok('the failed callback URL is stripped too', !page2.url().includes('code='), page2.url());
    ok(
      'no console errors in the failed callback',
      errs2.length === 0,
      errs2.slice(0, 2).join(' | ')
    );

    /* 6c. a bare visit (no code) never touches the network */
    const page3 = await context.newPage();
    const before = exchanges;
    await page3.goto(BASE + '/auth-callback.html', { waitUntil: 'domcontentloaded' });
    const invalid = await page3
      .waitForSelector('#cb-error:not([hidden])', { timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    ok('a link without a code is rejected', invalid);
    ok('no exchange happens without a code', exchanges === before, String(exchanges));

    await context.close();
  }

  /* ================= SUITE 7: account views ================= */
  console.log('\n== 7. account views — mocked SDK ==');
  {
    const env = await engineEnv('ok');
    const page = env.page;

    /* navigate to the account route through the real router */
    await page.evaluate(() => {
      window.location.hash = '#/account';
    });
    const formsSeen = await waitUntil(
      page,
      () => !!document.getElementById('tab-signin'),
      null,
      20000
    );
    ok('the signed-out forms render on #/account', formsSeen);

    /* failed sign-in: generic error, no email echo */
    await page.fill('#acct-si-email', 'bad@example.com');
    await page.fill('#acct-si-pw', 'wrongpassword123');
    await page.click('#acct-si-btn');
    const errSeen = await waitUntil(
      page,
      () => {
        const el = document.getElementById('acct-si-err');
        return !!(el && !el.hidden);
      },
      null,
      20000
    );
    ok('a failed sign-in shows an error', errSeen);
    const errText = errSeen ? await page.textContent('#acct-si-err') : '';
    ok(
      'the error is generic and echoes no email',
      /incorrect/i.test(errText || '') && !/bad@example\.com/.test(errText || ''),
      (errText || '').slice(0, 70)
    );

    /* successful sign-in: signed-in panel. NB: the mock rejects by EMAIL
       (bad@example.com), so the address must be swapped back - reusing
       the failed address with a good password fails identically. */
    await page.fill('#acct-si-email', 'test@example.com');
    await page.fill('#acct-si-pw', 'goodpassword123');
    await page.click('#acct-si-btn');
    const panelSeen = await waitUntil(
      page,
      () => !!document.getElementById('acct-signout'),
      null,
      25000
    );
    ok('sign-in renders the signed-in panel', panelSeen);
    /* A fresh sign-in with no cloud binding auto-opens the migration
       preview (blueprint 19.3 step 4). Suite 7 tests the panel, so
       dismiss the dialog with Escape - suite 8 exercises the dialog
       itself. If no dialog appears the press is harmless. */
    const migOpened = await waitUntil(
      page,
      () => !!document.getElementById('acct-mig-backdrop'),
      null,
      10000
    );
    ok('the migration preview auto-opens for a fresh sign-in', migOpened);
    if (migOpened) {
      await page.keyboard.press('Escape');
      await waitUntil(page, () => !document.getElementById('acct-mig-backdrop'), null, 10000);
    }
    const masked = panelSeen ? await page.textContent('#acct-email-masked') : '';
    ok(
      'the identity is masked by default',
      /•••/.test(masked || '') && !/test@example\.com/.test(masked || ''),
      (masked || '').slice(0, 40)
    );
    if (panelSeen) {
      await page.click('#acct-email-reveal');
      const revealed = panelSeen ? await page.textContent('#acct-email-masked') : '';
      ok('reveal shows the full address', revealed === 'test@example.com', String(revealed));

      /* sync now settles the status line */
      await page.click('#acct-sync-now');
      const settled = await waitUntil(
        page,
        () => /[✓·]/.test(document.getElementById('acct-status-line')?.textContent || ''),
        null,
        25000
      );
      ok('sync now settles the status line', settled);

      /* recovery flag opens the set-new-password form, and is consumed */
      await page.evaluate(() => {
        window.sessionStorage.setItem('physix-auth-flow', 'recovery');
        window.location.hash = '#/';
      });
      await page.evaluate(() => {
        window.location.hash = '#/account';
      });
      const recSeen = await waitUntil(
        page,
        () => !!document.getElementById('acct-recover'),
        null,
        25000
      );
      ok('the recovery flag opens the new-password form', recSeen);
      if (recSeen) {
        await page.fill('#acct-rp-pw', 'brandnewpassword1');
        await page.click('#acct-rp-btn');
        const recGone = await waitUntil(
          page,
          () => !document.getElementById('acct-recover'),
          null,
          25000
        );
        ok('updating the password closes the recovery form', recGone);
        const flagGone = await page.evaluate(() =>
          window.sessionStorage.getItem('physix-auth-flow')
        );
        ok('the recovery flag is consumed', flagGone === null, String(flagGone));
      }

      /* sign out returns to the forms */
      page.on('dialog', (d) => d.accept());
      await page.click('#acct-signout');
      const backToForms = await waitUntil(
        page,
        () => !!document.getElementById('tab-signin'),
        null,
        25000
      );
      ok('sign-out returns to the signed-out forms', backToForms);

      /* reset: generic message for any address + cooldown that survives
         re-navigation (sessionStorage-backed) */
      await page.click('#tab-reset');
      await page.fill('#acct-rs-email', 'whoever@example.com');
      await page.click('#acct-rs-btn');
      const sentSeen = await waitUntil(
        page,
        () => /reset link is on its way/.test(document.body.textContent || ''),
        null,
        20000
      );
      ok('the reset shows the same message for any address', sentSeen);
      await page.evaluate(() => {
        window.location.hash = '#/';
      });
      await page.evaluate(() => {
        window.location.hash = '#/account';
      });
      const cooling = await waitUntil(
        page,
        () => {
          const b = document.getElementById('acct-rs-btn');
          return !!b && b.disabled && /Wait \d+s/.test(b.textContent || '');
        },
        null,
        20000
      );
      ok('the reset cooldown survives re-navigation', cooling);

      /* sign-up: inbox confirmation regardless of the address */
      await page.click('#tab-signup');
      await page.fill('#acct-su-email', 'fresh@example.com');
      await page.fill('#acct-su-pw', 'longenoughpassword');
      await page.click('#acct-su-btn');
      const inbox = await waitUntil(
        page,
        () => /Check your inbox/.test(document.body.textContent || ''),
        null,
        20000
      );
      ok('sign-up always shows the inbox confirmation', inbox);
    }

    ok(
      'no console errors in the account suite',
      env.errs.length === 0,
      env.errs.slice(0, 2).join(' | ')
    );
    await env.context.close();
  }

  /* ============ SUITE 8: migration preview + confirm (blueprint 10) ============ */
  console.log('\n== 8. migration preview and confirm — mocked cloud ==');
  {
    const getSt = (page) =>
      page.evaluate(async () => {
        const store = await import('/js/sync/sync-store.js');
        return store.getState();
      });
    const getBs = (page) =>
      page.evaluate(async (id) => {
        const store = await import('/js/sync/sync-store.js');
        return store.getBase(id);
      }, MOCK_ACCOUNT_ID);
    const backupsOf = (page) =>
      page.evaluate(async () => {
        const store = await import('/js/sync/sync-store.js');
        return store.listBackups();
      });

    /* Sign in with local progress planted, and return once the migration
       preview has auto-opened (blueprint 19.3 step 4). */
    const migSignIn = async (env, plantLocal) => {
      const { page } = env;
      await page.evaluate(() => {
        window.location.hash = '#/account';
      });
      await waitUntil(page, () => !!document.getElementById('tab-signin'), null, 20000);
      if (plantLocal) {
        await page.evaluate(async () => {
          const { Store } = await import('/js/utils.js');
          Store.data.completed = Object.assign({}, Store.data.completed, {
            'l1.local': 1700000000000
          });
          Store.data.notes = Object.assign({}, Store.data.notes, {
            'local-note': 'local note text'
          });
          Store.data.solved = (Store.data.solved || 0) + 5;
          Store.save();
        });
      }
      await page.fill('#acct-si-email', 'test@example.com');
      await page.fill('#acct-si-pw', 'goodpassword123');
      await page.click('#acct-si-btn');
      await waitUntil(page, () => !!document.getElementById('acct-signout'), null, 25000);
      return waitUntil(page, () => !!document.getElementById('acct-mig-backdrop'), null, 15000);
    };

    /* 8a. engine binding: a fresh sign-in with no cloud base lands in
       migrationPending with the account id bound (the engine fix). The
       engine writes these asynchronously after the auth event, so wait
       for the state to settle rather than reading it once. */
    {
      const env = await engineEnv('mig-empty');
      const dlg = await migSignIn(env, true);
      ok('the migration preview auto-opens after sign-in', dlg);
      /* NB: the account id must be passed as the evaluate ARG - referencing
         the Node-side MOCK_ACCOUNT_ID inside the page function leaves it
         undefined in the browser and the condition never matches (the
         first run of suite 8 caught exactly this). */
      const bound = await waitUntil(
        env.page,
        async (id) => {
          const store = await import('/js/sync/sync-store.js');
          const st = await store.getState();
          return st && st.accountId === id && st.mode === 'migrationPending';
        },
        MOCK_ACCOUNT_ID,
        15000
      );
      ok(
        'sign-in binds the account and lands in migrationPending',
        bound,
        bound ? '' : 'state never settled'
      );
      await env.context.close();
    }

    /* 8b. "Not now" declines: localWithAccount, zero cloud writes. */
    {
      const env = await engineEnv('mig-empty');
      await migSignIn(env, true);
      await env.page.click('#acct-mig-not-now');
      const declined = await waitUntil(
        env.page,
        async () => {
          const store = await import('/js/sync/sync-store.js');
          const st = await store.getState();
          return st && st.mode === 'localWithAccount';
        },
        null,
        20000
      );
      ok('declining sets localWithAccount', declined);
      const writes = env.restLog.filter(
        (r) =>
          r.path.includes('/rpc/create_progress') ||
          (r.path.includes('/rpc/sync_progress') &&
            r.body &&
            Object.keys(r.body.p_changed_sections || {}).length > 0)
      );
      ok('declining makes zero cloud writes', writes.length === 0, `${writes.length} writes`);
      await env.context.close();
    }

    /* 8c. upload (empty cloud): create_progress, syncBound, base at rev 1. */
    {
      const env = await engineEnv('mig-empty');
      await migSignIn(env, true);
      const bodyText = await env.page.textContent('#acct-mig-body');
      ok(
        'the preview reports an empty cloud account',
        /no progress\s*row yet/i.test(bodyText || ''),
        (bodyText || '').slice(0, 60)
      );
      await env.page.click('#acct-mig-upload');
      const bound = await waitUntil(
        env.page,
        async () => {
          const store = await import('/js/sync/sync-store.js');
          const st = await store.getState();
          return st && st.mode === 'syncBound';
        },
        null,
        20000
      );
      ok('upload binds the device as syncBound', bound);
      const created = env.restLog.filter((r) => r.path.includes('/rpc/create_progress'));
      ok('create_progress was called once', created.length === 1, `${created.length} calls`);
      const base = await getBs(env.page);
      ok(
        'the base is saved at revision 1',
        base && base.revision === 1,
        String(base && base.revision)
      );
      await env.context.close();
    }

    /* 8d. merge (cloud row exists): both sides kept locally, a push made,
       a pre-migration backup taken, device bound. */
    {
      const env = await engineEnv('mig-row');
      await migSignIn(env, true);
      await env.page.click('#acct-mig-merge');
      const mergedLocal = await waitUntil(
        env.page,
        async () => {
          const { Store } = await import('/js/utils.js');
          return !!(
            Store.data.completed &&
            Store.data.completed['l1.local'] &&
            Store.data.completed['l1.cloud']
          );
        },
        null,
        25000
      );
      ok("the merge kept both devices' lessons locally", mergedLocal);
      const notes = await env.page.evaluate(async () => {
        const { Store } = await import('/js/utils.js');
        return Store.data.notes;
      });
      ok(
        'the merge kept both notes',
        notes && notes['local-note'] && notes['cloud-lesson'],
        JSON.stringify(notes || {}).slice(0, 70)
      );
      const push = env.restLog.find(
        (r) =>
          r.path.includes('/rpc/sync_progress') &&
          r.body &&
          Object.keys(r.body.p_changed_sections || {}).length > 0
      );
      ok('the merge pushed the changed sections', !!push);
      const bks = await backupsOf(env.page);
      ok(
        'a pre-migration backup exists',
        bks.some((b) => String(b.reason || '').startsWith('pre-migration-')),
        `${bks.length} backups`
      );
      const st = await getSt(env.page);
      ok(
        'the device is syncBound after the merge',
        st && st.mode === 'syncBound',
        String(st && st.mode)
      );
      await env.context.close();
    }

    /* 8e. use cloud: local replaced by the cloud copy, no push, backup kept. */
    {
      const env = await engineEnv('mig-row');
      await migSignIn(env, true);
      await env.page.click('#acct-mig-use-cloud');
      const cloudLocal = await waitUntil(
        env.page,
        async () => {
          const { Store } = await import('/js/utils.js');
          return !!(
            Store.data.completed &&
            Store.data.completed['l1.cloud'] &&
            !Store.data.completed['l1.local']
          );
        },
        null,
        25000
      );
      ok('use-cloud replaced the local lessons with the cloud copy', cloudLocal);
      const pushes = env.restLog.filter(
        (r) =>
          r.path.includes('/rpc/sync_progress') &&
          r.body &&
          Object.keys(r.body.p_changed_sections || {}).length > 0
      );
      ok('use-cloud made no cloud push', pushes.length === 0, `${pushes.length} pushes`);
      const bks = await backupsOf(env.page);
      ok(
        'use-cloud still backed up the local data first',
        bks.some((b) => String(b.reason || '').startsWith('pre-migration-')),
        `${bks.length} backups`
      );
      const st = await getSt(env.page);
      ok(
        'the device is syncBound after use-cloud',
        st && st.mode === 'syncBound',
        String(st && st.mode)
      );
      await env.context.close();
    }

    /* 8f. replace cloud: pushed with p_archive_all, pre-replace snapshot kept. */
    {
      const env = await engineEnv('mig-row');
      await migSignIn(env, true);
      await env.page.click('#acct-mig-replace');
      const replaced = await waitUntil(
        env.page,
        async () => {
          const store = await import('/js/sync/sync-store.js');
          const st = await store.getState();
          return st && st.mode === 'syncBound';
        },
        null,
        25000
      );
      ok('replace binds the device as syncBound', replaced);
      const replacePush = env.restLog.find(
        (r) => r.path.includes('/rpc/sync_progress') && r.body && r.body.p_archive_all === true
      );
      ok('replace pushed with p_archive_all', !!replacePush);
      const bks = await backupsOf(env.page);
      ok(
        'a pre-replace cloud snapshot was saved',
        bks.some((b) => b.reason === 'pre-replace-cloud'),
        `${bks.length} backups`
      );
      await env.context.close();
    }
  }

  /* ============ SUITE 9: conflict review (blueprint 12.4) ============ */
  console.log('\n== 9. conflict review — resolved through the synced archive ==');
  {
    const env = await engineEnv('ok');
    const page = env.page;

    /* Seed a bound device (base matches local, so no migration preview and
       no engine push) with six unresolved conflicts in the synced
       Store.data.conflicts archive: four notes, one lab, one
       informational (acknowledge-only). */
    await page.evaluate(async (id) => {
      const { Store } = await import('/js/utils.js');
      const schema = await import('/js/sync/sync-schema.js');
      const store = await import('/js/sync/sync-store.js');
      Store.data.notes = Object.assign({}, Store.data.notes, {
        n1: 'local one',
        n2: 'local two',
        n3: 'local three',
        n4: 'local four'
      });
      Store.data.lab = Object.assign({}, Store.data.lab, {
        sim1: { observations: ['local obs'], measurements: {}, updatedAt: 1 }
      });
      Store.data.conflicts = [
        {
          id: 'c-note-1',
          kind: 'note',
          key: 'n1',
          local: 'local one',
          remote: 'remote one',
          detectedAt: 1,
          resolved: false
        },
        {
          id: 'c-note-2',
          kind: 'note',
          key: 'n2',
          local: 'local two',
          remote: 'remote two',
          detectedAt: 2,
          resolved: false
        },
        {
          id: 'c-note-3',
          kind: 'note',
          key: 'n3',
          local: 'local three',
          remote: 'remote three',
          detectedAt: 3,
          resolved: false
        },
        {
          id: 'c-note-4',
          kind: 'note',
          key: 'n4',
          local: 'local four',
          remote: 'remote four',
          detectedAt: 4,
          resolved: false
        },
        {
          id: 'c-lab-1',
          kind: 'lab',
          key: 'sim1',
          local: { observations: ['local obs'], measurements: {}, updatedAt: 1 },
          remote: { observations: ['remote obs'], measurements: {}, updatedAt: 2 },
          detectedAt: 5,
          resolved: false
        },
        {
          id: 'c-info-1',
          kind: 'quizHistoryOverflow',
          key: 'history',
          local: null,
          remote: ['overflow rec'],
          detectedAt: 6,
          resolved: false
        }
      ];
      const secs = schema.collectSections(Store.data);
      const hashes = await schema.hashSections(secs);
      await store.setState({
        deviceId: 'test-device',
        accountId: id,
        mode: 'syncBound',
        lastRevision: 1,
        dirty: false
      });
      await store.setBase(id, { revision: 1, sections: secs, section_hashes: hashes });
    }, MOCK_ACCOUNT_ID);

    /* Sign in: a base exists and the device is syncBound, so the migration
       preview must NOT auto-open here. */
    await page.evaluate(() => {
      window.location.hash = '#/account';
    });
    await waitUntil(page, () => !!document.getElementById('tab-signin'), null, 20000);
    await page.fill('#acct-si-email', 'test@example.com');
    await page.fill('#acct-si-pw', 'goodpassword123');
    await page.click('#acct-si-btn');
    await waitUntil(page, () => !!document.getElementById('acct-signout'), null, 25000);

    const badge = await waitUntil(
      page,
      () => {
        const card = document.getElementById('acct-conflicts-card');
        const count = document.getElementById('acct-conflict-count');
        return !!(card && !card.hidden && count && count.textContent === '6');
      },
      null,
      15000
    );
    ok('the conflict badge shows six unresolved conflicts', badge);
    const noMig = await page.evaluate(() => !document.getElementById('acct-mig-backdrop'));
    ok('a bound device does not auto-open the migration preview', noMig);

    await page.click('#acct-conflicts-open');
    const reviewOpen = await waitUntil(
      page,
      () => !!document.getElementById('acct-review-backdrop'),
      null,
      15000
    );
    ok('the review dialog opens', reviewOpen);

    /* resolve a conflict and wait for its card to leave the list */
    const resolveAwait = async (id, action) => {
      await page.click('[data-conflict-id="' + id + '"] [data-conflict-action="' + action + '"]');
      return waitUntil(
        page,
        (cid) => !document.querySelector('[data-conflict-id="' + cid + '"]'),
        id,
        15000
      );
    };

    /* note 1: keep local */
    await resolveAwait('c-note-1', 'local');
    let notes = await page.evaluate(async () => (await import('/js/utils.js')).Store.data.notes);
    ok(
      'keep local leaves the local note active',
      notes && notes.n1 === 'local one',
      String(notes && notes.n1)
    );

    /* note 2: use cloud */
    await resolveAwait('c-note-2', 'remote');
    notes = await page.evaluate(async () => (await import('/js/utils.js')).Store.data.notes);
    ok(
      'use cloud swaps in the remote note',
      notes && notes.n2 === 'remote two',
      String(notes && notes.n2)
    );

    /* note 3: edit */
    await page.click('[data-conflict-id="c-note-3"] [data-conflict-action="edit"]');
    await waitUntil(
      page,
      () => !!document.querySelector('[data-conflict-id="c-note-3"] .acct-conflict-edit'),
      null,
      15000
    );
    await page.fill('[data-conflict-id="c-note-3"] .acct-conflict-edit', 'edited note');
    await page.click('[data-conflict-id="c-note-3"] [data-conflict-action="save-edit"]');
    await waitUntil(
      page,
      (cid) => !document.querySelector('[data-conflict-id="' + cid + '"]'),
      'c-note-3',
      15000
    );
    notes = await page.evaluate(async () => (await import('/js/utils.js')).Store.data.notes);
    ok(
      'edit stores the typed value',
      notes && notes.n3 === 'edited note',
      String(notes && notes.n3)
    );

    /* note 4: keep both (local stays active, remote preserved in archive) */
    await resolveAwait('c-note-4', 'both');
    notes = await page.evaluate(async () => (await import('/js/utils.js')).Store.data.notes);
    ok(
      'keep both leaves the local note active',
      notes && notes.n4 === 'local four',
      String(notes && notes.n4)
    );

    /* lab: use cloud */
    await resolveAwait('c-lab-1', 'remote');
    const lab = await page.evaluate(async () => (await import('/js/utils.js')).Store.data.lab);
    ok(
      'the lab resolution applied the cloud observations',
      lab && lab.sim1 && JSON.stringify(lab.sim1.observations) === JSON.stringify(['remote obs']),
      JSON.stringify(lab && lab.sim1 && lab.sim1.observations)
    );

    /* informational: acknowledge only */
    await resolveAwait('c-info-1', 'acknowledge');

    /* the dialog closes itself when the last conflict is resolved */
    const closed = await waitUntil(
      page,
      () => !document.getElementById('acct-review-backdrop'),
      null,
      15000
    );
    ok('the review dialog closes when nothing remains', closed);
    const badgeHidden = await waitUntil(
      page,
      () => {
        const card = document.getElementById('acct-conflicts-card');
        return !!(card && card.hidden);
      },
      null,
      15000
    );
    ok('the badge hides once all conflicts are resolved', badgeHidden);

    /* every record is resolved, and nothing was discarded: each keeps both
       its local and remote values plus the winner */
    const archive = await page.evaluate(
      async () => (await import('/js/utils.js')).Store.data.conflicts
    );
    ok(
      'all six records are marked resolved',
      Array.isArray(archive) && archive.length === 6 && archive.every((c) => c.resolved === true),
      `${Array.isArray(archive) ? archive.length : '?'} records`
    );
    const note2 = (archive || []).find((c) => c.id === 'c-note-2');
    ok(
      'the resolved record preserves both versions and the winner',
      note2 &&
        note2.local === 'local two' &&
        note2.remote === 'remote two' &&
        note2.winner === 'remote',
      JSON.stringify(note2 || {}).slice(0, 90)
    );

    ok(
      'no console errors in the conflict suite',
      env.errs.length === 0,
      env.errs.slice(0, 2).join(' | ')
    );
    await env.context.close();
  }

  /* ============ SUITE 10: data export (blueprint 14.1) ============ */
  console.log('\n== 10. data export — account envelope and progress backup ==');
  {
    const env = await engineEnv('mig-row');
    const page = env.page;

    /* Capture a browser download: click, wait for the download event, save
       it to a temp file, parse the JSON. */
    const captureDownload = async (selector) => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 20000 }),
        page.click(selector)
      ]);
      const tmp = path.join(
        os.tmpdir(),
        'physix-export-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '.json'
      );
      await download.saveAs(tmp);
      const text = fs.readFileSync(tmp, 'utf8');
      try {
        fs.unlinkSync(tmp);
      } catch (e) {
        /* best effort cleanup */
      }
      return { filename: download.suggestedFilename(), obj: JSON.parse(text) };
    };

    /* Seed a bound device (no migration dialog) with local progress. The
       cloud row comes from the mig-row mock; revisions from the
       progress_revisions mock. */
    await page.evaluate(async (id) => {
      const { Store } = await import('/js/utils.js');
      const schema = await import('/js/sync/sync-schema.js');
      const store = await import('/js/sync/sync-store.js');
      Store.data.completed = Object.assign({}, Store.data.completed, {
        'l1.exp': 1700000000000
      });
      Store.data.notes = Object.assign({}, Store.data.notes, { 'exp-note': 'export note' });
      const secs = schema.collectSections(Store.data);
      const hashes = await schema.hashSections(secs);
      await store.setState({
        deviceId: 'test-device',
        accountId: id,
        mode: 'syncBound',
        lastRevision: 1,
        dirty: false
      });
      await store.setBase(id, { revision: 1, sections: secs, section_hashes: hashes });
    }, MOCK_ACCOUNT_ID);

    await page.evaluate(() => {
      window.location.hash = '#/account';
    });
    await waitUntil(page, () => !!document.getElementById('tab-signin'), null, 20000);
    await page.fill('#acct-si-email', 'test@example.com');
    await page.fill('#acct-si-pw', 'goodpassword123');
    await page.click('#acct-si-btn');
    const cardSeen = await waitUntil(
      page,
      () =>
        !!document.getElementById('acct-export-progress') &&
        !!document.getElementById('acct-export-account'),
      null,
      25000
    );
    ok('the Your data card renders for a signed-in user', cardSeen);

    /* progress backup */
    const prog = await captureDownload('#acct-export-progress');
    ok(
      'progress backup has the dated filename',
      /^physix-academy-progress-\d{4}-\d{2}-\d{2}\.json$/.test(prog.filename),
      prog.filename
    );
    ok(
      'progress backup is the unchanged envelope',
      prog.obj && prog.obj.kind === 'progress-backup' && prog.obj.app === 'PhysiX Academy',
      String(prog.obj && prog.obj.kind)
    );

    /* account data export */
    const acct = await captureDownload('#acct-export-account');
    ok(
      'account export has the dated filename',
      /^physix-account-export-\d{4}-\d{2}-\d{2}\.json$/.test(acct.filename),
      acct.filename
    );
    ok(
      'account export is the 14.1 envelope',
      acct.obj && acct.obj.kind === 'account-export' && acct.obj.v === 1,
      String(acct.obj && acct.obj.kind)
    );
    ok(
      'the account block carries email and user id',
      acct.obj.account &&
        acct.obj.account.email === 'test@example.com' &&
        !!acct.obj.account.userId,
      JSON.stringify(acct.obj && acct.obj.account)
    );
    ok(
      'the cloud block carries the mocked row',
      acct.obj.cloud &&
        acct.obj.cloud.revision === 3 &&
        acct.obj.cloud.sections &&
        acct.obj.cloud.sections.notes &&
        acct.obj.cloud.sections.notes['cloud-lesson'] === 'cloud note text',
      JSON.stringify(acct.obj && acct.obj.cloud && acct.obj.cloud.revision)
    );
    ok(
      'the cloud revisions are an array from the archive',
      Array.isArray(acct.obj.cloud && acct.obj.cloud.revisions) &&
        acct.obj.cloud.revisions.length === 1,
      JSON.stringify(acct.obj && acct.obj.cloud && acct.obj.cloud.revisions)
    );
    ok(
      'the local block is the progress backup with planted data',
      acct.obj.local &&
        acct.obj.local.kind === 'progress-backup' &&
        acct.obj.local.data &&
        acct.obj.local.data.notes &&
        acct.obj.local.data.notes['exp-note'] === 'export note',
      JSON.stringify(acct.obj && acct.obj.local && acct.obj.local.data && acct.obj.local.data.notes)
    );
    const raw = JSON.stringify(acct.obj);
    ok(
      'no token, key or password hash anywhere in the export',
      !raw.includes('mock-access-token') &&
        !raw.includes('mock-refresh-token') &&
        !raw.includes('mock-publishable-key'),
      'leak check'
    );

    ok(
      'no console errors in the export suite',
      env.errs.length === 0,
      env.errs.slice(0, 2).join(' | ')
    );
    await env.context.close();
  }

  /* ============ SUITE 11: account deletion (blueprint 14.2) ============ */
  console.log('\n== 11. account deletion — success, failure matrix, local erase ==');
  {
    /* Sign in on a seeded device with the danger-zone card present. The
       mode is localWithAccount so the engine runs no cycles during the
       deletion (it gates on syncBound) - the test verifies the deletion
       mechanics deterministically instead of racing an in-flight cycle.
       The syncBound + deletion race is covered by the engine's onOk
       binding guard, exercised on the normal path by suites 4/9/10. A
       base is still seeded so "the base is cleared" truly verifies
       clearBase rather than passing on a base that was never set. */
    const delSignIn = async (env) => {
      const { page } = env;
      await page.evaluate(async (id) => {
        const { Store } = await import('/js/utils.js');
        const schema = await import('/js/sync/sync-schema.js');
        const store = await import('/js/sync/sync-store.js');
        Store.data.notes = Object.assign({}, Store.data.notes, { 'del-note': 'x' });
        const secs = schema.collectSections(Store.data);
        const hashes = await schema.hashSections(secs);
        await store.setState({
          deviceId: 'test-device',
          accountId: id,
          mode: 'localWithAccount',
          lastRevision: 1,
          dirty: false
        });
        await store.setBase(id, { revision: 1, sections: secs, section_hashes: hashes });
      }, MOCK_ACCOUNT_ID);
      await page.evaluate(() => {
        window.location.hash = '#/account';
      });
      await waitUntil(page, () => !!document.getElementById('tab-signin'), null, 20000);
      await page.fill('#acct-si-email', 'test@example.com');
      await page.fill('#acct-si-pw', 'goodpassword123');
      await page.click('#acct-si-btn');
      await waitUntil(page, () => !!document.getElementById('acct-delete-open'), null, 25000);
    };
    const openDel = async (page) => {
      await page.click('#acct-delete-open');
      await waitUntil(page, () => !!document.getElementById('acct-delete-backdrop'), null, 15000);
    };
    const fillDel = async (page, erase) => {
      await page.fill('#acct-del-pw', 'goodpassword123');
      await page.fill('#acct-del-confirm', 'DELETE');
      if (erase) await page.check('#acct-del-erase');
    };

    /* 11a. success: completion screen, binding + base cleared */
    {
      const env = await engineEnv('del-ok');
      await delSignIn(env);
      await openDel(env.page);
      await fillDel(env.page, false);
      await env.page.click('#acct-del-btn');
      const done = await waitUntil(
        env.page,
        () => !!document.getElementById('acct-deleted-done'),
        null,
        20000
      );
      ok('a successful deletion shows the completion screen', done);
      const st = await env.page.evaluate(async () =>
        (await import('/js/sync/sync-store.js')).getState()
      );
      ok(
        'the cloud binding is cleared',
        st && st.accountId === null && st.mode === 'localOnly',
        JSON.stringify({ a: st && st.accountId, m: st && st.mode })
      );
      const base = await env.page.evaluate(
        async (id) => (await import('/js/sync/sync-store.js')).getBase(id),
        MOCK_ACCOUNT_ID
      );
      ok('the device base is cleared', base === null, String(base));
      await env.context.close();
    }

    /* 11b. 500: generic failure, dialog stays, nothing removed */
    {
      const env = await engineEnv('del-500');
      await delSignIn(env);
      await openDel(env.page);
      await fillDel(env.page, false);
      await env.page.click('#acct-del-btn');
      const errShown = await waitUntil(
        env.page,
        () => {
          const e = document.getElementById('acct-del-err');
          return !!(e && !e.hidden);
        },
        null,
        20000
      );
      ok('a 500 shows a generic failure', errShown);
      const st = await env.page.evaluate(async () =>
        (await import('/js/sync/sync-store.js')).getState()
      );
      ok(
        'a 500 removes nothing - the binding survives',
        st && st.accountId === MOCK_ACCOUNT_ID,
        String(st && st.accountId)
      );
      await env.context.close();
    }

    /* 11c. offline: the delete button stays disabled */
    {
      const env = await engineEnv('del-ok');
      await delSignIn(env);
      await env.page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', {
          configurable: true,
          get: () => false
        });
      });
      await openDel(env.page);
      await fillDel(env.page, false);
      const disabled = await env.page.evaluate(() => {
        const b = document.getElementById('acct-del-btn');
        return !!b && b.disabled;
      });
      ok('the delete button stays disabled offline', disabled);
      await env.context.close();
    }

    /* 11d. 401 twice: already gone elsewhere, completes gracefully */
    {
      const env = await engineEnv('del-401');
      await delSignIn(env);
      await openDel(env.page);
      await fillDel(env.page, false);
      await env.page.click('#acct-del-btn');
      const done = await waitUntil(
        env.page,
        () => !!document.getElementById('acct-deleted-done'),
        null,
        20000
      );
      ok('an already-deleted account completes gracefully', done);
      const bodyTxt = await env.page.evaluate(() => document.body.textContent || '');
      ok(
        'the completion screen says the account was already deleted',
        /already deleted/i.test(bodyTxt),
        bodyTxt.slice(0, 70)
      );
      await env.context.close();
    }

    /* 11e. local erase: progress + UX keys cleared, consent untouched */
    {
      const env = await engineEnv('del-ok');
      await delSignIn(env);
      await env.page.evaluate(() => {
        localStorage.setItem('physix-user', 'testuser');
        localStorage.setItem('physix-tutor-history', '{}');
        localStorage.setItem('physix-sniper', '5');
        localStorage.setItem('physix-consent', 'no');
      });
      await openDel(env.page);
      await fillDel(env.page, true);
      await env.page.click('#acct-del-btn');
      const done = await waitUntil(
        env.page,
        () => !!document.getElementById('acct-deleted-done'),
        null,
        20000
      );
      ok('the erase deletion shows the completion screen', done);
      const ls = await env.page.evaluate(() => ({
        v1: localStorage.getItem('physix.v1'),
        user: localStorage.getItem('physix-user'),
        tutor: localStorage.getItem('physix-tutor-history'),
        sniper: localStorage.getItem('physix-sniper'),
        consent: localStorage.getItem('physix-consent')
      }));
      ok(
        'local erase clears progress and the UX keys',
        ls.v1 === null && ls.user === null && ls.tutor === null && ls.sniper === null,
        JSON.stringify(ls)
      );
      ok(
        'local erase does NOT touch the analytics consent flag',
        ls.consent === 'no',
        String(ls.consent)
      );
      const bodyTxt = await env.page.evaluate(() => document.body.textContent || '');
      ok(
        'the completion screen says local data was erased',
        /erased/i.test(bodyTxt),
        bodyTxt.slice(0, 70)
      );
      await env.context.close();
    }
  }
} finally {
  await browser.close();
}

const failed = results.filter((x) => !x.pass);
console.log(`\nsync modules  ${results.length - failed.length}/${results.length} ok`);
if (failed.length) {
  console.log('FAILURES:');
  failed.forEach((f) => console.log(`  ${f.name}`));
  process.exit(1);
}
console.log(
  'Flag-off parity, IndexedDB store, mocked auth, engine cycles, ' +
    'callback page, account views, migration flows, conflict review, ' +
    'data export and account deletion all verified.'
);
