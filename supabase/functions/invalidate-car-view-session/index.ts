// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/invalidate-car-view-session/index.ts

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
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {'Content-Type': 'application/json'},
      });
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    await admin.rpc('invalidate_car_view_session', {
      p_session_token_hash: sessionTokenHash,
    });

    return new Response(JSON.stringify({status: 'session_expired'}), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      },
    });
  } catch {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {'Content-Type': 'application/json'},
    });
  }
});
