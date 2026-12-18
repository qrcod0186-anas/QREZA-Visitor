import {
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  sanitizePublicCarPayload,
  sha256Hex,
} from '../../../_lib/carSecurity';
import {
  checkExistingCarViewCookie,
  issueOrResumeCarViewSession,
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

  const tokenHash = await sha256Hex(rawToken);
  const preCheckNow = Date.now();
  const existingSessionState = await checkExistingCarViewCookie(
    context.request,
    context.env,
    tokenHash,
    preCheckNow
  );
  if (existingSessionState.state === 'expired') {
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

    const sessionNow = Date.now();
    const viewSessionResult = await issueOrResumeCarViewSession(
      context.request,
      context.env,
      tokenHash,
      sessionNow
    );
    if (!viewSessionResult.ok) {
      return jsonResponse({status: 'session_expired'}, 410, headers);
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
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }
}
