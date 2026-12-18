import type {CfEnv} from './carSecurity';

export const CAR_VIEW_SESSION_TTL_MS = 120_000;
const COOKIE_MAX_AGE_SECONDS = 86_400; // 24h so expired/revoked cookies survive tab/browser restores

export interface CarViewSessionPayload {
  sid: string;
  th: string;
  iat: number;
  exp: number;
  rev?: boolean;
}

let ephemeralFallbackSecret: Uint8Array<ArrayBuffer> | null = null;

function getEphemeralSecret(): Uint8Array<ArrayBuffer> {
  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = new Uint8Array(new ArrayBuffer(32));
    crypto.getRandomValues(ephemeralFallbackSecret);
  }
  return ephemeralFallbackSecret;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(`${padded}${'='.repeat(padLen)}`);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function importHmacKey(env: CfEnv): Promise<CryptoKey> {
  const configured =
    (env.CAR_VIEW_SESSION_SECRET || '').trim() ||
    (env.TURNSTILE_SECRET_KEY || '').trim() ||
    (env.SUPABASE_ANON_KEY || '').trim();

  let rawSecretBytes: Uint8Array<ArrayBuffer>;
  if (configured) {
    const tagged = new TextEncoder().encode(`qreza-car-view-session-v1:${configured}`);
    const digest = await crypto.subtle.digest('SHA-256', tagged);
    rawSecretBytes = new Uint8Array(digest);
  } else {
    rawSecretBytes = getEphemeralSecret();
  }

  return crypto.subtle.importKey(
    'raw',
    rawSecretBytes,
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign', 'verify']
  );
}

async function signSessionPayload(
  payload: CarViewSessionPayload,
  env: CfEnv
): Promise<string> {
  const key = await importHmacKey(env);
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const payloadB64 = toBase64Url(payloadBytes);
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(payloadB64)
  );
  const sigB64 = toBase64Url(new Uint8Array(sigBuffer));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySignedSessionToken(
  token: string,
  env: CfEnv
): Promise<CarViewSessionPayload | null> {
  if (!token || typeof token !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  const [payloadB64, sigB64] = parts;
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return null;
  }

  try {
    const key = await importHmacKey(env);
    const validSig = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      new TextEncoder().encode(payloadB64)
    );
    if (!validSig) {
      return null;
    }

    const decoded = JSON.parse(new TextDecoder().decode(payloadBytes)) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      Array.isArray(decoded)
    ) {
      return null;
    }

    const record = decoded as Record<string, unknown>;
    if (
      typeof record.sid !== 'string' ||
      !/^[a-f0-9]{16,64}$/.test(record.sid) ||
      typeof record.th !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.th) ||
      typeof record.iat !== 'number' ||
      !Number.isFinite(record.iat) ||
      typeof record.exp !== 'number' ||
      !Number.isFinite(record.exp)
    ) {
      return null;
    }

    return {
      sid: record.sid,
      th: record.th,
      iat: record.iat,
      exp: record.exp,
      rev: record.rev === true ? true : undefined,
    };
  } catch {
    return null;
  }
}

export function getCarViewCookieName(tokenHash: string): string {
  return `qreza_cv_${tokenHash.slice(0, 12)}`;
}

export function parseCookieValue(
  request: Request,
  cookieName: string
): string | null {
  const rawHeader = request.headers.get('Cookie');
  if (!rawHeader) {
    return null;
  }
  const pairs = rawHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) {
      continue;
    }
    const name = pair.slice(0, idx).trim();
    if (name === cookieName) {
      return pair.slice(idx + 1).trim();
    }
  }
  return null;
}

function isHttpsRequest(request: Request): boolean {
  try {
    const url = new URL(request.url);
    if (url.protocol === 'https:') {
      return true;
    }
  } catch {
    // Ignore URL parse error
  }
  return request.headers.get('x-forwarded-proto') === 'https';
}

