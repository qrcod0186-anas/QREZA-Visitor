import {
  classifyUpstreamHttpError,
  createDiagnosticTraceId,
  logCarDiagnostic,
} from '../../../_lib/carDiagnostics';
import {
  ALERT_TYPE_KEY_REGEX,
  buildSecurityHeaders,
  type CfPagesContext,
  hashQrCardTokenHex,
  isPlainObject,
  parseBoundedJsonBody,
  sanitizeDeviceMetadata,
  SESSION_TOKEN_REGEX,
  sha256Hex,
  VISITOR_KEY_REGEX,
} from '../../../_lib/carSecurity';
import {
  isCentralSupabaseSessionEnabled,
  isSessionHashRevokedInIsolate,
  markSessionHashRevoked,
  verifyCarAlertViewSession,
  verifyTransitionalTempSession,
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

function extractUpstreamCode(body: unknown): string {
  if (!isPlainObject(body)) {
    return '';
  }
  const candidates = [body.status, body.code, body.error];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().toLowerCase();
    }
  }
  return '';
}

function mapAlertTypeErrorStatus(
  body: unknown
):
  | 'alert_type_inactive'
  | 'alert_type_not_allowed'
  | 'alert_types_unavailable'
  | 'invalid_details'
  | null {
  const code = extractUpstreamCode(body);
  if (!code) {
    return null;
  }
  // Exact v7 codes from deployed submit-car-visitor-alert:
  //   - alert_type_unavailable         -> inactive / unavailable catalog type
  //   - alert_type_not_allowed_for_card -> disallowed for this card
  //   - alert_type_lookup_failed       -> DB catalog lookup failure (service unavailable)
  //   - alert_preference_lookup_failed -> DB card preference lookup failure (service unavailable)
  //   - other_details_required         -> missing/invalid custom details for 'other'
  //   - unexpected_custom_details      -> custom details supplied for non-'other' type
  if (
    code === 'alert_type_unavailable' ||
    code === 'alert_type_inactive'
  ) {
    return 'alert_type_inactive';
  }
  if (
    code === 'alert_type_not_allowed_for_card' ||
    code === 'alert_type_not_allowed'
  ) {
    return 'alert_type_not_allowed';
  }
  if (
    code === 'alert_type_lookup_failed' ||
    code === 'alert_preference_lookup_failed' ||
    code === 'alert_types_unavailable'
  ) {
    return 'alert_types_unavailable';
  }
  if (
    code === 'other_details_required' ||
    code === 'unexpected_custom_details' ||
    code === 'invalid_details'
  ) {
    return 'invalid_details';
  }
  return null;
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
  const traceId = createDiagnosticTraceId();
  const endpoint = '/api/public/car/alert' as const;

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
    sessionTokenHash = await sha256Hex(sessionToken);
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

    if (!isCentralSupabaseSessionEnabled(context.env)) {
      const verified = await verifyTransitionalTempSession(
        context.request,
        context.env,
        sessionToken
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
      verifiedCardToken = verified.record.ct;
    }
  } else if (viewSessionToken && rawToken) {
    const tokenHash = await hashQrCardTokenHex(rawToken);
    if (!tokenHash) {
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'validate_qr_token',
        service: 'cloudflare_pages',
        httpStatus: 410,
        errorType: 'invalid_qr_token_format',
      });
      return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
    }
    const viewSessionCheck = await verifyCarAlertViewSession(
      context.request,
      context.env,
      tokenHash,
      viewSessionToken
    );
    if (!viewSessionCheck.ok) {
      return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
    }
    verifiedCardToken = rawToken;
  } else {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_session_token',
      service: 'cloudflare_pages',
      httpStatus: 410,
      errorType: 'session_expired_or_missing_cookie',
    });
    return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
  }

  if (!VISITOR_KEY_REGEX.test(visitorKey) || !ALERT_TYPE_KEY_REGEX.test(alertType)) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_alert_input',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'invalid_alert_payload',
    });
    return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
  }

  if (alertType === 'other' && (details.length === 0 || details.length > 1000)) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_alert_input',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'invalid_alert_payload',
    });
    return jsonResponse({status: 'invalid_details'}, 400, headers, traceId);
  }

  if (!turnstileToken) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'validate_alert_input',
      service: 'cloudflare_pages',
      httpStatus: 400,
      errorType: 'upstream_security_failed',
    });
    return jsonResponse({status: 'security_failed'}, 400, headers, traceId);
  }

  const submitFunctionUrl =
    context.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
    (context.env.SUPABASE_URL
      ? `${context.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-alert`
      : '');

  if (!submitFunctionUrl) {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'check_env_config',
      service: 'supabase_submit_car_visitor_alert',
      httpStatus: 503,
      errorType: 'missing_upstream_url',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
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

    const sanitizedDeviceMetadata = sanitizeDeviceMetadata(parsed.data.deviceMetadata);
    const useCentral = usingTempSession && isCentralSupabaseSessionEnabled(context.env);
    const upstreamBodyPayload: Record<string, unknown> = useCentral
      ? {
          session_token_hash: sessionTokenHash,
          visitor_key: visitorKey,
          alert_type: alertType,
          custom_details: alertType === 'other' ? details : null,
          turnstile_token: turnstileToken,
          ...(sanitizedDeviceMetadata ? {device_metadata: sanitizedDeviceMetadata} : {}),
        }
      : {
          card_token: verifiedCardToken,
          visitor_key: visitorKey,
          alert_type: alertType,
          custom_details: alertType === 'other' ? details : null,
          turnstile_token: turnstileToken,
          ...(sanitizedDeviceMetadata ? {device_metadata: sanitizedDeviceMetadata} : {}),
        };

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
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_alert_upstream',
        service: 'supabase_submit_car_visitor_alert',
        httpStatus: 410,
        errorType: 'session_expired_or_missing_cookie',
      });
      return jsonResponse({status: 'session_expired'}, 410, headers, traceId);
    }

    if (upstream.status === 429) {
      const isDuplicateCooldown =
        isPlainObject(upstreamBody) &&
        (upstreamBody.status === 'duplicate_cooldown' ||
          upstreamBody.code === 'duplicate_cooldown' ||
          upstreamBody.error === 'duplicate_cooldown');

      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_alert_upstream',
        service: 'supabase_submit_car_visitor_alert',
        httpStatus: 429,
        errorType: 'upstream_rate_limited',
      });
      const responsePayload: Record<string, unknown> = {
        status: isDuplicateCooldown ? 'duplicate_cooldown' : 'rate_limited',
      };
      if (retryAfterSeconds !== undefined) {
        responsePayload.retry_after_seconds = retryAfterSeconds;
      }
      return jsonResponse(responsePayload, 429, headers, traceId);
    }

    if (upstream.status === 403) {
      if (isSecurityFailurePayload(upstreamBody)) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'submit_alert_upstream',
          service: 'supabase_submit_car_visitor_alert',
          httpStatus: 403,
          errorType: 'upstream_security_failed',
        });
        return jsonResponse({status: 'security_failed'}, 403, headers, traceId);
      }
      const alertTypeError = mapAlertTypeErrorStatus(upstreamBody);
      if (alertTypeError === 'alert_types_unavailable') {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'submit_alert_upstream',
          service: 'supabase_submit_car_visitor_alert',
          httpStatus: 503,
          errorType: 'upstream_http_error',
        });
        return jsonResponse({status: 'alert_types_unavailable'}, 503, headers, traceId);
      }
      if (alertTypeError) {
        logCarDiagnostic({
          traceId,
          endpoint,
          stage: 'submit_alert_upstream',
          service: 'supabase_submit_car_visitor_alert',
          httpStatus: 403,
          errorType: 'upstream_card_rejected',
        });
        return jsonResponse({status: alertTypeError}, 403, headers, traceId);
      }
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_alert_upstream',
        service: 'supabase_submit_car_visitor_alert',
        httpStatus: 403,
        errorType: 'upstream_card_rejected',
      });
      return jsonResponse({status: 'blocked_visitor'}, 403, headers, traceId);
    }

    if (upstream.status === 400) {
      if (isSecurityFailurePayload(upstreamBody)) {
        return jsonResponse({status: 'security_failed'}, 400, headers, traceId);
      }
      const alertTypeError = mapAlertTypeErrorStatus(upstreamBody);
      if (alertTypeError === 'alert_types_unavailable') {
        return jsonResponse({status: 'alert_types_unavailable'}, 503, headers, traceId);
      }
      if (alertTypeError) {
        return jsonResponse({status: alertTypeError}, 400, headers, traceId);
      }
      return jsonResponse({status: 'invalid_request'}, 400, headers, traceId);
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
          stage: 'submit_alert_upstream',
          service: 'supabase_submit_car_visitor_alert',
          httpStatus: 404,
          errorType: 'upstream_function_not_found',
        });
        return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
      }
      const alertTypeError = mapAlertTypeErrorStatus(upstreamBody);
      if (alertTypeError) {
        return jsonResponse({status: alertTypeError}, 404, headers, traceId);
      }
      return jsonResponse({status: 'invalid_or_not_found'}, 404, headers, traceId);
    }

    if (!upstream.ok || !isConfirmedSuccessPayload(upstreamBody)) {
      const alertTypeError = mapAlertTypeErrorStatus(upstreamBody);
      logCarDiagnostic({
        traceId,
        endpoint,
        stage: 'submit_alert_upstream',
        service: 'supabase_submit_car_visitor_alert',
        httpStatus: upstream.status,
        errorType: !upstream.ok
          ? classifyUpstreamHttpError(upstream.status)
          : 'malformed_upstream_payload',
      });
      if (alertTypeError === 'alert_types_unavailable') {
        return jsonResponse({status: 'alert_types_unavailable'}, 503, headers, traceId);
      }
      return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
    }

    return jsonResponse({status: 'alert_success'}, 200, headers);
  } catch {
    logCarDiagnostic({
      traceId,
      endpoint,
      stage: 'submit_alert_upstream',
      service: 'supabase_submit_car_visitor_alert',
      httpStatus: 503,
      errorType: 'upstream_network_error',
    });
    return jsonResponse({status: 'server_unavailable'}, 503, headers, traceId);
  }
}
