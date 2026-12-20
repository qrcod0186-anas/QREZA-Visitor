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

const ALLOWED_PROFILE_KEYS = [
  'honorific',
  'full_name',
  'job_title',
  'bio',
  'profile_photo_url',
  'office_name',
  'work_address',
  'google_maps_url',
  'whatsapp_url',
  'linkedin_url',
  'instagram_url',
  'x_url',
  'email',
  'website_url',
  'additional_links',
  'phone_numbers',
  'working_hours',
] as const;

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
  'wrong_service',
]);

const NO_DATA_STATUSES = new Set([
  'no_public_data',
  'profile_not_found',
  'profile_missing',
  'empty_profile',
]);

function pickAllowedProfileFields(rawProfile: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  const hasVisibilityMap = isPlainObject(rawProfile.public_visibility);
  const visibilityMap = hasVisibilityMap
    ? (rawProfile.public_visibility as Record<string, unknown>)
    : null;

  for (const key of ALLOWED_PROFILE_KEYS) {
    if (visibilityMap && visibilityMap[key] !== true) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(rawProfile, key)) {
      safe[key] = rawProfile[key];
    }
  }
  return safe;
}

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
    context.env.SUPABASE_PERSONAL_CARD_FUNCTION_URL,
    'get-personal-card-page'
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
    if (NO_DATA_STATUSES.has(statusToken)) {
      return qrJsonResponse({status: 'no_public_data'}, 404, headers);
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
    if (NO_DATA_STATUSES.has(statusToken)) {
      return qrJsonResponse({status: 'no_public_data'}, 404, headers);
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
  if (NO_DATA_STATUSES.has(statusToken)) {
    return qrJsonResponse({status: 'no_public_data'}, 404, headers);
  }
  if (statusToken !== 'valid') {
    return qrJsonResponse({status: 'server_unavailable'}, 503, headers);
  }

  const rawServiceCode =
    typeof upstream.body.service_code === 'string'
      ? upstream.body.service_code.trim().toLowerCase()
      : '';
  if (rawServiceCode !== 'personal') {
    return qrJsonResponse({status: 'unsupported_service'}, 422, headers);
  }

  if (!isPlainObject(upstream.body.profile)) {
    return qrJsonResponse({status: 'no_public_data'}, 404, headers);
  }

  const filteredProfile = pickAllowedProfileFields(upstream.body.profile);
  return qrJsonResponse(
    {
      status: 'valid',
      service_code: 'personal',
      profile: filteredProfile,
    },
    200,
    headers
  );
}
