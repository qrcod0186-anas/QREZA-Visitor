import {
  ALLOWED_ALERT_TYPES,
  buildCorsHeaders,
  type CfPagesContext,
  OPAQUE_TOKEN_REGEX,
  sha256Hex,
} from '../../../_lib/carSecurity';

export async function onRequestOptions(context: CfPagesContext): Promise<Response> {
  const headers = buildCorsHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {status: 403});
  }
  return new Response(null, {status: 204, headers});
}

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const headers = buildCorsHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {status: 403});
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({status: 'invalid_request'}), {
      status: 400,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  const alertType = typeof body.alertType === 'string' ? body.alertType.trim() : '';
  const details = typeof body.details === 'string' ? body.details.trim() : '';
  const turnstileToken =
    typeof body.turnstileToken === 'string' ? body.turnstileToken.trim() : '';

  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
      status: 404,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  if (!ALLOWED_ALERT_TYPES.has(alertType)) {
    return new Response(JSON.stringify({status: 'invalid_request'}), {
      status: 400,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  if (alertType === 'other' && (details.length === 0 || details.length > 1000)) {
    return new Response(JSON.stringify({status: 'invalid_details'}), {
      status: 400,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  if (!turnstileToken) {
    return new Response(JSON.stringify({status: 'security_failed'}), {
      status: 400,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  const turnstileSecret = context.env.TURNSTILE_SECRET_KEY || '';
  const submitFunctionUrl =
    context.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-alert`
      : '');

  if (!turnstileSecret || !submitFunctionUrl) {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  try {
    const formData = new URLSearchParams();
    formData.set('secret', turnstileSecret);
    formData.set('response', turnstileToken);
    const clientIp = context.request.headers.get('CF-Connecting-IP');
    if (clientIp) {
      formData.set('remoteip', clientIp);
    }

    const verifyRes = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: formData.toString(),
      }
    );

    if (!verifyRes.ok) {
      return new Response(JSON.stringify({status: 'security_failed'}), {
        status: 403,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    const verifyBody = (await verifyRes.json()) as {success?: boolean};
    if (verifyBody.success !== true) {
      return new Response(JSON.stringify({status: 'security_failed'}), {
        status: 403,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    const tokenHash = await sha256Hex(rawToken);
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (context.env.SUPABASE_ANON_KEY) {
      upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
      upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
    }

    const upstream = await fetch(submitFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({
        token_hash: tokenHash,
        alert_type: alertType,
        details: alertType === 'other' ? details : null,
        turnstile_verified: true,
      }),
    });

    if (upstream.status === 429) {
      return new Response(JSON.stringify({status: 'rate_limited'}), {
        status: 429,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    if (upstream.status === 403) {
      const upstreamBody = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const status =
        upstreamBody.status === 'security_failed'
          ? 'security_failed'
          : 'blocked_visitor';
      return new Response(JSON.stringify({status}), {
        status: 403,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    if (upstream.status === 404) {
      return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
        status: 404,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    if (!upstream.ok) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    return new Response(JSON.stringify({status: 'alert_success'}), {
      status: 200,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  } catch {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }
}
