import type {
  PersonalCardPublicProfile,
  PersonalCardPublicResponse,
} from '../../types/personalCard';
import {
  hasAnyVisiblePersonalContent,
  parseServerServiceCode,
  sanitizeServerFilteredPersonalProfile,
} from './personalCardPrivacy';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Single adapter converting snake_case responses from `get-personal-card-page`
 * (via `/api/public/personal/resolve`) into the UI's PersonalCardPublicResponse.
 *
 * Guarantees:
 * - Only accepts `status: 'valid'` paired with `service_code: 'personal'`.
 * - Enforces `public_visibility === true` if present; otherwise maps only the
 *   allowlisted snake_case profile fields while stripping any internal IDs.
 * - Rejects empty/missing profiles as `no_public_data` (never renders an empty
 *   card as valid).
 * - Sanitizes all URLs, photos, emails, phones, links, and working hours via
 *   personalCardPrivacy helpers.
 */
export function adaptPersonalCardServerProfile(
  rawProfile: unknown
): PersonalCardPublicProfile {
  return sanitizeServerFilteredPersonalProfile(rawProfile);
}

export function adaptPersonalCardResponse(
  rawPayload: unknown,
  httpStatus?: number
): PersonalCardPublicResponse {
  if (!isRecord(rawPayload)) {
    if (httpStatus === 404) {
      return {status: 'invalid_or_not_found'};
    }
    if (httpStatus === 403) {
      return {status: 'inactive_or_suspended'};
    }
    if (httpStatus === 408 || httpStatus === 504) {
      return {status: 'timeout'};
    }
    return {status: 'server_unavailable'};
  }

  const rawStatus =
    typeof rawPayload.status === 'string'
      ? rawPayload.status.trim().toLowerCase()
      : '';

  if (
    rawStatus === 'invalid_or_not_found' ||
    rawStatus === 'not_found' ||
    rawStatus === 'invalid_token'
  ) {
    return {status: 'invalid_or_not_found'};
  }

  if (
    rawStatus === 'inactive_or_suspended' ||
    rawStatus === 'inactive' ||
    rawStatus === 'suspended' ||
    rawStatus === 'not_activated'
  ) {
    return {status: 'inactive_or_suspended'};
  }

  if (
    rawStatus === 'unsupported_service' ||
    rawStatus === 'service_inactive' ||
    rawStatus === 'service_disabled' ||
    rawStatus === 'wrong_service'
  ) {
    return {status: 'unsupported_service'};
  }

  if (
    rawStatus === 'no_public_data' ||
    rawStatus === 'profile_not_found' ||
    rawStatus === 'profile_missing' ||
    rawStatus === 'empty_profile'
  ) {
    return {status: 'no_public_data'};
  }

  if (rawStatus === 'timeout') {
    return {status: 'timeout'};
  }

  if (rawStatus === 'backend_unavailable') {
    return {status: 'backend_unavailable'};
  }

  if (rawStatus !== 'valid') {
    if (httpStatus === 404) {
      return {status: 'invalid_or_not_found'};
    }
    if (httpStatus === 403) {
      return {status: 'inactive_or_suspended'};
    }
    if (httpStatus === 408 || httpStatus === 504) {
      return {status: 'timeout'};
    }
    return {status: 'server_unavailable'};
  }

  const serviceCode = parseServerServiceCode(rawPayload.service_code);
  if (serviceCode !== 'personal') {
    return {status: 'unsupported_service'};
  }

  if (!isRecord(rawPayload.profile)) {
    return {status: 'no_public_data'};
  }

  const profile = adaptPersonalCardServerProfile(rawPayload.profile);
  if (!hasAnyVisiblePersonalContent(profile)) {
    return {status: 'no_public_data'};
  }

  return {
    status: 'valid',
    service: 'personal',
    profile,
  };
}