export function buildViewSessionCookieHeader(
  request: Request,
  tokenHash: string,
  signedToken: string
): string {
  const name = getCarViewCookieName(tokenHash);
  const parts = [
    `${name}=${signedToken}`,
    'Path=/api/public/car',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (isHttpsRequest(request)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export async function readCookieViewSession(
  request: Request,
  env: CfEnv,
  tokenHash: string
): Promise<CarViewSessionPayload | null> {
  const cookieName = getCarViewCookieName(tokenHash);
  const rawCookie = parseCookieValue(request, cookieName);
  if (!rawCookie) {
    return null;
  }
  const verified = await verifySignedSessionToken(rawCookie, env);
  if (!verified || verified.th !== tokenHash) {
    return null;
  }
  return verified;
}

export async function checkExistingCarViewCookie(
  request: Request,
  env: CfEnv,
  tokenHash: string,
  nowMs = Date.now()
): Promise<
  | {state: 'none'}
  | {state: 'expired'}
  | {state: 'active'; session: CarViewSessionPayload; signedToken: string}
> {
  const existing = await readCookieViewSession(request, env, tokenHash);
  if (!existing) {
    return {state: 'none'};
  }
  if (existing.rev === true || nowMs >= existing.exp) {
    return {state: 'expired'};
  }
  const rawCookie = parseCookieValue(request, getCarViewCookieName(tokenHash)) || '';
  return {
    state: 'active',
    session: existing,
    signedToken: rawCookie,
  };
}

export async function issueOrResumeCarViewSession(
  request: Request,
  env: CfEnv,
  tokenHash: string,
  nowMs = Date.now()
): Promise<
  | {ok: false; reason: 'expired'}
  | {
      ok: true;
      session: CarViewSessionPayload;
      signedToken: string;
      setCookieHeader: string | null;
    }
> {
  const existing = await checkExistingCarViewCookie(request, env, tokenHash, nowMs);
  if (existing.state === 'expired') {
    return {ok: false, reason: 'expired'};
  }
  if (existing.state === 'active') {
    return {
      ok: true,
      session: existing.session,
      signedToken: existing.signedToken,
      setCookieHeader: null,
    };
  }

  const freshSession: CarViewSessionPayload = {
    sid: randomHex(16),
    th: tokenHash,
    iat: nowMs,
    exp: nowMs + CAR_VIEW_SESSION_TTL_MS,
  };
  const signedToken = await signSessionPayload(freshSession, env);
  const setCookieHeader = buildViewSessionCookieHeader(
    request,
    tokenHash,
    signedToken
  );

  return {
    ok: true,
    session: freshSession,
    signedToken,
    setCookieHeader,
  };
}

export async function verifyCarAlertViewSession(
  request: Request,
  env: CfEnv,
  tokenHash: string,
  viewSessionToken: string,
  nowMs = Date.now()
): Promise<
  | {ok: true; session: CarViewSessionPayload}
  | {ok: false; reason: 'missing' | 'expired'}
> {
  if (!viewSessionToken) {
    return {ok: false, reason: 'missing'};
  }

  const tokenPayload = await verifySignedSessionToken(viewSessionToken, env);
  if (!tokenPayload || tokenPayload.th !== tokenHash) {
    return {ok: false, reason: 'expired'};
  }

  if (tokenPayload.rev === true || nowMs >= tokenPayload.exp) {
    return {ok: false, reason: 'expired'};
  }

  // If a browser cookie exists for this card, enforce its revocation/expiry as well
  const cookieSession = await readCookieViewSession(request, env, tokenHash);
  if (cookieSession) {
    if (
      cookieSession.rev === true ||
      nowMs >= cookieSession.exp ||
      cookieSession.sid !== tokenPayload.sid
    ) {
      return {ok: false, reason: 'expired'};
    }
  }

  return {ok: true, session: tokenPayload};
}

export async function buildRevokedViewSessionCookie(
  request: Request,
  env: CfEnv,
  tokenHash: string,
  viewSessionToken?: string,
  nowMs = Date.now()
): Promise<string> {
  const existingCookie = await readCookieViewSession(request, env, tokenHash);
  const existingToken = viewSessionToken
    ? await verifySignedSessionToken(viewSessionToken, env)
    : null;

  const base =
    existingCookie ||
    (existingToken && existingToken.th === tokenHash ? existingToken : null);

  const revokedPayload: CarViewSessionPayload = {
    sid: base?.sid ?? randomHex(16),
    th: tokenHash,
    iat: base?.iat ?? nowMs,
    exp: Math.min(base?.exp ?? nowMs, nowMs),
    rev: true,
  };

  const signed = await signSessionPayload(revokedPayload, env);
  return buildViewSessionCookieHeader(request, tokenHash, signed);
}
