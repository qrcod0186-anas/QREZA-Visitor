import {
  type CfEnv,
  isPlainObject,
  QR_CARD_TOKEN_REGEX,
  SESSION_TOKEN_REGEX,
  sha256Hex,
} from './carSecurity';

export const CAR_VIEW_SESSION_TTL_MS = 120_000;
export const CAR_VIEW_SESSION_TTL_SECONDS = 120;
const COOKIE_MAX_AGE_SECONDS = 86_400; // 24h so expired/revoked cookies outlive tab closes
const MAX_ISOLATE_REVOCATIONS = 10_000;

export interface CarViewSessionPayload {
  sid: string;
  th: string;
  iat: number;
  exp: number;
  rev?: boolean;
}

export interface SealedTempSessionRecord {
  sid: string;
  sth: string;
  th: string;
  ct: string;
  vkh?: string;
  iat: number;
  exp: number;
  rev?: boolean;
}

let ephemeralFallbackSecret: Uint8Array<ArrayBuffer> | null = null;
const revokedSessionHashes = new Map<string, number>();

function getEphemeralSecret(): Uint8Array<ArrayBuffer> {
  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = new Uint8Array(new ArrayBuffer(32));
    crypto.getRandomValues(ephemeralFallbackSecret);
  }
  return ephemeralFallbackSecret;
}

export function resetIsolateSessionCacheForTests(): void {
  revokedSessionHashes.clear();
}

export function markSessionHashRevoked(sessionTokenHash: string, nowMs = Date.now()): void {
  if (revokedSessionHashes.size >= MAX_ISOLATE_REVOCATIONS) {
    const firstKey = revokedSessionHashes.keys().next().value;
    if (firstKey) {
      revokedSessionHashes.delete(firstKey);
    }
  }
  revokedSessionHashes.set(sessionTokenHash, nowMs);
}

export function isSessionHashRevokedInIsolate(sessionTokenHash: string): boolean {
  return revokedSessionHashes.has(sessionTokenHash);
}

