export interface CfEnv {
  SUPABASE_URL?: string;
  SUPABASE_CAR_PAGE_FUNCTION_URL?: string;
  SUPABASE_SUBMIT_ALERT_FUNCTION_URL?: string;
  SUPABASE_ANON_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

export interface CfPagesContext {
  request: Request;
  env: CfEnv;
}

export const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,256}$/;

export const ALLOWED_ALERT_TYPES = new Set([
  'blocking_road',
  'lights_on',
  'doors_open',
  'vehicle_damaged',
  'other',
]);

export function buildCorsHeaders(request: Request, env: CfEnv): Record<string, string> | null {
  const origin = request.headers.get('Origin');
  if (!origin) {
    return {
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
  }

  const allowed = new Set(
    (env.ALLOWED_ORIGINS || 'https://qreza.pages.dev')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  let sameHost = false;
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    sameHost = reqUrl.origin === originUrl.origin;
  } catch {
    sameHost = false;
  }

  if (!sameHost && !allowed.has(origin)) {
    return null;
  }

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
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

  const rawVehicle =
    raw.vehicle && typeof raw.vehicle === 'object'
      ? (raw.vehicle as Record<string, unknown>)
      : null;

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

  const rawContact =
    raw.contact && typeof raw.contact === 'object'
      ? (raw.contact as Record<string, unknown>)
      : null;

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
