import {
  classifyUpstreamHttpError,
  createDiagnosticTraceId,
  logCarDiagnostic,
} from '../../../_lib/carDiagnostics';
import {
  buildSecurityHeaders,
  type CfPagesContext,
  hashQrCardTokenHex,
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
  headers: Record<string, string>,
  traceId?: string
): Response {
  const responseHeaders: Record<string, string> = {
    ...headers,
    'Content-Type': 'application/json',
  };
  if (traceId && status >= 400) {
    responseHeaders['X-Qreza-Trace-Id'] = traceId;
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: responseHeaders,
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
  const traceId = createDiagnosticTraceId();
  const endpoint = '/api/public/car/session-invalidate' as const;

  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'security_headers',
      service: 'cloudflare_pages',
      httpStatus: 403,
      errorType: 'forbidden_origin',
    });
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json', 'X-Qreza-Trace-Id': traceId},
    });
  }

  const parsed = await parseBoundedJsonBody(context.request);
  if (!parsed.ok) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'parse_request_body',
      service: 'cloudflare_pages',
      httpStatus: parsed.reason === 'too_large' ? 413 : 400,
      errorType: parsed.reason === 'too_large' ? 'payload_too_large' : 'invalid_json',
    });
    return jsonResponse(
      {status: 'invalid_request'},
      parsed.reason === 'too_large' ? 413 : 400,
      headers,
      traceId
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
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'check_env_config',
          service: 'supabase_invalidate_car_view_session',
          httpStatus: 503,
          errorType: 'missing_upstream_url',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders, traceId);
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
          logCarDiagnostic({
            traceId,
            endpoint,
            stage: 'central_invalidate_session',
            service: 'supabase_invalidate_car_view_session',
            httpStatus: upstream.status,
            errorType: classifyUpstreamHttpError(upstream.status),
          });
          return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders, traceId);
        }
      } catch {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_invalidate_session',
          service: 'supabase_invalidate_car_view_session',
          httpStatus: 503,
          errorType: 'upstream_network_error',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, responseHeaders, traceId);
      }
    }

    return jsonResponse({status: 'session_expired'}, 200, responseHeaders);
  }

  // Legacy path compatibility for /api/public/car/resolve invalidations
  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  const tokenHash = await hashQrCardTokenHex(rawToken);
  if (!tokenHash) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_qr_token',
      service: 'cloudflare_pages',
      httpStatus: 404,
      errorType: 'invalid_qr_token_format',
    });
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
  }

  const viewSessionToken =
    typeof parsed.data.viewSessionToken === 'string'
      ? parsed.data.viewSessionToken.trim()
      : undefined;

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
