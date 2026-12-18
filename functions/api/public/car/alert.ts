import {
  ALLOWED_ALERT_TYPES,
  buildSecurityHeaders,
  type CfPagesContext,
  isPlainObject,
  OPAQUE_TOKEN_REGEX,
  parseBoundedJsonBody,
  SESSION_TOKEN_REGEX,
  sha256Hex,
  VISITOR_KEY_REGEX,
} from '../../../_lib/carSecurity';
import {
  getSupabaseSessionEndpointUrl,
  isCentralSupabaseSessionEnabled,
  isSessionHashRevokedInIsolate,
  markSessionHashRevoked,
  verifyCarAlertViewSession,
  verifyTransitionalTempSession,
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

function extractRetryAfterSeconds(body: unknown): number | undefined {
  if (!isPlainObject(body)) {
    return undefined;
  }
  const value = body.retry_after_seconds;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return undefined;
}

function isSecurityFailurePayload(body: unknown): boolean {
  if (!isPlainObject(body)) {
    return false;
  }
  const status = typeof body.status === 'string' ? body.status : '';
  const code = typeof body.code === 'string' ? body.code : '';
  const error = typeof body.error === 'string' ? body.error : '';
  return (
    status === 'security_failed' ||
    code === 'security_failed' ||
    error === 'security_failed' ||
    error === 'turnstile_failed'
  );
}

function isConfirmedSuccessPayload(body: unknown): boolean {
  if (!isPlainObject(body)) {
    return false;
  }
  if (body.ok === false || body.success === false || typeof body.error === 'string') {
    return false;
  }
  if (body.ok === true || body.success === true) {
    return true;
  }
  if (
    body.status === 'ok' ||
    body.status === 'success' ||
    body.status === 'alert_success'
  ) {
    return true;
  }
  return typeof body.alert_id === 'string' || typeof body.id === 'string';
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
  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  const viewSessionToken =
    typeof parsed.data.viewSessionToken === 'string'
      ? parsed.data.viewSessionToken.trim()
      : '';

  const visitorKey =
    typeof parsed.data.visitorKey === 'string' ? parsed.data.visitorKey.trim() : '';
  const alertType =
    typeof parsed.data.alertType === 'string' ? parsed.data.alertType.trim() : '';
  const details =
    typeof parsed.data.details === 'string' ? parsed.data.details.trim() : '';
  const turnstileToken =
    typeof parsed.data.turnstileToken === 'string'
      ? parsed.data.turnstileToken.trim()
      : '';

  // Reject raw QR token without a valid temporary session BEFORE inspecting alert payload
  const usingTempSession = Boolean(sessionToken);
  let sessionTokenHash = '';
  let verifiedCardToken = '';

  if (usingTempSession) {
    if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
      return jsonResponse({status: 'session_expired'}, 410, headers);
    }
    sessionTokenHash = await sha256Hex(sessionToken);
    if (isSessionHashRevokedInIsolate(sessionTokenHash)) {
      return jsonResponse({status: 'session_expired'}, 410, headers);
    }

    if (!isCentralSupabaseSessionEnabled(context.env)) {
      const verified = await verifyTransitionalTempSession(
        context.request,
        context.env,
        sessionToken
      );
      if (!verified.ok) {
        return jsonResponse({status: 'session_expired'}, 410, headers);
      }
      verifiedCardToken = verified.record.ct;
    }
  } else if (viewSessionToken && OPAQUE_TOKEN_REGEX.test(rawToken)) {
    const tokenHash = await sha256Hex(rawToken);
    const viewSessionCheck = await verifyCarAlertViewSession(
      context.request,
      context.env,
      tokenHash,
      viewSessionToken
    );
    if (!viewSessionCheck.ok) {
      return jsonResponse({status: 'session_expired'}, 410, headers);
    }
    verifiedCardToken = rawToken;
  } else {
    // Missing temporary session (e.g. attempting to submit with QR token alone)
    return jsonResponse({status: 'session_expired'}, 410, headers);
  }

  if (!VISITOR_KEY_REGEX.test(visitorKey)) {
    return jsonResponse({status: 'invalid_request'}, 400, headers);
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

  const submitFunctionUrl =
    context.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-alert`
      : '');

  if (!submitFunctionUrl) {
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  try {
    // Turnstile verification is performed solely in Supabase Edge Function;
    // do not double-verify here and do not spoof an Origin header server-to-server.
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (context.env.SUPABASE_ANON_KEY) {
      upstreamHeaders.apikey = context.env.SUPABASE_ANON_KEY;
      upstreamHeaders.Authorization = `Bearer ${context.env.SUPABASE_ANON_KEY}`;
    }

    const useCentral = usingTempSession && isCentralSupabaseSessionEnabled(context.env);
    let upstreamBodyPayload: Record<string, unknown>;

    if (useCentral) {
      // Optional strict pre-check with get-car-view-session endpoint if configured separately,
      // and pass session_token_hash to submit-car-visitor-alert for atomic DB verification.
      const getSessionUrl = getSupabaseSessionEndpointUrl(context.env, 'get');
      if (getSessionUrl) {
        const preCheck = await fetch(getSessionUrl, {
          method: 'POST',
          headers: upstreamHeaders,
          body: JSON.stringify({session_token_hash: sessionTokenHash}),
        });
        const preBody = await preCheck.json().catch(() => null);
        if (
          preCheck.status === 410 ||
          preCheck.status === 404 ||
          (isPlainObject(preBody) && preBody.status === 'session_expired')
        ) {
          markSessionHashRevoked(sessionTokenHash);
          return jsonResponse({status: 'session_expired'}, 410, headers);
        }
        if (preCheck.status === 403) {
          const status =
            isPlainObject(preBody) && preBody.status === 'visitor_blocked'
              ? 'blocked_visitor'
              : 'inactive_or_suspended';
          return jsonResponse({status}, 403, headers);
        }
        if (!preCheck.ok) {
          return jsonResponse({status: 'server_unavailable'}, 503, headers);
        }
      }

      upstreamBodyPayload = {
        session_token_hash: sessionTokenHash,
        visitor_key: visitorKey,
        alert_type: alertType,
        custom_details: alertType === 'other' ? details : null,
        turnstile_token: turnstileToken,
      };
    } else {
      upstreamBodyPayload = {
        card_token: verifiedCardToken,
        visitor_key: visitorKey,
        alert_type: alertType,
        custom_details: alertType === 'other' ? details : null,
        turnstile_token: turnstileToken,
      };
    }

    const upstream = await fetch(submitFunctionUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify(upstreamBodyPayload),
    });

    const upstreamBody = await upstream.json().catch(() => null);
    const retryAfterSeconds = extractRetryAfterSeconds(upstreamBody);

    if (
      upstream.status === 410 ||
      (isPlainObject(upstreamBody) && upstreamBody.status === 'session_expired')
    ) {
      if (sessionTokenHash) {
        markSessionHashRevoked(sessionTokenHash);
      }
      return jsonResponse({status: 'session_expired'}, 410, headers);
    }

    if (upstream.status === 429) {
      const isDuplicateCooldown =
        isPlainObject(upstreamBody) &&
        (upstreamBody.status === 'duplicate_cooldown' ||
          upstreamBody.code === 'duplicate_cooldown' ||
          upstreamBody.error === 'duplicate_cooldown');

      const responsePayload: Record<string, unknown> = {
        status: isDuplicateCooldown ? 'duplicate_cooldown' : 'rate_limited',
      };
      if (retryAfterSeconds !== undefined) {
        responsePayload.retry_after_seconds = retryAfterSeconds;
      }
      return jsonResponse(responsePayload, 429, headers);
    }

    if (upstream.status === 403) {
      const status = isSecurityFailurePayload(upstreamBody)
        ? 'security_failed'
        : 'blocked_visitor';
      return jsonResponse({status}, 403, headers);
    }

    if (upstream.status === 400) {
      if (isSecurityFailurePayload(upstreamBody)) {
        return jsonResponse({status: 'security_failed'}, 400, headers);
      }
      return jsonResponse({status: 'invalid_request'}, 400, headers);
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
      return jsonResponse({status: 'invalid_or_not_found'}, 404, headers);
    }

    if (!upstream.ok || !isConfirmedSuccessPayload(upstreamBody)) {
      return jsonResponse({status: 'server_unavailable'}, 503, headers);
    }

    return jsonResponse({status: 'alert_success'}, 200, headers);
  } catch {
    return jsonResponse({status: 'server_unavailable'}, 503, headers);
  }
}
