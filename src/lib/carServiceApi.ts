import type {
  CarAlertOption,
  CarAlertType,
  CarContactPublicInfo,
  CarViewSessionInfo,
  CarVisitorPublicData,
  CreateCarSessionResult,
  SubmitCarAlertResult,
  SubmitUnblockRequestResult,
  VisitorDeviceMetadata,
} from '../types/visitor';
import {getOrCreateVisitorKey} from './visitorIdentity';

const ALERT_TYPE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;

function parsePublicContact(raw: unknown): CarContactPublicInfo {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      phoneAllowed: false,
      phoneE164: null,
      whatsappAllowed: false,
      whatsappPhoneE164: null,
    };
  }
  const rec = raw as Record<string, unknown>;
  const phoneRaw =
    rec.phoneAllowed === true && typeof rec.phoneE164 === 'string'
      ? rec.phoneE164.trim()
      : null;
  const phoneE164 =
    phoneRaw && E164_PHONE_REGEX.test(phoneRaw) ? phoneRaw : null;

  const whatsappRaw =
    rec.whatsappAllowed === true && typeof rec.whatsappPhoneE164 === 'string'
      ? rec.whatsappPhoneE164.trim()
      : null;
  const whatsappPhoneE164 =
    whatsappRaw && E164_PHONE_REGEX.test(whatsappRaw) ? whatsappRaw : null;

  return {
    phoneAllowed: phoneE164 !== null,
    phoneE164,
    whatsappAllowed: whatsappPhoneE164 !== null,
    whatsappPhoneE164,
  };
}

export function buildWhatsAppUrl(
  whatsappPhoneE164: string | null | undefined
): string | null {
  if (typeof whatsappPhoneE164 !== 'string') {
    return null;
  }
  const trimmed = whatsappPhoneE164.trim();
  if (!E164_PHONE_REGEX.test(trimmed)) {
    return null;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) {
    return null;
  }
  return `https://wa.me/${digits}`;
}

function parseAlertTypesPayload(data: {
  alertTypes?: unknown;
  alertTypesError?: unknown;
}): {alertTypes: CarAlertOption[]; alertTypesError: boolean} {
  if (data.alertTypesError === true || !Array.isArray(data.alertTypes)) {
    return {alertTypes: [], alertTypesError: true};
  }
  const seen = new Set<string>();
  const alertTypes: CarAlertOption[] = [];
  for (const item of data.alertTypes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawValue = typeof rec.value === 'string' ? rec.value.trim() : '';
    const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : '';
    const rawHelper = typeof rec.helper === 'string' ? rec.helper.trim() : '';
    if (!ALERT_TYPE_KEY_REGEX.test(rawValue) || !rawLabel || seen.has(rawValue)) {
      continue;
    }
    seen.add(rawValue);
    alertTypes.push({value: rawValue, label: rawLabel, helper: rawHelper});
  }
  return {alertTypes, alertTypesError: false};
}

function parseViewSession(raw: unknown): CarViewSessionInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.sessionId !== 'string' ||
    !rec.sessionId ||
    typeof rec.issuedAt !== 'number' ||
    !Number.isFinite(rec.issuedAt) ||
    typeof rec.expiresAt !== 'number' ||
    !Number.isFinite(rec.expiresAt) ||
    typeof rec.serverNow !== 'number' ||
    !Number.isFinite(rec.serverNow)
  ) {
    return null;
  }
  return {
    ...(typeof rec.token === 'string' && rec.token ? {token: rec.token} : {}),
    sessionId: rec.sessionId,
    issuedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
    serverNow: rec.serverNow,
  };
}

export async function createCarViewSession(
  token: string,
  signal?: AbortSignal,
  visitorKey?: string
): Promise<CreateCarSessionResult> {
  try {
    const resolvedVisitorKey = visitorKey ?? getOrCreateVisitorKey();
    const response = await fetch('/api/public/car/session/create', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token, visitorKey: resolvedVisitorKey}),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });

    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;

    if (response.status === 404 || data?.status === 'invalid_or_not_found') {
      return {status: 'invalid_or_not_found'};
    }

    if (response.status === 403) {
      if (data?.status === 'visitor_blocked') {
        return {status: 'visitor_blocked'};
      }
      return {status: 'inactive_or_suspended'};
    }

    if (
      !response.ok ||
      !data ||
      data.status !== 'session_created' ||
      typeof data.sessionToken !== 'string' ||
      !data.sessionToken ||
      typeof data.redirectPath !== 'string' ||
      typeof data.sessionId !== 'string' ||
      typeof data.issuedAt !== 'number' ||
      typeof data.expiresAt !== 'number' ||
      typeof data.serverNow !== 'number'
    ) {
      return {status: 'server_unavailable'};
    }

    return {
      status: 'session_created',
      sessionToken: data.sessionToken,
      redirectPath: data.redirectPath,
      sessionId: data.sessionId,
      issuedAt: data.issuedAt,
      expiresAt: data.expiresAt,
      serverNow: data.serverNow,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'server_unavailable'};
  }
}

