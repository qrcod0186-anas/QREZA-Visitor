import {
  buildCorsHeaders,
  type CfPagesContext,
  OPAQUE_TOKEN_REGEX,
  sanitizePublicCarPayload,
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
    return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
      status: 404,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
      status: 404,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  const resolveFunctionUrl =
    context.env.SUPABASE_CAR_PAGE_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`
      : '');

  if (!resolveFunctionUrl) {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }

  try {
    const tokenHash = await sha256Hex(rawToken);
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (context.env.SUPABASE_ANON_KEY) {
      upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
      upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
    }

    const upstream = await fetch(resolveFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({token_hash: tokenHash}),
    });

    if (upstream.status === 404) {
      return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {
        status: 404,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    if (upstream.status === 403) {
      const upstreamBody = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      const status =
        upstreamBody.status === 'visitor_blocked'
          ? 'visitor_blocked'
          : 'inactive_or_suspended';
      return new Response(JSON.stringify({status}), {
        status: 403,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    if (!upstream.ok) {
      return new Response(JSON.stringify({status: 'server_unavailable'}), {
        status: 503,
        headers: {...headers, 'Content-Type': 'application/json'},
      });
    }

    const payload = (await upstream.json()) as Record<string, unknown>;
    const sanitized = sanitizePublicCarPayload(payload);
    const statusCode =
      sanitized.status === 'valid'
        ? 200
        : sanitized.status === 'invalid_or_not_found'
          ? 404
          : sanitized.status === 'inactive_or_suspended' ||
              sanitized.status === 'visitor_blocked'
            ? 403
            : 503;

    return new Response(JSON.stringify(sanitized), {
      status: statusCode,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  } catch {
    return new Response(JSON.stringify({status: 'server_unavailable'}), {
      status: 503,
      headers: {...headers, 'Content-Type': 'application/json'},
    });
  }
}
