import {
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  sha256Hex,
} from '../../../../_lib/carSecurity';
import {
  CAR_VIEW_SESSION_TTL_MS,
  CAR_VIEW_SESSION_TTL_SECONDS,
  createTempSessionCookieHeader,
  generateOpaqueSessionToken,
  generateSessionUuid,
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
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
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
    return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  const cardTokenHash = await sha256Hex(rawToken);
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
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }

    try {
      const upstream = await fetch(createSessionUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify({
          token_hash: cardTokenHash,
          session_token_hash: sessionTokenHash,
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
          return jsonResponse({status: 'server_unavailable'}, 503, headers);
        }
        return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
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

      if (upstreamBody.status !== 'session_created' && upstreamBody.status !== 'valid') {
        const mappedStatus =
          upstreamBody.status === 'invalid_or_not_found'
            ? 404
            : upstreamBody.status === 'inactive_or_suspended' ||
                upstreamBody.status === 'visitor_blocked'
              ? 403
              : 503;
        return jsonResponse(
          {
            status:
              typeof upstreamBody.status === 'string'
                ? upstreamBody.status
                : 'server_unavailable',
          },
          mappedStatus,
          headers
        );
      }

      const issuedAt =
        typeof upstreamBody.issuedAt === 'number' && Number.isFinite(upstreamBody.issuedAt)
          ? upstreamBody.issuedAt
          : NaN;
      const rawExpiresAt =
        typeof upstreamBody.expiresAt === 'number' && Number.isFinite(upstreamBody.expiresAt)
          ? upstreamBody.expiresAt
          : NaN;
      const serverNow =
        typeof upstreamBody.serverNow === 'number' && Number.isFinite(upstreamBody.serverNow)
          ? upstreamBody.serverNow
          : NaN;
      const sessionId =
        typeof upstreamBody.sessionId === 'string' && upstreamBody.sessionId.trim().length > 0
          ? upstreamBody.sessionId.trim()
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
        return jsonResponse({status: 'server_unavailable'}, 503, headers);
      }

      return jsonResponse(
        {
          status: 'session_created',
          sessionToken,
          redirectPath: `/v/${sessionToken}`,
          sessionId,
          issuedAt,
          expiresAt,
          serverNow,
        },
        200,
        headers
      );
    } catch {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }
  }

  // Transitional bridge while Supabase car_view_sessions migration awaits approval:
  // Verify the printed card first, then mint an independent 120s encrypted HttpOnly session.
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
      body: JSON.stringify({token_hash: cardTokenHash}),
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
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }
}
