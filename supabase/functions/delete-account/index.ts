/* PhysiX Academy — delete-account Edge Function (Phase 4B Stage 2 PREP).
 *
 * Source of truth: docs/phase4b-blueprint.md Sections 8.4, 14 and 18.3E.
 * PREP STATUS: authored, not deployed, applied nowhere. Deployment is an
 * owner-approved manual step (gate 4B-D5); merging code never deploys it.
 *
 * Contract:
 *   POST /functions/v1/delete-account
 *   headers: Authorization: Bearer <access token>, Content-Type: application/json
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

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json(405, { error: 'method_not_allowed' });
  }

  /* 1. Verify the caller's JWT with auth.getUser on a user-scoped client.
   * Never trust a body-supplied user id (8.4 step 4; verify_jwt alone is not
   * sufficient when API keys may be sent - blueprint 9.1). */
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return json(401, { error: 'unauthorized' });
  }
  const publishable =
    Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const userClient = createClient(SUPABASE_URL, publishable, {
    global: { headers: { Authorization: authHeader } }
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) {
    return json(401, { error: 'unauthorized' });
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
    return json(400, { error: 'confirmation_required' });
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
    return json(notFound ? 401 : 500, {
      error: notFound ? 'unauthorized' : 'deletion_failed'
    });
  }

  return json(200, { deleted: true });
});