function toBase64Url(bytes: Uint8Array<ArrayBuffer>): string {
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
  const bytes = new Uint8Array(new ArrayBuffer(byteCount));
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateOpaqueSessionToken(): string {
  const bytes = new Uint8Array(new ArrayBuffer(32));
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function generateSessionUuid(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = randomHex(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function deriveMasterSecretBytes(env: CfEnv, purpose: string): Promise<Uint8Array<ArrayBuffer>> {
  const configured =
    (env.CAR_VIEW_SESSION_SECRET || '').trim() ||
    (env.TURNSTILE_SECRET_KEY || '').trim();

  if (configured) {
    const tagged = new TextEncoder().encode(`${purpose}:${configured}`);
    const digest = await crypto.subtle.digest('SHA-256', tagged);
    return new Uint8Array(digest);
  }

  const fallback = getEphemeralSecret();
  const purposeBytes = new TextEncoder().encode(purpose);
  const combined = new Uint8Array(new ArrayBuffer(purposeBytes.length + fallback.length));
  combined.set(purposeBytes, 0);
  combined.set(fallback, purposeBytes.length);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return new Uint8Array(digest);
}

async function importHmacKey(env: CfEnv): Promise<CryptoKey> {
  const rawSecretBytes = await deriveMasterSecretBytes(env, 'qreza-car-view-session-hmac-v2');
  return crypto.subtle.importKey(
    'raw',
    rawSecretBytes,
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign', 'verify']
  );
}

async function importAesGcmKey(env: CfEnv): Promise<CryptoKey> {
  const rawSecretBytes = await deriveMasterSecretBytes(env, 'qreza-car-view-session-aes-v2');
  return crypto.subtle.importKey(
    'raw',
    rawSecretBytes,
    {name: 'AES-GCM'},
    false,
    ['encrypt', 'decrypt']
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
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
      return null;
    }

    const record = decoded as Record<string, unknown>;
    if (
      typeof record.sid !== 'string' ||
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

export async function sealTempSessionRecord(
  record: SealedTempSessionRecord,
  env: CfEnv
): Promise<string> {
  const key = await importAesGcmKey(env);
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(record));
  const ciphertext = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv},
    key,
    plaintext
  );
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function unsealTempSessionRecord(
  sealed: string,
  env: CfEnv
): Promise<SealedTempSessionRecord | null> {
  if (!sealed || typeof sealed !== 'string') {
    return null;
  }
  const parts = sealed.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  const iv = fromBase64Url(parts[0]);
  const ciphertext = fromBase64Url(parts[1]);
  if (!iv || iv.length !== 12 || !ciphertext) {
    return null;
  }

  try {
    const key = await importAesGcmKey(env);
    const decrypted = await crypto.subtle.decrypt(
      {name: 'AES-GCM', iv},
      key,
      ciphertext
    );
    const decoded = JSON.parse(new TextDecoder().decode(decrypted)) as unknown;
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
      return null;
    }
    const rec = decoded as Record<string, unknown>;
    if (
      typeof rec.sid !== 'string' ||
      !rec.sid ||
      typeof rec.sth !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rec.sth) ||
      typeof rec.th !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rec.th) ||
      typeof rec.ct !== 'string' ||
      typeof rec.iat !== 'number' ||
      !Number.isFinite(rec.iat) ||
      typeof rec.exp !== 'number' ||
      !Number.isFinite(rec.exp)
    ) {
      return null;
    }

    const vkh =
      typeof rec.vkh === 'string' && /^[a-f0-9]{64}$/.test(rec.vkh)
        ? rec.vkh
        : undefined;

    return {
      sid: rec.sid,
      sth: rec.sth,
      th: rec.th,
      ct: rec.ct,
      ...(vkh ? {vkh} : {}),
      iat: rec.iat,
      exp: rec.exp,
      rev: rec.rev === true ? true : undefined,
    };
  } catch {
    return null;
  }
}

export function getCarViewCookieName(tokenHash: string): string {
  return `qreza_cv_${tokenHash.slice(0, 12)}`;
}

export function getTempSessionCookieName(sessionTokenHash: string): string {
  return `qreza_vs_${sessionTokenHash.slice(0, 12)}`;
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

function buildHttpOnlySessionCookie(
  request: Request,
  cookieName: string,
  value: string
): string {
  const parts = [
    `${cookieName}=${value}`,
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

export function buildViewSessionCookieHeader(
  request: Request,
  tokenHash: string,
  signedToken: string
): string {
  return buildHttpOnlySessionCookie(
    request,
    getCarViewCookieName(tokenHash),
    signedToken
  );
}

export function isCentralSupabaseSessionEnabled(env: CfEnv): boolean {
  if (env.SUPABASE_CAR_SESSIONS_ENABLED === 'true') {
    return true;
  }
  return Boolean(
    env.SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL ||
      env.SUPABASE_GET_CAR_SESSION_FUNCTION_URL
  );
}

export function getSupabaseSessionEndpointUrl(
  env: CfEnv,
  kind: 'create' | 'get' | 'invalidate'
): string {
  if (kind === 'create' && env.SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL) {
    return env.SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL;
  }
  if (kind === 'get' && env.SUPABASE_GET_CAR_SESSION_FUNCTION_URL) {
    return env.SUPABASE_GET_CAR_SESSION_FUNCTION_URL;
  }
  if (kind === 'invalidate' && env.SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL) {
    return env.SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL;
  }
  if (!env.SUPABASE_URL) {
    return '';
  }
  const base = env.SUPABASE_URL.replace(/\/$/, '');
  switch (kind) {
    case 'create':
      return `${base}/functions/v1/create-car-view-session`;
    case 'get':
      return `${base}/functions/v1/get-car-view-session`;
    case 'invalidate':
      return `${base}/functions/v1/invalidate-car-view-session`;
  }
}

export async function readSealedTempSessionCookie(
  request: Request,
  env: CfEnv,
  sessionTokenHash: string
): Promise<SealedTempSessionRecord | null> {
  const raw = parseCookieValue(request, getTempSessionCookieName(sessionTokenHash));
  if (!raw) {
    return null;
  }
  const record = await unsealTempSessionRecord(raw, env);
  if (!record || record.sth !== sessionTokenHash) {
    return null;
  }
  return record;
}

export async function createTempSessionCookieHeader(
  request: Request,
  env: CfEnv,
  record: SealedTempSessionRecord
): Promise<string> {
  const sealed = await sealTempSessionRecord(record, env);
  return buildHttpOnlySessionCookie(
    request,
    getTempSessionCookieName(record.sth),
    sealed
  );
}

export async function verifyTransitionalTempSession(
  request: Request,
  env: CfEnv,
  sessionToken: string,
  nowMs = Date.now()
): Promise<
  | {ok: false; reason: 'invalid' | 'expired'}
  | {ok: true; record: SealedTempSessionRecord; sessionTokenHash: string}
> {
  if (!SESSION_TOKEN_REGEX.test(sessionToken)) {
    return {ok: false, reason: 'invalid'};
  }

  const sessionTokenHash = await sha256Hex(sessionToken);
  if (isSessionHashRevokedInIsolate(sessionTokenHash)) {
    return {ok: false, reason: 'expired'};
  }

  const record = await readSealedTempSessionCookie(request, env, sessionTokenHash);
  if (!record) {
    return {ok: false, reason: 'expired'};
  }

  if (
    record.rev === true ||
    nowMs >= record.exp ||
    nowMs - record.iat > CAR_VIEW_SESSION_TTL_MS ||
    !QR_CARD_TOKEN_REGEX.test(record.ct)
  ) {
    return {ok: false, reason: 'expired'};
  }

  return {ok: true, record, sessionTokenHash};
}

function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return NaN;
}

export function extractUpstreamSessionMetadata(raw: unknown): {
  sessionId: string;
  issuedAt: number;
  expiresAt: number;
  serverNow: number;
} | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const rawId = raw.sessionId ?? raw.session_id;
  const sessionId =
    typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : '';
  const issuedAt = parseTimestampMs(raw.issuedAt ?? raw.issued_at);
  const expiresAt = parseTimestampMs(raw.expiresAt ?? raw.expires_at);
  const serverNow = parseTimestampMs(raw.serverNow ?? raw.server_now);

  if (
    !sessionId ||
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(serverNow)
  ) {
    return null;
  }

  return {
    sessionId,
    issuedAt,
    expiresAt: Math.min(expiresAt, issuedAt + CAR_VIEW_SESSION_TTL_MS),
    serverNow,
  };
}

export async function buildRevokedTempSessionCookie(
  request: Request,
  env: CfEnv,
  sessionTokenHash: string,
  nowMs = Date.now()
): Promise<string> {
  markSessionHashRevoked(sessionTokenHash, nowMs);
  const existing = await readSealedTempSessionCookie(request, env, sessionTokenHash);
  const revokedRecord: SealedTempSessionRecord = {
    sid: existing?.sid ?? generateSessionUuid(),
    sth: sessionTokenHash,
    th: existing?.th ?? '0'.repeat(64),
    ct: '',
    iat: existing?.iat ?? nowMs,
    exp: Math.min(existing?.exp ?? nowMs, nowMs),
    rev: true,
  };
  return createTempSessionCookieHeader(request, env, revokedRecord);
}

// Legacy helpers preserved for backward compatibility with /api/public/car/resolve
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