export async function resolveCarViewSession(
  sessionToken: string,
  signal?: AbortSignal,
  visitorKey?: string
): Promise<CarVisitorPublicData> {
  if (!sessionToken || sessionToken.trim().length < 32) {
    return {status: 'session_expired'};
  }

  try {
    const resolvedVisitorKey = visitorKey ?? getOrCreateVisitorKey();
    const response = await fetch('/api/public/car/session/view', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({sessionToken, visitorKey: resolvedVisitorKey}),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });

    const data = (await response.json().catch(() => null)) as CarVisitorPublicData | null;

    if (response.status === 410 || data?.status === 'session_expired') {
      return {status: 'session_expired'};
    }

    if (response.status === 404 || data?.status === 'invalid_or_not_found') {
      return {status: 'invalid_or_not_found'};
    }

    if (response.status === 403) {
      if (data?.status === 'visitor_blocked') {
        return {status: 'visitor_blocked'};
      }
      return {status: 'inactive_or_suspended'};
    }

    if (!response.ok || !data || data.status !== 'valid') {
      return {status: 'server_unavailable'};
    }

    const viewSession = parseViewSession(data.viewSession);
    if (!viewSession) {
      return {status: 'server_unavailable'};
    }

    if (viewSession.serverNow >= viewSession.expiresAt) {
      return {status: 'session_expired'};
    }

    const {alertTypes, alertTypesError} = parseAlertTypesPayload(data);

    return {
      status: 'valid',
      service: 'car',
      ownerDisplayName:
        typeof data.ownerDisplayName === 'string' && data.ownerDisplayName.trim()
          ? data.ownerDisplayName.trim()
          : null,
      vehicle: data.vehicle ?? null,
      contact: parsePublicContact(data.contact),
      viewSession,
      alertTypes,
      alertTypesError,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'server_unavailable'};
  }
}

export async function resolveCarVisitorPage(
  token: string,
  signal?: AbortSignal,
  visitorKey?: string
): Promise<CarVisitorPublicData> {
  try {
    const resolvedVisitorKey = visitorKey ?? getOrCreateVisitorKey();
    const response = await fetch('/api/public/car/resolve', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token, visitorKey: resolvedVisitorKey}),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });

    const data = (await response.json().catch(() => null)) as CarVisitorPublicData | null;

    if (response.status === 410 || data?.status === 'session_expired') {
      return {status: 'session_expired'};
    }

    if (response.status === 404 || data?.status === 'invalid_or_not_found') {
      return {status: 'invalid_or_not_found'};
    }

    if (response.status === 403) {
      if (data?.status === 'visitor_blocked') {
        return {status: 'visitor_blocked'};
      }
      return {status: 'inactive_or_suspended'};
    }

    if (!response.ok || !data || data.status !== 'valid') {
      return {status: 'server_unavailable'};
    }

    const viewSession = parseViewSession(data.viewSession);
    if (!viewSession || !viewSession.token) {
      return {status: 'server_unavailable'};
    }

    if (viewSession.serverNow >= viewSession.expiresAt) {
      return {status: 'session_expired'};
    }

    const {alertTypes, alertTypesError} = parseAlertTypesPayload(data);

    return {
      status: 'valid',
      service: 'car',
      ownerDisplayName:
        typeof data.ownerDisplayName === 'string' && data.ownerDisplayName.trim()
          ? data.ownerDisplayName.trim()
          : null,
      vehicle: data.vehicle ?? null,
      contact: parsePublicContact(data.contact),
      viewSession,
      alertTypes,
      alertTypesError,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'server_unavailable'};
  }
}

