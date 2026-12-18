import {
  buildSecurityHeaders,
  type CfPagesContext,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  SESSION_TOKEN_REGEX,
  sha256Hex,
} from '../../../_lib/carSecurity';
import {
  buildRevokedTempSessionCookie,
  buildRevokedViewSessionCookie,
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
  markSessionHashRevoked,
} from '../../../_lib/carSession';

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

  const sessionToken =
    typeof parsed.data.sessionToken === 'string'
      ? parsed.data.sessionToken.trim()
      : '';

  if (sessionToken) {
    if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
      return jsonResponse({status: 'session_expired'}, 200, headers);
    }

    const sessionTokenHash = await sha256Hex(sessionToken);
    markSessionHashRevoked(sessionTokenHash);
    const revokedCookie = await buildRevokedTempSessionCookie(
      context.request,
      context.env,
      sessionTokenHash
    );
    const responseHeaders = {
      ...headers,
      'Set-Cookie': revokedCookie,
    };

    if (isCentralSupabaseSessionEnabled(context.env)) {
      const invalidateUrl = getSupabaseSessionEndpointUrl(context.env, 'invalidate');
      if (!invalidateUrl) {
        return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders);
      }

      const upstreamHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (context.env.SUPABASE_ANON_KEY) {
        upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
        upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
      }

      try {
        const upstream = await fetch(invalidateUrl, {
          method: 'POST',
          headers: upstreamHeaders,
          body: JSON.stringify({session_token_hash: sessionTokenHash}),
        });
        if (!upstream.ok) {
          return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders);
        }
      } catch {
        return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders);
      }
    }

    return jsonResponse({status: 'session_expired'}, 200, responseHeaders);
  }

  // Legacy path compatibility for /api/public/car/resolve invalidations
  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  const viewSessionToken =
    typeof parsed.data.viewSessionToken === 'string'
      ? parsed.data.viewSessionToken.trim()
      : undefined;

  const tokenHash = await sha256Hex(rawToken);
  const revokedCookie = await buildRevokedViewSessionCookie(
    context.request,
    context.env,
    tokenHash,
    viewSessionToken
  );

  return jsonResponse(
    {status: 'session_expired'},
    200,
    {
      ...headers,
      'Set-Cookie': revokedCookie,
    }
  );
}
