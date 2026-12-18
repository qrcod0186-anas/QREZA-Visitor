// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/create-car-view-session/index.ts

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
    const tokenHash = typeof body.token_hash === 'string' ? body.token_hash.trim() : '';
    const sessionTokenHash =
      typeof body.session_token_hash === 'string' ? body.session_token_hash.trim() : '';
    const ttlSecondsRaw = Number(body.ttl_seconds);
    const ttlSeconds =
      Number.isFinite(ttlSecondsRaw) && ttlSecondsRaw > 0
        ? Math.min(120, Math.floor(ttlSecondsRaw))
        : 120;

    if (!HASH_REGEX.test(tokenHash) || !HASH_REGEX.test(sessionTokenHash)) {
      return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
        status: 404,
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

    // 1. Reuse existing get-car-visitor-page logic to verify card status & visitor blocks
    const cardRes = await fetch(`${supabaseUrl.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey || serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({token_hash: tokenHash}),
    });

    if (cardRes.status === 404) {
      return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
        status: 404,
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (cardRes.status === 403) {
      const errBody = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
      const status =
        errBody?.status === 'visitor_blocked'
          ? 'visitor_blocked'
          : 'inactive_or_suspended';
      return new Response(JSON.stringify({status}), {
        status: 403,
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (!cardRes.ok) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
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

    // 2. Insert independent session row in public.car_view_sessions
    const admin = createClient(supabaseUrl, serviceRoleKey);
    const {data, error} = await admin.rpc('create_car_view_session', {
      p_session_token_hash: sessionTokenHash,
      p_card_token_hash: tokenHash,
      p_ttl_seconds: ttlSeconds,
    });

    if (error || !Array.isArray(data) || !data[0]) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const row = data[0] as {
      session_id: string;
      issued_at: string;
      expires_at: string;
      server_now: string;
    };

    return new Response(
      JSON.stringify({
        status: 'session_created',
        sessionId: row.session_id,
        issuedAt: Date.parse(row.issued_at),
        expiresAt: Date.parse(row.expires_at),
        serverNow: Date.parse(row.server_now),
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
