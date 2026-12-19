export interface CfEnv {
  SUPABASE_URL?: string;
  SUPABASE_CAR_PAGE_FUNCTION_URL?: string;
  SUPABASE_SUBMIT_ALERT_FUNCTION_URL?: string;
  SUPABASE_CAR_SESSIONS_ENABLED?: string;
  SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL?: string;
  SUPABASE_GET_CAR_SESSION_FUNCTION_URL?: string;
  SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL?: string;
  SUPABASE_SUBMIT_UNBLOCK_REQUEST_FUNCTION_URL?: string;
  SUPABASE_ANON_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CAR_VIEW_SESSION_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  APP_URL?: string;
}

export interface CfPagesContext {
  request: Request;
  env: CfEnv;
}

export const QR_CARD_TOKEN_REGEX = /^[a-fA-F0-9]{64}$/;
export const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,256}$/;
export const SESSION_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
export const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
export const MAX_API_BODY_BYTES = 16 * 1024;

export const ALERT_TYPE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function buildSecurityHeaders(
  request: Request,
  env: CfEnv
): Record<string, string> | null {
  const baseHeaders: Record<string, string> = {
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
  };

  const origin = request.headers.get('Origin');
  if (!origin) {
    return baseHeaders;
  }

  let originUrl: URL;
  let reqUrl: URL;
  try {
    originUrl = new URL(origin);
    reqUrl = new URL(request.url);
  } catch {
    return null;
  }

  const isSameOrigin = originUrl.origin === reqUrl.origin;

  const configuredOrigins = new Set(
    (env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );

  if (env.APP_URL) {
    try {
      configuredOrigins.add(new URL(env.APP_URL).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const isConfiguredOrigin = configuredOrigins.has(originUrl.origin);

  if (!isSameOrigin && !isConfiguredOrigin) {
    return null;
  }

  if (isConfiguredOrigin && !isSameOrigin) {
    return {
      ...baseHeaders,
      'Access-Control-Allow-Origin': originUrl.origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
  }

  return baseHeaders;
}

export async function parseBoundedJsonBody(
  request: Request
): Promise<{ok: true; data: Record<string, unknown>} | {ok: false; reason: 'too_large' | 'invalid_json'}> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_API_BODY_BYTES) {
      return {ok: false, reason: 'too_large'};
    }
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return {ok: false, reason: 'invalid_json'};
  }

  if (new TextEncoder().encode(rawText).byteLength > MAX_API_BODY_BYTES) {
    return {ok: false, reason: 'too_large'};
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!isPlainObject(parsed)) {
      return {ok: false, reason: 'invalid_json'};
    }
    return {ok: true, data: parsed};
  } catch {
    return {ok: false, reason: 'invalid_json'};
  }
}

export async function sha256Hex(rawToken: string): Promise<string> {
  const data = new TextEncoder().encode(rawToken);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeHex64ToBytes(rawHex: string): Uint8Array<ArrayBuffer> | null {
  if (typeof rawHex !== 'string') {
    return null;
  }
  const trimmed = rawHex.trim();
  if (!QR_CARD_TOKEN_REGEX.test(trimmed)) {
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(32));
  for (let i = 0; i < 32; i += 1) {
    const byteVal = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(byteVal) || byteVal < 0 || byteVal > 255) {
      return null;
    }
    bytes[i] = byteVal;
  }
  return bytes;
}

/**
 * Computes the printed QR card hash matching Supabase card issuance:
 * validates 64 hex chars -> decodes hex to 32 raw bytes -> SHA-256 -> 64 lowercase hex chars.
 * Never use this for session tokens (session tokens use sha256Hex on UTF-8 text).
 */
export async function hashQrCardTokenHex(rawQrToken: string): Promise<string | null> {
  const rawBytes = decodeHex64ToBytes(rawQrToken);
  if (!rawBytes) {
    return null;
  }
  const hashBuffer = await crypto.subtle.digest('SHA-256', rawBytes);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function sanitizePublicCarPayload(raw: Record<string, unknown>) {
  const validStatuses = new Set([
    'valid',
    'invalid_or_not_found',
    'inactive_or_suspended',
    'visitor_blocked',
    'server_unavailable',
  ]);
  const status =
    typeof raw.status === 'string' && validStatuses.has(raw.status)
      ? raw.status
      : 'server_unavailable';

  if (status !== 'valid') {
    return {status};
  }

  const ownerDisplayName =
    typeof raw.ownerDisplayName === 'string' && raw.ownerDisplayName.trim().length > 0
      ? raw.ownerDisplayName.trim().slice(0, 120)
      : null;

  const rawVehicle = isPlainObject(raw.vehicle) ? raw.vehicle : null;

  const vehicle = rawVehicle
    ? {
        label:
          typeof rawVehicle.label === 'string' && rawVehicle.label.trim().length > 0
            ? rawVehicle.label.trim().slice(0, 120)
            : null,
        color:
          typeof rawVehicle.color === 'string' && rawVehicle.color.trim().length > 0
            ? rawVehicle.color.trim().slice(0, 60)
            : null,
        plateHint:
          typeof rawVehicle.plateHint === 'string' && rawVehicle.plateHint.trim().length > 0
            ? rawVehicle.plateHint.trim().slice(0, 40)
            : null,
      }
    : null;

  const hasVehicleDetails =
    vehicle && (vehicle.label !== null || vehicle.color !== null || vehicle.plateHint !== null);

  const rawContact = isPlainObject(raw.contact) ? raw.contact : null;

  const phoneAllowed = Boolean(rawContact?.phoneAllowed === true);
  const rawPhone =
    phoneAllowed && typeof rawContact?.phoneE164 === 'string'
      ? rawContact.phoneE164.trim()
      : null;
  const safePhone =
    rawPhone && /^\+[1-9]\d{6,14}$/.test(rawPhone) ? rawPhone : null;

  const whatsappAllowed = Boolean(rawContact?.whatsappAllowed === true);
  const rawWhatsapp =
    whatsappAllowed && typeof rawContact?.whatsappPhoneE164 === 'string'
      ? rawContact.whatsappPhoneE164.trim()
      : null;
  const safeWhatsapp =
    rawWhatsapp && /^\+[1-9]\d{6,14}$/.test(rawWhatsapp) ? rawWhatsapp : null;

  let alertTypesField:
    | {alertTypes: Array<{value: string; label: string; helper: string}>; alertTypesError: boolean}
    | Record<string, never> = {};

  if (raw.alertTypesError === true || raw.alertTypes === null) {
    alertTypesField = {alertTypes: [], alertTypesError: true};
  } else if (Array.isArray(raw.alertTypes)) {
    alertTypesField = {
      alertTypes: sanitizeCarAlertOptions(raw.alertTypes),
      alertTypesError: false,
    };
  } else if (raw.alertTypes !== undefined) {
    alertTypesField = {alertTypes: [], alertTypesError: true};
  }

  return {
    status: 'valid',
    service: 'car',
    ownerDisplayName,
    vehicle: hasVehicleDetails ? vehicle : null,
    contact: {
      phoneAllowed: Boolean(phoneAllowed && safePhone),
      phoneE164: safePhone,
      whatsappAllowed: Boolean(whatsappAllowed && safeWhatsapp),
      whatsappPhoneE164: safeWhatsapp,
    },
    ...alertTypesField,
  };
}

export function sanitizeCarAlertOptions(
  raw: unknown
): Array<{value: string; label: string; helper: string}> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: Array<{value: string; label: string; helper: string}> = [];

  for (const item of raw) {
    if (!isPlainObject(item)) {
      continue;
    }
    const rawKey =
      typeof item.value === 'string'
        ? item.value
        : typeof item.alert_type_key === 'string'
          ? item.alert_type_key
          : '';
    const value = rawKey.trim();
    if (!ALERT_TYPE_KEY_REGEX.test(value) || seen.has(value)) {
      continue;
    }
    const rawLabel =
      typeof item.label === 'string'
        ? item.label
        : typeof item.title_ar === 'string'
          ? item.title_ar
          : '';
    const label = rawLabel.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
    if (!label) {
      continue;
    }
    const rawHelper =
      typeof item.helper === 'string'
        ? item.helper
        : typeof item.helper_ar === 'string'
          ? item.helper_ar
          : '';
    const helper = rawHelper.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 240);

    seen.add(value);
    out.push({value, label, helper});
  }

  return out;
}

