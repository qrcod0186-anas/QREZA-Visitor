import type {PersonalCardPublicResponse} from '../../types/personalCard';

/**
 * Public Personal Card loader.
 *
 * SECURITY STOP:
 * No safe server-side public endpoint or RPC for `public.personal_card_profiles`
 * has been deployed/confirmed on Supabase DEV (`upelseojppxdafoahudi`) yet.
 *
 * Per security policy:
 * - Never query `public.personal_card_profiles` directly from the browser.
 * - Never expose `SUPABASE_SERVICE_ROLE_KEY` in client code.
 * - Never return mock/placeholder personal data.
 * - Fail closed with `backend_unavailable` without triggering noisy 404 requests.
 */
export async function resolvePersonalCardByToken(
  _token: string,
  _signal?: AbortSignal
): Promise<PersonalCardPublicResponse> {
  return {status: 'backend_unavailable'};
}
