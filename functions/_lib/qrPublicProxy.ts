import {
  buildSecurityHeaders,
  hashQrCardTokenHex,
  isPlainObject,
  parseBoundedJsonBody,
} from './carSecurity';

export interface QrPublicEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_RESOLVE_QR_SERVICE_FUNCTION_URL?: string;
  SUPABASE_PERSONAL_CARD_FUNCTION_URL?: string;
  ALLOWED_ORIGINS?: string;
  APP_URL?: string;
}

export interface QrPublicPagesContext {
  request: Request;
  env: QrPublicEnv;
}

export const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;

export function qrJsonResponse(
  payload: Record<string, unknown>,
  status: number,
  headers: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
  });
}

export function handleQrProxyOptions(context: QrPublicPagesContext): Response {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return new Response(JSON.stringify({status: 'forbidden'}), {
      status: 403,
      headers: {'Content-Type': 'application/json'},
    });
  }
  return new Response(null, {status: 204, headers});
}

export function resolveQrUpstreamUrl(
  env: QrPublicEnv,
  explicitUrl: string | undefined,
  functionName: 'resolve-qr-service' | 'get-personal-card-page'
): string {
  const trimmedExplicit = explicitUrl?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const baseUrl = env.SUPABASE_URL?.trim();
  if (!baseUrl) {
    return '';
  }
  return `${baseUrl.replace(/\/$/, '')}/functions/v1/${functionName}`;
}

export function isSupabaseFunctionNotFoundBody(body: unknown): boolean {
  if (!isPlainObject(body)) {
    return false;
  }
  return (
    body.code === 'NOT_FOUND' ||
    (typeof body.message === 'string' &&
      body.message.toLowerCase().includes('function was not found'))
  );
}

export async function validateQrTokenRequest(
  context: QrPublicPagesContext
): Promise<
  | {ok: true; headers: Record<string, string>; tokenHash: string}
  | {ok: false; response: Response}
> {
  const headers = buildSecurityHeaders(context.request, context.env);
  if (!headers) {
    return {
      ok: false,
      response: new Response(JSON.stringify({status: 'forbidden'}), {
        status: 403,
        headers: {'Content-Type': 'application/json'},
      }),
    };
  }

  const parsed = await parseBoundedJsonBody(context.request);
  if (!parsed.ok) {
    if (parsed.reason === 'too_large') {
      return {
        ok: false,
        response: qrJsonResponse({status: 'invalid_or_not_found'}, 413, headers),
      };
    }
    return {
      ok: false,
      response: qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers),
    };
  }

  const rawToken =
    typeof parsed.data.token === 'string' ? parsed.data.token.trim() : '';
  const tokenHash = await hashQrCardTokenHex(rawToken);
  if (!tokenHash) {
    return {
      ok: false,
      response: qrJsonResponse({status: 'invalid_or_not_found'}, 404, headers),
    };
  }

  return {ok: true, headers, tokenHash};
}

export type UpstreamFetchResult =
  | {ok: true; status: number; body: unknown}
  | {ok: false; reason: 'timeout' | 'network_error'};

export async function postTokenHashUpstream(
  url: string,
  env: QrPublicEnv,
  tokenHash: string,
  timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS
): Promise<UpstreamFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (env.SUPABASE_ANON_KEY) {
      upstreamHeaders.apikey = env.SUPABASE_ANON_KEY;
      upstreamHeaders.Authorization = `Bearer ${env.SUPABASE_ANON_KEY}`;
    }

    const upstream = await fetch(url, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify({token_hash: tokenHash}),
      signal: controller.signal,
    });

    const body = await upstream.json().catch(() => null);
    return {ok: true, status: upstream.status, body};
  } catch (err) {
    if (
      controller.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      return {ok: false, reason: 'timeout'};
    }
    return {ok: false, reason: 'network_error'};
  } finally {
    clearTimeout(timer);
  }
}

export function extractUpstreamStatusToken(body: unknown): string {
  if (!isPlainObject(body)) {
    return '';
  }
  const raw =
    typeof body.status === 'string'
      ? body.status
      : typeof body.error === 'string'
        ? body.error
        : typeof body.code === 'string'
          ? body.code
          : '';
  return raw.trim().toLowerCase();
}