const VALID_DEVICE_TYPES = new Set(['mobile', 'tablet', 'desktop', 'unknown']);

function cleanDeviceField(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, maxLength);
}

/**
 * Strictly allowlists non-intrusive browser-permitted device metadata.
 * Always drops raw IP, IMEI, serial numbers, visitor codes, and unknown keys.
 */
export function sanitizeDeviceMetadata(
  raw: unknown
): {
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'unknown';
  vendor: string | null;
  model: string | null;
  osName: string | null;
  osVersion: string | null;
  browserName: string | null;
  browserVersion: string | null;
} | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const rawType = typeof raw.deviceType === 'string' ? raw.deviceType : 'unknown';
  const deviceType = (
    VALID_DEVICE_TYPES.has(rawType) ? rawType : 'unknown'
  ) as 'mobile' | 'tablet' | 'desktop' | 'unknown';

  const result = {
    deviceType,
    vendor: cleanDeviceField(raw.vendor, 64),
    model: cleanDeviceField(raw.model, 64),
    osName: cleanDeviceField(raw.osName, 40),
    osVersion: cleanDeviceField(raw.osVersion, 40),
    browserName: cleanDeviceField(raw.browserName, 40),
    browserVersion: cleanDeviceField(raw.browserVersion, 40),
  };

  const hasAny =
    result.deviceType !== 'unknown' ||
    result.vendor !== null ||
    result.model !== null ||
    result.osName !== null ||
    result.osVersion !== null ||
    result.browserName !== null ||
    result.browserVersion !== null;

  return hasAny ? result : null;
}
