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
 *
 * RUN:  node tools/verify-sync-modules.mjs [http://127.0.0.1:4311]
 * Env:  PW_CHANNEL (default chrome; CI sets chromium), NODE_PATH for the
 *       playwright module.
 * Exits non-zero on any failed check. Screenshots: none (house rule:
 * verification shots are never committed).
 */
import { createRequire } from 'node:module';
import path from 'node:path';

function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return createRequire(path.join(process.env.APPDATA || '', 'noop.js'))('playwright');
  }
}
const { chromium } = loadPlaywright();
const BASE = process.argv[2] || 'http://127.0.0.1:4311';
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

/* A full mocked environment for one engine scenario: flag-on config
   override, mocked auth, mocked sync RPC whose responses are driven by the
   `scenario` closure variable. Returns handles for assertions. */
async function engineEnv(scenario) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errs = await watch(page);
  const rpcLog = [];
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
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
  );

  await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });
  return {
    context,
    page,
    errs,
    rpcLog,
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

    for (const route of ['/#/', '/#/learn', '/#/progress', '/#/sims']) {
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
console.log('Flag-off parity, IndexedDB store and mocked auth flows all verified.');
