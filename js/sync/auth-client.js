/* PhysiX Academy — auth client (Phase 4B Stage 3).
 *
 * DARK BUILD: every export here refuses to build a client while
 * CLOUD_CONFIG.enabled is false, and nothing imports this module until the
 * flag is open (boot.js is the only intended importer). The vendored SDK
 * (~218 KB) is fetched lazily at first use and never before.
 *
 * Contract (blueprint 8):
 *   - PKCE flow, no session-in-URL detection (the analytics-free
 *     auth-callback.html does the manual exchange), session persisted,
 *     tokens auto-refreshed by the SDK.
 *   - Errors are mapped to generic UI messages; the raw SDK message, any
 *     email echo and any token never reach the interface (8.1).
 *   - The client is created once per page load; tests can reset the cache.
 */
import { CLOUD_CONFIG } from '../cloud-config.js';
import { getSupabase } from '../vendor/supabase/supabase-js.mjs';

let client = null;
let initPromise = null;

export function cloudEnabled() {
  return CLOUD_CONFIG.enabled === true;
}

export async function getClient() {
  if (!cloudEnabled()) {
    throw new Error('cloud disabled');
  }
  if (client) return client;
  if (!initPromise) {
    initPromise = (async () => {
      const supabase = await getSupabase();
      client = supabase.createClient(
        CLOUD_CONFIG.supabaseUrl,
        CLOUD_CONFIG.supabasePublishableKey,
        {
          auth: {
            flowType: 'pkce',
            detectSessionInUrl: false,
            persistSession: true,
            autoRefreshToken: true
          }
        }
      );
      return client;
    })().catch((err) => {
      initPromise = null; /* a failed init must not poison later retries */
      throw err;
    });
  }
  return initPromise;
}

/* Test/teardown hook: drop the cached client and any in-flight init. */
export function resetClientCache() {
  client = null;
  initPromise = null;
}

export async function getSession() {
  const c = await getClient();
  const { data } = await c.auth.getSession();
  return data?.session || null;
}

export async function getUser() {
  const c = await getClient();
  const { data } = await c.auth.getUser();
  return data?.user || null;
}

export async function signUp({ email, password, emailRedirectTo }) {
  const c = await getClient();
  const options = emailRedirectTo ? { emailRedirectTo } : undefined;
  return c.auth.signUp({ email, password, options });
}

export async function signIn({ email, password }) {
  const c = await getClient();
  return c.auth.signInWithPassword({ email, password });
}

export async function signOut(scope = 'local') {
  const c = await getClient();
  return c.auth.signOut({ scope });
}

export async function requestPasswordReset(email, redirectTo) {
  const c = await getClient();
  const options = redirectTo ? { redirectTo } : undefined;
  return c.auth.resetPasswordForEmail(email, options);
}

/* Manual PKCE exchange for the analytics-free callback page (8.4/19.4). */
export async function exchangeCodeForSession(code) {
  const c = await getClient();
  return c.auth.exchangeCodeForSession(code);
}

/* Read the signed-in user's own cloud progress row - RLS scopes the
   query to auth.uid(), so no user id is ever sent or trusted (blueprint
   10.4 step 2). Returns { row, error }; row is null when the account has
   no progress row yet. Used by the migration preview. */
export async function getCloudProgress() {
  const c = await getClient();
  const { data, error } = await c
    .from('user_progress')
    .select('sections, section_hashes, revision, updated_at')
    .maybeSingle();
  return { row: data || null, error: error || null };
}

/* Read the signed-in user's own revision-archive rows for the account data
   export (blueprint 14.1): RLS scopes this to auth.uid(), newest first,
   capped at the 20-row archive budget. Returns { rows, error }. */
export async function getCloudRevisions() {
  const c = await getClient();
  const { data, error } = await c
    .from('progress_revisions')
    .select('id, replaced_revision, previous_sections, payload_bytes, client_id, replaced_at')
    .order('id', { ascending: false })
    .limit(20);
  return { rows: data || [], error: error || null };
}

export async function updatePassword(password) {
  const c = await getClient();
  return c.auth.updateUser({ password });
}

/* Delete the signed-in user's cloud account (blueprint 14.2 / 8.4).
   Calls the delete-account Edge Function with the CURRENT access token
   and {confirm:'DELETE'}. Raw fetch (not functions.invoke) so the caller
   sees the exact status code and drives the failure matrix: 200 deleted,
   401 already-gone/expired, 500 server failure, 0 network. The function
   re-verifies the JWT itself and never trusts a body user id. */
export async function deleteAccount() {
  const c = await getClient();
  const { data } = await c.auth.getSession();
  const token = data && data.session ? data.session.access_token : null;
  if (!token) return { status: 401, body: { error: 'unauthorized' } };
  let resp;
  try {
    resp = await fetch(CLOUD_CONFIG.supabaseUrl + '/functions/v1/delete-account', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: CLOUD_CONFIG.supabasePublishableKey,
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify({ confirm: 'DELETE' })
    });
  } catch (e) {
    return { status: 0, body: null, networkError: true };
  }
  let body = null;
  try {
    body = await resp.json();
  } catch (e) {
    body = null;
  }
  return { status: resp.status, body };
}

/* Subscribe to auth state changes; returns an unsubscribe function.
   The callback receives the session (or null) only - never raw errors. */
export async function onAuthChange(callback) {
  const c = await getClient();
  const { data } = c.auth.onAuthStateChange((_event, session) => {
    try {
      callback(session || null);
    } catch {
      /* a broken listener must not break the SDK event chain */
    }
  });
  return () => {
    try {
      data.subscription.unsubscribe();
    } catch {
      /* already gone */
    }
  };
}

/* Generic error mapping (blueprint 8.1): the UI shows these strings and
   nothing derived from the raw error. No email echo, no token, no stack. */
export function mapAuthError(err) {
  const msg = String((err && err.message) || '').toLowerCase();
  /* PKCE links only work in the browser that started the flow - the
     single-use code verifier never leaves that device. Saying so helps
     without revealing anything about the account. */
  if (/verifier not found|code verifier/.test(msg)) {
    return 'Open this link in the same browser where you started — the secure link only works there.';
  }
  if (/invalid login credentials/.test(msg)) {
    return 'Email or password is incorrect.';
  }
  if (/email not confirmed|not confirmed/.test(msg)) {
    return 'Confirm your email first - we can resend the link.';
  }
  if (/rate limit|too many|for security purposes/.test(msg)) {
    return 'Too many attempts. Wait a minute and try again.';
  }
  if (/failed to fetch|network|load failed|timeout/.test(msg)) {
    return 'Connection problem. Check your network and try again.';
  }
  if (/already registered|already exists|user already/.test(msg)) {
    return 'Check your inbox - if this email is new, a confirmation link is on its way.';
  }
  return 'Something went wrong. Try again.';
}
