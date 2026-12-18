export interface CfEnv {
  SUPABASE_URL?: string;
  SUPABASE_CAR_PAGE_FUNCTION_URL?: string;
  SUPABASE_SUBMIT_ALERT_FUNCTION_URL?: string;
  SUPABASE_CAR_SESSIONS_ENABLED?: string;
  SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL?: string;
  SUPABASE_GET_CAR_SESSION_FUNCTION_URL?: string;
  SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL?: string;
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

export const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,256}$/;
export const SESSION_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
export const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
export const MAX_API_BODY_BYTES = 16 * 1024;

export const ALLOWED_ALERT_TYPES = new Set([
  'blocking_road',
  'lights_on',
  'doors_open',
  'vehicle_damaged',
  'other',
]);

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

  return {
    status: 'valid',
    service: 'car',
    ownerDisplayName,
    vehicle: hasVehicleDetails ? vehicle : null,
    contact: {
      phoneAllowed: Boolean(phoneAllowed && safePhone),
      phoneE164: safePhone,
    },
  };
}
