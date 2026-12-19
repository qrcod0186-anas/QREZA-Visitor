import {
  classifyUpstreamHttpError,
  createDiagnosticTraceId,
  logCarDiagnostic,
} from '../../../_lib/carDiagnostics';
import {
  buildSecurityHeaders,
  type CfPagesContext,
  hashQrCardTokenHex,
  isPlainObject,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  VISITOR_KEY_REGEX,
} from '../../../_lib/carSecurity';
import {
  buildRevokedViewSessionCookie,
  checkExistingCarViewCookie,
  issueOrResumeCarViewSession,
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
  const endpoint = '/api/public/car/resolve' as const;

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
    if (parsed.reason === 'too_large') {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'parse_request_body',
        service: 'cloudflare_pages',
        httpStatus: 413,
        errorType: 'payload_too_large',
      });
      return jsonResponse({status: 'invalid_request'}, 413, headers, traceId);
    }
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'parse_request_body',
      service: 'cloudflare_pages',
      httpStatus: 404,
      errorType: 'invalid_json',
    });
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
  }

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

  const visitorKey =
    typeof parsed.data.visitorKey === 'string' ? parsed.data.visitorKey.trim() : '';
  if (!VISITOR_KEY_REGEX.test(visitorKey)) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_visitor_key',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'invalid_visitor_key',
    });
    return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
  }

  const preCheckNow = Date.now();
  const existingSessionState = await checkExistingCarViewCookie(
    context.request,
    context.env,
    tokenHash,
    preCheckNow
  );
  if (existingSessionState.state === 'expired') {
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
  }

  const resolveFunctionUrl =
    context.env.SUPABASE_CAR_PAGE_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`
      : '');

  if (!resolveFunctionUrl) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'check_env_config',
      service: 'supabase_get_car_visitor_page',
      httpStatus: 503,
      errorType: 'missing_upstream_url',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
  }

  try {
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
      body: JSON.stringify({token_hash: tokenHash, visitor_key: visitorKey}),
    });

    if (upstream.status === 404) {
      const upstreamBody = await upstream.json().catch(() => null);
      if (
        isPlainObject(upstreamBody) &&
        (upstreamBody.code === 'NOT_FOUND' ||
          (typeof upstreamBody.message === 'string' &&
            upstreamBody.message.toLowerCase().includes('function was not found')))
      ) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'legacy_resolve_car_page',
          service: 'supabase_get_car_visitor_page',
          httpStatus: 404,
          errorType: 'upstream_function_not_found',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }
      return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
    }

    if (upstream.status === 403) {
      const upstreamBody = await upstream.json().catch(() => null);
      const isBlocked =
        isPlainObject(upstreamBody) &&
        (upstreamBody.status === 'visitor_blocked' ||
          upstreamBody.error === 'visitor_blocked');
      const status = isBlocked ? 'visitor_blocked' : 'inactive_or_suspended';
      if (isBlocked) {
        const revokedCookie = await buildRevokedViewSessionCookie(
          context.request,
          context.env,
          tokenHash,
          undefined,
          preCheckNow
        );
        return jsonResponse(
          {status},
          403,
          {...headers, 'Set-Cookie': revokedCookie},
          traceId
        );
      }
      return jsonResponse({status}, 403, headers, traceId);
    }

    if (!upstream.ok) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'legacy_resolve_car_page',
        service: 'supabase_get_car_visitor_page',
        httpStatus: upstream.status,
        errorType: classifyUpstreamHttpError(upstream.status),
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    const payload = await upstream.json().catch(() => null);
    if (!isPlainObject(payload)) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'legacy_resolve_car_page',
        service: 'supabase_get_car_visitor_page',
        httpStatus: 503,
        errorType: 'malformed_upstream_payload',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    const sanitized = sanitizePublicCarPayload(payload);
    if (sanitized.status !== 'valid') {
      const statusCode =
        sanitized.status === 'invalid_or_not_found'
          ? 404
          : sanitized.status === 'inactive_or_suspended' ||
              sanitized.status === 'visitor_blocked'
            ? 403
            : 503;
      if (sanitized.status === 'visitor_blocked') {
        const revokedCookie = await buildRevokedViewSessionCookie(
          context.request,
          context.env,
          tokenHash,
          undefined,
          preCheckNow
        );
        return jsonResponse(
          sanitized,
          statusCode,
          {...headers, 'Set-Cookie': revokedCookie},
          traceId
        );
      }
      return jsonResponse(sanitized, statusCode, headers, traceId);
    }

    const sessionNow = Date.now();
    const viewSessionResult = await issueOrResumeCarViewSession(
      context.request,
      context.env,
      tokenHash,
      sessionNow
    );
    if (!viewSessionResult.ok) {
      return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
    }

    const responseHeaders = {...headers};
    if (viewSessionResult.setCookieHeader) {
      responseHeaders['Set-Cookie'] = viewSessionResult.setCookieHeader;
    }

    return jsonResponse(
      {
        ...sanitized,
        viewSession: {
          token: viewSessionResult.signedToken,
          sessionId: viewSessionResult.session.sid,
          issuedAt: viewSessionResult.session.iat,
          expiresAt: viewSessionResult.session.exp,
          serverNow: sessionNow,
        },
      },
      200,
      responseHeaders
    );
  } catch {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'legacy_resolve_car_page',
      service: 'supabase_get_car_visitor_page',
      httpStatus: 503,
      errorType: 'upstream_network_error',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
  }
}
