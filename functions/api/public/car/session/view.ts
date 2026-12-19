import {
  classifyUpstreamHttpError,
  createDiagnosticTraceId,
  logCarDiagnostic,
} from '../../../../_lib/carDiagnostics';
import {
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  SESSION_TOKEN_REGEX,
  sha256Hex,
  VISITOR_KEY_REGEX,
} from '../../../../_lib/carSecurity';
import {
  buildRevokedTempSessionCookie,
  extractUpstreamSessionMetadata,
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
  isSessionHashRevokedInIsolate,
  markSessionHashRevoked,
  verifyTransitionalTempSession,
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
  const endpoint = '/api/public/car/session/view' as const;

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
      httpStatus: 410,
      errorType: 'invalid_json',
    });
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
  }

  const sessionToken =
    typeof parsed.data.sessionToken === 'string'
      ? parsed.data.sessionToken.trim()
      : '';
  if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_session_token',
      service: 'cloudflare_pages',
      httpStatus: 410,
      errorType: 'invalid_session_token_format',
    });
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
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

  // Session token hash uses UTF-8 text SHA-256 (sha256Hex), NOT QR hex-byte decoding
  const sessionTokenHash = await sha256Hex(sessionToken);
  if (isSessionHashRevokedInIsolate(sessionTokenHash)) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_session_token',
      service: 'cloudflare_pages',
      httpStatus: 410,
      errorType: 'session_revoked_in_isolate',
    });
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
  }

  const upstreamHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (context.env.SUPABASE_ANON_KEY) {
    upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
    upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
  }

  if (isCentralSupabaseSessionEnabled(context.env)) {
    const getSessionUrl = getSupabaseSessionEndpointUrl(context.env, 'get');
    if (!getSessionUrl) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'check_env_config',
        service: 'supabase_get_car_view_session',
        httpStatus: 503,
        errorType: 'missing_upstream_url',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    try {
      const upstream = await fetch(getSessionUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify({
          session_token_hash: sessionTokenHash,
          visitor_key: visitorKey,
        }),
      });

      const upstreamBody = await upstream.json().catch(() => null);

      if (
        upstream.status === 410 ||
        (isPlainObject(upstreamBody) && upstreamBody.status === 'session_expired')
      ) {
        markSessionHashRevoked(sessionTokenHash);
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: 410,
          errorType: 'session_expired_or_missing_cookie',
        });
        return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
      }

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
            stage: 'central_get_view_session',
            service: 'supabase_get_car_view_session',
            httpStatus: 404,
            errorType: 'upstream_function_not_found',
          });
          return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
        }
        if (isPlainObject(upstreamBody) && upstreamBody.status === 'invalid_or_not_found') {
          logCarDiagnostic({
            traceId,
            endpoint,
            stage: 'central_get_view_session',
            service: 'supabase_get_car_view_session',
            httpStatus: 404,
            errorType: 'upstream_card_rejected',
          });
          return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
        }
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: 410,
          errorType: 'session_expired_or_missing_cookie',
        });
        return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
      }

      if (upstream.status === 403) {
        const isBlocked =
          isPlainObject(upstreamBody) &&
          (upstreamBody.status === 'visitor_blocked' ||
            upstreamBody.error === 'visitor_blocked');
        const status = isBlocked ? 'visitor_blocked' : 'inactive_or_suspended';
        if (isBlocked) {
          markSessionHashRevoked(sessionTokenHash);
        }
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: 403,
          errorType: isBlocked ? 'visitor_blocked' : 'upstream_card_rejected',
        });
        return jsonResponse({status}, 403, headers, traceId);
      }

      if (!upstream.ok || !isPlainObject(upstreamBody)) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: upstream.status,
          errorType: !upstream.ok
            ? classifyUpstreamHttpError(upstream.status)
            : 'malformed_upstream_payload',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }

      const sanitized = sanitizePublicCarPayload(upstreamBody);
      if (sanitized.status !== 'valid') {
        const statusCode =
          sanitized.status === 'invalid_or_not_found'
            ? 404
            : sanitized.status === 'inactive_or_suspended' ||
                sanitized.status === 'visitor_blocked'
              ? 403
              : 503;
        if (sanitized.status === 'visitor_blocked') {
          markSessionHashRevoked(sessionTokenHash);
        }
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: statusCode,
          errorType:
            sanitized.status === 'visitor_blocked'
              ? 'visitor_blocked'
              : statusCode === 503
                ? 'malformed_upstream_payload'
                : 'upstream_card_rejected',
        });
        return jsonResponse(sanitized, statusCode, headers, traceId);
      }

      const sessionMeta = extractUpstreamSessionMetadata(upstreamBody.viewSession);
      if (!sessionMeta) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: 503,
          errorType: 'invalid_upstream_session_metadata',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }

      if (sessionMeta.serverNow >= sessionMeta.expiresAt) {
        markSessionHashRevoked(sessionTokenHash);
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'central_get_view_session',
          service: 'supabase_get_car_view_session',
          httpStatus: 410,
          errorType: 'session_expired_or_missing_cookie',
        });
        return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
      }

      return jsonResponse(
        {
          ...sanitized,
          viewSession: sessionMeta,
        },
        200,
        headers
      );
    } catch {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'central_get_view_session',
        service: 'supabase_get_car_view_session',
        httpStatus: 503,
        errorType: 'upstream_network_error',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }
  }

  // Transitional verification using server-sealed AES-GCM session record + live Supabase card check
  const nowMs = Date.now();
  const verified = await verifyTransitionalTempSession(
    context.request,
    context.env,
    sessionToken,
    nowMs
  );
  if (!verified.ok) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'transitional_verify_cookie',
      service: 'cloudflare_pages',
      httpStatus: 410,
      errorType: 'session_expired_or_missing_cookie',
    });
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
  }
  if (verified.record.vkh && verified.record.vkh !== visitorKeyDigest) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_visitor_key',
      service: 'cloudflare_pages',
      httpStatus: 410,
      errorType: 'session_expired_or_missing_cookie',
    });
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
    const upstream = await fetch(resolveFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({
        token_hash: verified.record.th,
        visitor_key: visitorKey,
      }),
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
      if (isBlocked) {
        const revokedCookie = await buildRevokedTempSessionCookie(
          context.request,
          context.env,
          sessionTokenHash,
          nowMs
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
        errorType:
          sanitized.status === 'visitor_blocked'
            ? 'visitor_blocked'
            : statusCode === 503
              ? 'malformed_upstream_payload'
              : 'upstream_card_rejected',
      });
      if (sanitized.status === 'visitor_blocked') {
        const revokedCookie = await buildRevokedTempSessionCookie(
          context.request,
          context.env,
          sessionTokenHash,
          nowMs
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

    return jsonResponse(
      {
        ...sanitized,
        viewSession: {
          sessionId: verified.record.sid,
          issuedAt: verified.record.iat,
          expiresAt: verified.record.exp,
          serverNow: nowMs,
        },
      },
      200,
      headers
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
