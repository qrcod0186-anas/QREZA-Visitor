import {
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  SESSION_TOKEN_REGEX,
  sha256Hex,
} from '../../../../_lib/carSecurity';
import {
  CAR_VIEW_SESSION_TTL_MS,
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
  isSessionHashRevokedInIsolate,
  markSessionHashRevoked,
  verifyTransitionalTempSession,
} from '../../../../_lib/carSession';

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
    if (parsed.reason === 'too_large') {
      return jsonResponse({status: 'invalid_request'}, 413, headers);
    }
    return jsonResponse({status: 'session_expired'}, 410, headers);
  }

  const sessionToken =
    typeof parsed.data.sessionToken === 'string'
      ? parsed.data.sessionToken.trim()
      : '';
  if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
    return jsonResponse({status: 'session_expired'}, 410, headers);
  }

  const sessionTokenHash = await sha256Hex(sessionToken);
  if (isSessionHashRevokedInIsolate(sessionTokenHash)) {
    return jsonResponse({status: 'session_expired'}, 410, headers);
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
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }

    try {
      const upstream = await fetch(getSessionUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify({session_token_hash: sessionTokenHash}),
      });

      const upstreamBody = await upstream.json().catch(() => null);

      if (
        upstream.status === 410 ||
        (isPlainObject(upstreamBody) && upstreamBody.status === 'session_expired')
      ) {
        markSessionHashRevoked(sessionTokenHash);
        return jsonResponse({status: 'session_expired'}, 410, headers);
      }

      if (upstream.status === 404) {
        if (
          isPlainObject(upstreamBody) &&
          (upstreamBody.code === 'NOT_FOUND' ||
            (typeof upstreamBody.message === 'string' &&
              upstreamBody.message.toLowerCase().includes('function was not found')))
        ) {
          return jsonResponse({status: 'server_unavailable'}, 503, headers);
        }
        if (isPlainObject(upstreamBody) && upstreamBody.status === 'invalid_or_not_found') {
          return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
        }
        return jsonResponse({status: 'session_expired'}, 410, headers);
      }

      if (upstream.status === 403) {
        const status =
          isPlainObject(upstreamBody) && upstreamBody.status === 'visitor_blocked'
            ? 'visitor_blocked'
            : 'inactive_or_suspended';
        return jsonResponse({status}, 403, headers);
      }

      if (!upstream.ok || !isPlainObject(upstreamBody)) {
        return jsonResponse({status: 'server_unavailable'}, 503, headers);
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
        return jsonResponse(sanitized, statusCode, headers);
      }

      const rawSession = isPlainObject(upstreamBody.viewSession)
        ? upstreamBody.viewSession
        : {};
      const issuedAt =
        typeof rawSession.issuedAt === 'number' && Number.isFinite(rawSession.issuedAt)
          ? rawSession.issuedAt
          : NaN;
      const rawExpiresAt =
        typeof rawSession.expiresAt === 'number' && Number.isFinite(rawSession.expiresAt)
          ? rawSession.expiresAt
          : NaN;
      const serverNow =
        typeof rawSession.serverNow === 'number' && Number.isFinite(rawSession.serverNow)
          ? rawSession.serverNow
          : NaN;
      const sessionId =
        typeof rawSession.sessionId === 'string' && rawSession.sessionId.trim().length > 0
          ? rawSession.sessionId.trim()
          : '';

      if (
        !sessionId ||
        !Number.isFinite(issuedAt) ||
        !Number.isFinite(rawExpiresAt) ||
        !Number.isFinite(serverNow)
      ) {
        return jsonResponse({status: 'server_unavailable'}, 503, headers);
      }

      const expiresAt = Math.min(rawExpiresAt, issuedAt + CAR_VIEW_SESSION_TTL_MS);
      if (serverNow >= expiresAt) {
        markSessionHashRevoked(sessionTokenHash);
        return jsonResponse({status: 'session_expired'}, 410, headers);
      }

      return jsonResponse(
        {
          ...sanitized,
          viewSession: {
            sessionId,
            issuedAt,
            expiresAt,
            serverNow,
          },
        },
        200,
        headers
      );
    } catch {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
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
    return jsonResponse({status: 'session_expired'}, 410, headers);
  }

  const resolveFunctionUrl =
    context.env.SUPABASE_CAR_PAGE_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`
      : '');

  if (!resolveFunctionUrl) {
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  try {
    const upstream = await fetch(resolveFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({token_hash: verified.record.th}),
    });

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

    if (upstream.status === 403) {
      const upstreamBody = await upstream.json().catch(() => null);
      const status =
        isPlainObject(upstreamBody) && upstreamBody.status === 'visitor_blocked'
          ? 'visitor_blocked'
          : 'inactive_or_suspended';
      return jsonResponse({status}, 403, headers);
    }

    if (!upstream.ok) {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }

    const payload = await upstream.json().catch(() => null);
    if (!isPlainObject(payload)) {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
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
      return jsonResponse(sanitized, statusCode, headers);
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
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }
}
