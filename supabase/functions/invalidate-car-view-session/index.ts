// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/invalidate-car-view-session/index.ts

import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';

const HASH_REGEX = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 8 * 1024;

const BASE_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), {status, headers: BASE_HEADERS});
}

async function parseBoundedJson(
  req: Request
): Promise<{ok: true; data: Record<string, unknown>} | {ok: false; status: number}> {
  const declaredLen = Number(req.headers.get('content-length') || '');
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    return {ok: false, status: 413};
  }
  const raw = await req.text().catch(() => '');
  if (!raw) {
    return {ok: false, status: 400};
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return {ok: false, status: 413};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {ok: false, status: 400};
    }
    return {ok: true, data: parsed as Record<string, unknown>};
  } catch {
    return {ok: false, status: 400};
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return jsonResponse({status: 'method_not_allowed'}, 405);
  }

  try {
    const parsed = await parseBoundedJson(req);
    if (!parsed.ok) {
      return jsonResponse(
        {status: parsed.status === 413 ? 'invalid_request' : 'session_expired'},
        parsed.status
      );
    }

    const sessionTokenHash =
      typeof parsed.data.session_token_hash === 'string'
        ? parsed.data.session_token_hash.trim()
        : '';

    if (!HASH_REGEX.test(sessionTokenHash)) {
      return jsonResponse({status: 'session_expired'}, 200);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({status: 'server_unavailable'}, 503);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const {error} = await admin.rpc('invalidate_car_view_session', {
      p_session_token_hash: sessionTokenHash,
    });

    // Do NOT ignore RPC failures: return clear 503 so caller knows DB revocation failed
    if (error) {
      return jsonResponse({status: 'server_unavailable', error: 'invalidate_failed'}, 503);
    }

    return jsonResponse({status: 'session_expired'}, 200);
  } catch {
    return jsonResponse({status: 'server_unavailable'}, 503);
  }
});
