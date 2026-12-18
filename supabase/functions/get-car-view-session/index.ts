// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/get-car-view-session/index.ts

import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';

const HASH_REGEX = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 8 * 1024;
const SESSION_TTL_MS = 120_000;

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
        parsed.status === 413 ? 413 : 410
      );
    }

    const sessionTokenHash =
      typeof parsed.data.session_token_hash === 'string'
        ? parsed.data.session_token_hash.trim()
        : '';

    if (!HASH_REGEX.test(sessionTokenHash)) {
      return jsonResponse({status: 'session_expired'}, 410);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({status: 'server_unavailable'}, 503);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const {data, error} = await admin.rpc('verify_car_view_session', {
      p_session_token_hash: sessionTokenHash,
    });

    if (error) {
      return jsonResponse({status: 'server_unavailable'}, 503);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || row.is_valid !== true || typeof row.card_token_hash !== 'string') {
      return jsonResponse({status: 'session_expired'}, 410);
    }

    const issuedAt = Date.parse(row.issued_at);
    const expiresAt = Math.min(Date.parse(row.expires_at), issuedAt + SESSION_TTL_MS);
    const serverNow = Date.parse(row.server_now);
    if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || !Number.isFinite(serverNow) || serverNow >= expiresAt) {
      return jsonResponse({status: 'session_expired'}, 410);
    }

    // Fetch live vehicle/owner visibility using server-stored card_token_hash
    const authToken = anonKey || serviceRoleKey;
    const cardRes = await fetch(
      `${supabaseUrl.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: authToken,
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({token_hash: row.card_token_hash}),
      }
    );

    if (!cardRes.ok) {
      const errBody = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
      const errStatus =
        typeof errBody?.status === 'string'
          ? errBody.status
          : cardRes.status === 404
            ? 'invalid_or_not_found'
            : cardRes.status === 403
              ? 'inactive_or_suspended'
              : 'server_unavailable';
      const mappedCode =
        cardRes.status === 404 ? 404 : cardRes.status === 403 ? 403 : 503;
      return jsonResponse({status: errStatus}, mappedCode);
    }

    const cardPayload = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!cardPayload || cardPayload.status !== 'valid') {
      return jsonResponse(
        {
          status:
            typeof cardPayload?.status === 'string'
              ? cardPayload.status
              : 'inactive_or_suspended',
        },
        403
      );
    }

    return jsonResponse(
      {
        ...cardPayload,
        viewSession: {
          sessionId: row.session_id,
          issuedAt,
          expiresAt,
          serverNow,
        },
      },
      200
    );
  } catch {
    return jsonResponse({status: 'server_unavailable'}, 503);
  }
});
