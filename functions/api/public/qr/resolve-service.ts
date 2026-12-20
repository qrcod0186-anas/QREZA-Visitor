import {isPlainObject} from '../../../_lib/carSecurity';
import {
  extractUpstreamStatusToken,
  handleQrProxyOptions,
  isSupabaseFunctionNotFoundBody,
  postTokenHashUpstream,
  type QrPublicPagesContext,
  qrJsonResponse,
  resolveQrUpstreamUrl,
  validateQrTokenRequest,
} from '../../../_lib/qrPublicProxy';

const ALLOWED_SERVICE_CODES = new Set(['car', 'personal']);

const NOT_FOUND_STATUSES = new Set([
  'invalid_or_not_found',
  'not_found',
  'invalid_token',
  'invalid_qr',
  'card_not_found',
]);

const INACTIVE_STATUSES = new Set([
  'inactive_or_suspended',
  'inactive',
  'suspended',
  'not_activated',
  'card_inactive',
  'card_suspended',
]);

const UNSUPPORTED_SERVICE_STATUSES = new Set([
  'unsupported_service',
  'service_inactive',
  'service_disabled',
  'service_not_supported',
  'unknown_service',
]);

const VALID_STATUSES = new Set(['valid', 'ok', 'active', 'resolved']);

export function onRequestOptions(context: QrPublicPagesContext): Response {
  return handleQrProxyOptions(context);
}

export async function onRequestPost(context: QrPublicPagesContext): Promise<Response> {
  const validated = await validateQrTokenRequest(context);
  if (!validated.ok) {
    return validated.response;
  }

  const {headers, tokenHash} = validated;
  const upstreamUrl = resolveQrUpstreamUrl(
    context.env,
    context.env.SUPABASE_RESOLVE_QR_SERVICE_FUNCTION_URL,
    'resolve-qr-service'
  );
  if (!upstreamUrl) {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  const upstream = await postTokenHashUpstream(upstreamUrl, context.env, tokenHash);
  if (!upstream.ok) {
    return qrJsonResponse(
      {status: upstream.reason === 'timeout' ? 'timeout' : 'server_unavailable'},
      upstream.reason === 'timeout' ? 504 : 503,
      headers
    );
  }

  const statusToken = extractUpstreamStatusToken(upstream.body);

  if (upstream.status === 404) {
    if (isSupabaseFunctionNotFoundBody(upstream.body)) {
      return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
    }
    return qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  if (upstream.status === 408 || upstream.status === 504) {
    return qrJsonResponse({status: 'timeout'}, 504, headers);
  }

  if (upstream.status === 403 || upstream.status === 422) {
    if (UNSUPPORTED_SERVICE_STATUSES.has(statusToken)) {
      return qrJsonResponse({status: 'unsupported_service'}, 422, headers);
    }
    if (NOT_FOUND_STATUSES.has(statusToken)) {
      return qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers);
    }
    return qrJsonResponse({status: 'inactive_or_suspended'}, 403, headers);
  }

  if (upstream.status === 400) {
    return qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }

  if (upstream.status < 200 || upstream.status >= 300) {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  if (!isPlainObject(upstream.body)) {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  if (NOT_FOUND_STATUSES.has(statusToken)) {
    return qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers);
  }
  if (INACTIVE_STATUSES.has(statusToken)) {
    return qrJsonResponse({status: 'inactive_or_suspended'}, 403, headers);
  }
  if (UNSUPPORTED_SERVICE_STATUSES.has(statusToken)) {
    return qrJsonResponse({status: 'unsupported_service'}, 422, headers);
  }
  if (statusToken && !VALID_STATUSES.has(statusToken)) {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  const rawServiceCode =
    typeof upstream.body.service_code === 'string'
      ? upstream.body.service_code.trim().toLowerCase()
      : '';

  if (!rawServiceCode) {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  if (!ALLOWED_SERVICE_CODES.has(rawServiceCode)) {
    return qrJsonResponse({status: 'unsupported_service'}, 422, headers);
  }

  return qrJsonResponse(
    {
      status: 'valid',
      service_code: rawServiceCode,
    },
    200,
    headers
  );
}
