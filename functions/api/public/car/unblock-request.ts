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
  SESSION_TOKEN_REGEX,
  sha256Hex,
  VISITOR_KEY_REGEX,
} from '../../../_lib/carSecurity';

const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 1000;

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

function extractUpstreamCode(body: unknown): string {
  if (!isPlainObject(body)) {
    return '';
  }
  if (typeof body.status === 'string' && body.status.trim()) {
    return body.status.trim();
  }
  if (typeof body.code === 'string' && body.code.trim()) {
    return body.code.trim();
  }
  if (typeof body.error === 'string' && body.error.trim()) {
    return body.error.trim();
  }
  return '';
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
  const endpoint = '/api/public/car/unblock-request' as const;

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

  const visitorKey =
    typeof parsed.data.visitorKey === 'string' ? parsed.data.visitorKey.trim() : '';
  const sessionToken =
    typeof parsed.data.sessionToken === 'string' ? parsed.data.sessionToken.trim() : '';
  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  const reason =
    typeof parsed.data.reason === 'string' ? parsed.data.reason.trim() : '';
  const turnstileToken =
    typeof parsed.data.turnstileToken === 'string'
      ? parsed.data.turnstileToken.trim()
      : '';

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

  if (reason.length < MIN_REASON_LENGTH || reason.length > MAX_REASON_LENGTH) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_unblock_input',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'invalid_alert_payload',
    });
    return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
  }

  if (!turnstileToken) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_unblock_input',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'upstream_security_failed',
    });
    return jsonResponse({status: 'security_failed'}, 400, headers, traceId);
  }

  let sessionTokenHash = '';
  let cardTokenHash = '';

  if (sessionToken) {
    if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
      return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
    }
    sessionTokenHash = await sha256Hex(sessionToken);
  } else if (rawToken) {
    const computed = await hashQrCardTokenHex(rawToken);
    if (!computed) {
      return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
    }
    cardTokenHash = computed;
  }

  if (!sessionTokenHash && !cardTokenHash) {
    return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
  }

  const upstreamUrl =
    context.env.SUPABASE_SUBMIT_UNBLOCK_REQUEST_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-unblock-request`
      : '');

  if (!upstreamUrl) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'check_env_config',
      service: 'supabase_submit_car_visitor_unblock_request',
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

    // Strict allowlist: never forward client IP, network_hash, visitor_code, visitor_device_id, or block_id
    const upstreamPayload: Record<string, unknown> = {
      visitor_key: visitorKey,
      reason,
      turnstile_token: turnstileToken,
      ...(sessionTokenHash ? {session_token_hash: sessionTokenHash} : {}),
      ...(cardTokenHash ? {card_token_hash: cardTokenHash} : {}),
    };

    const upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify(upstreamPayload),
    });

    const upstreamBody = await upstream.json().catch(() => null);
    const code = extractUpstreamCode(upstreamBody);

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
          stage: 'submit_unblock_upstream',
          service: 'supabase_submit_car_visitor_unblock_request',
          httpStatus: 404,
          errorType: 'upstream_function_not_found',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }
      if (code === 'not_blocked') {
        return jsonResponse({status: 'not_blocked'}, 404, headers, traceId);
      }
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    if (upstream.status === 409 || code === 'already_open' || code === 'open_request_exists') {
      return jsonResponse({status: 'already_open'}, 409, headers, traceId);
    }

    if (
      upstream.status === 429 ||
      code === 'limit_reached' ||
      code === 'rate_limited' ||
      code === 'monthly_limit_reached'
    ) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_unblock_upstream',
        service: 'supabase_submit_car_visitor_unblock_request',
        httpStatus: 429,
        errorType: 'upstream_rate_limited',
      });
      return jsonResponse({status: 'limit_reached'}, 429, headers, traceId);
    }

    if (
      code === 'security_failed' ||
      code === 'turnstile_failed' ||
      code === 'turnstile_verification_failed'
    ) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_unblock_upstream',
        service: 'supabase_submit_car_visitor_unblock_request',
        httpStatus: upstream.status,
        errorType: 'upstream_security_failed',
      });
      return jsonResponse({status: 'security_failed'}, 403, headers, traceId);
    }

    if (code === 'not_blocked') {
      return jsonResponse({status: 'not_blocked'}, 400, headers, traceId);
    }

    if (upstream.status === 400) {
      return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
    }

    if (!upstream.ok) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_unblock_upstream',
        service: 'supabase_submit_car_visitor_unblock_request',
        httpStatus: upstream.status,
        errorType: classifyUpstreamHttpError(upstream.status),
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    const isSuccess =
      isPlainObject(upstreamBody) &&
      (upstreamBody.ok === true ||
        upstreamBody.success === true ||
        upstreamBody.status === 'submitted' ||
        upstreamBody.status === 'ok' ||
        upstreamBody.status === 'success');

    if (!isSuccess) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_unblock_upstream',
        service: 'supabase_submit_car_visitor_unblock_request',
        httpStatus: upstream.status,
        errorType: 'malformed_upstream_payload',
      });
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    return jsonResponse({status: 'submitted'}, 200, headers);
  } catch {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'submit_unblock_upstream',
      service: 'supabase_submit_car_visitor_unblock_request',
      httpStatus: 503,
      errorType: 'upstream_network_error',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
  }
}
