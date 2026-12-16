import type {
  CarAlertType,
  CarVisitorPublicData,
  SubmitCarAlertResult,
} from '../types/visitor';

export async function resolveCarVisitorPage(
  token: string,
  signal?: AbortSignal
): Promise<CarVisitorPublicData> {
  try {
    const response = await fetch('/api/public/car/resolve', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token}),
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });

    const data = (await response.json().catch(() => null)) as CarVisitorPublicData | null;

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
  alertType: CarAlertType;
  details: string;
  turnstileToken: string;
  signal?: AbortSignal;
}): Promise<SubmitCarAlertResult> {
  try {
    const response = await fetch('/api/public/car/alert', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        token: params.token,
        visitorKey: params.visitorKey,
        alertType: params.alertType,
        details: params.alertType === 'other' ? params.details.trim() : '',
        turnstileToken: params.turnstileToken,
      }),
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: params.signal,
    });

    const data = (await response.json().catch(() => null)) as {
      status?: string;
      retry_after_seconds?: unknown;
    } | null;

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
