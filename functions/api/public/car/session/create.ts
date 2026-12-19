import {
  classifyUpstreamHttpError,
  createDiagnosticTraceId,
  logCarDiagnostic,
} from '../../../../_lib/carDiagnostics';
import {
  buildSecurityHeaders,
  type CfPagesContext,
  hashQrCardTokenHex,
  isPlainObject,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  sha256Hex,
  VISITOR_KEY_REGEX,
} from '../../../../_lib/carSecurity';
import {
  CAR_VIEW_SESSION_TTL_MS,
  CAR_VIEW_SESSION_TTL_SECONDS,
  createTempSessionCookieHeader,
  extractUpstreamSessionMetadata,
  generateOpaqueSessionToken,
  generateSessionUuid,
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
} from '../../../../_lib/carSession';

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
  const endpoint = '/api/public/car/session/create' as const;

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
  const cardTokenHash = await hashQrCardTokenHex(rawToken);
  if (!cardTokenHash) {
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
  const visitorKeyDigest = await sha256Hex(visitorKey);

  const sessionToken = generateOpaqueSessionToken();
  const sessionTokenHash = await sha256Hex(sessionToken);
  const fallbackSessionId = generateSessionUuid();

  const upstreamHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (context.env.SUPABASE_ANON_KEY) {
    upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
    upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
  }

  if (isCentralSupabaseSessionEnabled(context.env)) {
    const createSessionUrl = getSupabaseSessionEndpointUrl(context.env, 'create');
    if (!createSessionUrl) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'check_env_config',
        service: 'supabase_create_car_view_session',
        httpStatus: 503,
        errorType: 'missing_upstream_url',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    try {
      const upstream = await fetch(createSessionUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify({
          token_hash: cardTokenHash,
          session_token_hash: sessionTokenHash,
          visitor_key: visitorKey,
          ttl_seconds: CAR_VIEW_SESSION_TTL_SECONDS,
        }),
      });

      const upstreamBody = await upstream.json().catch(() => null);

      if (upstream.status === 404) {
        if (
          isPlainObject(upstreamBody) &&
          (upstreamBody.code === 'NOT_FOUND' ||
            (typeof upstreamBody.message === 'string' &&
              upstreamBody.message.toLowerCase().includes('function was not found')))
        ) {
          logCarDiagnostic({
            traceId,
            endpoint,
            stage: 'central_create_session',
            service: 'supabase_create_car_view_session',
            httpStatus: 404,
            errorType: 'upstream_function_not_found',
          });
          return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
        }
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_create_session',
          service: 'supabase_create_car_view_session',
          httpStatus: 404,
          errorType: 'upstream_card_rejected',
        });
        return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
      }

      if (upstream.status === 403) {
        const isBlocked =
          isPlainObject(upstreamBody) &&
          (upstreamBody.status === 'visitor_blocked' ||
            upstreamBody.error === 'visitor_blocked');
        const status = isBlocked ? 'visitor_blocked' : 'inactive_or_suspended';
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_create_session',
          service: 'supabase_create_car_view_session',
          httpStatus: 403,
          errorType: isBlocked ? 'visitor_blocked' : 'upstream_card_rejected',
        });
        return jsonResponse({status}, 403, headers, traceId);
      }

      if (!upstream.ok || !isPlainObject(upstreamBody)) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_create_session',
          service: 'supabase_create_car_view_session',
          httpStatus: upstream.status,
          errorType: !upstream.ok
            ? classifyUpstreamHttpError(upstream.status)
            : 'malformed_upstream_payload',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }

      if (upstreamBody.status !== 'session_created' && upstreamBody.status !== 'valid') {
        const mappedStatus =
          upstreamBody.status === 'invalid_or_not_found'
            ? 404
            : upstreamBody.status === 'inactive_or_suspended' ||
                upstreamBody.status === 'visitor_blocked'
              ? 403
              : 503;
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_create_session',
          service: 'supabase_create_car_view_session',
          httpStatus: mappedStatus,
          errorType: mappedStatus === 503 ? 'malformed_upstream_payload' : 'upstream_card_rejected',
        });
        return jsonResponse(
          {
            status:
              typeof upstreamBody.status === 'string'
                ? upstreamBody.status
                : 'server_unavailable',
          },
          mappedStatus,
          headers,
          traceId
        );
      }

      const sessionMeta = extractUpstreamSessionMetadata(upstreamBody);
      if (!sessionMeta || sessionMeta.serverNow >= sessionMeta.expiresAt) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_create_session',
          service: 'supabase_create_car_view_session',
          httpStatus: 503,
          errorType: 'invalid_upstream_session_metadata',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }

      return jsonResponse(
        {
          status: 'session_created',
          sessionToken,
          redirectPath: `/v/${sessionToken}`,
          sessionId: sessionMeta.sessionId,
          issuedAt: sessionMeta.issuedAt,
          expiresAt: sessionMeta.expiresAt,
          serverNow: sessionMeta.serverNow,
        },
        200,
        headers
      );
    } catch {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'central_create_session',
        service: 'supabase_create_car_view_session',
        httpStatus: 503,
        errorType: 'upstream_network_error',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }
  }

  // Transitional bridge while central car_view_sessions migration is inactive:
  // Verify the printed card first, then mint an independent 120s encrypted HttpOnly session.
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
    const upstream = await fetch(resolveFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({token_hash: cardTokenHash, visitor_key: visitorKey}),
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
          stage: 'transitional_get_car_page',
          service: 'supabase_get_car_visitor_page',
          httpStatus: 404,
          errorType: 'upstream_function_not_found',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'transitional_get_car_page',
        service: 'supabase_get_car_visitor_page',
        httpStatus: 404,
        errorType: 'upstream_card_rejected',
      });
      return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
    }

    if (upstream.status === 403) {
      const upstreamBody = await upstream.json().catch(() => null);
      const isBlocked =
        isPlainObject(upstreamBody) &&
        (upstreamBody.status === 'visitor_blocked' ||
          upstreamBody.error === 'visitor_blocked');
      const status = isBlocked ? 'visitor_blocked' : 'inactive_or_suspended';
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'transitional_get_car_page',
        service: 'supabase_get_car_visitor_page',
        httpStatus: 403,
        errorType: isBlocked ? 'visitor_blocked' : 'upstream_card_rejected',
      });
      return jsonResponse({status}, 403, headers, traceId);
    }

    if (!upstream.ok) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'transitional_get_car_page',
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
        stage: 'transitional_get_car_page',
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
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'transitional_get_car_page',
        service: 'supabase_get_car_visitor_page',
        httpStatus: statusCode,
        errorType: statusCode === 503 ? 'malformed_upstream_payload' : 'upstream_card_rejected',
      });
      return jsonResponse(sanitized, statusCode, headers, traceId);
    }

    const nowMs = Date.now();
    const expiresAt = nowMs + CAR_VIEW_SESSION_TTL_MS;
    const setCookieHeader = await createTempSessionCookieHeader(
      context.request,
      context.env,
      {
        sid: fallbackSessionId,
        sth: sessionTokenHash,
        th: cardTokenHash,
        ct: rawToken,
        vkh: visitorKeyDigest,
        iat: nowMs,
        exp: expiresAt,
      }
    );

    return jsonResponse(
      {
        status: 'session_created',
        sessionToken,
        redirectPath: `/v/${sessionToken}`,
        sessionId: fallbackSessionId,
        issuedAt: nowMs,
        expiresAt,
        serverNow: nowMs,
      },
      200,
      {
        ...headers,
        'Set-Cookie': setCookieHeader,
      }
    );
  } catch {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'transitional_get_car_page',
      service: 'supabase_get_car_visitor_page',
      httpStatus: 503,
      errorType: 'upstream_network_error',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
  }
}
