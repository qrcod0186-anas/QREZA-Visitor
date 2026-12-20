import type {PersonalCardPublicResponse} from '../../types/personalCard';
import {adaptPersonalCardResponse} from './personalCardAdapter';

const PERSONAL_CARD_TIMEOUT_MS = 12_000;

/**
 * Fetches a public Personal Card through the same-origin proxy endpoint
 * `/api/public/personal/resolve`, which hashes the printed QR token into
 * `token_hash` server-side and invokes Supabase Edge Function
 * `get-personal-card-page`.
 *
 * Security invariants:
 * - Never queries `public.personal_card_profiles` directly from the browser.
 * - Never stores QR tokens or profile data in localStorage/sessionStorage.
 * - Never logs tokens, hashes, or personal profile data.
 * - Fails closed on timeout, malformed JSON, wrong service_code, or empty profile.
 */
export async function resolvePersonalCardByToken(
  token: string,
  externalSignal?: AbortSignal
): Promise<PersonalCardPublicResponse> {
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!trimmedToken) {
    return {status: 'invalid_or_not_found'};
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, PERSONAL_CARD_TIMEOUT_MS);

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
    const response = await fetch('/api/public/personal/resolve', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({token: trimmedToken}),
      cache: 'no-store',
      signal: controller.signal,
    });

    const data: unknown = await response.json().catch(() => null);
    return adaptPersonalCardResponse(data, response.status);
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
