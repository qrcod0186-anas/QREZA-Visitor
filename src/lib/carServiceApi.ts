import type {
  CarAlertType,
  CarViewSessionInfo,
  CarVisitorPublicData,
  SubmitCarAlertResult,
} from '../types/visitor';

function parseViewSession(raw: unknown): CarViewSessionInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.token !== 'string' ||
    !rec.token ||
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
    token: rec.token,
    sessionId: rec.sessionId,
    issuedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
    serverNow: rec.serverNow,
  };
}

export async function resolveCarVisitorPage(
  token: string,
  signal?: AbortSignal
): Promise<CarVisitorPublicData> {
  try {
    const response = await fetch('/api/public/car/resolve', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token}),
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

    return {
      status: 'valid',
      service: 'car',
      ownerDisplayName: data.ownerDisplayName ?? null,
      vehicle: data.vehicle ?? null,
      contact: {
        phoneAllowed: Boolean(data.contact?.phoneAllowed && data.contact?.phoneE164),
        phoneE164:
          data.contact?.phoneAllowed && data.contact?.phoneE164
            ? data.contact.phoneE164
            : null,
      },
      viewSession,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {status: 'server_unavailable'};
  }
}

export async function submitCarVisitorAlert(params: {
  token: string;
  visitorKey: string;
  viewSessionToken: string;
  alertType: CarAlertType;
  details: string;
  turnstileToken: string;
  signal?: AbortSignal;
}): Promise<SubmitCarAlertResult> {
  if (!params.viewSessionToken) {
    return {status: 'session_expired'};
  }

  try {
    const response = await fetch('/api/public/car/alert', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        token: params.token,
        visitorKey: params.visitorKey,
        viewSessionToken: params.viewSessionToken,
        alertType: params.alertType,
        details: params.alertType === 'other' ? params.details.trim() : '',
        turnstileToken: params.turnstileToken,
      }),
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
    if (response.status === 403 || data?.status === 'blocked_visitor') {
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
  token: string,
  viewSessionToken?: string | null,
  keepalive = true
): Promise<void> {
  try {
    await fetch('/api/public/car/session-invalidate', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        token,
        ...(viewSessionToken ? {viewSessionToken} : {}),
      }),
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      keepalive,
    });
  } catch {
    // Cleanup must remain safe even if network is offline
  }
}
