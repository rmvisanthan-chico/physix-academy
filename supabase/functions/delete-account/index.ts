/* PhysiX Academy — delete-account Edge Function (Phase 4B Stage 2).
 *
 * Source of truth: docs/phase4b-blueprint.md Sections 8.4, 14, 18.3E, 20.4.
 * Deployed manually to the hosted project (gate 4B-D5); merging code never
 * deploys it. "Verify JWT with legacy secret" is OFF on the hosted function
 * because the project signs with ECC P-256 keys the legacy gate cannot read;
 * the auth.getUser() check below is the gate.
 *
 * Contract:
 *   OPTIONS /functions/v1/delete-account
 *     Allowed origins only: the production site origin and localhost dev
 *     origins for local testing. 204 with CORS headers; 403 otherwise.
 *
 *   POST /functions/v1/delete-account
 *   headers: Authorization: Bearer <access token>, apikey: <publishable key>,
 *            Content-Type: application/json, Origin: <site origin>
 *   body:    { "confirm": "DELETE" }
 *
 *   200 { "deleted": true }
 *   400 { "error": "confirmation_required" }
 *   401 { "error": "unauthorized" }      (includes already-deleted users)
 *   405 { "error": "method_not_allowed" }
 *   500 { "error": "deletion_failed" }
 *
 * No email, token or user id ever appears in responses or logs (8.4 step 6).
 * Foreign-key cascades remove user_progress and progress_revisions.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';

/* Blueprint 20.4 step 1: explicit allowed origin list - the production site
 * origin, plus localhost dev origins for local testing only. The browser
 * preflight from the live site fails without these headers (found by the
 * 2026-12-19 live check: OPTIONS answered 405 with no ACAO). */
const PRODUCTION_ORIGIN = 'https://physix-academy.vercel.app';
const DEV_ORIGINS = new Set([
  'http://localhost:4311',
  'http://127.0.0.1:4311',
  'http://localhost:4312',
  'http://127.0.0.1:4312',
  'http://localhost:4173',
  'http://127.0.0.1:4173'
]);

function corsHeaders(origin: string | null): Record<string, string> | null {
  if (!origin) return null;
  if (origin !== PRODUCTION_ORIGIN && !DEV_ORIGINS.has(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

function json(
  status: number,
  body: Record<string, unknown>,
  cors?: Record<string, string> | null
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...(cors || {}) }
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  const cors = corsHeaders(req.headers.get('Origin'));

  /* 0. CORS preflight: answer only for an allowed origin. */
  if (req.method === 'OPTIONS') {
    if (!cors) return json(403, { error: 'origin_not_allowed' });
    return new Response(null, { status: 204, headers: cors });
  }

  if (req.method !== 'POST') {
    return json(405, { error: 'method_not_allowed' }, cors);
  }

  /* 1. Verify the caller's JWT with auth.getUser on a user-scoped client.
   * Never trust a body-supplied user id (8.4 step 4; verify_jwt alone is not
   * sufficient when API keys may be sent - blueprint 9.1). */
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return json(401, { error: 'unauthorized' }, cors);
  }
  const publishable =
    Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const userClient = createClient(SUPABASE_URL, publishable, {
    global: { headers: { Authorization: authHeader } }
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) {
    return json(401, { error: 'unauthorized' }, cors);
  }

  /* 2. Explicit confirmation word (8.4 step 2). */
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const confirm = (body as { confirm?: unknown } | null)?.confirm;
  if (confirm !== 'DELETE') {
    return json(400, { error: 'confirmation_required' }, cors);
  }

  /* 3. Hard delete through the admin client. Preference order follows
   * blueprint 9.1: the documented runtime secret injection first, legacy
   * names only as a local-stack fallback. The secret never leaves this
   * runtime and is never logged. Pin the SDK version deliberately at deploy
   * time (the jsr@2 major is a floor, not a pin). */
  const secret =
    Deno.env.get('SUPABASE_SECRET_KEY') ??
    Deno.env.get('SB_SECRET') ??
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
    '';
  const admin = createClient(SUPABASE_URL, secret, { auth: { persistSession: false } });
  const { error: deleteError } = await admin.auth.admin.deleteUser(userData.user.id);
  if (deleteError) {
    /* A retry with an already-deleted user's token must read as 401
     * (18.3E), not as a server error; the not-found heuristic is verified
     * against the real local stack in Stage 2 and tightened there if the
     * platform exposes a structured error code. */
    const message = deleteError.message ?? '';
    const notFound = /not found|does not exist|user id/i.test(message);
    return json(
      notFound ? 401 : 500,
      { error: notFound ? 'unauthorized' : 'deletion_failed' },
      cors
    );
  }

  return json(200, { deleted: true }, cors);
});
