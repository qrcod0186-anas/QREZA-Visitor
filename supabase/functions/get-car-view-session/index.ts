// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/get-car-view-session/index.ts

import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';

const HASH_REGEX = /^[a-f0-9]{64}$/;

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({status: 'method_not_allowed'}), {
      status: 405,
      headers: {'Content-Type': 'application/json'},
    });
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;
    const sessionTokenHash =
      typeof body.session_token_hash === 'string' ? body.session_token_hash.trim() : '';

    if (!HASH_REGEX.test(sessionTokenHash)) {
      return new Response(JSON.stringify({status: 'session_expired'}), {
        status: 410,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const {data, error} = await admin.rpc('verify_car_view_session', {
      p_session_token_hash: sessionTokenHash,
    });

    if (error) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || row.is_valid !== true || typeof row.card_token_hash !== 'string') {
      return new Response(JSON.stringify({status: 'session_expired'}), {
        status: 410,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        },
      });
    }

    // Fetch fresh vehicle/owner visibility for the verified card
    const cardRes = await fetch(`${supabaseUrl.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey || serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({token_hash: row.card_token_hash}),
    });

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
      return new Response(JSON.stringify({status: errStatus}), {
        status: cardRes.status,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const cardPayload = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!cardPayload || cardPayload.status !== 'valid') {
      return new Response(
        JSON.stringify({
          status:
            typeof cardPayload?.status === 'string'
              ? cardPayload.status
              : 'inactive_or_suspended',
        }),
        {status: 403, headers: {'Content-Type': 'application/json'}}
      );
    }

    return new Response(
      JSON.stringify({
        ...cardPayload,
        viewSession: {
          sessionId: row.session_id,
          issuedAt: Date.parse(row.issued_at),
          expiresAt: Date.parse(row.expires_at),
          serverNow: Date.parse(row.server_now),
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        },
      }
    );
  } catch {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {'Content-Type': 'application/json'},
    });
  }
});