export async function submitCarVisitorAlert(params: {
  sessionToken?: string;
  token?: string;
  visitorKey: string;
  viewSessionToken?: string;
  alertType: CarAlertType;
  details: string;
  turnstileToken: string;
  deviceMetadata?: VisitorDeviceMetadata | null;
  signal?: AbortSignal;
}): Promise<SubmitCarAlertResult> {
  const hasSessionToken = Boolean(params.sessionToken && params.sessionToken.trim());
  const hasLegacySession = Boolean(
    params.viewSessionToken && params.viewSessionToken.trim() && params.token && params.token.trim()
  );

  if (!hasSessionToken && !hasLegacySession) {
    return {status: 'session_expired'};
  }

  const optionalDeviceMetadata = params.deviceMetadata
    ? {deviceMetadata: params.deviceMetadata}
    : {};

  const requestBody = hasSessionToken
    ? {
        sessionToken: params.sessionToken,
        visitorKey: params.visitorKey,
        alertType: params.alertType,
        details: params.alertType === 'other' ? params.details.trim() : '',
        turnstileToken: params.turnstileToken,
        ...optionalDeviceMetadata,
      }
    : {
        token: params.token,
        visitorKey: params.visitorKey,
        viewSessionToken: params.viewSessionToken,
        alertType: params.alertType,
        details: params.alertType === 'other' ? params.details.trim() : '',
        turnstileToken: params.turnstileToken,
        ...optionalDeviceMetadata,
      };

  try {
    const response = await fetch('/api/public/car/alert', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(requestBody),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: params.signal,
    });

    const data = (await response.json().catch(() => null)) as {
      status?: string;
      retry_after_seconds?: unknown;
    } | null;

    if (response.status === 410 || data?.status === 'session_expired') {
      return {status: 'session_expired'};
    }

    const retryAfterSeconds =
      typeof data?.retry_after_seconds === 'number' &&
      Number.isFinite(data.retry_after_seconds) &&
      data.retry_after_seconds > 0
        ? data.retry_after_seconds
        : undefined;

    if (response.ok && data?.status === 'alert_success') {
      return {status: 'alert_success'};
    }
    if (data?.status === 'duplicate_cooldown') {
      return {status: 'duplicate_cooldown', retryAfterSeconds};
    }
    if (response.status === 429 || data?.status === 'rate_limited') {
      return {status: 'rate_limited', retryAfterSeconds};
    }
    if (data?.status === 'security_failed') {
      return {status: 'security_failed'};
    }
    const rawStatus =
      typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
    const rawCode =
      typeof (data as {code?: unknown} | null)?.code === 'string'
        ? String((data as {code: string}).code).trim().toLowerCase()
        : '';
    const rawError =
      typeof (data as {error?: unknown} | null)?.error === 'string'
        ? String((data as {error: string}).error).trim().toLowerCase()
        : '';
    const outcomeCode = rawStatus || rawCode || rawError;

    if (outcomeCode === 'alert_type_inactive' || outcomeCode === 'alert_type_unavailable') {
      return {status: 'alert_type_inactive'};
    }
    if (
      outcomeCode === 'alert_type_not_allowed' ||
      outcomeCode === 'alert_type_not_allowed_for_card'
    ) {
      return {status: 'alert_type_not_allowed'};
    }
    if (
      outcomeCode === 'alert_types_unavailable' ||
      outcomeCode === 'alert_type_lookup_failed' ||
      outcomeCode === 'alert_preference_lookup_failed'
    ) {
      return {status: 'alert_types_unavailable'};
    }
    if (
      outcomeCode === 'invalid_details' ||
      outcomeCode === 'other_details_required' ||
      outcomeCode === 'unexpected_custom_details'
    ) {
      return {status: 'invalid_details'};
    }
    if (response.status === 403 || outcomeCode === 'blocked_visitor') {
      return {status: 'blocked_visitor'};
    }
    return {status: 'submit_error', retryAfterSeconds};
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'submit_error'};
  }
}

export async function invalidateCarViewSession(
  sessionTokenOrLegacyToken: string,
  legacyViewSessionToken?: string | null,
  keepalive = true
): Promise<void> {
  try {
    const bodyPayload = legacyViewSessionToken
      ? {
          token: sessionTokenOrLegacyToken,
          viewSessionToken: legacyViewSessionToken,
        }
      : {
          sessionToken: sessionTokenOrLegacyToken,
        };

    await fetch('/api/public/car/session-invalidate', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(bodyPayload),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      keepalive,
    });
  } catch {
    // Cleanup must remain safe even if network is offline
  }
}

export async function submitCarVisitorUnblockRequest(params: {
  sessionToken?: string;
  token?: string;
  visitorKey?: string;
  reason: string;
  turnstileToken: string;
  signal?: AbortSignal;
}): Promise<SubmitUnblockRequestResult> {
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 10 || trimmedReason.length > 1000) {
    return {status: 'invalid_request'};
  }
  if (!params.turnstileToken.trim()) {
    return {status: 'security_failed'};
  }

  const hasSession = Boolean(params.sessionToken && params.sessionToken.trim());
  const hasToken = Boolean(params.token && params.token.trim());

  try {
    const resolvedVisitorKey = params.visitorKey ?? getOrCreateVisitorKey();
    const response = await fetch('/api/public/car/unblock-request', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        visitorKey: resolvedVisitorKey,
        reason: trimmedReason,
        turnstileToken: params.turnstileToken.trim(),
        ...(hasSession ? {sessionToken: params.sessionToken!.trim()} : {}),
        ...(hasToken ? {token: params.token!.trim()} : {}),
      }),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: params.signal,
    });

    const data = (await response.json().catch(() => null)) as {status?: string} | null;
    if (response.ok && data?.status === 'submitted') {
      return {status: 'submitted'};
    }
    if (response.status === 409 || data?.status === 'already_open') {
      return {status: 'already_open'};
    }
    if (response.status === 429 || data?.status === 'limit_reached') {
      return {status: 'limit_reached'};
    }
    if (data?.status === 'not_blocked') {
      return {status: 'not_blocked'};
    }
    if (data?.status === 'security_failed') {
      return {status: 'security_failed'};
    }
    if (response.status === 400 || data?.status === 'invalid_request') {
      return {status: 'invalid_request'};
    }
    return {status: 'server_unavailable'};
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'server_unavailable'};
  }
}
