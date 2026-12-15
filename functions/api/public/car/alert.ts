import {
  ALLOWED_ALERT_TYPES,
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  sha256Hex,
} from '../../../_lib/carSecurity';

function jsonResponse(
  payload: Record<string, unknown>,
  status: number,
  headers: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {...headers, 'Content-Type': 'application/json'},
  });
}

export async function onRequestOptions(context: CfPagesContext): Promise<Response> {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json'},
    });
  }
  return new Response(null, {status: 204, headers});
}

export async function onRequestPost(context: CfPagesContext): Promise<Response> {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json'},
    });
  }

  const parsed = await parseBoundedJsonBody(context.request);
  if (!parsed.ok) {
    return jsonResponse(
      {status: 'invalid_request'},
      parsed.reason === 'too_large' ? 413 : 400,
      headers
    );
  }

  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  const alertType =
    typeof parsed.data.alertType === 'string' ? parsed.data.alertType.trim() : '';
  const details =
    typeof parsed.data.details === 'string' ? parsed.data.details.trim() : '';
  const turnstileToken =
    typeof parsed.data.turnstileToken === 'string'
      ? parsed.data.turnstileToken.trim()
      : '';

  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  if (!ALLOWED_ALERT_TYPES.has(alertType)) {
    return jsonResponse({status: 'invalid_request'}, 400, headers);
  }

  if (alertType === 'other' && (details.length === 0 || details.length > 1000)) {
    return jsonResponse({status: 'invalid_details'}, 400, headers);
  }

  if (!turnstileToken) {
    return jsonResponse({status: 'security_failed'}, 400, headers);
  }

  const turnstileSecret = context.env.TURNSTILE_SECRET_KEY || '';
  const submitFunctionUrl =
    context.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-alert`
      : '');

  if (!turnstileSecret || !submitFunctionUrl) {
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  try {
    // Always verify Turnstile server-side with TURNSTILE_SECRET_KEY; never trust client flags.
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
      return jsonResponse({status: 'security_failed'}, 403, headers);
    }

    const verifyBody = (await verifyRes.json().catch(() => null)) as {
      success?: boolean;
    } | null;
    if (!verifyBody || verifyBody.success !== true) {
      return jsonResponse({status: 'security_failed'}, 403, headers);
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
      }),
    });

    if (upstream.status === 429) {
      return jsonResponse({status: 'rate_limited'}, 429, headers);
    }

    if (upstream.status === 403) {
      const upstreamBody = await upstream.json().catch(() => null);
      const status =
        isPlainObject(upstreamBody) && upstreamBody.status === 'security_failed'
          ? 'security_failed'
          : 'blocked_visitor';
      return jsonResponse({status}, 403, headers);
    }

    if (upstream.status === 404) {
      const upstreamBody = await upstream.json().catch(() => null);
      if (
        isPlainObject(upstreamBody) &&
        (upstreamBody.code === 'NOT_FOUND' ||
          (typeof upstreamBody.message === 'string' &&
            upstreamBody.message.toLowerCase().includes('function was not found')))
      ) {
        return jsonResponse({status: 'server_unavailable'}, 503, headers);
      }
      return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
    }

    if (!upstream.ok) {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }

    return jsonResponse({status: 'alert_success'}, 200, headers);
  } catch {
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }
}
