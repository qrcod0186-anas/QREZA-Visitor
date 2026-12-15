import type {
  AlertSubmissionStatus,
  CarAlertType,
  CarVisitorPublicData,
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
  alertType: CarAlertType;
  details: string;
  turnstileToken: string;
  signal?: AbortSignal;
}): Promise<Exclude<AlertSubmissionStatus, 'idle' | 'confirming' | 'submitting'>> {
  try {
    const response = await fetch('/api/public/car/alert', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        token: params.token,
        alertType: params.alertType,
        details: params.alertType === 'other' ? params.details.trim() : '',
        turnstileToken: params.turnstileToken,
      }),
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: params.signal,
    });

    const data = (await response.json().catch(() => null)) as {status?: string} | null;

    if (response.ok && data?.status === 'alert_success') {
      return 'alert_success';
    }
    if (response.status === 429 || data?.status === 'rate_limited') {
      return 'rate_limited';
    }
    if (data?.status === 'security_failed') {
      return 'security_failed';
    }
    if (response.status === 403 || data?.status === 'blocked_visitor') {
      return 'blocked_visitor';
    }
    return 'submit_error';
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return 'submit_error';
  }
}
