import type {ServiceCode} from '../../types/visitor';
import {parseServerServiceCode} from '../personal/personalCardPrivacy';

export type QrServiceResolutionResult =
  | {status: 'resolved'; serviceCode: ServiceCode}
  | {
      status:
        | 'invalid_or_not_found'
        | 'inactive_or_suspended'
        | 'unsupported_service'
        | 'timeout'
        | 'server_unavailable';
    };

const QR_RESOLVE_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses `/api/public/qr/resolve-service` (proxied to `resolve-qr-service`).
 * The ONLY accepted source of `serviceCode` is the server response.
 */
export function adaptQrServiceResponse(
  rawPayload: unknown,
  httpStatus?: number
): QrServiceResolutionResult {
  if (!isRecord(rawPayload)) {
    if (httpStatus === 404) {
      return {status: 'invalid_or_not_found'};
    }
    if (httpStatus === 403) {
      return {status: 'inactive_or_suspended'};
    }
    if (httpStatus === 422) {
      return {status: 'unsupported_service'};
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
    rawStatus === 'service_disabled'
  ) {
    return {status: 'unsupported_service'};
  }

  if (rawStatus === 'timeout') {
    return {status: 'timeout'};
  }

  if (
    rawStatus !== 'valid' &&
    rawStatus !== 'ok' &&
    rawStatus !== 'active' &&
    rawStatus !== 'resolved'
  ) {
    return {status: 'server_unavailable'};
  }

  const rawCode = rawPayload.service_code;
  if (typeof rawCode !== 'string' || !rawCode.trim()) {
    return {status: 'server_unavailable'};
  }

  const serviceCode = parseServerServiceCode(rawCode);
  if (!serviceCode) {
    return {status: 'unsupported_service'};
  }

  return {status: 'resolved', serviceCode};
}

/**
 * Calls the same-origin proxy `/api/public/qr/resolve-service`, which hashes the
 * printed QR token into `token_hash` server-side and invokes Supabase Edge
 * Function `resolve-qr-service`.
 *
 * Never reads URL query parameters, never falls back to a default service,
 * never stores tokens in browser storage, and never logs tokens or hashes.
 */
export async function resolveQrService(
  token: string,
  externalSignal?: AbortSignal
): Promise<QrServiceResolutionResult> {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken) {
    return {status: 'invalid_or_not_found'};
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, QR_RESOLVE_TIMEOUT_MS);

  const onExternalAbort = () => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, {once: true});
  }

  try {
    const response = await fetch('/api/public/qr/resolve-service', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token: trimmedToken}),
      cache: 'no-store',
      signal: controller.signal,
    });

    const data: unknown = await response.json().catch(() => null);
    return adaptQrServiceResponse(data, response.status);
  } catch (err) {
    if (externalSignal?.aborted) {
      throw err instanceof DOMException && err.name === 'AbortError'
        ? err
        : new DOMException('Aborted', 'AbortError');
    }
    if (timedOut) {
      return {status: 'timeout'};
    }
    return {status: 'server_unavailable'};
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
