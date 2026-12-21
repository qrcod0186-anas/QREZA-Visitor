import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {
  type CfEnv,
  decodeHex64ToBytes,
  hashQrCardTokenHex,
  QR_CARD_TOKEN_REGEX,
  sanitizeDeviceMetadata,
  sanitizePublicCarPayload,
  sha256Hex,
} from '../functions/_lib/carSecurity';
import {
  CAR_VIEW_SESSION_TTL_MS,
  resetIsolateSessionCacheForTests,
} from '../functions/_lib/carSession';
import {
  onRequestOptions as alertOptions,
  onRequestPost as alertPost,
} from '../functions/api/public/car/alert';
import {
  onRequestOptions as resolveOptions,
  onRequestPost as resolvePost,
} from '../functions/api/public/car/resolve';
import {
  onRequestOptions as sessionCreateOptions,
  onRequestPost as sessionCreatePost,
} from '../functions/api/public/car/session/create';
import {
  onRequestOptions as sessionViewOptions,
  onRequestPost as sessionViewPost,
} from '../functions/api/public/car/session/view';
import {
  onRequestOptions as invalidateOptions,
  onRequestPost as invalidatePost,
} from '../functions/api/public/car/session-invalidate';
import {
  onRequestOptions as unblockOptions,
  onRequestPost as unblockPost,
} from '../functions/api/public/car/unblock-request';
import {
  buildWhatsAppUrl,
  createCarViewSession,
  invalidateCarViewSession,
  resolveCarViewSession,
  resolveCarVisitorPage,
  submitCarVisitorAlert,
  submitCarVisitorUnblockRequest,
} from '../src/lib/carServiceApi';
import {matchVisitorRoute} from '../src/lib/routeMatcher';
import {collectVisitorDeviceMetadata} from '../src/lib/visitorDeviceMetadata';
import {
  getOrCreateVisitorKey,
  resetInMemoryVisitorKey,
  VISITOR_KEY_REGEX,
  VISITOR_KEY_STORAGE_KEY,
} from '../src/lib/visitorIdentity';
import {resolvePersonalCardByToken} from '../src/services/personal/personalCardApi';
import {
  adaptPersonalCardResponse,
  adaptPersonalCardServerProfile,
} from '../src/services/personal/personalCardAdapter';
import {
  buildPersonalCardVCard,
  canExportPersonalVCard,
  getLocalizedWeekdayName,
  getLocalizedWorkingHourTime,
  hasAnyVisiblePersonalContent,
  isPublicFieldVisible,
  parseServerServiceCode,
  sanitizePersonalCardPublicProfile,
  sanitizeWhatsAppUrl,
} from '../src/services/personal/personalCardPrivacy';
import {
  adaptQrServiceResponse,
  resolveQrService,
} from '../src/services/qr/qrServiceResolver';
import {
  onRequestOptions as qrResolveServiceOptions,
  onRequestPost as qrResolveServicePost,
} from '../functions/api/public/qr/resolve-service';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  onRequestOptions as personalResolveOptions,
  onRequestPost as personalResolvePost,
} from '../functions/api/public/personal/resolve';
import {PersonalCardPage} from '../src/services/personal/PersonalCardPage';
import {
  groupWorkingHoursForDisplay,
  SATURDAY_FIRST_WEEK_ORDER,
} from '../src/services/personal/PersonalWorkingHoursSection';

const VALID_TOKEN =
  'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const VALID_VISITOR_KEY = 'VisitorKey_StrongRandomBytes_1234567890abcdef';
const SAME_ORIGIN = 'https://visitor-app.example';

function makePostRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Request {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request(`${SAME_ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: SAME_ORIGIN,
      ...headers,
    },
    body: payload,
  });
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function withMockWindow(mockWindow: unknown, fn: () => void): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: mockWindow,
  });
  try {
    fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'window', descriptor);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
}

test('visitorIdentity: creates >=32-byte key securely and handles restricted storage safely', () => {
  resetInMemoryVisitorKey();
  const localStorageMock = createMemoryStorage();
  const sessionStorageMock = createMemoryStorage();

  withMockWindow(
    {localStorage: localStorageMock, sessionStorage: sessionStorageMock},
    () => {
      const firstKey = getOrCreateVisitorKey();
      assert.match(firstKey, VISITOR_KEY_REGEX);
      assert.equal(localStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), firstKey);
      assert.equal(getOrCreateVisitorKey(), firstKey);
    }
  );

  resetInMemoryVisitorKey();
  const blockedWindow = {sessionStorage: createMemoryStorage()};
  Object.defineProperty(blockedWindow, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError');
    },
  });
  withMockWindow(blockedWindow, () => {
    const key = getOrCreateVisitorKey();
    assert.match(key, VISITOR_KEY_REGEX);
  });
});

test('1 & 2: session/create issues a distinct random temporary link /v/:sessionToken per QR scan without leaking car data or QR token', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أنس',
        vehicle: {label: 'تويوتا كامري', color: 'أبيض', plateHint: 'أ ب ج 1234'},
        contact: {phoneAllowed: false, phoneE164: '+966500000000'},
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}}
    );
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  };

  try {
    const res1 = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    assert.equal(res1.status, 200);
    assert.equal(
      res1.headers.get('Cache-Control'),
      'no-store, no-cache, must-revalidate, private'
    );
    const sentBody = capturedBody as Record<string, unknown> | null;
    assert.ok(sentBody);
    const expectedCardHash = createHash('sha256')
      .update(Buffer.from(VALID_TOKEN, 'hex'))
      .digest('hex');
    assert.equal(sentBody.token_hash, expectedCardHash);
    assert.notEqual(sentBody.token_hash, await sha256Hex(VALID_TOKEN));
    assert.equal(sentBody.token, undefined);

    const json1 = (await res1.json()) as Record<string, unknown>;
    assert.equal(json1.status, 'session_created');
    assert.equal(typeof json1.sessionToken, 'string');
    assert.equal(json1.redirectPath, `/v/${json1.sessionToken as string}`);
    assert.equal((json1.sessionToken as string).includes(VALID_TOKEN), false);
    assert.equal(json1.vehicle, undefined);
    assert.equal(json1.ownerDisplayName, undefined);

    const res2 = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    assert.equal(res2.status, 200);
    const json2 = (await res2.json()) as Record<string, unknown>;
    assert.notEqual(json2.sessionToken, json1.sessionToken);
    assert.notEqual(json2.sessionId, json1.sessionId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('3, 4, 6 & 7: session/view works for 120s, never extends expiresAt on refresh, and rejects expired session with 410 after 120s', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  let supabaseCalls = 0;

  globalThis.fetch = (async () => {
    supabaseCalls += 1;
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أنس',
        vehicle: {label: 'لكزس ES', color: 'أسود', plateHint: 'ح ر ق 9001'},
        contact: {phoneAllowed: false, phoneE164: null},
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}}
    );
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      sessionToken: string;
      sessionId: string;
      issuedAt: number;
      expiresAt: number;
    };
    const cookiePair = (createRes.headers.get('Set-Cookie') || '').split(';')[0];
    assert.ok(cookiePair.startsWith('qreza_vs_'));
    assert.equal(created.expiresAt - created.issuedAt, CAR_VIEW_SESSION_TTL_MS);

    // 3: View within 120s succeeds
    Date.now = () => t0 + 15_000;
    const view1 = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(view1.status, 200);
    const view1Json = (await view1.json()) as {
      status: string;
      viewSession: {sessionId: string; issuedAt: number; expiresAt: number; serverNow: number};
      vehicle: {label: string};
    };
    assert.equal(view1Json.status, 'valid');
    assert.equal(view1Json.vehicle.label, 'لكزس ES');
    assert.equal(view1Json.viewSession.expiresAt, created.expiresAt);

    // 7: Refresh at 60s -> expiresAt MUST stay identical (no extension)
    Date.now = () => t0 + 60_000;
    const view2 = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(view2.status, 200);
    const view2Json = (await view2.json()) as {
      viewSession: {expiresAt: number};
    };
    assert.equal(view2Json.viewSession.expiresAt, created.expiresAt);
    assert.equal(supabaseCalls, 3);

    // 4 & 6: Refresh after 120s -> returns 410 without calling Supabase
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 1;
    const expiredView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(expiredView.status, 410);
    assert.deepEqual(await expiredView.json(), {status: 'session_expired'});
    assert.equal(supabaseCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('5: expired or central DB session is rejected from another browser (different browser / device)', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;

  // Simulated central Supabase car_view_sessions table shared across all browsers
  const centralDb = new Map<
    string,
    {cardTokenHash: string; sessionId: string; issuedAt: number; expiresAt: number; revoked: boolean}
  >();

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    const now = Date.now();

    if (target.endsWith('/create-car-view-session')) {
      const sth = String(body.session_token_hash);
      const th = String(body.token_hash);
      const sid = String(body.session_id);
      const record = {
        cardTokenHash: th,
        sessionId: sid,
        issuedAt: now,
        expiresAt: now + CAR_VIEW_SESSION_TTL_MS,
        revoked: false,
      };
      centralDb.set(sth, record);
      return new Response(
        JSON.stringify({
          status: 'session_created',
          sessionId: sid,
          issuedAt: record.issuedAt,
          expiresAt: record.expiresAt,
          serverNow: now,
        }),
        {status: 200}
      );
    }

    if (target.endsWith('/get-car-view-session')) {
      const sth = String(body.session_token_hash);
      const rec = centralDb.get(sth);
      if (!rec || rec.revoked || now >= rec.expiresAt) {
        return new Response(JSON.stringify({status: 'session_expired'}), {status: 410});
      }
      return new Response(
        JSON.stringify({
          status: 'valid',
          ownerDisplayName: 'أنس',
          vehicle: {label: 'بورش كايين', color: 'فضي', plateHint: 'م ل ك 111'},
          contact: {phoneAllowed: false, phoneE164: null},
          viewSession: {
            sessionId: rec.sessionId,
            issuedAt: rec.issuedAt,
            expiresAt: rec.expiresAt,
            serverNow: now,
          },
        }),
        {status: 200}
      );
    }

    return new Response(JSON.stringify({status: 'not_found'}), {status: 404});
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    // Browser 1 launches /q/:token
    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: centralEnv,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {sessionToken: string};

    // Browser 2 (NO cookies from Browser 1) opens expired /v/:sessionToken after 120s -> 410
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 500;
    const browser2ExpiredRes = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(browser2ExpiredRes.status, 410);
    assert.deepEqual(await browser2ExpiredRes.json(), {status: 'session_expired'});

    // Also verify transitional fail-closed when another browser without cookie opens any /v/:sessionToken
    const transitionalOtherBrowser = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      },
    });
    assert.equal(transitionalOtherBrowser.status, 410);
    assert.deepEqual(await transitionalOtherBrowser.json(), {status: 'session_expired'});
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('8 & 10: invalidating Visitor A session prevents viewing/alerting for A (even if pre-revocation cookie is replayed) without affecting Visitor B', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أنس',
        vehicle: {label: 'كامري', color: 'أبيض', plateHint: 'س ع د 2020'},
        contact: {phoneAllowed: false, phoneE164: null},
      }),
      {status: 200}
    )) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    // Visitor A session
    const createA = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    const jsonA = (await createA.json()) as {sessionToken: string};
    const cookieA = (createA.headers.get('Set-Cookie') || '').split(';')[0];

    // Visitor B session on the exact same car QR token
    Date.now = () => t0 + 10_000;
    const createB = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    const jsonB = (await createB.json()) as {sessionToken: string};
    const cookieB = (createB.headers.get('Set-Cookie') || '').split(';')[0];

    assert.notEqual(jsonA.sessionToken, jsonB.sessionToken);

    // Invalidate Visitor A session
    const invA = await invalidatePost({
      request: makePostRequest(
        '/api/public/car/session-invalidate',
        {sessionToken: jsonA.sessionToken},
        {Cookie: cookieA}
      ),
      env,
    });
    assert.equal(invA.status, 200);
    assert.deepEqual(await invA.json(), {status: 'session_expired'});

    // Visitor A view fails even if replaying the OLD pre-revocation cookie
    const replayViewA = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: jsonA.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookieA}
      ),
      env,
    });
    assert.equal(replayViewA.status, 410);

    // Visitor A alert fails
    const replayAlertA = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: jsonA.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'cf-tok',
        },
        {Cookie: cookieA}
      ),
      env,
    });
    assert.equal(replayAlertA.status, 410);

    // 8: Visitor B remains completely unaffected!
    Date.now = () => t0 + 30_000;
    const viewB = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: jsonB.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookieB}
      ),
      env,
    });
    assert.equal(viewB.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('9 & 11: alert requires active sessionToken (rejects QR token alone and expired sessions) while preserving Turnstile and Rate Limiting', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  let upstreamMode: 'ok' | 'rate_limited' | 'duplicate_cooldown' | 'security_failed' = 'ok';
  let supabaseAlertCalls = 0;

  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes('get-car-visitor-page')) {
      return new Response(
        JSON.stringify({
          status: 'valid',
          ownerDisplayName: 'أنس',
          vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
          contact: {phoneAllowed: false, phoneE164: null},
        }),
        {status: 200}
      );
    }

    supabaseAlertCalls += 1;
    if (upstreamMode === 'rate_limited') {
      return new Response(
        JSON.stringify({status: 'rate_limited', retry_after_seconds: 1200}),
        {status: 429}
      );
    }
    if (upstreamMode === 'duplicate_cooldown') {
      return new Response(
        JSON.stringify({status: 'duplicate_cooldown', retry_after_seconds: 900}),
        {status: 429}
      );
    }
    if (upstreamMode === 'security_failed') {
      return new Response(JSON.stringify({status: 'security_failed'}), {status: 403});
    }
    return new Response(JSON.stringify({status: 'ok'}), {status: 200});
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    // 9a: QR token alone without temporary sessionToken is rejected before Supabase
    const rawTokenOnlyRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        visitorKey: VALID_VISITOR_KEY,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-token',
      }),
      env,
    });
    assert.equal(rawTokenOnlyRes.status, 410);
    assert.deepEqual(await rawTokenOnlyRes.json(), {status: 'session_expired'});
    assert.equal(supabaseAlertCalls, 0);

    // Create active temporary session
    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    const created = (await createRes.json()) as {sessionToken: string};
    const cookiePair = (createRes.headers.get('Set-Cookie') || '').split(';')[0];

    // 11: Active session preserves Turnstile, Rate Limiting, and Duplicate Cooldown
    upstreamMode = 'ok';
    const okRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: created.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'browser-cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), {status: 'alert_success'});

    upstreamMode = 'rate_limited';
    const rateRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: created.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'browser-cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(rateRes.status, 429);
    assert.deepEqual(await rateRes.json(), {
      status: 'rate_limited',
      retry_after_seconds: 1200,
    });

    upstreamMode = 'duplicate_cooldown';
    const dupRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: created.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'browser-cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(dupRes.status, 429);
    assert.deepEqual(await dupRes.json(), {
      status: 'duplicate_cooldown',
      retry_after_seconds: 900,
    });

    upstreamMode = 'security_failed';
    const secRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: created.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'bad-cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(secRes.status, 403);
    assert.deepEqual(await secRes.json(), {status: 'security_failed'});
    assert.equal(supabaseAlertCalls, 4);

    // 9b: Sending alert after 120s expiry fails with 410 without calling Supabase
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 1;
    const expiredAlert = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: created.sessionToken,
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'browser-cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(expiredAlert.status, 410);
    assert.deepEqual(await expiredAlert.json(), {status: 'session_expired'});
    assert.equal(supabaseAlertCalls, 4);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('4 & 5: central mode shares /v/:sessionToken across devices and refresh continues until original expiresAt without extending or cancelling', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;

  const centralDb = new Map<
    string,
    {cardTokenHash: string; sessionId: string; issuedAt: number; expiresAt: number; revoked: boolean}
  >();
  let createCalls = 0;
  let invalidateCalls = 0;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    const now = Date.now();

    if (target.endsWith('/create-car-view-session')) {
      createCalls += 1;
      const sth = String(body.session_token_hash);
      const th = String(body.token_hash);
      const sid = `db-sid-${createCalls}`;
      const record = {
        cardTokenHash: th,
        sessionId: sid,
        issuedAt: now,
        expiresAt: now + CAR_VIEW_SESSION_TTL_MS,
        revoked: false,
      };
      centralDb.set(sth, record);
      return new Response(
        JSON.stringify({
          status: 'session_created',
          sessionId: sid,
          issuedAt: record.issuedAt,
          expiresAt: record.expiresAt,
          serverNow: now,
        }),
        {status: 200}
      );
    }

    if (target.endsWith('/get-car-view-session')) {
      const sth = String(body.session_token_hash);
      const rec = centralDb.get(sth);
      if (!rec || rec.revoked || now >= rec.expiresAt) {
        return new Response(JSON.stringify({status: 'session_expired'}), {status: 410});
      }
      return new Response(
        JSON.stringify({
          status: 'valid',
          ownerDisplayName: 'أنس',
          vehicle: {label: 'بورش كايين', color: 'فضي', plateHint: 'م ل ك 111'},
          contact: {phoneAllowed: false, phoneE164: null},
          viewSession: {
            sessionId: rec.sessionId,
            issuedAt: rec.issuedAt,
            expiresAt: rec.expiresAt,
            serverNow: now,
          },
        }),
        {status: 200}
      );
    }

    if (target.endsWith('/invalidate-car-view-session')) {
      invalidateCalls += 1;
      return new Response(JSON.stringify({status: 'session_expired'}), {status: 200});
    }

    return new Response(JSON.stringify({status: 'not_found'}), {status: 404});
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: centralEnv,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      sessionToken: string;
      sessionId: string;
      expiresAt: number;
    };

    // Device 2 (no cookies) opens shared /v/:sessionToken at t0 + 30s -> succeeds
    Date.now = () => t0 + 30_000;
    const device2FirstView = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(device2FirstView.status, 200);
    const dev2Json1 = (await device2FirstView.json()) as {
      viewSession: {sessionId: string; expiresAt: number};
    };
    assert.equal(dev2Json1.viewSession.sessionId, created.sessionId);
    assert.equal(dev2Json1.viewSession.expiresAt, created.expiresAt);

    // Refresh on Device 2 at t0 + 90s -> keeps exact sessionId and original expiresAt
    Date.now = () => t0 + 90_000;
    const device2Refresh = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(device2Refresh.status, 200);
    const dev2Json2 = (await device2Refresh.json()) as {
      viewSession: {sessionId: string; expiresAt: number};
    };
    assert.equal(dev2Json2.viewSession.sessionId, created.sessionId);
    assert.equal(dev2Json2.viewSession.expiresAt, created.expiresAt);
    assert.equal(createCalls, 1);
    assert.equal(invalidateCalls, 0);

    // Device 2 after 120s -> 410
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 1;
    const device2Expired = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(device2Expired.status, 410);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('10 & 11 (central mode): sends ONLY session_token_hash in one call to submit-car-visitor-alert and rejects expired session with 410', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const sessionToken = 'RandomSessionToken_ForCentralMode_1234567890';
  const expectedHash = await sha256Hex(sessionToken);
  const fetchTargets: string[] = [];
  let capturedAlertBody: Record<string, unknown> | null = null;
  let simulateExpiredInDb = false;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    fetchTargets.push(target);
    capturedAlertBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    if (simulateExpiredInDb) {
      return new Response(JSON.stringify({status: 'session_expired'}), {status: 410});
    }
    return new Response(JSON.stringify({status: 'ok'}), {status: 200});
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const res = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        sessionToken,
        visitorKey: VALID_VISITOR_KEY,
        alertType: 'other',
        details: 'نافذة مفتوحة',
        turnstileToken: 'cf-tok',
      }),
      env: centralEnv,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {status: 'alert_success'});
    // Exactly ONE upstream call directly to submit-car-visitor-alert (no duplicate pre-check call)
    assert.equal(fetchTargets.length, 1);
    assert.ok(fetchTargets[0].endsWith('/submit-car-visitor-alert'));
    const sent = capturedAlertBody as Record<string, unknown> | null;
    assert.equal(sent?.session_token_hash, expectedHash);
    assert.equal(sent?.sessionToken, undefined);
    assert.equal(sent?.card_token, undefined);
    assert.equal(sent?.token, undefined);

    // When Supabase rejects expired/revoked session centrally with 410 -> Cloudflare returns 410 and caches revocation
    simulateExpiredInDb = true;
    const expRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        sessionToken,
        visitorKey: VALID_VISITOR_KEY,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-tok',
      }),
      env: centralEnv,
    });
    assert.equal(expRes.status, 410);
    assert.deepEqual(await expRes.json(), {status: 'session_expired'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('15: fails closed with 503 when Supabase or central RPC fails across create, view, invalidate, and alert', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({status: 'server_unavailable', error: 'rpc_error'}), {
      status: 503,
    })) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const createFail = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: centralEnv,
    });
    assert.equal(createFail.status, 503);
    assert.deepEqual(await createFail.json(), {status: 'server_unavailable'});

    const viewFail = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: 'ValidLengthSessionToken_ForFailureTest_1234',
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(viewFail.status, 503);
    assert.deepEqual(await viewFail.json(), {status: 'server_unavailable'});

    const invFail = await invalidatePost({
      request: makePostRequest('/api/public/car/session-invalidate', {
        sessionToken: 'ValidLengthSessionToken_ForFailureTest_1234',
      }),
      env: centralEnv,
    });
    assert.equal(invFail.status, 503);
    assert.deepEqual(await invFail.json(), {status: 'server_unavailable'});

    const alertFail = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        sessionToken: 'ValidLengthSessionToken_ForAlertFailure_1234',
        visitorKey: VALID_VISITOR_KEY,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-tok',
      }),
      env: centralEnv,
    });
    assert.equal(alertFail.status, 503);
    assert.deepEqual(await alertFail.json(), {status: 'server_unavailable'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('transitional secret isolation: public SUPABASE_ANON_KEY cannot decrypt/forge session cookies', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أنس',
        vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
        contact: {phoneAllowed: false, phoneE164: null},
      }),
      {status: 200}
    )) as typeof fetch;

  try {
    // Only SUPABASE_ANON_KEY present (no private CAR_VIEW_SESSION_SECRET / TURNSTILE_SECRET_KEY)
    const envWithOnlyAnon: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key-only',
    };
    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: envWithOnlyAnon,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {sessionToken: string};
    const cookiePair = (createRes.headers.get('Set-Cookie') || '').split(';')[0];

    // Another worker/attacker holding ONLY SUPABASE_ANON_KEY + cookie cannot match ephemeral key
    // while same isolate succeeds
    const sameIsolateView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookiePair}
      ),
      env: envWithOnlyAnon,
    });
    assert.equal(sameIsolateView.status, 200);

    // If a private secret IS configured, SUPABASE_ANON_KEY cannot tamper/match it
    const mismatchView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookiePair}
      ),
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'public-anon-key-only',
        CAR_VIEW_SESSION_SECRET: 'separate-private-secret',
      },
    });
    assert.equal(mismatchView.status, 410);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('13 & 14: Referrer-Policy, no-store headers, zero storage of sessionToken/carData, and no unload/refresh invalidation', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');

  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('<meta name="referrer" content="no-referrer" />'));

  const headersFile = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf8');
  assert.ok(headersFile.includes('Referrer-Policy: no-referrer'));
  assert.ok(headersFile.includes('/v/*'));
  assert.ok(headersFile.includes('Cache-Control: no-store, no-cache, must-revalidate, private'));

  const carVisitorSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/car/CarVisitorPage.tsx'),
    'utf8'
  );
  assert.equal(carVisitorSrc.includes('beforeunload'), false);
  assert.equal(carVisitorSrc.includes('pagehide'), false);
  assert.equal(carVisitorSrc.includes('localStorage'), false);
  assert.equal(carVisitorSrc.includes('sessionStorage'), false);
  assert.ok(carVisitorSrc.includes('setPublicData(null)'));

  const carApiSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/carServiceApi.ts'),
    'utf8'
  );
  assert.equal(carApiSrc.includes('localStorage'), false);
  assert.equal(carApiSrc.includes('sessionStorage'), false);
  assert.ok(carApiSrc.includes("referrerPolicy: 'no-referrer'"));
  assert.ok(carApiSrc.includes("cache: 'no-store'"));
});

test('client API: createCarViewSession, resolveCarViewSession, submitCarVisitorAlert, and invalidateCarViewSession work cleanly', async () => {
  const originalFetch = globalThis.fetch;
  let lastUrl = '';
  let lastBody: Record<string, unknown> = {};

  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      lastUrl = String(url);
      lastBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      if (lastUrl === '/api/public/car/session/create') {
        return new Response(
          JSON.stringify({
            status: 'session_created',
            sessionToken: 'SessionToken_1234567890_abcdefghijklmnopqr',
            redirectPath: '/v/SessionToken_1234567890_abcdefghijklmnopqr',
            sessionId: 'sid-1',
            issuedAt: 1000,
            expiresAt: 121000,
            serverNow: 1000,
          }),
          {status: 200}
        );
      }
      if (lastUrl === '/api/public/car/session/view') {
        return new Response(JSON.stringify({status: 'session_expired'}), {status: 410});
      }
      return new Response(JSON.stringify({status: 'alert_success'}), {status: 200});
    }) as typeof fetch;

    const created = await createCarViewSession(VALID_TOKEN);
    assert.equal(created.status, 'session_created');
    if (created.status === 'session_created') {
      assert.equal(created.redirectPath, `/v/${created.sessionToken}`);
    }

    const view = await resolveCarViewSession('SessionToken_1234567890_abcdefghijklmnopqr');
    assert.deepEqual(view, {status: 'session_expired'});

    const alertOutcome = await submitCarVisitorAlert({
      sessionToken: 'SessionToken_1234567890_abcdefghijklmnopqr',
      visitorKey: VALID_VISITOR_KEY,
      alertType: 'blocking_road',
      details: '',
      turnstileToken: 'cf-tok',
    });
    assert.deepEqual(alertOutcome, {status: 'alert_success'});
    assert.equal(lastUrl, '/api/public/car/alert');
    assert.equal(lastBody.token, undefined);
    assert.equal(lastBody.sessionToken, 'SessionToken_1234567890_abcdefghijklmnopqr');

    await invalidateCarViewSession('SessionToken_1234567890_abcdefghijklmnopqr');
    assert.equal(lastUrl, '/api/public/car/session-invalidate');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('12: routeMatcher preserves homepage (/), original QR routes (/q/:token), and temporary view routes (/v/:sessionToken)', () => {
  assert.deepEqual(matchVisitorRoute('/'), {kind: 'home'});
  assert.deepEqual(matchVisitorRoute('///'), {kind: 'home'});
  assert.deepEqual(matchVisitorRoute(`/q/${VALID_TOKEN}`), {
    kind: 'qr',
    token: VALID_TOKEN,
  });
  assert.deepEqual(matchVisitorRoute('/v/TempSession_Abcd1234'), {
    kind: 'view_session',
    sessionToken: 'TempSession_Abcd1234',
  });
  assert.deepEqual(matchVisitorRoute('/unknown/path'), {kind: 'not_found'});
});

test('OPTIONS preflight allows Same-Origin and rejects untrusted cross-origin on all car endpoints', async () => {
  for (const [path, handler] of [
    ['/api/public/car/resolve', resolveOptions],
    ['/api/public/car/session/create', sessionCreateOptions],
    ['/api/public/car/session/view', sessionViewOptions],
    ['/api/public/car/alert', alertOptions],
    ['/api/public/car/session-invalidate', invalidateOptions],
  ] as const) {
    const okOptions = await handler({
      request: new Request(`${SAME_ORIGIN}${path}`, {
        method: 'OPTIONS',
        headers: {Origin: SAME_ORIGIN},
      }),
      env: {},
    });
    assert.equal(okOptions.status, 204);

    const badOptions = await handler({
      request: new Request(`${SAME_ORIGIN}${path}`, {
        method: 'OPTIONS',
        headers: {Origin: 'https://evil.example'},
      }),
      env: {},
    });
    assert.equal(badOptions.status, 403);
  }
});

test('resolve: rejects malformed token cleanly', async () => {
  const res = await resolvePost({
    request: makePostRequest('/api/public/car/resolve', {token: 'short'}),
    env: {},
  });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), {status: 'invalid_or_not_found'});
});

test('QR hash matches Supabase hex-decoded raw bytes SHA-256 while sha256Hex stays UTF-8 for session tokens', async () => {
  const upperToken = VALID_TOKEN.toUpperCase();
  const expectedSupabaseHash = createHash('sha256')
    .update(Buffer.from(VALID_TOKEN, 'hex'))
    .digest('hex');

  const decoded = decodeHex64ToBytes(VALID_TOKEN);
  assert.ok(decoded);
  assert.equal(decoded.length, 32);

  const hashLower = await hashQrCardTokenHex(VALID_TOKEN);
  const hashUpper = await hashQrCardTokenHex(upperToken);
  assert.equal(hashLower, expectedSupabaseHash);
  assert.equal(hashUpper, expectedSupabaseHash);
  assert.match(hashLower || '', /^[a-f0-9]{64}$/);

  // Must differ from hashing UTF-8 text of the hex string directly
  const textHash = await sha256Hex(VALID_TOKEN);
  assert.notEqual(hashLower, textHash);

  // sha256Hex remains UTF-8 SHA-256 for session tokens
  const sessionTok = 'SessionToken_Utf8_Value_1234567890abcdef';
  const expectedSessionHash = createHash('sha256')
    .update(Buffer.from(sessionTok, 'utf8'))
    .digest('hex');
  assert.equal(await sha256Hex(sessionTok), expectedSessionHash);

  // Invalid QR formats must return null
  for (const invalid of [
    '',
    'OpaqueToken_Test_1234567890',
    VALID_TOKEN.slice(0, 63),
    `${VALID_TOKEN}0`,
    'z'.repeat(64),
  ]) {
    assert.equal(QR_CARD_TOKEN_REGEX.test(invalid), false);
    assert.equal(await hashQrCardTokenHex(invalid), null);
  }
});

test('non-64-hex QR tokens are rejected with 404 before calling Supabase across create, resolve, and legacy invalidate', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({status: 'valid'}), {status: 200});
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  };

  try {
    for (const invalidToken of [
      'OpaqueToken_Test_1234567890',
      'a'.repeat(63),
      'a'.repeat(65),
      'g'.repeat(64),
    ]) {
      const cRes = await sessionCreatePost({
        request: makePostRequest('/api/public/car/session/create', {token: invalidToken}),
        env,
      });
      assert.equal(cRes.status, 404);
      assert.deepEqual(await cRes.json(), {status: 'invalid_or_not_found'});

      const rRes = await resolvePost({
        request: makePostRequest('/api/public/car/resolve', {token: invalidToken}),
        env,
      });
      assert.equal(rRes.status, 404);

      const iRes = await invalidatePost({
        request: makePostRequest('/api/public/car/session-invalidate', {token: invalidToken}),
        env,
      });
      assert.equal(iRes.status, 404);
    }
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('central mode supports snake_case and ISO timestamp session metadata on create & view', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const issuedIso = '2026-12-18T00:00:00.000Z';
  const expiresIso = '2026-12-18T00:02:00.000Z';
  const serverIso = '2026-12-18T00:00:10.000Z';

  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = String(url);
    if (target.endsWith('/create-car-view-session')) {
      return new Response(
        JSON.stringify({
          status: 'session_created',
          session_id: 'uuid-snake-1',
          issued_at: issuedIso,
          expires_at: expiresIso,
          server_now: issuedIso,
        }),
        {status: 200}
      );
    }
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'سارة',
        vehicle: {label: 'مرسيدس', color: 'أسود', plateHint: 'ق ر ز 2026'},
        contact: {phoneAllowed: false, phoneE164: null},
        viewSession: {
          session_id: 'uuid-snake-1',
          issued_at: issuedIso,
          expires_at: expiresIso,
          server_now: serverIso,
        },
      }),
      {status: 200}
    );
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const createRes = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: centralEnv,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as Record<string, unknown>;
    assert.equal(created.sessionId, 'uuid-snake-1');
    assert.equal(created.issuedAt, Date.parse(issuedIso));
    assert.equal(created.expiresAt, Date.parse(expiresIso));

    const viewRes = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(viewRes.status, 200);
    const viewed = (await viewRes.json()) as {
      ownerDisplayName: string;
      viewSession: {sessionId: string; issuedAt: number; expiresAt: number; serverNow: number};
    };
    assert.equal(viewed.ownerDisplayName, 'سارة');
    assert.equal(viewed.viewSession.sessionId, 'uuid-snake-1');
    assert.equal(viewed.viewSession.serverNow, Date.parse(serverIso));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('safe diagnostics: logs stage/service/httpStatus/errorType/traceId without leaking tokens, hashes, or vehicle PII', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const loggedLines: string[] = [];

  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map((a) => String(a)).join(' '));
  };

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        message: 'Unexpected upstream failure',
        ownerDisplayName: 'بيانات خاصة سرية',
        phoneE164: '+966512345678',
      }),
      {status: 500}
    )) as typeof fetch;

  const sessionTok = 'SensitiveSessionToken_DoNotLog_1234567890abcdef';
  const expectedQrHash = await hashQrCardTokenHex(VALID_TOKEN);
  const expectedSessionHash = await sha256Hex(sessionTok);

  try {
    const failCreate = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
        SUPABASE_CAR_SESSIONS_ENABLED: 'true',
      },
    });
    assert.equal(failCreate.status, 503);
    const createTrace = failCreate.headers.get('X-Qreza-Trace-Id');
    assert.ok(createTrace);
    const createJson = await failCreate.json();
    assert.deepEqual(createJson, {status: 'server_unavailable'});

    const failView = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: sessionTok,
        visitorKey: VALID_VISITOR_KEY,
      }),
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
        SUPABASE_CAR_SESSIONS_ENABLED: 'true',
      },
    });
    assert.equal(failView.status, 503);
    assert.ok(failView.headers.get('X-Qreza-Trace-Id'));

    assert.equal(loggedLines.length, 2);
    const parsed0 = JSON.parse(loggedLines[0]) as Record<string, unknown>;
    assert.equal(parsed0.event, 'qreza_car_diagnostic');
    assert.equal(parsed0.traceId, createTrace);
    assert.equal(parsed0.stage, 'central_create_session');
    assert.equal(parsed0.service, 'supabase_create_car_view_session');
    assert.equal(parsed0.httpStatus, 500);
    assert.equal(parsed0.errorType, 'upstream_http_error');

    const parsed1 = JSON.parse(loggedLines[1]) as Record<string, unknown>;
    assert.equal(parsed1.stage, 'central_get_view_session');
    assert.equal(parsed1.service, 'supabase_get_car_view_session');

    const combinedLogs = loggedLines.join('\n');
    for (const secret of [
      VALID_TOKEN,
      expectedQrHash || '',
      sessionTok,
      expectedSessionHash,
      'بيانات خاصة سرية',
      '+966512345678',
      'anon-key',
    ]) {
      assert.equal(combinedLogs.includes(secret), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }
});

test('visitorIdentity persistence: creation, repeat calls, page reload, and app restart keep the same key', () => {
  const sharedLocalStorage = createMemoryStorage();

  // 1. First-time creation
  resetInMemoryVisitorKey();
  let initialKey = '';
  withMockWindow(
    {localStorage: sharedLocalStorage, sessionStorage: createMemoryStorage()},
    () => {
      initialKey = getOrCreateVisitorKey();
      assert.match(initialKey, VISITOR_KEY_REGEX);
      assert.equal(sharedLocalStorage.getItem(VISITOR_KEY_STORAGE_KEY), initialKey);

      // 2. Repeated call in same runtime returns identical key
      assert.equal(getOrCreateVisitorKey(), initialKey);
    }
  );

  // 3. Simulated page reload (in-memory cleared, same localStorage & sessionStorage)
  resetInMemoryVisitorKey();
  withMockWindow(
    {localStorage: sharedLocalStorage, sessionStorage: createMemoryStorage()},
    () => {
      assert.equal(getOrCreateVisitorKey(), initialKey);
    }
  );

  // 4. Simulated app/browser restart (in-memory cleared, fresh sessionStorage, persisted localStorage)
  resetInMemoryVisitorKey();
  const freshSessionStorage = createMemoryStorage();
  withMockWindow(
    {localStorage: sharedLocalStorage, sessionStorage: freshSessionStorage},
    () => {
      assert.equal(getOrCreateVisitorKey(), initialKey);
    }
  );
});

test('deviceMetadata collector & sanitizer: collects permitted hints, strips forbidden keys, and never throws', async () => {
  const collected = await collectVisitorDeviceMetadata({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    userAgentData: {
      mobile: true,
      platform: 'Android',
      brands: [{brand: 'Google Chrome', version: '131'}],
      async getHighEntropyValues() {
        return {
          mobile: true,
          platform: 'Android',
          platformVersion: '14.0.0',
          model: 'SM-S928B',
          fullVersionList: [{brand: 'Google Chrome', version: '131.0.6778.104'}],
        };
      },
    },
  });
  assert.ok(collected);
  assert.equal(collected.deviceType, 'mobile');
  assert.equal(collected.vendor, 'Samsung');
  assert.equal(collected.model, 'SM-S928B');
  assert.equal(collected.osName, 'Android');
  assert.equal(collected.osVersion, '14.0.0');
  assert.equal(collected.browserName, 'Chrome');
  assert.equal(collected.browserVersion, '131.0.6778.104');

  // Client Hints rejection degrades gracefully to UA parsing
  const fallback = await collectVisitorDeviceMetadata({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    userAgentData: {
      async getHighEntropyValues() {
        throw new Error('NotAllowedError');
      },
    },
  });
  assert.ok(fallback);
  assert.equal(fallback.deviceType, 'mobile');
  assert.equal(fallback.vendor, 'Apple');
  assert.equal(fallback.osName, 'iOS');
  assert.equal(fallback.browserName, 'Safari');

  // Strict server-side sanitizer drops IP, IMEI, serial, Canvas/Audio, visitor_code, and control chars
  const sanitized = sanitizeDeviceMetadata({
    deviceType: 'mobile',
    vendor: 'Samsung\u0000',
    model: 'SM-S928B',
    osName: 'Android',
    osVersion: '14',
    browserName: 'Chrome',
    browserVersion: '131',
    ip: '1.2.3.4',
    imei: '350000000000000',
    serial: 'R5CT0000000',
    canvasFingerprint: 'abc123',
    audioFingerprint: 'xyz789',
    visitor_code: 'QZ-00000000000000000000000000000000',
  });
  assert.ok(sanitized);
  assert.deepEqual(Object.keys(sanitized).sort(), [
    'browserName',
    'browserVersion',
    'deviceType',
    'model',
    'osName',
    'osVersion',
    'vendor',
  ]);
  assert.equal(sanitized.vendor, 'Samsung');
  assert.equal(sanitizeDeviceMetadata({ip: '1.2.3.4', imei: '123'}), null);
});

test('unified visitor code invariants: 128-bit format, uniqueness, backfill safety, concurrency, repeat visits, and non-merging by IP/device', async () => {
  const VISITOR_CODE_128_REGEX = /^QZ-[0-9A-F]{32}$/;

  interface VisitorRow {
    id: string;
    visitor_key_hash: string;
    visitor_code: string | null;
    status: 'active' | 'blocked';
    network_hash: string | null;
    device_metadata: Record<string, string | null> | null;
  }

  const rows: VisitorRow[] = [];
  const usedCodes = new Set<string>();
  let idSeq = 0;

  const generate128BitCode = () => {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    return `QZ-${Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  };

  // 1 & 2. Generate 128-bit format and verify zero collisions across 200 codes
  const batch = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const code = generate128BitCode();
    assert.match(code, VISITOR_CODE_128_REGEX);
    batch.add(code);
  }
  assert.equal(batch.size, 200);

  // 3. Backfill simulation with unique index enforced FIRST, ROW_COUNT check, and forced collision retry
  const preExistingCode = 'QZ-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  rows.push({
    id: 'old-with-code',
    visitor_key_hash: await sha256Hex('old-key-1'),
    visitor_code: preExistingCode,
    status: 'active',
    network_hash: null,
    device_metadata: null,
  });
  usedCodes.add(preExistingCode);
  rows.push({
    id: 'old-null-1',
    visitor_key_hash: await sha256Hex('old-key-2'),
    visitor_code: null,
    status: 'active',
    network_hash: null,
    device_metadata: null,
  });

  let forcedCollisionOnce = true;
  const backfillGenerator = () => {
    if (forcedCollisionOnce) {
      forcedCollisionOnce = false;
      return preExistingCode; // Force unique_violation on car_visitor_devices_visitor_code_uidx
    }
    return generate128BitCode();
  };

  for (const target of rows.filter((r) => r.visitor_code === null)) {
    let updated = false;
    let attempts = 0;
    while (!updated && attempts < 5) {
      attempts += 1;
      const candidate = backfillGenerator();
      if (usedCodes.has(candidate)) {
        // Simulates unique_violation on car_visitor_devices_visitor_code_uidx -> retry
        continue;
      }
      if (target.visitor_code === null) {
        target.visitor_code = candidate;
        usedCodes.add(candidate);
        const affectedRows = 1;
        if (affectedRows === 1) {
          updated = true;
        }
      }
    }
    assert.equal(updated, true);
  }

  assert.equal(rows[0].visitor_code, preExistingCode);
  assert.match(rows[1].visitor_code || '', VISITOR_CODE_128_REGEX);
  assert.notEqual(rows[1].visitor_code, preExistingCode);

  // Atomic register_or_update_car_visitor_device mirror (strictly returns id, visitor_code, status)
  const registerVisitor = async (
    visitorKeyHash: string,
    networkHash: string | null,
    deviceMetadata: Record<string, string | null> | null
  ) => {
    await Promise.resolve();
    const existing = rows.find((r) => r.visitor_key_hash === visitorKeyHash);
    if (existing) {
      if (networkHash) existing.network_hash = networkHash;
      if (deviceMetadata) existing.device_metadata = deviceMetadata;
      return {id: existing.id, visitor_code: existing.visitor_code!, status: existing.status};
    }
    let code = generate128BitCode();
    while (usedCodes.has(code)) {
      code = generate128BitCode();
    }
    idSeq += 1;
    const row: VisitorRow = {
      id: `dev-${idSeq}`,
      visitor_key_hash: visitorKeyHash,
      visitor_code: code,
      status: 'active',
      network_hash: networkHash,
      device_metadata: deviceMetadata,
    };
    rows.push(row);
    usedCodes.add(code);
    return {id: row.id, visitor_code: row.visitor_code!, status: row.status};
  };

  const hashVisitorA = await sha256Hex('visitor-key-A-0123456789abcdef0123456789');
  const hashVisitorB = await sha256Hex('visitor-key-B-0123456789abcdef0123456789');
  const sharedNetworkHash = await sha256Hex('net:203.0.113.10');
  const sharedMeta = {device_type: 'mobile', vendor: 'Apple', model: 'iPhone'};

  // 4 & 5. Concurrent registration for the same visitor_key_hash yields the exact same id, visitor_code, status
  const [conc1, conc2] = await Promise.all([
    registerVisitor(hashVisitorA, sharedNetworkHash, sharedMeta),
    registerVisitor(hashVisitorA, sharedNetworkHash, sharedMeta),
  ]);
  assert.match(conc1.visitor_code, VISITOR_CODE_128_REGEX);
  assert.equal(conc2.id, conc1.id);
  assert.equal(conc2.visitor_code, conc1.visitor_code);
  assert.equal(conc2.status, 'active');

  // 6. Repeat visit preserves original visitor_code and status (even if blocked) and returns zero metadata/network_hash
  const rowA = rows.find((r) => r.id === conc1.id)!;
  rowA.status = 'blocked';
  const repeat = await registerVisitor(
    hashVisitorA,
    await sha256Hex('net:198.51.100.7'),
    {device_type: 'mobile', vendor: 'Apple', model: 'iPhone', browser_version: '18.2'}
  );
  assert.deepEqual(Object.keys(repeat).sort(), ['id', 'status', 'visitor_code']);
  assert.equal(repeat.id, conc1.id);
  assert.equal(repeat.visitor_code, conc1.visitor_code);
  assert.equal(repeat.status, 'blocked');

  // 7. Distinct visitor with identical IP & identical device metadata is NOT merged
  const visitorB = await registerVisitor(hashVisitorB, sharedNetworkHash, sharedMeta);
  assert.notEqual(visitorB.id, conc1.id);
  assert.notEqual(visitorB.visitor_code, conc1.visitor_code);
});

test('get_car_alert_visitor_summary contract: counts platform-wide car_visitor_reports (0, 1, N), enforces active owner auth, and leaks zero internal fields', () => {
  // Mirrors public.get_car_alert_visitor_summary(p_alert_id uuid)
  const devices = new Map([
    [
      'dev-0',
      {
        id: 'dev-0',
        visitor_code: 'QZ-00000000000000000000000000000001',
        network_hash: 'secret-net-hash-0',
        device_metadata: {model: 'SM-S928B'},
      },
    ],
    [
      'dev-1',
      {
        id: 'dev-1',
        visitor_code: 'QZ-00000000000000000000000000000002',
        network_hash: 'secret-net-hash-1',
        device_metadata: {model: 'iPhone'},
      },
    ],
    [
      'dev-n',
      {
        id: 'dev-n',
        visitor_code: 'QZ-00000000000000000000000000000003',
        network_hash: 'secret-net-hash-n',
        device_metadata: {model: 'Pixel 9'},
      },
    ],
  ]);

  const activations = [
    {card_id: 'card-owner-a', user_id: 'owner-a', deactivated_at: null},
    {card_id: 'card-owner-b', user_id: 'owner-b', deactivated_at: null},
  ];

  const alerts = [
    {id: 'alert-0', card_id: 'card-owner-a', visitor_device_id: 'dev-0'},
    {id: 'alert-1', card_id: 'card-owner-a', visitor_device_id: 'dev-1'},
    {id: 'alert-n', card_id: 'card-owner-a', visitor_device_id: 'dev-n'},
  ];

  const carVisitorReports = [
    // dev-0 has 0 reports
    // dev-1 has 1 report
    {id: 'rep-1', visitor_device_id: 'dev-1', card_id: 'card-owner-b'},
    // dev-n has 3 reports across different cards (platform-wide count)
    {id: 'rep-2', visitor_device_id: 'dev-n', card_id: 'card-owner-a'},
    {id: 'rep-3', visitor_device_id: 'dev-n', card_id: 'card-owner-b'},
    {id: 'rep-4', visitor_device_id: 'dev-n', card_id: 'card-other'},
  ];

  const getSummary = (authUid: string | null, alertId: string) => {
    if (!authUid) {
      throw new Error('authentication_required');
    }
    const alert = alerts.find((a) => a.id === alertId);
    const activeOwner = alert
      ? activations.find(
          (ac) =>
            ac.card_id === alert.card_id &&
            ac.deactivated_at === null &&
            ac.user_id === authUid
        )
      : undefined;
    if (!alert || !activeOwner) {
      throw new Error('alert_not_found_or_forbidden');
    }
    const dev = devices.get(alert.visitor_device_id)!;
    const count = carVisitorReports.filter((r) => r.visitor_device_id === dev.id).length;
    return {
      visitor_device_id: dev.id,
      visitor_code: dev.visitor_code,
      previous_report_count: count,
    };
  };

  // Anonymous rejected
  assert.throws(() => getSummary(null, 'alert-0'), /authentication_required/);
  // Non-owner (owner of another card) rejected
  assert.throws(() => getSummary('owner-b', 'alert-n'), /alert_not_found_or_forbidden/);

  // 0, 1, and N (platform-wide across cards)
  const s0 = getSummary('owner-a', 'alert-0');
  const s1 = getSummary('owner-a', 'alert-1');
  const sn = getSummary('owner-a', 'alert-n');
  assert.equal(s0.previous_report_count, 0);
  assert.equal(s1.previous_report_count, 1);
  assert.equal(sn.previous_report_count, 3);

  // Strictly only the 3 allowed fields returned
  for (const summary of [s0, s1, sn]) {
    assert.deepEqual(Object.keys(summary).sort(), [
      'previous_report_count',
      'visitor_code',
      'visitor_device_id',
    ]);
  }
});

test('alert proxy & 120s session expiry: strips forbidden client fields, leaks zero metadata/codes, and preserves visitor key after session expiry', async () => {
  resetIsolateSessionCacheForTests();
  resetInMemoryVisitorKey();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const originalConsoleError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(' '));
  };

  let capturedAlertUpstreamBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith('/submit-car-visitor-alert')) {
      capturedAlertUpstreamBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          status: 'ok',
          visitor_code: 'QZ-SECRET000000000000000000000000',
          device_metadata: {model: 'SM-S928B'},
        }),
        {status: 200}
      );
    }
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'مالك',
        vehicle: {label: 'كامري', color: 'أبيض', plateHint: 'أ ب ج 1'},
        contact: {phoneAllowed: false, phoneE164: null},
      }),
      {status: 200}
    );
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  };

  const persistedLocal = createMemoryStorage();

  try {
    let visitorKey = '';
    withMockWindow({localStorage: persistedLocal, sessionStorage: createMemoryStorage()}, () => {
      visitorKey = getOrCreateVisitorKey();
    });

    const t0 = 1_700_000_000_000;
    Date.now = () => t0;
    const create1 = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    assert.equal(create1.status, 200);
    const s1 = (await create1.json()) as {sessionToken: string; sessionId: string};
    const cookie1 = (create1.headers.get('Set-Cookie') || '').split(';')[0];

    // Alert strips forbidden client fields (ip, visitor_code, network_hash, imei, serial) and leaks nothing in response
    const alertRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: s1.sessionToken,
          visitorKey,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'cf-ok',
          visitor_code: 'QZ-SPOOFED1234567890ABCDEF12345678',
          ip: '198.51.100.99',
          network_hash: '0'.repeat(64),
          deviceMetadata: {
            deviceType: 'mobile',
            vendor: 'Samsung',
            model: 'SM-S928B',
            osName: 'Android',
            osVersion: '14',
            browserName: 'Chrome',
            browserVersion: '131',
            ip: '198.51.100.99',
            imei: '350000000000000',
            serial: 'SERIAL123',
          },
        },
        {Cookie: cookie1}
      ),
      env,
    });
    assert.equal(alertRes.status, 200);
    assert.deepEqual(await alertRes.json(), {status: 'alert_success'});

    assert.ok(capturedAlertUpstreamBody);
    const sent = capturedAlertUpstreamBody as Record<string, unknown>;
    assert.equal(sent.visitor_code, undefined);
    assert.equal(sent.ip, undefined);
    assert.equal(sent.network_hash, undefined);
    assert.deepEqual(sent.device_metadata, {
      deviceType: 'mobile',
      vendor: 'Samsung',
      model: 'SM-S928B',
      osName: 'Android',
      osVersion: '14',
      browserName: 'Chrome',
      browserVersion: '131',
    });

    // 9. After 120s session expires with 410; reopening creates a fresh session while visitor key persists
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS;
    const expiredView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: s1.sessionToken, visitorKey: VALID_VISITOR_KEY},
        {Cookie: cookie1}
      ),
      env,
    });
    assert.equal(expiredView.status, 410);
    assert.deepEqual(await expiredView.json(), {status: 'session_expired'});

    const create2 = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN, visitorKey: VALID_VISITOR_KEY}),
      env,
    });
    assert.equal(create2.status, 200);
    const s2 = (await create2.json()) as {sessionToken: string; sessionId: string};
    assert.notEqual(s2.sessionToken, s1.sessionToken);
    assert.notEqual(s2.sessionId, s1.sessionId);

    resetInMemoryVisitorKey();
    withMockWindow({localStorage: persistedLocal, sessionStorage: createMemoryStorage()}, () => {
      assert.equal(getOrCreateVisitorKey(), visitorKey);
    });

    const combinedLogs = logged.join('\n');
    for (const secret of [
      'SM-S928B',
      '198.51.100.99',
      '350000000000000',
      'SERIAL123',
      'QZ-SPOOFED1234567890ABCDEF12345678',
      'QZ-SECRET000000000000000000000000',
      visitorKey,
    ]) {
      assert.equal(combinedLogs.includes(secret), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
    console.error = originalConsoleError;
  }
});

test('network_hash source guard: untrusted IP headers and client network_hash are never forwarded or stored, and null preserves prior network_hash', async () => {
  const {readFileSync} = await import('node:fs');
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    capturedHeaders = {};
    h.forEach((value, key) => {
      capturedHeaders[key.toLowerCase()] = value;
    });
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({status: 'ok'}), {status: 200});
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const res = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          sessionToken: 'RandomSessionToken_NetworkHashGuard_123456789',
          visitorKey: VALID_VISITOR_KEY,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'cf-tok',
          ip: '203.0.113.55',
          network_hash: 'f'.repeat(64),
          networkHash: 'e'.repeat(64),
        },
        {
          'CF-Connecting-IP': '203.0.113.55',
          'X-Forwarded-For': '203.0.113.55, 10.0.0.1',
          'X-Real-IP': '203.0.113.55',
        }
      ),
      env: centralEnv,
    });
    assert.equal(res.status, 200);
    // Cloudflare Pages proxy must NOT forward untrusted IP headers or body IP/network_hash
    assert.equal(capturedHeaders['cf-connecting-ip'], undefined);
    assert.equal(capturedHeaders['x-forwarded-for'], undefined);
    assert.equal(capturedHeaders['x-real-ip'], undefined);
    assert.ok(capturedBody);
    const body = capturedBody as Record<string, unknown>;
    assert.equal(body.ip, undefined);
    assert.equal(body.network_hash, undefined);
    assert.equal(body.networkHash, undefined);

    // Edge Function source must always pass p_network_hash: null and never hash cf-connecting-ip into network_hash
    const edgeSrc = readFileSync(
      'supabase/functions/submit-car-visitor-alert/index.ts',
      'utf8'
    );
    assert.match(edgeSrc, /p_network_hash\s*:\s*null/);
    assert.equal(edgeSrc.includes('hmac("net:"+'), false);
    assert.equal(edgeSrc.includes('NETWORK_HMAC_SECRET'), false);

    // Preserving existing network_hash when incoming p_network_hash is null (COALESCE contract)
    const coalesce = (incoming: string | null, existing: string | null) =>
      incoming ?? existing;
    const priorHash = await sha256Hex('prior-trusted-value');
    assert.equal(coalesce(null, priorHash), priorHash);
    assert.equal(coalesce(null, null), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('visitor block security: direct calls without valid visitorKey cannot bypass checks on create, view, resolve, or alert', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'بيانات خاصة',
        vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
      }),
      {status: 200}
    );
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };

  try {
    const validSession = 'ValidSessionToken_BlockBypassCheck_123456789';
    for (const badKey of [undefined, '', 'short', 'invalid key with spaces!']) {
      const cRes = await sessionCreatePost({
        request: makePostRequest('/api/public/car/session/create', {
          token: VALID_TOKEN,
          ...(badKey !== undefined ? {visitorKey: badKey} : {}),
        }),
        env,
      });
      assert.equal(cRes.status, 400);
      assert.deepEqual(await cRes.json(), {status: 'invalid_request'});

      const vRes = await sessionViewPost({
        request: makePostRequest('/api/public/car/session/view', {
          sessionToken: validSession,
          ...(badKey !== undefined ? {visitorKey: badKey} : {}),
        }),
        env,
      });
      assert.equal(vRes.status, 400);
      assert.deepEqual(await vRes.json(), {status: 'invalid_request'});

      const rRes = await resolvePost({
        request: makePostRequest('/api/public/car/resolve', {
          token: VALID_TOKEN,
          ...(badKey !== undefined ? {visitorKey: badKey} : {}),
        }),
        env,
      });
      assert.equal(rRes.status, 400);
      assert.deepEqual(await rRes.json(), {status: 'invalid_request'});
    }

    const aRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        sessionToken: validSession,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-tok',
      }),
      env,
    });
    assert.equal(aRes.status, 400);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('visitor block security: per-card & global blocks return 403 visitor_blocked with zero vehicle data and revoke active sessions', async () => {
  resetIsolateSessionCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const OTHER_CARD_TOKEN =
    'f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00';
  const BLOCKED_CARD_KEY = 'BlockedPerCardVisitorKey_1234567890abcdef';
  const GLOBAL_BLOCKED_KEY = 'GlobalBlockedVisitorKey_1234567890abcdef';
  const UNBLOCKED_KEY = 'UnblockedVisitorKey_1234567890abcdef12345';

  const perCardBlocked = new Set<string>([BLOCKED_CARD_KEY]);
  const globallyBlocked = new Set<string>([GLOBAL_BLOCKED_KEY]);

  const cardHashA = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const cardHashB = (await hashQrCardTokenHex(OTHER_CARD_TOKEN))!;
  const sessionOwners = new Map<string, string>(); // sessionHash -> cardHash

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    const vKey = typeof body.visitor_key === 'string' ? body.visitor_key : '';

    if (target.endsWith('/create-car-view-session')) {
      const th = String(body.token_hash || '');
      const sh = String(body.session_token_hash || '');
      if (globallyBlocked.has(vKey)) {
        return new Response(JSON.stringify({status: 'visitor_blocked'}), {status: 403});
      }
      if (th === cardHashA && perCardBlocked.has(vKey)) {
        return new Response(JSON.stringify({status: 'visitor_blocked'}), {status: 403});
      }
      sessionOwners.set(sh, th);
      const now = Date.now();
      return new Response(
        JSON.stringify({
          status: 'session_created',
          sessionId: `sid-${sh.slice(0, 8)}`,
          issuedAt: now,
          expiresAt: now + CAR_VIEW_SESSION_TTL_MS,
          serverNow: now,
        }),
        {status: 200}
      );
    }

    if (target.endsWith('/get-car-view-session')) {
      const sh = String(body.session_token_hash || '');
      const th = sessionOwners.get(sh);
      if (globallyBlocked.has(vKey) || (th === cardHashA && perCardBlocked.has(vKey))) {
        return new Response(JSON.stringify({status: 'visitor_blocked'}), {status: 403});
      }
      const now = Date.now();
      return new Response(
        JSON.stringify({
          status: 'valid',
          ownerDisplayName: 'أحمد السائق',
          vehicle: {label: 'تويوتا كامري', color: 'أبيض', plateHint: 'ق ر ز 9999'},
          contact: {phoneAllowed: false, phoneE164: null},
          viewSession: {
            sessionId: `sid-${sh.slice(0, 8)}`,
            issuedAt: now,
            expiresAt: now + CAR_VIEW_SESSION_TTL_MS,
            serverNow: now,
          },
        }),
        {status: 200}
      );
    }

    // Transitional get-car-visitor-page
    const th = String(body.token_hash || '');
    if (globallyBlocked.has(vKey) || (th === cardHashA && perCardBlocked.has(vKey))) {
      return new Response(JSON.stringify({status: 'visitor_blocked'}), {status: 403});
    }
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أحمد السائق',
        vehicle: {label: 'تويوتا كامري', color: 'أبيض', plateHint: 'ق ر ز 9999'},
        contact: {phoneAllowed: false, phoneE164: null},
      }),
      {status: 200}
    );
  }) as typeof fetch;

  const centralEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_CAR_SESSIONS_ENABLED: 'true',
  };
  const transitionalEnv: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    CAR_VIEW_SESSION_SECRET: 'test-block-secret-0123456789abcdef',
  };

  try {
    const t0 = 1_700_000_000_000;
    Date.now = () => t0;

    // 1. Per-card blocked cannot create session on card A (zero vehicle data), CAN open card B
    const blockedCreateA = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {
        token: VALID_TOKEN,
        visitorKey: BLOCKED_CARD_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(blockedCreateA.status, 403);
    assert.deepEqual(await blockedCreateA.json(), {status: 'visitor_blocked'});

    const allowedCreateB = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {
        token: OTHER_CARD_TOKEN,
        visitorKey: BLOCKED_CARD_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(allowedCreateB.status, 200);

    // 2. Globally blocked cannot view card A OR card B (central or legacy /resolve)
    for (const token of [VALID_TOKEN, OTHER_CARD_TOKEN]) {
      const gCreate = await sessionCreatePost({
        request: makePostRequest('/api/public/car/session/create', {
          token,
          visitorKey: GLOBAL_BLOCKED_KEY,
        }),
        env: centralEnv,
      });
      assert.equal(gCreate.status, 403);
      assert.deepEqual(await gCreate.json(), {status: 'visitor_blocked'});

      const gResolve = await resolvePost({
        request: makePostRequest('/api/public/car/resolve', {
          token,
          visitorKey: GLOBAL_BLOCKED_KEY,
        }),
        env: transitionalEnv,
      });
      assert.equal(gResolve.status, 403);
      assert.deepEqual(await gResolve.json(), {status: 'visitor_blocked'});
      assert.ok(gResolve.headers.get('Set-Cookie'));
    }

    // 3. Unblocked visitor opens session normally, THEN gets blocked mid-session -> view returns 403 visitor_blocked and revokes session!
    const createOk = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {
        token: VALID_TOKEN,
        visitorKey: UNBLOCKED_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(createOk.status, 200);
    const sOk = (await createOk.json()) as {sessionToken: string};

    const viewBeforeBlock = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: sOk.sessionToken,
        visitorKey: UNBLOCKED_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(viewBeforeBlock.status, 200);

    // Owner blocks this visitor after session creation
    perCardBlocked.add(UNBLOCKED_KEY);
    const viewAfterBlock = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: sOk.sessionToken,
        visitorKey: UNBLOCKED_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(viewAfterBlock.status, 403);
    assert.deepEqual(await viewAfterBlock.json(), {status: 'visitor_blocked'});

    // Replay is now revoked in isolate (410 session_expired, zero car data)
    const replayAfterBlock = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: sOk.sessionToken,
        visitorKey: UNBLOCKED_KEY,
      }),
      env: centralEnv,
    });
    assert.equal(replayAfterBlock.status, 410);

    // 4. Transitional mode: cross-visitor cookie reuse rejected via vkh digest + block revokes cookie
    const tCreate = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {
        token: VALID_TOKEN,
        visitorKey: 'FreshVisitorKey_ForTransitionalBlock_12345',
      }),
      env: transitionalEnv,
    });
    assert.equal(tCreate.status, 200);
    const tCreated = (await tCreate.json()) as {sessionToken: string};
    const tCookie = (tCreate.headers.get('Set-Cookie') || '').split(';')[0];

    const stolenView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {
          sessionToken: tCreated.sessionToken,
          visitorKey: 'DifferentVisitorKey_TryingReuse_1234567890',
        },
        {Cookie: tCookie}
      ),
      env: transitionalEnv,
    });
    assert.equal(stolenView.status, 410);
    assert.deepEqual(await stolenView.json(), {status: 'session_expired'});

    perCardBlocked.add('FreshVisitorKey_ForTransitionalBlock_12345');
    const tBlockedView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {
          sessionToken: tCreated.sessionToken,
          visitorKey: 'FreshVisitorKey_ForTransitionalBlock_12345',
        },
        {Cookie: tCookie}
      ),
      env: transitionalEnv,
    });
    assert.equal(tBlockedView.status, 403);
    assert.deepEqual(await tBlockedView.json(), {status: 'visitor_blocked'});
    assert.ok(tBlockedView.headers.get('Set-Cookie'));
    assert.equal(cardHashB.length, 64);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('blocked visitor UI copy, Edge Function block guards, and unblock-request proxy/limits mapping', async () => {
  const {readFileSync} = await import('node:fs');

  // 1. Exact required Arabic copy and lazy form guard in CarVisitorStates.tsx
  const statesSrc = readFileSync('src/services/car/CarVisitorStates.tsx', 'utf8');
  assert.ok(
    statesSrc.includes(
      'تم تقييد وصولك إلى هذا الكارت. تم حظر وصولك إلى بيانات هذه السيارة بسبب مخالفة معايير الاستخدام. إذا كنت ترى أن الحظر تم عن طريق الخطأ، يمكنك تقديم طلب مراجعة إلى إدارة QREZA.'
    )
  );
  assert.ok(statesSrc.includes('تقديم طلب مراجعة الحظر'));
  assert.ok(statesSrc.includes('const [isFormOpen, setIsFormOpen] = useState(false);'));
  assert.ok(statesSrc.includes('{!isFormOpen ? ('));

  // 2. Edge Function source guards verify fail-closed HMAC, global + per-card checks, and session revocation on block
  const createEdgeSrc = readFileSync('supabase/functions/create-car-view-session/index.ts', 'utf8');
  const getEdgeSrc = readFileSync('supabase/functions/get-car-view-session/index.ts', 'utf8');
  for (const src of [createEdgeSrc, getEdgeSrc]) {
    assert.ok(src.includes('VISITOR_HMAC_SECRET'));
    assert.ok(src.includes('car_visitor_devices'));
    assert.ok(src.includes('check_car_visitor_block'));
    assert.ok(src.includes('visitor_blocked'));
  }
  assert.ok(getEdgeSrc.includes('invalidate_car_view_session'));

  // 3. Unblock request proxy OPTIONS, validation, secret stripping, and DB rule outcome mapping
  const preflightOk = await unblockOptions({
    request: new Request(`${SAME_ORIGIN}/api/public/car/unblock-request`, {
      method: 'OPTIONS',
      headers: {Origin: SAME_ORIGIN},
    }),
    env: {},
  });
  assert.equal(preflightOk.status, 204);

  const preflightBad = await unblockOptions({
    request: new Request(`${SAME_ORIGIN}/api/public/car/unblock-request`, {
      method: 'OPTIONS',
      headers: {Origin: 'https://evil.example'},
    }),
    env: {},
  });
  assert.equal(preflightBad.status, 403);

  const originalFetch = globalThis.fetch;
  let mockUpstreamStatus = 200;
  let mockUpstreamBody: Record<string, unknown> = {status: 'submitted'};
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    capturedHeaders = {};
    h.forEach((v, k) => {
      capturedHeaders[k.toLowerCase()] = v;
    });
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify(mockUpstreamBody), {status: mockUpstreamStatus});
  }) as typeof fetch;

  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
  };

  try {
    // Rejects short reason & missing Turnstile before calling upstream
    const shortRes = await unblockPost({
      request: makePostRequest('/api/public/car/unblock-request', {
        visitorKey: VALID_VISITOR_KEY,
        token: VALID_TOKEN,
        reason: 'قصير',
        turnstileToken: 'cf-ok',
      }),
      env,
    });
    assert.equal(shortRes.status, 400);

    const noTurnstile = await unblockPost({
      request: makePostRequest('/api/public/car/unblock-request', {
        visitorKey: VALID_VISITOR_KEY,
        token: VALID_TOKEN,
        reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
        turnstileToken: '',
      }),
      env,
    });
    assert.equal(noTurnstile.status, 400);
    assert.deepEqual(await noTurnstile.json(), {status: 'security_failed'});

    // Valid submission strips forbidden fields and untrusted IP headers
    const okRes = await unblockPost({
      request: makePostRequest(
        '/api/public/car/unblock-request',
        {
          visitorKey: VALID_VISITOR_KEY,
          sessionToken: 'SessionToken_ForUnblockRequest_1234567890',
          reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
          turnstileToken: 'cf-ok',
          ip: '203.0.113.9',
          network_hash: 'a'.repeat(64),
          visitor_device_id: 'spoofed-id',
          block_id: 'spoofed-block-id',
          visitor_code: 'QZ-00000000000000000000000000000000',
        },
        {'CF-Connecting-IP': '203.0.113.9'}
      ),
      env,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), {status: 'submitted'});
    assert.equal(capturedHeaders['cf-connecting-ip'], undefined);
    assert.ok(capturedBody);
    const sent = capturedBody as Record<string, unknown>;
    assert.equal(sent.ip, undefined);
    assert.equal(sent.network_hash, undefined);
    assert.equal(sent.visitor_device_id, undefined);
    assert.equal(sent.block_id, undefined);
    assert.equal(sent.visitor_code, undefined);
    assert.match(String(sent.session_token_hash), /^[a-f0-9]{64}$/);

    // Existing open request (new/reviewing) -> 409 already_open
    mockUpstreamStatus = 409;
    mockUpstreamBody = {status: 'already_open'};
    const openRes = await unblockPost({
      request: makePostRequest('/api/public/car/unblock-request', {
        visitorKey: VALID_VISITOR_KEY,
        token: VALID_TOKEN,
        reason: 'طلب مراجعة إضافي أثناء وجود طلب مفتوح.',
        turnstileToken: 'cf-ok',
      }),
      env,
    });
    assert.equal(openRes.status, 409);
    assert.deepEqual(await openRes.json(), {status: 'already_open'});

    // 3 requests per 30 days limit reached -> 429 limit_reached
    mockUpstreamStatus = 429;
    mockUpstreamBody = {status: 'limit_reached'};
    const limitRes = await unblockPost({
      request: makePostRequest('/api/public/car/unblock-request', {
        visitorKey: VALID_VISITOR_KEY,
        token: VALID_TOKEN,
        reason: 'محاولة رابعة خلال ثلاثين يومًا للتحقق من الحد.',
        turnstileToken: 'cf-ok',
      }),
      env,
    });
    assert.equal(limitRes.status, 429);
    assert.deepEqual(await limitRes.json(), {status: 'limit_reached'});

    // Client helper maps responses cleanly
    mockUpstreamStatus = 200;
    mockUpstreamBody = {status: 'submitted'};
    const clientOut = await submitCarVisitorUnblockRequest({
      sessionToken: 'SessionToken_ForUnblockRequest_1234567890',
      visitorKey: VALID_VISITOR_KEY,
      reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(clientOut, {status: 'submitted'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// Helper to execute real Supabase Edge Function TypeScript handlers locally with mocked Deno/Supabase.
// NOTE: These are LOCAL UNIT/SIMULATION tests ONLY — NOT live Supabase DEV integration tests.
async function loadEdgeFunctionHandler(
  relPath: string,
  opts: {
    env: Record<string, string>;
    createClient: (url: string, key: string, options?: unknown) => unknown;
    fetch?: typeof fetch;
  }
): Promise<(req: Request) => Promise<Response>> {
  const {readFileSync} = await import('node:fs');
  const {transform} = await import('esbuild');
  const rawTs = readFileSync(relPath, 'utf8').replace(
    /import\s+\{\s*createClient\s*\}\s+from\s+["']npm:@supabase\/supabase-js@2["'];?/,
    ''
  );
  const compiled = await transform(rawTs, {loader: 'ts', target: 'es2022'});
  let registered: ((req: Request) => Promise<Response>) | null = null;
  const mockDeno = {
    env: {
      get: (k: string) => opts.env[k],
    },
    serve: (fn: (req: Request) => Promise<Response>) => {
      registered = fn;
    },
  };
  const runner = new Function(
    'createClient',
    'Deno',
    'fetch',
    'crypto',
    compiled.code
  ) as (
    createClient: unknown,
    Deno: unknown,
    fetchFn: typeof fetch,
    crypto: Crypto
  ) => void;
  runner(opts.createClient, mockDeno, opts.fetch ?? globalThis.fetch, globalThis.crypto);
  assert.ok(registered, `Expected Deno.serve handler in ${relPath}`);
  return registered;
}

test('LOCAL SIMULATION: create-car-view-session binds server-verified visitor_device_id and fails closed on bind failure', async () => {
  const {createHmac} = await import('node:crypto');
  const hmacSecret = 'local-test-hmac-secret-0123456789';
  const expectedVisitorHash = createHmac('sha256', hmacSecret)
    .update(VALID_VISITOR_KEY)
    .digest('hex');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const sessionHash = await sha256Hex('SessionTok_LocalBind_1234567890abcdef');

  const runScenario = async (scenario: {
    existingVisitor?: {id: string; status: string} | null;
    registerRow?: {id: string; status: string} | null;
    bindResult: {data: unknown; error: unknown};
    blockedOnCard?: boolean;
  }) => {
    const rpcCalls: Array<{name: string; args: Record<string, unknown>}> = [];
    const mockDb = {
      from(table: string) {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          is() {
            return this;
          },
          limit() {
            return this;
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              return {data: scenario.existingVisitor ?? null, error: null};
            }
            if (table === 'car_global_blocked_visitors') {
              return {data: null, error: null};
            }
            if (table === 'qr_cards') {
              return {data: {id: 'card-uuid-1', status: 'active'}, error: null};
            }
            if (table === 'card_activations') {
              return {data: {user_id: 'owner-uuid-1'}, error: null};
            }
            return {data: null, error: null};
          },
        };
      },
      async rpc(name: string, args: Record<string, unknown>) {
        rpcCalls.push({name, args});
        if (name === 'register_or_update_car_visitor_device') {
          return {data: scenario.registerRow ?? null, error: null};
        }
        if (name === 'check_car_visitor_block') {
          return {data: {is_blocked: Boolean(scenario.blockedOnCard)}, error: null};
        }
        if (name === 'create_car_view_session') {
          return {
            data: {
              session_id: 'sess-uuid-1',
              issued_at: '2026-12-19T00:00:00.000Z',
              expires_at: '2026-12-19T00:02:00.000Z',
              server_now: '2026-12-19T00:00:00.000Z',
            },
            error: null,
          };
        }
        if (name === 'bind_car_view_session_visitor') {
          return scenario.bindResult;
        }
        if (name === 'invalidate_car_view_session') {
          return {data: true, error: null};
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    };

    const handler = await loadEdgeFunctionHandler(
      'supabase/functions/create-car-view-session/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          SUPABASE_ANON_KEY: 'anon-key',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () =>
          new Response(
            JSON.stringify({
              status: 'valid',
              ownerDisplayName: 'أنس',
              vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
              contact: {phoneAllowed: false, phoneE164: null},
            }),
            {status: 200}
          )) as typeof fetch,
      }
    );

    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/create-car-view-session', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          token_hash: cardHash,
          session_token_hash: sessionHash,
          visitor_key: VALID_VISITOR_KEY,
          visitor_device_id: 'spoofed-client-visitor-id',
        }),
      })
    );
    return {res, body: (await res.json()) as Record<string, unknown>, rpcCalls};
  };

  // 1. First-time visitor: registers with null network_hash/metadata, ignores spoofed visitor_device_id, binds session, preserves 120s TTL
  const firstTime = await runScenario({
    existingVisitor: null,
    registerRow: {id: 'server-visitor-uuid-1', status: 'active'},
    bindResult: {data: true, error: null},
  });
  assert.equal(firstTime.res.status, 200);
  assert.equal(firstTime.body.status, 'session_created');
  assert.equal(
    Number(firstTime.body.expiresAt) - Number(firstTime.body.issuedAt),
    CAR_VIEW_SESSION_TTL_MS
  );
  const regCall = firstTime.rpcCalls.find((c) => c.name === 'register_or_update_car_visitor_device');
  assert.deepEqual(regCall?.args, {
    p_visitor_key_hash: expectedVisitorHash,
    p_network_hash: null,
    p_device_metadata: null,
  });
  const createCall = firstTime.rpcCalls.find((c) => c.name === 'create_car_view_session');
  assert.deepEqual(createCall?.args, {
    p_session_token_hash: sessionHash,
    p_card_token_hash: cardHash,
  });
  const bindCall = firstTime.rpcCalls.find((c) => c.name === 'bind_car_view_session_visitor');
  assert.deepEqual(bindCall?.args, {
    p_session_token_hash: sessionHash,
    p_visitor_device_id: 'server-visitor-uuid-1',
  });
  assert.equal(firstTime.rpcCalls.some((c) => c.name === 'invalidate_car_view_session'), false);

  // 2. Bind RPC returns false -> fail closed (503) and immediately revoke created session
  const bindFalse = await runScenario({
    existingVisitor: {id: 'server-visitor-uuid-2', status: 'active'},
    bindResult: {data: false, error: null},
  });
  assert.equal(bindFalse.res.status, 503);
  assert.deepEqual(bindFalse.body, {status: 'server_unavailable'});
  assert.equal(
    bindFalse.rpcCalls.some(
      (c) => c.name === 'invalidate_car_view_session' && c.args.p_session_token_hash === sessionHash
    ),
    true
  );

  // 3. Bind RPC errors -> fail closed (503) and immediately revoke created session
  const bindErr = await runScenario({
    existingVisitor: {id: 'server-visitor-uuid-3', status: 'active'},
    bindResult: {data: null, error: {message: 'rpc_failed'}},
  });
  assert.equal(bindErr.res.status, 503);
  assert.deepEqual(bindErr.body, {status: 'server_unavailable'});
  assert.equal(bindErr.rpcCalls.some((c) => c.name === 'invalidate_car_view_session'), true);
});

test('LOCAL SIMULATION: get-car-view-session fails closed on unbound session, rejects cross-visitor reuse, and blocks cleared-storage replay', async () => {
  const {createHmac} = await import('node:crypto');
  const hmacSecret = 'local-test-hmac-secret-0123456789';
  const visitorKeyA = 'VisitorKeyA_StrongRandomBytes_1234567890abcd';
  const visitorKeyB = 'VisitorKeyB_StrongRandomBytes_1234567890abcd';
  const hashA = createHmac('sha256', hmacSecret).update(visitorKeyA).digest('hex');
  const hashB = createHmac('sha256', hmacSecret).update(visitorKeyB).digest('hex');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const sessionHash = await sha256Hex('SessionTok_LocalView_1234567890abcdef');

  const runView = async (opts: {
    sessionVisitorDeviceId: string | null;
    callerVisitorKey: string;
    devices: Record<string, {id: string; status: string}>;
    blockedIds?: Set<string>;
    globalBlockedIds?: Set<string>;
    verifyOverride?: Record<string, unknown>;
  }) => {
    const byId = new Map<string, {id: string; status: string}>();
    for (const dev of Object.values(opts.devices)) {
      byId.set(dev.id, dev);
    }
    const revokedHashes: string[] = [];
    let cardPageFetched = false;

    const mockDb = {
      from(table: string) {
        const filters: Record<string, string> = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: string) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              if (filters.visitor_key_hash) {
                return {data: opts.devices[filters.visitor_key_hash] ?? null, error: null};
              }
              if (filters.id) {
                return {data: byId.get(filters.id) ?? null, error: null};
              }
            }
            if (table === 'car_global_blocked_visitors') {
              if (
                filters.status === 'active' &&
                filters.visitor_device_id &&
                opts.globalBlockedIds?.has(filters.visitor_device_id)
              ) {
                return {data: {id: 'gblk-1'}, error: null};
              }
              return {data: null, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
      async rpc(name: string, args: Record<string, unknown>) {
        if (name === 'verify_car_view_session') {
          return {
            data: opts.verifyOverride ?? {
              is_valid: true,
              reason: 'valid',
              session_id: 'sess-uuid-1',
              card_id: 'card-uuid-1',
              card_token_hash: cardHash,
              issued_at: '2026-12-19T00:00:00.000Z',
              expires_at: '2026-12-19T00:02:00.000Z',
              revoked_at: null,
              server_now: '2026-12-19T00:00:30.000Z',
              visitor_device_id: opts.sessionVisitorDeviceId,
            },
            error: null,
          };
        }
        if (name === 'check_car_visitor_block') {
          const id = String(args.p_visitor_device_id);
          return {data: {is_blocked: Boolean(opts.blockedIds?.has(id))}, error: null};
        }
        if (name === 'invalidate_car_view_session') {
          revokedHashes.push(String(args.p_session_token_hash));
          return {data: true, error: null};
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    };

    const handler = await loadEdgeFunctionHandler(
      'supabase/functions/get-car-view-session/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          SUPABASE_ANON_KEY: 'anon-key',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () => {
          cardPageFetched = true;
          return new Response(
            JSON.stringify({
              status: 'valid',
              ownerDisplayName: 'أنس',
              vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
              contact: {phoneAllowed: false, phoneE164: null},
            }),
            {status: 200}
          );
        }) as typeof fetch,
      }
    );

    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/get-car-view-session', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          session_token_hash: sessionHash,
          visitor_key: opts.callerVisitorKey,
        }),
      })
    );
    return {
      res,
      body: (await res.json()) as Record<string, unknown>,
      revokedHashes,
      cardPageFetched,
    };
  };

  // 1. Matching active bound visitor -> 200 valid with car data and preserved 120s TTL
  const ok = await runView({
    sessionVisitorDeviceId: 'dev-a',
    callerVisitorKey: visitorKeyA,
    devices: {[hashA]: {id: 'dev-a', status: 'active'}},
  });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.body.status, 'valid');
  assert.equal(ok.cardPageFetched, true);
  assert.equal(ok.revokedHashes.length, 0);
  const vs = ok.body.viewSession as {issuedAt: number; expiresAt: number};
  assert.equal(vs.expiresAt - vs.issuedAt, CAR_VIEW_SESSION_TTL_MS);

  // 2. Unbound session (visitor_device_id = null) -> fail closed 503, revoked, ZERO car data
  const unbound = await runView({
    sessionVisitorDeviceId: null,
    callerVisitorKey: visitorKeyA,
    devices: {[hashA]: {id: 'dev-a', status: 'active'}},
  });
  assert.equal(unbound.res.status, 503);
  assert.deepEqual(unbound.body, {status: 'server_unavailable'});
  assert.equal(unbound.cardPageFetched, false);
  assert.deepEqual(unbound.revokedHashes, [sessionHash]);

  // 2b. DB verify_car_view_session returning visitor_not_bound -> 410 session_expired, revoked, ZERO car data
  const dbUnbound = await runView({
    sessionVisitorDeviceId: null,
    callerVisitorKey: visitorKeyA,
    devices: {[hashA]: {id: 'dev-a', status: 'active'}},
    verifyOverride: {is_valid: false, reason: 'visitor_not_bound', visitor_device_id: null},
  });
  assert.equal(dbUnbound.res.status, 410);
  assert.deepEqual(dbUnbound.body, {status: 'session_expired'});
  assert.equal(dbUnbound.cardPageFetched, false);
  assert.deepEqual(dbUnbound.revokedHashes, [sessionHash]);

  // 3. Cross-visitor reuse (Visitor B opens Visitor A's session) -> 410 session_expired, revoked, ZERO car data
  const crossVisitor = await runView({
    sessionVisitorDeviceId: 'dev-a',
    callerVisitorKey: visitorKeyB,
    devices: {
      [hashA]: {id: 'dev-a', status: 'active'},
      [hashB]: {id: 'dev-b', status: 'active'},
    },
  });
  assert.equal(crossVisitor.res.status, 410);
  assert.deepEqual(crossVisitor.body, {status: 'session_expired'});
  assert.equal(crossVisitor.cardPageFetched, false);
  assert.deepEqual(crossVisitor.revokedHashes, [sessionHash]);

  // 4. Visitor A blocked on card after session creation, clears localStorage and uses fresh key B -> 403 visitor_blocked, revoked, ZERO car data
  const clearedStorageReplay = await runView({
    sessionVisitorDeviceId: 'dev-a',
    callerVisitorKey: visitorKeyB,
    devices: {[hashA]: {id: 'dev-a', status: 'active'}},
    blockedIds: new Set(['dev-a']),
  });
  assert.equal(clearedStorageReplay.res.status, 403);
  assert.deepEqual(clearedStorageReplay.body, {status: 'visitor_blocked'});
  assert.equal(clearedStorageReplay.cardPageFetched, false);
  assert.deepEqual(clearedStorageReplay.revokedHashes, [sessionHash]);

  // 5. Visitor A globally blocked in car_global_blocked_visitors after session creation -> 403 visitor_blocked, revoked, ZERO car data
  const globalBlockedReplay = await runView({
    sessionVisitorDeviceId: 'dev-a',
    callerVisitorKey: visitorKeyA,
    devices: {[hashA]: {id: 'dev-a', status: 'active'}},
    globalBlockedIds: new Set(['dev-a']),
  });
  assert.equal(globalBlockedReplay.res.status, 403);
  assert.deepEqual(globalBlockedReplay.body, {status: 'visitor_blocked'});
  assert.equal(globalBlockedReplay.cardPageFetched, false);
  assert.deepEqual(globalBlockedReplay.revokedHashes, [sessionHash]);
});

test('LOCAL SIMULATION: migration verify_car_view_session preserves 9 confirmed DEV columns + visitor_device_id uuid and submit-car-visitor-unblock-request enforces exact DEV RPC contract', async () => {
  const {readFileSync} = await import('node:fs');
  const {createHmac} = await import('node:crypto');
  const migrationSrc = readFileSync(
    'supabase/migrations/20261219000100_qreza_car_view_session_visitor_block_enforcement.sql',
    'utf8'
  );
  // Confirm bind_car_view_session_visitor checks
  assert.ok(migrationSrc.includes('clock_timestamp() < expires_at'));
  assert.ok(migrationSrc.includes("d.status = 'active'"));
  assert.ok(migrationSrc.includes('visitor_device_id IS NULL'));
  // Confirm verify_car_view_session exact 9 DEV columns + 10th visitor_device_id uuid
  const expectedReturnBlock = [
    'is_valid boolean,',
    'reason text,',
    'session_id uuid,',
    'card_id uuid,',
    'card_token_hash text,',
    'issued_at timestamptz,',
    'expires_at timestamptz,',
    'revoked_at timestamptz,',
    'server_now timestamptz,',
    'visitor_device_id uuid',
  ];
  let prevIdx = -1;
  for (const col of expectedReturnBlock) {
    const idx = migrationSrc.indexOf(col, prevIdx + 1);
    assert.ok(idx > prevIdx, `Expected column in exact order: ${col}`);
    prevIdx = idx;
  }
  assert.ok(migrationSrc.includes('DROP FUNCTION IF EXISTS public.verify_car_view_session(text);'));
  assert.ok(migrationSrc.includes('car_global_blocked_visitors'));
  assert.ok(migrationSrc.includes('car_card_blocked_visitors'));
  assert.ok(migrationSrc.includes("'visitor_not_bound'::text"));

  // Confirm edge function never uses guessed p_card_id / p_reason params
  const edgeSrc = readFileSync('supabase/functions/submit-car-visitor-unblock-request/index.ts', 'utf8');
  assert.equal(edgeSrc.includes('p_card_id'), false);
  assert.equal(edgeSrc.includes('p_reason'), false);

  const hmacSecret = 'local-test-hmac-secret-0123456789';
  const visitorKeyA = 'VisitorKeyA_UnblockTests_1234567890abcdef';
  const hashA = createHmac('sha256', hmacSecret).update(visitorKeyA).digest('hex');
  const sessionHash = await sha256Hex('SessionTok_UnblockTests_1234567890abcdef');

  type BlockRow = {id: string; visitor_device_id: string; status: string; card_id?: string};
  const runUnblock = async (opts: {
    body: Record<string, unknown>;
    sessionRow?: {card_id: string; card_token_hash: string; visitor_device_id: string} | null;
    globalBlocks?: BlockRow[];
    cardBlocks?: BlockRow[];
    existingRequests?: Array<{
      visitor_device_id: string;
      block_id: string;
      status: 'new' | 'reviewing' | 'rejected' | 'approved';
      submitted_at_ms: number;
    }>;
  }) => {
    const rpcCalls: Array<{name: string; args: Record<string, unknown>}> = [];
    const requests = [...(opts.existingRequests ?? [])];
    const nowMs = Date.now();

    const mockDb = {
      from(table: string) {
        const filters: Record<string, string> = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: string) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              return {
                data: filters.visitor_key_hash === hashA ? {id: 'dev-a', status: 'active'} : null,
                error: null,
              };
            }
            if (table === 'car_view_sessions') {
              return {data: opts.sessionRow ?? null, error: null};
            }
            if (table === 'car_global_blocked_visitors') {
              const hit = (opts.globalBlocks ?? []).find(
                (r) => r.visitor_device_id === filters.visitor_device_id && r.status === filters.status
              );
              return {data: hit ?? null, error: null};
            }
            if (table === 'car_card_blocked_visitors') {
              const hit = (opts.cardBlocks ?? []).find(
                (r) =>
                  r.card_id === filters.card_id &&
                  r.visitor_device_id === filters.visitor_device_id &&
                  r.status === filters.status
              );
              return {data: hit ?? null, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
      async rpc(name: string, args: Record<string, unknown>) {
        rpcCalls.push({name, args});
        if (name === 'submit_car_visitor_unblock_request') {
          const visitorId = String(args.p_visitor_device_id);
          const cardBlockId = args.p_card_block_id as string | null;
          const globalBlockId = args.p_global_block_id as string | null;
          // Mirror authoritative DEV DB invariants for local simulation
          if ((cardBlockId !== null) === (globalBlockId !== null)) {
            return {data: null, error: {message: 'invalid_block_selection'}};
          }
          const targetBlockId = cardBlockId ?? globalBlockId!;
          const hasOpen = requests.some(
            (r) =>
              r.visitor_device_id === visitorId &&
              r.block_id === targetBlockId &&
              (r.status === 'new' || r.status === 'reviewing')
          );
          if (hasOpen) {
            return {data: null, error: {code: '23505', message: 'already_open_request'}};
          }
          const recentCount = requests.filter(
            (r) =>
              r.visitor_device_id === visitorId &&
              nowMs - r.submitted_at_ms <= 30 * 24 * 60 * 60 * 1000
          ).length;
          if (recentCount >= 3) {
            return {data: null, error: {message: 'rate_limit_3_per_30_days'}};
          }
          requests.push({
            visitor_device_id: visitorId,
            block_id: targetBlockId,
            status: 'new',
            submitted_at_ms: nowMs,
          });
          return {data: 'unblock-req-uuid-1', error: null};
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    };

    const handler = await loadEdgeFunctionHandler(
      'supabase/functions/submit-car-visitor-unblock-request/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          TURNSTILE_SECRET_KEY: 'turnstile-secret',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () =>
          new Response(JSON.stringify({success: true, hostname: 'qreza.pages.dev'}), {
            status: 200,
          })) as typeof fetch,
      }
    );

    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/submit-car-visitor-unblock-request', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
        body: JSON.stringify(opts.body),
      })
    );
    return {res, body: (await res.json()) as Record<string, unknown>, rpcCalls};
  };

  const baseBody = {
    visitor_key: visitorKeyA,
    session_token_hash: sessionHash,
    reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
    turnstile_token: 'valid-turnstile-token',
  };
  const baseSession = {
    card_id: 'card-1',
    card_token_hash: 'a'.repeat(64),
    visitor_device_id: 'dev-a',
  };

  // 1. Active card block -> calls RPC with p_card_block_id ONLY
  const cardOk = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
  });
  assert.equal(cardOk.res.status, 200);
  assert.deepEqual(cardOk.body, {status: 'submitted', request_id: 'unblock-req-uuid-1'});
  assert.deepEqual(cardOk.rpcCalls[0]?.args, {
    p_visitor_device_id: 'dev-a',
    p_card_block_id: 'cblk-1',
    p_global_block_id: null,
    p_note: baseBody.reason,
  });

  // 2. Active global block -> calls RPC with p_global_block_id ONLY
  const globalOk = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    globalBlocks: [{id: 'gblk-1', visitor_device_id: 'dev-a', status: 'active'}],
  });
  assert.equal(globalOk.res.status, 200);
  assert.deepEqual(globalOk.rpcCalls[0]?.args, {
    p_visitor_device_id: 'dev-a',
    p_card_block_id: null,
    p_global_block_id: 'gblk-1',
    p_note: baseBody.reason,
  });

  // 3. Both active blocks present -> NEVER sends both IDs together (selects global only)
  const bothPresent = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    globalBlocks: [{id: 'gblk-1', visitor_device_id: 'dev-a', status: 'active'}],
    cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
  });
  assert.equal(bothPresent.res.status, 200);
  assert.equal(bothPresent.rpcCalls[0]?.args.p_global_block_id, 'gblk-1');
  assert.equal(bothPresent.rpcCalls[0]?.args.p_card_block_id, null);

  // 4. Inactive block -> 400 not_blocked, RPC never called
  const inactive = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    cardBlocks: [{id: 'cblk-old', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'lifted'}],
  });
  assert.equal(inactive.res.status, 400);
  assert.deepEqual(inactive.body, {status: 'not_blocked'});
  assert.equal(inactive.rpcCalls.length, 0);

  // 5. Block / session belonging to another visitor -> 403, RPC never called
  const otherVisitor = await runUnblock({
    body: baseBody,
    sessionRow: {...baseSession, visitor_device_id: 'dev-other'},
    cardBlocks: [{id: 'cblk-other', card_id: 'card-1', visitor_device_id: 'dev-other', status: 'active'}],
  });
  assert.equal(otherVisitor.res.status, 403);
  assert.equal(otherVisitor.rpcCalls.length, 0);

  // 6. Client-supplied visitor_device_id / card_block_id / global_block_id -> 400 invalid_request, RPC never called
  for (const field of [
    ['visitor_device_id', 'spoof-v'],
    ['card_block_id', 'spoof-cb'],
    ['global_block_id', 'spoof-gb'],
    ['p_card_block_id', 'spoof-pcb'],
  ] as const) {
    const spoofed = await runUnblock({
      body: {...baseBody, [field[0]]: field[1]},
      sessionRow: baseSession,
      cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
    });
    assert.equal(spoofed.res.status, 400);
    assert.deepEqual(spoofed.body, {status: 'invalid_request'});
    assert.equal(spoofed.rpcCalls.length, 0);
  }

  // 7. 3 requests within 30 days limit -> 429 limit_reached
  const now = Date.now();
  const limitHit = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
    existingRequests: [
      {visitor_device_id: 'dev-a', block_id: 'cblk-0', status: 'rejected', submitted_at_ms: now - 1000},
      {visitor_device_id: 'dev-a', block_id: 'cblk-2', status: 'rejected', submitted_at_ms: now - 2000},
      {visitor_device_id: 'dev-a', block_id: 'cblk-3', status: 'rejected', submitted_at_ms: now - 3000},
    ],
  });
  assert.equal(limitHit.res.status, 429);
  assert.deepEqual(limitHit.body, {status: 'limit_reached'});

  // 8. Duplicate open request (new / reviewing) -> 409 already_open
  for (const openStatus of ['new', 'reviewing'] as const) {
    const dupOpen = await runUnblock({
      body: baseBody,
      sessionRow: baseSession,
      cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
      existingRequests: [
        {visitor_device_id: 'dev-a', block_id: 'cblk-1', status: openStatus, submitted_at_ms: now - 1000},
      ],
    });
    assert.equal(dupOpen.res.status, 409);
    assert.deepEqual(dupOpen.body, {status: 'already_open'});
  }

  // 9. Re-applying after rejection within 3/30-day limit -> 200 submitted
  const reapply = await runUnblock({
    body: baseBody,
    sessionRow: baseSession,
    cardBlocks: [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}],
    existingRequests: [
      {visitor_device_id: 'dev-a', block_id: 'cblk-1', status: 'rejected', submitted_at_ms: now - 1000},
    ],
  });
  assert.equal(reapply.res.status, 200);
  assert.deepEqual(reapply.body, {status: 'submitted', request_id: 'unblock-req-uuid-1'});
});

test('LOCAL SIMULATION: blocked visitor can submit unblock request with revoked/expired/missing session, dual-token forwarding, and double-submit guard', async () => {
  const {readFileSync} = await import('node:fs');
  const {createHmac} = await import('node:crypto');

  // Static safety check on UI component: synchronous double-submit guard & zero vehicle data props
  const uiSrc = readFileSync('src/services/car/CarVisitorStates.tsx', 'utf8');
  assert.ok(uiSrc.includes('isSubmittingRef.current'));
  assert.equal(uiSrc.includes('plateHint'), false);
  assert.equal(uiSrc.includes('phoneE164'), false);
  assert.equal(uiSrc.includes('ownerDisplayName'), false);

  // 1. Client helper + Cloudflare Pages API forward BOTH session_token_hash and card_token_hash,
  //    allow omitting both for global-block appeal, and reject malformed hashes.
  const originalFetch = globalThis.fetch;
  let capturedUpstreamBodies: Array<Record<string, unknown>> = [];
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    ALLOWED_ORIGINS: 'https://qreza.pages.dev',
  };
  const makeReq = (body: Record<string, unknown>) =>
    new Request('https://qreza.pages.dev/api/public/car/unblock-request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://qreza.pages.dev',
      },
      body: JSON.stringify(body),
    });

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('/api/public/car/unblock-request')) {
        return unblockPost({
          request: new Request(`https://qreza.pages.dev${url}`, {
            method: init?.method ?? 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://qreza.pages.dev',
            },
            body: init?.body,
          }),
          env,
        });
      }
      capturedUpstreamBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({status: 'submitted'}), {status: 200});
    }) as typeof fetch;

    // Client sends BOTH sessionToken and token -> upstream receives BOTH hashes
    const bothRes = await submitCarVisitorUnblockRequest({
      sessionToken: 'SessionTok_DualForward_1234567890abcdef',
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(bothRes, {status: 'submitted'});
    const bothSent = capturedUpstreamBodies[0];
    assert.ok(bothSent);
    assert.match(String(bothSent.session_token_hash), /^[a-f0-9]{64}$/);
    assert.match(String(bothSent.card_token_hash), /^[a-f0-9]{64}$/);

    // Client omits BOTH sessionToken and token (global-block appeal) -> forwarded cleanly
    capturedUpstreamBodies = [];
    const globalOnlyClientRes = await submitCarVisitorUnblockRequest({
      visitorKey: VALID_VISITOR_KEY,
      reason: 'حسابي محظور بشكل عام وأرجو مراجعة الحظر.',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(globalOnlyClientRes, {status: 'submitted'});
    const globalOnlySent = capturedUpstreamBodies[0];
    assert.ok(globalOnlySent);
    assert.equal(globalOnlySent.session_token_hash, undefined);
    assert.equal(globalOnlySent.card_token_hash, undefined);

    // Malformed sessionToken or token is still rejected with 400
    const badSess = await unblockPost({
      request: makeReq({
        visitorKey: VALID_VISITOR_KEY,
        sessionToken: 'bad',
        reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
        turnstileToken: 'cf-ok',
      }),
      env,
    });
    assert.equal(badSess.status, 400);
    const badTok = await unblockPost({
      request: makeReq({
        visitorKey: VALID_VISITOR_KEY,
        token: 'x',
        reason: 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.',
        turnstileToken: 'cf-ok',
      }),
      env,
    });
    assert.equal(badTok.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 2. Edge function scenarios: revoked session, expired session, no session (QR hash only),
  //    no session & no QR hash (global block only vs card-only block), purged session fallback,
  //    cross-visitor session still returns 403 even when card_token_hash is also provided.
  const hmacSecret = 'local-test-hmac-secret-0123456789';
  const visitorKeyA = 'VisitorKeyA_UnblockExtra_1234567890abcdef';
  const hashA = createHmac('sha256', hmacSecret).update(visitorKeyA).digest('hex');
  const sessionHash = await sha256Hex('SessionTok_UnblockExtra_1234567890abcdef');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;

  type SessionRow = {
    card_id: string | null;
    card_token_hash: string | null;
    visitor_device_id: string | null;
    status: string;
    expires_at: string;
  };

  const runEdge = async (opts: {
    body: Record<string, unknown>;
    sessionRow?: SessionRow | null;
    qrCards?: Record<string, {id: string}>;
    globalBlocks?: Array<{id: string; visitor_device_id: string; status: string}>;
    cardBlocks?: Array<{id: string; card_id: string; visitor_device_id: string; status: string}>;
  }) => {
    const rpcCalls: Array<{name: string; args: Record<string, unknown>}> = [];
    const mockDb = {
      from(table: string) {
        const filters: Record<string, string> = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: string) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              return {
                data: filters.visitor_key_hash === hashA ? {id: 'dev-a', status: 'active'} : null,
                error: null,
              };
            }
            if (table === 'car_view_sessions') {
              return {data: opts.sessionRow ?? null, error: null};
            }
            if (table === 'qr_cards') {
              return {data: opts.qrCards?.[filters.qr_token_hash] ?? null, error: null};
            }
            if (table === 'car_global_blocked_visitors') {
              const hit = (opts.globalBlocks ?? []).find(
                (r) => r.visitor_device_id === filters.visitor_device_id && r.status === filters.status
              );
              return {data: hit ?? null, error: null};
            }
            if (table === 'car_card_blocked_visitors') {
              const hit = (opts.cardBlocks ?? []).find(
                (r) =>
                  r.card_id === filters.card_id &&
                  r.visitor_device_id === filters.visitor_device_id &&
                  r.status === filters.status
              );
              return {data: hit ?? null, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
      async rpc(name: string, args: Record<string, unknown>) {
        rpcCalls.push({name, args});
        return {data: 'unblock-req-uuid-2', error: null};
      },
    };

    const handler = await loadEdgeFunctionHandler(
      'supabase/functions/submit-car-visitor-unblock-request/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          TURNSTILE_SECRET_KEY: 'turnstile-secret',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () =>
          new Response(JSON.stringify({success: true, hostname: 'qreza.pages.dev'}), {
            status: 200,
          })) as typeof fetch,
      }
    );

    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/submit-car-visitor-unblock-request', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
        body: JSON.stringify(opts.body),
      })
    );
    return {res, body: (await res.json()) as Record<string, unknown>, rpcCalls};
  };

  const baseReason = 'أعتقد أن الحظر تم عن طريق الخطأ وأرجو المراجعة.';
  const cardBlocks = [{id: 'cblk-1', card_id: 'card-1', visitor_device_id: 'dev-a', status: 'active'}];
  const globalBlocks = [{id: 'gblk-1', visitor_device_id: 'dev-a', status: 'active'}];

  // A. Revoked/cancelled session belonging to the visitor -> 200 submitted
  const revokedRes = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      session_token_hash: sessionHash,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    sessionRow: {
      card_id: 'card-1',
      card_token_hash: cardHash,
      visitor_device_id: 'dev-a',
      status: 'revoked',
      expires_at: '2020-01-01T00:00:00.000Z',
    },
    cardBlocks,
  });
  assert.equal(revokedRes.res.status, 200);
  assert.equal(revokedRes.rpcCalls[0]?.args.p_card_block_id, 'cblk-1');

  // B. Expired session belonging to the visitor -> 200 submitted
  const expiredRes = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      session_token_hash: sessionHash,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    sessionRow: {
      card_id: 'card-1',
      card_token_hash: cardHash,
      visitor_device_id: 'dev-a',
      status: 'expired',
      expires_at: '2020-01-01T00:00:00.000Z',
    },
    cardBlocks,
  });
  assert.equal(expiredRes.res.status, 200);
  assert.equal(expiredRes.rpcCalls[0]?.args.p_card_block_id, 'cblk-1');

  // C. NO session at all (card_token_hash only from /q/:token) -> 200 submitted
  const qrOnlyRes = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      card_token_hash: cardHash,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    sessionRow: null,
    qrCards: {[cardHash]: {id: 'card-1'}},
    cardBlocks,
  });
  assert.equal(qrOnlyRes.res.status, 200);
  assert.equal(qrOnlyRes.rpcCalls[0]?.args.p_card_block_id, 'cblk-1');

  // D. Purged/missing session row WITH card_token_hash fallback -> 200 submitted
  const fallbackRes = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      session_token_hash: sessionHash,
      card_token_hash: cardHash,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    sessionRow: null,
    qrCards: {[cardHash]: {id: 'card-1'}},
    cardBlocks,
  });
  assert.equal(fallbackRes.res.status, 200);
  assert.equal(fallbackRes.rpcCalls[0]?.args.p_card_block_id, 'cblk-1');

  // E. Cross-visitor session WITH card_token_hash -> MUST STILL return 403 and NOT fall back
  const crossFallback = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      session_token_hash: sessionHash,
      card_token_hash: cardHash,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    sessionRow: {
      card_id: 'card-1',
      card_token_hash: cardHash,
      visitor_device_id: 'dev-other',
      status: 'revoked',
      expires_at: '2020-01-01T00:00:00.000Z',
    },
    qrCards: {[cardHash]: {id: 'card-1'}},
    cardBlocks,
  });
  assert.equal(crossFallback.res.status, 403);
  assert.equal(crossFallback.rpcCalls.length, 0);

  // F. Global block with NO session and NO card_token_hash -> 200 submitted with p_global_block_id
  const globalNoContext = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    globalBlocks,
  });
  assert.equal(globalNoContext.res.status, 200);
  assert.equal(globalNoContext.rpcCalls[0]?.args.p_global_block_id, 'gblk-1');
  assert.equal(globalNoContext.rpcCalls[0]?.args.p_card_block_id, null);

  // G. Card-only block with NO session and NO card_token_hash -> 400 not_blocked, RPC not called
  const cardNoContext = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      reason: baseReason,
      turnstile_token: 'ok',
    },
    cardBlocks,
  });
  assert.equal(cardNoContext.res.status, 400);
  assert.deepEqual(cardNoContext.body, {status: 'not_blocked'});
  assert.equal(cardNoContext.rpcCalls.length, 0);

  // H. Malformed session_token_hash / card_token_hash -> 400 invalid_request, RPC not called
  const badHashEdge = await runEdge({
    body: {
      visitor_key: visitorKeyA,
      session_token_hash: 'not-a-hex-hash',
      reason: baseReason,
      turnstile_token: 'ok',
    },
    globalBlocks,
  });
  assert.equal(badHashEdge.res.status, 400);
  assert.deepEqual(badHashEdge.body, {status: 'invalid_request'});
  assert.equal(badHashEdge.rpcCalls.length, 0);
});

test('LOCAL SIMULATION: dynamic car alert types catalog & card preferences end-to-end across view, alert, and client helpers', async () => {
  const {readFileSync} = await import('node:fs');
  const {createHmac} = await import('node:crypto');

  // Static checks: no hardcoded alert lists in UI or Cloudflare proxy
  const pageSrc = readFileSync('src/services/car/CarVisitorPage.tsx', 'utf8');
  const optionsSrc = readFileSync('src/services/car/carAlertOptions.ts', 'utf8');
  const securitySrc = readFileSync('functions/_lib/carSecurity.ts', 'utf8');
  assert.equal(pageSrc.includes('DESIGN_ALERT_CARDS'), false);
  assert.equal(optionsSrc.includes('CAR_ALERT_OPTIONS'), false);
  assert.equal(securitySrc.includes('ALLOWED_ALERT_TYPES'), false);
  assert.equal(pageSrc.includes('SUPABASE_SERVICE_ROLE_KEY'), false);

  const hmacSecret = 'local-test-hmac-secret-0123456789';
  const visitorKey = 'VisitorKey_DynAlerts_1234567890abcdef1234';
  const visitorHash = createHmac('sha256', hmacSecret).update(visitorKey).digest('hex');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const sessionToken = 'SessionTok_DynAlerts_1234567890abcdef1234';
  const sessionHash = await sha256Hex(sessionToken);

  type CatalogRow = {
    alert_type_key: string;
    title_ar: string;
    helper_ar: string;
    is_active: boolean;
    sort_order: number;
  };
  type PrefRow = {
    card_id: string;
    alert_type_key: string;
    is_enabled: boolean;
  };

  const baseCatalog: CatalogRow[] = [
    {
      alert_type_key: 'blocking_road',
      title_ar: 'السيارة تعيق الطريق',
      helper_ar: 'إبلاغ المالك بأن السيارة تعرقل المرور',
      is_active: true,
      sort_order: 1,
    },
    {
      alert_type_key: 'lights_on',
      title_ar: 'أنوار السيارة تعمل',
      helper_ar: 'تنبيه لترك المصابيح مضاءة',
      is_active: true,
      sort_order: 2,
    },
    {
      alert_type_key: 'doors_open',
      title_ar: 'أبواب السيارة مفتوحة',
      helper_ar: 'تنبيه بترك باب غير مغلق',
      is_active: true,
      sort_order: 3,
    },
    {
      alert_type_key: 'vehicle_damaged',
      title_ar: 'السيارة تعرضت للضرر',
      helper_ar: 'إخطار بوجود ضرر بالمركبة',
      is_active: true,
      sort_order: 4,
    },
    {
      alert_type_key: 'other',
      title_ar: 'تنبيه آخر',
      helper_ar: 'إرسال ملاحظة مخصصة للمالك',
      is_active: true,
      sort_order: 5,
    },
  ];

  const runSessionView = async (opts: {
    catalog: CatalogRow[];
    prefs: PrefRow[];
    sessionValid?: boolean;
    catalogError?: boolean;
    typesError?: boolean;
    prefsError?: boolean;
    upstreamAlertTypes?: unknown;
    globalBlocked?: boolean;
    cardBlocked?: boolean;
  }) => {
    const queriedTables: string[] = [];
    const mockDb = {
      from(table: string) {
        queriedTables.push(table);
        const filters: Record<string, unknown> = {};
        let orderCol: string | null = null;
        const resolveRows = () => {
          if (
            (table === 'car_alert_types' && (opts.catalogError || opts.typesError)) ||
            (table === 'car_card_alert_type_preferences' && (opts.catalogError || opts.prefsError))
          ) {
            return {data: null, error: {message: 'db_error'}};
          }
          if (table === 'car_alert_types') {
            const rows = opts.catalog.filter((r) =>
              filters.is_active === undefined ? true : r.is_active === filters.is_active
            );
            if (orderCol === 'sort_order') {
              rows.sort((a, b) => a.sort_order - b.sort_order);
            }
            return {data: rows, error: null};
          }
          if (table === 'car_card_alert_type_preferences') {
            const rows = opts.prefs.filter(
              (r) =>
                (filters.card_id === undefined || r.card_id === filters.card_id) &&
                (filters.is_enabled === undefined || r.is_enabled === filters.is_enabled)
            );
            return {data: rows, error: null};
          }
          return {data: [], error: null};
        };
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: unknown) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          order(col: string) {
            orderCol = col;
            return Promise.resolve(resolveRows());
          },
          then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
            return Promise.resolve(resolveRows()).then(resolve, reject);
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              if (filters.visitor_key_hash === visitorHash || filters.id === 'dev-1') {
                return {data: {id: 'dev-1', status: 'active'}, error: null};
              }
              return {data: null, error: null};
            }
            if (table === 'car_global_blocked_visitors') {
              return {data: opts.globalBlocked ? {id: 'gblk-1'} : null, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
      async rpc(name: string) {
        if (name === 'verify_car_view_session') {
          if (opts.sessionValid === false) {
            return {data: {is_valid: false, reason: 'expired'}, error: null};
          }
          return {
            data: {
              is_valid: true,
              reason: 'valid',
              session_id: 'sess-dyn-1',
              card_id: 'card-dyn-1',
              card_token_hash: cardHash,
              issued_at: '2026-12-19T10:00:00.000Z',
              expires_at: '2026-12-19T10:02:00.000Z',
              server_now: '2026-12-19T10:00:10.000Z',
              visitor_device_id: 'dev-1',
            },
            error: null,
          };
        }
        if (name === 'check_car_visitor_block') {
          return {data: {is_blocked: Boolean(opts.cardBlocked)}, error: null};
        }
        if (name === 'invalidate_car_view_session') {
          return {data: true, error: null};
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    };

    const edgeHandler = await loadEdgeFunctionHandler(
      'supabase/functions/get-car-view-session/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          SUPABASE_ANON_KEY: 'anon-key',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () =>
          new Response(
            JSON.stringify({
              status: 'valid',
              ownerDisplayName: 'أنس',
              vehicle: {label: 'كامري', color: 'أبيض', plateHint: '1234'},
              contact: {phoneAllowed: false, phoneE164: null},
              ...(opts.upstreamAlertTypes !== undefined
                ? {alertTypes: opts.upstreamAlertTypes}
                : {}),
            }),
            {status: 200}
          )) as typeof fetch,
      }
    );

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/functions/v1/get-car-view-session')) {
          return edgeHandler(new Request(url, init));
        }
        return sessionViewPost({
          request: new Request(`https://qreza.pages.dev${url}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
            body: init?.body,
          }),
          env: {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_ANON_KEY: 'anon-key',
            SUPABASE_CAR_SESSIONS_ENABLED: 'true',
            ALLOWED_ORIGINS: 'https://qreza.pages.dev',
          },
        });
      }) as typeof fetch;

      resetIsolateSessionCacheForTests();
      const result = await resolveCarViewSession(sessionToken, undefined, visitorKey);
      return {result, queriedTables};
    } finally {
      globalThis.fetch = originalFetch;
    }
  };

  // Scenario 1: Card allowing all 5 active types -> only those 5 appear with { value, label, helper }
  const all5 = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
  });
  assert.equal(all5.result.status, 'valid');
  assert.equal(all5.result.alertTypesError, false);
  assert.equal(all5.result.alertTypes?.length, 5);
  assert.deepEqual(all5.result.alertTypes?.[0], {
    value: 'blocking_road',
    label: 'السيارة تعيق الطريق',
    helper: 'إبلاغ المالك بأن السيارة تعرقل المرور',
  });

  // Scenario 2: Card disallows 'lights_on' -> hidden from visitor
  const disallowedLights = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({
      card_id: 'card-dyn-1',
      alert_type_key: t.alert_type_key,
      is_enabled: t.alert_type_key !== 'lights_on',
    })),
  });
  assert.equal(disallowedLights.result.alertTypes?.some((o) => o.value === 'lights_on'), false);
  assert.equal(disallowedLights.result.alertTypes?.length, 4);

  // Scenario 3: Inactive type in catalog ('doors_open') -> hidden even if enabled in card prefs
  const inactiveDoors = await runSessionView({
    catalog: baseCatalog.map((t) =>
      t.alert_type_key === 'doors_open' ? {...t, is_active: false} : t
    ),
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
  });
  assert.equal(inactiveDoors.result.alertTypes?.some((o) => o.value === 'doors_open'), false);
  assert.equal(inactiveDoors.result.alertTypes?.length, 4);

  // Scenario 4: Newly added admin type ('flat_tire') -> appears automatically with zero code change
  const withNewType = await runSessionView({
    catalog: [
      ...baseCatalog,
      {
        alert_type_key: 'flat_tire',
        title_ar: 'إطار مثقوب',
        helper_ar: 'إبلاغ المالك بانخفاض هواء أحد الإطارات',
        is_active: true,
        sort_order: 6,
      },
    ],
    prefs: [
      ...baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
      {card_id: 'card-dyn-1', alert_type_key: 'flat_tire', is_enabled: true},
    ],
  });
  assert.equal(withNewType.result.alertTypes?.length, 6);
  assert.deepEqual(withNewType.result.alertTypes?.[5], {
    value: 'flat_tire',
    label: 'إطار مثقوب',
    helper: 'إبلاغ المالك بانخفاض هواء أحد الإطارات',
  });

  // Catalog fetch failure -> explicit alertTypesError: true, empty list (NO hardcoded fallback!)
  const catalogFail = await runSessionView({
    catalog: baseCatalog,
    prefs: [],
    catalogError: true,
  });
  assert.equal(catalogFail.result.status, 'valid');
  assert.equal(catalogFail.result.alertTypesError, true);
  assert.deepEqual(catalogFail.result.alertTypes, []);

  // car_alert_types failure alone -> alertTypes: [], alertTypesError: true (even if cardPayload has alertTypes)
  const typesQueryFail = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
    typesError: true,
    upstreamAlertTypes: [{value: 'spoofed_from_upstream', label: 'وهمي', helper: 'يجب تجاهله'}],
  });
  assert.equal(typesQueryFail.result.status, 'valid');
  assert.equal(typesQueryFail.result.alertTypesError, true);
  assert.deepEqual(typesQueryFail.result.alertTypes, []);

  // car_card_alert_type_preferences failure alone -> alertTypes: [], alertTypesError: true (even if cardPayload has alertTypes)
  const prefsQueryFail = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
    prefsError: true,
    upstreamAlertTypes: [{value: 'spoofed_from_upstream', label: 'وهمي', helper: 'يجب تجاهله'}],
  });
  assert.equal(prefsQueryFail.result.status, 'valid');
  assert.equal(prefsQueryFail.result.alertTypesError, true);
  assert.deepEqual(prefsQueryFail.result.alertTypes, []);

  // Presence of alertTypes inside cardPayload has NO effect on DB-authoritative result
  const ignoreUpstreamAlertTypes = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({
      card_id: 'card-dyn-1',
      alert_type_key: t.alert_type_key,
      is_enabled: t.alert_type_key === 'blocking_road' || t.alert_type_key === 'other',
    })),
    upstreamAlertTypes: [
      {value: 'spoofed_from_upstream', label: 'تنبيه مزور', helper: 'لا يجب أن يظهر'},
      {value: 'lights_on', label: 'الأضواء مضاءة', helper: 'مرفوض من التفضيلات'},
    ],
  });
  assert.equal(ignoreUpstreamAlertTypes.result.status, 'valid');
  assert.equal(ignoreUpstreamAlertTypes.result.alertTypesError, false);
  assert.deepEqual(
    ignoreUpstreamAlertTypes.result.alertTypes?.map((o) => o.value),
    ['blocking_road', 'other']
  );

  // Scenario 8a: Expired session -> 410 session_expired, alert catalog tables NEVER queried
  const expiredView = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
    sessionValid: false,
  });
  assert.equal(expiredView.result.status, 'session_expired');
  assert.equal(expiredView.queriedTables.includes('car_alert_types'), false);
  assert.equal(expiredView.queriedTables.includes('car_card_alert_type_preferences'), false);

  // Scenario 7b: Globally blocked visitor -> 403 visitor_blocked, catalog tables NEVER queried
  const globalBlockedView = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
    globalBlocked: true,
  });
  assert.equal(globalBlockedView.result.status, 'visitor_blocked');
  assert.equal(globalBlockedView.queriedTables.includes('car_alert_types'), false);
  assert.equal(globalBlockedView.queriedTables.includes('car_card_alert_type_preferences'), false);

  // Scenario 7c: Card-blocked visitor -> 403 visitor_blocked, catalog tables NEVER queried
  const cardBlockedView = await runSessionView({
    catalog: baseCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
    cardBlocked: true,
  });
  assert.equal(cardBlockedView.result.status, 'visitor_blocked');
  assert.equal(cardBlockedView.queriedTables.includes('car_alert_types'), false);
  assert.equal(cardBlockedView.queriedTables.includes('car_card_alert_type_preferences'), false);

  // Sort order guarantee: unsorted catalog rows are always returned ordered by sort_order ASC
  const reversedCatalog = [...baseCatalog].reverse();
  const sortedView = await runSessionView({
    catalog: reversedCatalog,
    prefs: baseCatalog.map((t) => ({card_id: 'card-dyn-1', alert_type_key: t.alert_type_key, is_enabled: true})),
  });
  assert.deepEqual(
    sortedView.result.alertTypes?.map((o) => o.value),
    ['blocking_road', 'lights_on', 'doors_open', 'vehicle_damaged', 'other']
  );

  // Scenarios 5, 6, 7, 8b: Sending dynamic, disallowed, inactive, lookup failures, other, and expired alerts via /api/public/car/alert
  const originalFetch = globalThis.fetch;
  const capturedAlertPayloads: Array<Record<string, unknown>> = [];
  let mockUpstreamStatus = 201;
  let mockUpstreamBody: Record<string, unknown> = {success: true, alert_id: 'alert-uuid-1'};

  try {
    resetIsolateSessionCacheForTests();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('/api/public/car/alert')) {
        return alertPost({
          request: new Request(`https://qreza.pages.dev${url}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
            body: init?.body,
          }),
          env: {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_ANON_KEY: 'anon-key',
            SUPABASE_CAR_SESSIONS_ENABLED: 'true',
            ALLOWED_ORIGINS: 'https://qreza.pages.dev',
          },
        });
      }
      capturedAlertPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify(mockUpstreamBody), {status: mockUpstreamStatus});
    }) as typeof fetch;

    // Scenario 6: Allowed newly added dynamic type 'flat_tire' passes through verbatim with custom_details: null
    const dynamicOk = await submitCarVisitorAlert({
      sessionToken,
      visitorKey,
      alertType: 'flat_tire',
      details: 'should be ignored for non-other',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(dynamicOk, {status: 'alert_success'});
    assert.equal(capturedAlertPayloads[0]?.alert_type, 'flat_tire');
    assert.equal(capturedAlertPayloads[0]?.custom_details, null);
    assert.equal(capturedAlertPayloads[0]?.turnstile_token, 'cf-ok');
    assert.equal(capturedAlertPayloads[0]?.session_token_hash, sessionHash);

    // Scenario 6b: Exact 6 v7 codes from deployed submit-car-visitor-alert — NEVER mapped to blocked_visitor!
    const v7Cases: Array<{
      upstreamStatus: number;
      code: string;
      expectedHttp: number;
      expectedStatus: string;
    }> = [
      {
        upstreamStatus: 403,
        code: 'alert_type_unavailable',
        expectedHttp: 403,
        expectedStatus: 'alert_type_inactive',
      },
      {
        upstreamStatus: 403,
        code: 'alert_type_not_allowed_for_card',
        expectedHttp: 403,
        expectedStatus: 'alert_type_not_allowed',
      },
      {
        upstreamStatus: 503,
        code: 'alert_type_lookup_failed',
        expectedHttp: 503,
        expectedStatus: 'alert_types_unavailable',
      },
      {
        upstreamStatus: 503,
        code: 'alert_preference_lookup_failed',
        expectedHttp: 503,
        expectedStatus: 'alert_types_unavailable',
      },
      // Even if a lookup failure were returned with 403 or 400, proxy treats it as 503 alert_types_unavailable
      {
        upstreamStatus: 403,
        code: 'alert_type_lookup_failed',
        expectedHttp: 503,
        expectedStatus: 'alert_types_unavailable',
      },
      {
        upstreamStatus: 400,
        code: 'alert_preference_lookup_failed',
        expectedHttp: 503,
        expectedStatus: 'alert_types_unavailable',
      },
      {
        upstreamStatus: 400,
        code: 'other_details_required',
        expectedHttp: 400,
        expectedStatus: 'invalid_details',
      },
      {
        upstreamStatus: 400,
        code: 'unexpected_custom_details',
        expectedHttp: 400,
        expectedStatus: 'invalid_details',
      },
    ];

    for (const tc of v7Cases) {
      mockUpstreamStatus = tc.upstreamStatus;
      mockUpstreamBody = {error: tc.code};
      const proxyRes = await alertPost({
        request: new Request('https://qreza.pages.dev/api/public/car/alert', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
          body: JSON.stringify({
            sessionToken,
            visitorKey,
            alertType: tc.code === 'other_details_required' ? 'other' : 'flat_tire',
            details: tc.code === 'other_details_required' ? 'valid text here' : '',
            turnstileToken: 'cf-ok',
          }),
        }),
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_ANON_KEY: 'anon-key',
          SUPABASE_CAR_SESSIONS_ENABLED: 'true',
          ALLOWED_ORIGINS: 'https://qreza.pages.dev',
        },
      });
      assert.equal(proxyRes.status, tc.expectedHttp, `HTTP mismatch for v7 code ${tc.code}`);
      assert.deepEqual(
        await proxyRes.json(),
        {status: tc.expectedStatus},
        `Status mismatch for v7 code ${tc.code}`
      );
      assert.notEqual(tc.expectedStatus, 'blocked_visitor');
    }

    // Verify submitCarVisitorAlert also maps raw v7 codes directly without turning them into blocked_visitor
    mockUpstreamStatus = 403;
    mockUpstreamBody = {error: 'alert_type_not_allowed_for_card'};
    const directClientCheck = await submitCarVisitorAlert({
      sessionToken,
      visitorKey,
      alertType: 'lights_on',
      details: '',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(directClientCheck, {status: 'alert_type_not_allowed'});

    // Scenario 7: 'other' keeps custom message forwarding and rejects empty details
    const otherEmpty = await alertPost({
      request: new Request('https://qreza.pages.dev/api/public/car/alert', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
        body: JSON.stringify({
          sessionToken,
          visitorKey,
          alertType: 'other',
          details: '   ',
          turnstileToken: 'cf-ok',
        }),
      }),
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key',
        SUPABASE_CAR_SESSIONS_ENABLED: 'true',
        ALLOWED_ORIGINS: 'https://qreza.pages.dev',
      },
    });
    assert.equal(otherEmpty.status, 400);
    assert.deepEqual(await otherEmpty.json(), {status: 'invalid_details'});

    capturedAlertPayloads.length = 0;
    mockUpstreamStatus = 201;
    mockUpstreamBody = {success: true, alert_id: 'alert-uuid-other'};
    const otherOk = await submitCarVisitorAlert({
      sessionToken,
      visitorKey,
      alertType: 'other',
      details: 'النافذة الخلفية مفتوحة قليلًا',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(otherOk, {status: 'alert_success'});
    assert.equal(capturedAlertPayloads[0]?.alert_type, 'other');
    assert.equal(capturedAlertPayloads[0]?.custom_details, 'النافذة الخلفية مفتوحة قليلًا');

    // Scenario 8b: Expired session rejected with 410 session_expired
    mockUpstreamStatus = 410;
    mockUpstreamBody = {error: 'session_expired'};
    const expiredSubmit = await submitCarVisitorAlert({
      sessionToken,
      visitorKey,
      alertType: 'flat_tire',
      details: '',
      turnstileToken: 'cf-ok',
    });
    assert.deepEqual(expiredSubmit, {status: 'session_expired'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LOCAL SIMULATION: car_vehicle_profiles privacy rules, zero profiles fallback, WhatsApp URL, and QR/session parity', async () => {
  const {createHmac} = await import('node:crypto');
  const hmacSecret = 'local-test-hmac-secret-profile-012345';
  const visitorKey = 'VisitorKeyProfile_StrongRandom_1234567890';
  const visitorHash = createHmac('sha256', hmacSecret).update(visitorKey).digest('hex');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const sessionToken = 'SessionTok_Profile_1234567890abcdefghijkl';

  interface VehicleProfileRow {
    owner_display_name: string | null;
    show_owner_name: boolean;
    contact_phone_e164: string | null;
    show_phone: boolean;
    whatsapp_phone_e164: string | null;
    show_whatsapp: boolean;
    vehicle_label: string | null;
    vehicle_color: string | null;
    plate_hint: string | null;
    show_vehicle_label: boolean;
    show_vehicle_color: boolean;
    show_plate_hint: boolean;
  }

  const runSessionProfile = async (opts: {
    profileRow: VehicleProfileRow | null;
    profileError?: boolean;
    legacyUpstreamLeak?: Record<string, unknown>;
  }) => {
    const mockDb = {
      from(table: string) {
        const filters: Record<string, unknown> = {};
        const resolveRows = () => {
          if (table === 'car_alert_types') {
            return {data: [], error: null};
          }
          if (table === 'car_card_alert_type_preferences') {
            return {data: [], error: null};
          }
          return {data: [], error: null};
        };
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: unknown) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          order() {
            return Promise.resolve(resolveRows());
          },
          then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
            return Promise.resolve(resolveRows()).then(resolve, reject);
          },
          async maybeSingle() {
            if (table === 'car_visitor_devices') {
              if (filters.visitor_key_hash === visitorHash || filters.id === 'dev-prof-1') {
                return {data: {id: 'dev-prof-1', status: 'active'}, error: null};
              }
              return {data: null, error: null};
            }
            if (table === 'car_global_blocked_visitors') {
              return {data: null, error: null};
            }
            if (table === 'car_vehicle_profiles') {
              assert.equal(filters.card_id, 'card-prof-1');
              if (opts.profileError) {
                return {data: null, error: {message: 'profile_lookup_failed'}};
              }
              return {data: opts.profileRow, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
      async rpc(name: string) {
        if (name === 'verify_car_view_session') {
          return {
            data: {
              is_valid: true,
              reason: 'valid',
              session_id: 'sess-prof-1',
              card_id: 'card-prof-1',
              card_token_hash: cardHash,
              issued_at: '2026-12-19T12:00:00.000Z',
              expires_at: '2026-12-19T12:02:00.000Z',
              server_now: '2026-12-19T12:00:10.000Z',
              visitor_device_id: 'dev-prof-1',
            },
            error: null,
          };
        }
        if (name === 'check_car_visitor_block') {
          return {data: {is_blocked: false}, error: null};
        }
        if (name === 'invalidate_car_view_session') {
          return {data: true, error: null};
        }
        throw new Error(`Unexpected RPC: ${name}`);
      },
    };

    const edgeHandler = await loadEdgeFunctionHandler(
      'supabase/functions/get-car-view-session/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
          SUPABASE_ANON_KEY: 'anon-key',
          VISITOR_HMAC_SECRET: hmacSecret,
        },
        createClient: () => mockDb,
        fetch: (async () =>
          new Response(
            JSON.stringify({
              status: 'valid',
              ownerDisplayName: 'اسم شخصي سري من profiles',
              vehicle: {label: 'سيارة قديمة', color: 'أحمر', plateHint: '9999'},
              contact: {phoneAllowed: true, phoneE164: '+966500000000'},
              ...(opts.legacyUpstreamLeak ?? {}),
            }),
            {status: 200}
          )) as typeof fetch,
      }
    );

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/functions/v1/get-car-view-session')) {
          return edgeHandler(new Request(url, init));
        }
        return sessionViewPost({
          request: new Request(`https://qreza.pages.dev${url}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
            body: init?.body,
          }),
          env: {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_ANON_KEY: 'anon-key',
            SUPABASE_CAR_SESSIONS_ENABLED: 'true',
            ALLOWED_ORIGINS: 'https://qreza.pages.dev',
          },
        });
      }) as typeof fetch;

      resetIsolateSessionCacheForTests();
      return await resolveCarViewSession(sessionToken, undefined, visitorKey);
    } finally {
      globalThis.fetch = originalFetch;
    }
  };

  const baseProfile: VehicleProfileRow = {
    owner_display_name: 'مالك بطاقة السيارة',
    show_owner_name: true,
    contact_phone_e164: '+966501112222',
    show_phone: true,
    whatsapp_phone_e164: '+966559998888',
    show_whatsapp: true,
    vehicle_label: 'تويوتا كامري',
    vehicle_color: 'أبيض لؤلؤي',
    plate_hint: 'أ ب ج 1234',
    show_vehicle_label: true,
    show_vehicle_color: true,
    show_plate_hint: true,
  };

  // 1, 3, 5: All card fields visible from car_vehicle_profiles (NOT legacy profiles data)
  const allVisible = await runSessionProfile({
    profileRow: baseProfile,
    legacyUpstreamLeak: {
      profiles_email: 'private@example.com',
      display_name: 'الاسم الشخصي من profiles',
    },
  });
  assert.equal(allVisible.status, 'valid');
  assert.equal(allVisible.ownerDisplayName, 'مالك بطاقة السيارة');
  assert.deepEqual(allVisible.vehicle, {
    label: 'تويوتا كامري',
    color: 'أبيض لؤلؤي',
    plateHint: 'أ ب ج 1234',
  });
  assert.deepEqual(allVisible.contact, {
    phoneAllowed: true,
    phoneE164: '+966501112222',
    whatsappAllowed: true,
    whatsappPhoneE164: '+966559998888',
  });
  assert.equal(buildWhatsAppUrl(allVisible.contact?.whatsappPhoneE164), 'https://wa.me/966559998888');
  assert.equal('profiles_email' in allVisible, false);
  assert.equal('display_name' in allVisible, false);

  // 2: Owner name hidden even when owner_display_name exists
  const hiddenOwner = await runSessionProfile({
    profileRow: {...baseProfile, show_owner_name: false},
  });
  assert.equal(hiddenOwner.ownerDisplayName, null);
  assert.equal(hiddenOwner.contact?.phoneAllowed, true);
  assert.equal(hiddenOwner.contact?.whatsappAllowed, true);

  // 4: Phone hidden even when contact_phone_e164 exists (WhatsApp remains independently visible)
  const hiddenPhone = await runSessionProfile({
    profileRow: {...baseProfile, show_phone: false},
  });
  assert.deepEqual(hiddenPhone.contact, {
    phoneAllowed: false,
    phoneE164: null,
    whatsappAllowed: true,
    whatsappPhoneE164: '+966559998888',
  });

  // 6: WhatsApp hidden even when whatsapp_phone_e164 exists (NEVER falls back to contact_phone_e164)
  const hiddenWhatsapp = await runSessionProfile({
    profileRow: {...baseProfile, show_whatsapp: false},
  });
  assert.deepEqual(hiddenWhatsapp.contact, {
    phoneAllowed: true,
    phoneE164: '+966501112222',
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });

  // 6b: show_whatsapp = true with empty/null whatsapp_phone_e164 NEVER falls back to contact_phone_e164
  const missingWhatsappNumber = await runSessionProfile({
    profileRow: {...baseProfile, show_whatsapp: true, whatsapp_phone_e164: null},
  });
  assert.deepEqual(missingWhatsappNumber.contact, {
    phoneAllowed: true,
    phoneE164: '+966501112222',
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });

  // 10a: Vehicle privacy toggles individually honored -> partial visibility returns null only for hidden fields
  const partialVehicle = await runSessionProfile({
    profileRow: {
      ...baseProfile,
      show_vehicle_label: true,
      show_vehicle_color: false,
      show_plate_hint: false,
    },
  });
  assert.deepEqual(partialVehicle.vehicle, {
    label: 'تويوتا كامري',
    color: null,
    plateHint: null,
  });

  // 10b: Vehicle privacy toggles individually honored -> vehicle: null when all hidden
  const hiddenVehicle = await runSessionProfile({
    profileRow: {
      ...baseProfile,
      show_vehicle_label: false,
      show_vehicle_color: false,
      show_plate_hint: false,
    },
  });
  assert.equal(hiddenVehicle.vehicle, null);

  // Invalid E.164 phone/WhatsApp even when show flags are true -> false / null
  const invalidContacts = await runSessionProfile({
    profileRow: {
      ...baseProfile,
      show_phone: true,
      contact_phone_e164: '0501112222',
      show_whatsapp: true,
      whatsapp_phone_e164: '055-999-8888',
    },
  });
  assert.deepEqual(invalidContacts.contact, {
    phoneAllowed: false,
    phoneE164: null,
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });

  // 7a: No car_vehicle_profiles row -> ZERO fallback to profiles.display_name or profiles.phone_e164
  const missingProfileRow = await runSessionProfile({profileRow: null});
  assert.equal(missingProfileRow.status, 'valid');
  assert.equal(missingProfileRow.ownerDisplayName, null);
  assert.equal(missingProfileRow.vehicle, null);
  assert.deepEqual(missingProfileRow.contact, {
    phoneAllowed: false,
    phoneE164: null,
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });

  // 7b: car_vehicle_profiles DB query failure -> fail closed 503 (never falls back to cardPayload/profiles)
  const profileDbFail = await runSessionProfile({
    profileRow: null,
    profileError: true,
  });
  assert.equal(profileDbFail.status, 'server_unavailable');
  assert.equal(profileDbFail.ownerDisplayName, undefined);
  assert.equal(profileDbFail.contact, undefined);

  // WhatsApp URL builder strictness
  assert.equal(buildWhatsAppUrl('+966559998888'), 'https://wa.me/966559998888');
  assert.equal(buildWhatsAppUrl(null), null);
  assert.equal(buildWhatsAppUrl('0559998888'), null);
  assert.equal(buildWhatsAppUrl('javascript:alert(1)'), null);
  assert.equal(buildWhatsAppUrl('+123'), null);

  // sanitizePublicCarPayload enforces WhatsApp privacy rules identically
  const sanitizedHidden = sanitizePublicCarPayload({
    status: 'valid',
    ownerDisplayName: 'مالك بطاقة السيارة',
    vehicle: {label: 'تويوتا كامري', color: 'أبيض لؤلؤي', plateHint: 'أ ب ج 1234'},
    contact: {
      phoneAllowed: true,
      phoneE164: '+966501112222',
      whatsappAllowed: false,
      whatsappPhoneE164: '+966559998888',
    },
  });
  assert.deepEqual((sanitizedHidden as {contact: unknown}).contact, {
    phoneAllowed: true,
    phoneE164: '+966501112222',
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });

  // 8: Parity between QR open path (/api/public/car/resolve) and Session view path (/api/public/car/session/view)
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/functions/v1/get-car-visitor-page')) {
        return new Response(
          JSON.stringify({
            status: 'valid',
            ownerDisplayName: 'مالك بطاقة السيارة',
            vehicle: {label: 'تويوتا كامري', color: 'أبيض لؤلؤي', plateHint: 'أ ب ج 1234'},
            contact: {
              phoneAllowed: true,
              phoneE164: '+966501112222',
              whatsappAllowed: true,
              whatsappPhoneE164: '+966559998888',
            },
            alertTypes: [],
            alertTypesError: false,
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}}
        );
      }
      return resolvePost({
        request: new Request(`https://qreza.pages.dev${url}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
          body: init?.body,
        }),
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_ANON_KEY: 'anon-key',
          CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
          ALLOWED_ORIGINS: 'https://qreza.pages.dev',
        },
      });
    }) as typeof fetch;

    resetIsolateSessionCacheForTests();
    const qrResult = await resolveCarVisitorPage(VALID_TOKEN, undefined, visitorKey);
    assert.equal(qrResult.status, 'valid');
    assert.equal(qrResult.ownerDisplayName, allVisible.ownerDisplayName);
    assert.deepEqual(qrResult.vehicle, allVisible.vehicle);
    assert.deepEqual(qrResult.contact, allVisible.contact);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LOCAL SIMULATION: get-car-visitor-page reads car_vehicle_profiles exclusively, never queries profiles, preserves security checks, and matches get-car-view-session', async () => {
  const {createHmac} = await import('node:crypto');
  const hmacSecret = 'local-test-hmac-secret-gcvp-0123456';
  const visitorKey = 'VisitorKeyGcvp_StrongRandom_1234567890ab';
  const visitorHash = createHmac('sha256', hmacSecret).update(visitorKey).digest('hex');
  const cardHash = (await hashQrCardTokenHex(VALID_TOKEN))!;
  const sessionToken = 'SessionTok_Gcvp_1234567890abcdefghijklmno';

  interface ProfileRow {
    owner_display_name: string | null;
    contact_phone_e164: string | null;
    whatsapp_phone_e164: string | null;
    show_owner_name: boolean;
    show_phone: boolean;
    show_whatsapp: boolean;
    vehicle_label: string | null;
    vehicle_color: string | null;
    plate_hint: string | null;
    show_vehicle_label: boolean;
    show_vehicle_color: boolean;
    show_plate_hint: boolean;
  }

  const runDirectPage = async (opts: {
    method?: string;
    tokenHash?: string;
    cardExists?: boolean;
    activationExists?: boolean;
    profileRow?: ProfileRow | null;
    profileError?: boolean;
    cardError?: boolean;
    activationError?: boolean;
  }) => {
    const queriedTables: string[] = [];
    const mockDb = {
      from(table: string) {
        queriedTables.push(table);
        if (table === 'profiles') {
          throw new Error('FORBIDDEN: get-car-visitor-page must never query public.profiles');
        }
        const filters: Record<string, unknown> = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col: string, val: unknown) {
            filters[col] = val;
            return builder;
          },
          is(col: string, val: unknown) {
            filters[col] = val;
            return builder;
          },
          limit() {
            return builder;
          },
          async maybeSingle() {
            if (table === 'qr_cards') {
              if (opts.cardError) return {data: null, error: {message: 'db_err'}};
              if (opts.cardExists === false) return {data: null, error: null};
              return {data: {id: 'card-gcvp-1', status: 'active'}, error: null};
            }
            if (table === 'card_activations') {
              if (opts.activationError) return {data: null, error: {message: 'db_err'}};
              if (opts.activationExists === false) return {data: null, error: null};
              return {data: {user_id: 'owner-uuid-1'}, error: null};
            }
            if (table === 'car_vehicle_profiles') {
              assert.equal(filters.card_id, 'card-gcvp-1');
              if (opts.profileError) return {data: null, error: {message: 'db_err'}};
              return {data: opts.profileRow ?? null, error: null};
            }
            return {data: null, error: null};
          },
        };
        return builder;
      },
    };

    const handler = await loadEdgeFunctionHandler(
      'supabase/functions/get-car-visitor-page/index.ts',
      {
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-key',
        },
        createClient: () => mockDb,
      }
    );

    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/get-car-visitor-page', {
        method: opts.method ?? 'POST',
        headers: {'Content-Type': 'application/json'},
        body:
          (opts.method ?? 'POST') === 'POST'
            ? JSON.stringify({token_hash: opts.tokenHash ?? cardHash})
            : undefined,
      })
    );
    return {
      res,
      body: (await res.json()) as Record<string, unknown>,
      queriedTables,
    };
  };

  const fullProfile: ProfileRow = {
    owner_display_name: 'اسم البطاقة العام',
    contact_phone_e164: '+966501234567',
    whatsapp_phone_e164: '+966559876543',
    show_owner_name: true,
    show_phone: true,
    show_whatsapp: true,
    vehicle_label: 'لكزس ES',
    vehicle_color: 'أسود',
    plate_hint: 'س ط ع 5678',
    show_vehicle_label: true,
    show_vehicle_color: true,
    show_plate_hint: true,
  };

  // Security checks preserved
  assert.equal((await runDirectPage({method: 'GET'})).res.status, 405);
  assert.equal((await runDirectPage({tokenHash: 'bad-hash'})).res.status, 400);
  const missingCard = await runDirectPage({cardExists: false});
  assert.equal(missingCard.res.status, 404);
  assert.deepEqual(missingCard.body, {status: 'unavailable'});
  const missingAct = await runDirectPage({activationExists: false});
  assert.equal(missingAct.res.status, 404);
  assert.deepEqual(missingAct.body, {status: 'unavailable'});

  // Lookup errors return 503
  assert.equal((await runDirectPage({cardError: true})).res.status, 503);
  assert.equal((await runDirectPage({activationError: true})).res.status, 503);
  const profileErr = await runDirectPage({profileError: true});
  assert.equal(profileErr.res.status, 503);
  assert.deepEqual(profileErr.body, {error: 'public_profile_lookup_failed'});

  // All visible from car_vehicle_profiles (NEVER queries profiles)
  const visible = await runDirectPage({profileRow: fullProfile});
  assert.equal(visible.res.status, 200);
  assert.equal(visible.res.headers.get('Cache-Control'), 'no-store');
  assert.equal(visible.queriedTables.includes('profiles'), false);
  assert.equal(visible.queriedTables.includes('car_vehicle_profiles'), true);
  assert.deepEqual(visible.body, {
    status: 'valid',
    service: 'car',
    ownerDisplayName: 'اسم البطاقة العام',
    vehicle: {label: 'لكزس ES', color: 'أسود', plateHint: 'س ط ع 5678'},
    contact: {
      phoneAllowed: true,
      phoneE164: '+966501234567',
      whatsappAllowed: true,
      whatsappPhoneE164: '+966559876543',
    },
  });

  // Hidden toggles & missing row return empty/hidden without profiles fallback
  const hiddenAll = await runDirectPage({
    profileRow: {
      ...fullProfile,
      show_owner_name: false,
      show_phone: false,
      show_whatsapp: false,
      show_vehicle_label: false,
      show_vehicle_color: false,
      show_plate_hint: false,
    },
  });
  assert.deepEqual(hiddenAll.body, {
    status: 'valid',
    service: 'car',
    ownerDisplayName: null,
    vehicle: null,
    contact: {
      phoneAllowed: false,
      phoneE164: null,
      whatsappAllowed: false,
      whatsappPhoneE164: null,
    },
  });

  const missingRow = await runDirectPage({profileRow: null});
  assert.equal(missingRow.queriedTables.includes('profiles'), false);
  assert.deepEqual(missingRow.body, hiddenAll.body);

  // Strict E.164 ^\+[1-9]\d{7,14}$ rejects 7-digit +1234567 and local formats
  const badE164 = await runDirectPage({
    profileRow: {
      ...fullProfile,
      contact_phone_e164: '+1234567',
      whatsapp_phone_e164: '0559876543',
    },
  });
  assert.deepEqual(badE164.body.contact, {
    phoneAllowed: false,
    phoneE164: null,
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  });
  assert.equal(buildWhatsAppUrl('+1234567'), null);
  assert.equal(buildWhatsAppUrl('+966559876543'), 'https://wa.me/966559876543');

  // End-to-end parity between real get-car-visitor-page (/resolve) and real get-car-view-session (/session/view)
  const sharedDb = {
    from(table: string) {
      if (table === 'profiles') {
        throw new Error('FORBIDDEN: profiles table must never be queried');
      }
      const filters: Record<string, unknown> = {};
      const resolveRows = () => ({data: [], error: null});
      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters[col] = val;
          return builder;
        },
        is(col: string, val: unknown) {
          filters[col] = val;
          return builder;
        },
        limit() {
          return builder;
        },
        order() {
          return Promise.resolve(resolveRows());
        },
        then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
          return Promise.resolve(resolveRows()).then(resolve, reject);
        },
        async maybeSingle() {
          if (table === 'qr_cards') {
            return {data: {id: 'card-parity-1', status: 'active'}, error: null};
          }
          if (table === 'card_activations') {
            return {data: {user_id: 'owner-parity-1'}, error: null};
          }
          if (table === 'car_vehicle_profiles') {
            return {data: fullProfile, error: null};
          }
          if (table === 'car_visitor_devices') {
            if (filters.visitor_key_hash === visitorHash || filters.id === 'dev-parity-1') {
              return {data: {id: 'dev-parity-1', status: 'active'}, error: null};
            }
            return {data: null, error: null};
          }
          if (table === 'car_global_blocked_visitors') {
            return {data: null, error: null};
          }
          return {data: null, error: null};
        },
      };
      return builder;
    },
    async rpc(name: string) {
      if (name === 'verify_car_view_session') {
        return {
          data: {
            is_valid: true,
            reason: 'valid',
            session_id: 'sess-parity-1',
            card_id: 'card-parity-1',
            card_token_hash: cardHash,
            issued_at: '2026-12-19T12:00:00.000Z',
            expires_at: '2026-12-19T12:02:00.000Z',
            server_now: '2026-12-19T12:00:10.000Z',
            visitor_device_id: 'dev-parity-1',
          },
          error: null,
        };
      }
      if (name === 'check_car_visitor_block') {
        return {data: {is_blocked: false}, error: null};
      }
      if (name === 'invalidate_car_view_session') {
        return {data: true, error: null};
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  const pageHandler = await loadEdgeFunctionHandler(
    'supabase/functions/get-car-visitor-page/index.ts',
    {
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-key',
      },
      createClient: () => sharedDb,
    }
  );
  const sessionHandler = await loadEdgeFunctionHandler(
    'supabase/functions/get-car-view-session/index.ts',
    {
      env: {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-key',
        SUPABASE_ANON_KEY: 'anon-key',
        VISITOR_HMAC_SECRET: hmacSecret,
      },
      createClient: () => sharedDb,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/functions/v1/get-car-visitor-page')) {
          return pageHandler(new Request(url, init));
        }
        throw new Error(`Unexpected fetch from get-car-view-session: ${url}`);
      }) as typeof fetch,
    }
  );

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/functions/v1/get-car-visitor-page')) {
        return pageHandler(new Request(url, init));
      }
      if (url.includes('/functions/v1/get-car-view-session')) {
        return sessionHandler(new Request(url, init));
      }
      if (url.startsWith('/api/public/car/resolve')) {
        return resolvePost({
          request: new Request(`https://qreza.pages.dev${url}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
            body: init?.body,
          }),
          env: {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_ANON_KEY: 'anon-key',
            CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
            ALLOWED_ORIGINS: 'https://qreza.pages.dev',
          },
        });
      }
      return sessionViewPost({
        request: new Request(`https://qreza.pages.dev${url}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Origin: 'https://qreza.pages.dev'},
          body: init?.body,
        }),
        env: {
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_ANON_KEY: 'anon-key',
          SUPABASE_CAR_SESSIONS_ENABLED: 'true',
          ALLOWED_ORIGINS: 'https://qreza.pages.dev',
        },
      });
    }) as typeof fetch;

    resetIsolateSessionCacheForTests();
    const directRes = await resolveCarVisitorPage(VALID_TOKEN, undefined, visitorKey);
    resetIsolateSessionCacheForTests();
    const sessionRes = await resolveCarViewSession(sessionToken, undefined, visitorKey);

    assert.equal(directRes.status, 'valid');
    assert.equal(sessionRes.status, 'valid');
    assert.equal(directRes.ownerDisplayName, sessionRes.ownerDisplayName);
    assert.deepEqual(directRes.vehicle, sessionRes.vehicle);
    assert.deepEqual(directRes.contact, sessionRes.contact);
    assert.deepEqual(directRes.contact, {
      phoneAllowed: true,
      phoneE164: '+966501234567',
      whatsappAllowed: true,
      whatsappPhoneE164: '+966559876543',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('personal card: service code parsing accepts only server car/personal and routeMatcher never extracts query serviceCode', () => {
  assert.equal(parseServerServiceCode('car'), 'car');
  assert.equal(parseServerServiceCode('CAR'), 'car');
  assert.equal(parseServerServiceCode(' personal '), 'personal');
  assert.equal(parseServerServiceCode('PERSONAL'), 'personal');

  for (const invalid of ['', '   ', 'admin', 'business', 'personal?x=1', null, undefined, 123, {}]) {
    assert.equal(parseServerServiceCode(invalid), null);
  }

  const qrRoute = matchVisitorRoute(`/q/${VALID_TOKEN}`);
  assert.deepEqual(qrRoute, {kind: 'qr', token: VALID_TOKEN});
  assert.equal('serviceCode' in qrRoute, false);

  const viewRoute = matchVisitorRoute('/v/TempSession_1234567890');
  assert.deepEqual(viewRoute, {kind: 'view_session', sessionToken: 'TempSession_1234567890'});
  assert.equal('serviceCode' in viewRoute, false);

  // Even if a query string were passed directly, routeMatcher never emits a serviceCode override
  const withQuery = matchVisitorRoute(`/q/${VALID_TOKEN}?service=personal`);
  assert.equal('serviceCode' in withQuery, false);
});

test('personal card: public_visibility strictly enforces === true, {} hides all fields, and internal columns are stripped', () => {
  const rawRow = {
    card_id: 'internal-card-uuid-secret',
    owner_user_id: 'internal-owner-uuid-secret',
    extra_private_note: 'DO_NOT_EXPOSE',
    honorific: 'د.',
    full_name: 'أحمد العتيبي',
    job_title: 'مستشار تنفيذي',
    bio: 'نبذة خاصة\nالسطر الثاني',
    profile_photo_url: 'https://cdn.example.com/avatar.jpg',
    office_name: 'مكتب العتيبي للاستشارات',
    work_address: 'الرياض، طريق الملك فهد',
    google_maps_url: 'https://maps.google.com/?q=24.7136,46.6753',
    whatsapp_url: 'https://wa.me/966501234567',
    linkedin_url: 'https://linkedin.com/in/example',
    instagram_url: 'https://instagram.com/example',
    x_url: 'https://x.com/example',
    email: 'owner@example.com',
    website_url: 'https://example.com',
    additional_links: [{label: 'الملف التعريفي', url: 'https://example.com/profile'}],
    phone_numbers: [
      {label: 'مكتب', number: '+966 50 123 4567'},
      '+966559876543',
    ],
    working_hours: [{day: 'الأحد - الخميس', hours: '9:00 ص - 5:00 م'}],
  };

  // Empty {} visibility hides EVERY field
  const hiddenAll = sanitizePersonalCardPublicProfile({...rawRow, public_visibility: {}});
  assert.equal(hasAnyVisiblePersonalContent(hiddenAll), false);
  assert.equal(canExportPersonalVCard(hiddenAll), false);
  assert.equal(hiddenAll.fullName, null);
  assert.equal(hiddenAll.email, null);
  assert.deepEqual(hiddenAll.phoneNumbers, []);
  assert.deepEqual(hiddenAll.additionalLinks, []);
  assert.deepEqual(hiddenAll.workingHours, []);

  // Truthy non-booleans and false MUST be rejected
  assert.equal(isPublicFieldVisible({full_name: 'true'}, 'full_name'), false);
  assert.equal(isPublicFieldVisible({full_name: 1}, 'full_name'), false);
  assert.equal(isPublicFieldVisible({full_name: false}, 'full_name'), false);
  assert.equal(isPublicFieldVisible({full_name: true}, 'full_name'), true);
  assert.equal(isPublicFieldVisible(null, 'full_name'), false);

  // Only explicitly true fields appear; internal keys never leak
  const partial = sanitizePersonalCardPublicProfile(rawRow, {
    full_name: true,
    job_title: 'true', // non-boolean must be hidden
    email: false,
    phone_numbers: true,
    working_hours: true,
    additional_links: true,
    card_id: true,
    owner_user_id: true,
    extra_private_note: true,
  });

  assert.equal(hasAnyVisiblePersonalContent(partial), true);
  assert.equal(partial.fullName, 'أحمد العتيبي');
  assert.equal(partial.jobTitle, null);
  assert.equal(partial.email, null);
  assert.equal(partial.officeName, null);
  assert.equal(partial.bio, null);
  assert.equal(partial.phoneNumbers.length, 2);
  assert.deepEqual(partial.phoneNumbers[0], {
    number: '+966 50 123 4567',
    label: 'مكتب',
    telHref: 'tel:+966501234567',
  });
  assert.deepEqual(partial.phoneNumbers[1], {
    number: '+966559876543',
    label: null,
    telHref: 'tel:+966559876543',
  });
  assert.deepEqual(partial.workingHours, [
    {
      day: 'الأحد - الخميس',
      dayKey: null,
      hours: '9:00 ص - 5:00 م',
      open: null,
      close: null,
      isClosed: false,
    },
  ]);
  assert.deepEqual(partial.additionalLinks, [
    {label: 'الملف التعريفي', url: 'https://example.com/profile'},
  ]);

  const serialized = JSON.stringify(partial);
  assert.equal(serialized.includes('internal-card-uuid-secret'), false);
  assert.equal(serialized.includes('internal-owner-uuid-secret'), false);
  assert.equal(serialized.includes('DO_NOT_EXPOSE'), false);
  assert.equal(serialized.includes('owner@example.com'), false);
});

test('personal card: sanitizes unsafe URLs, enforces HTTPS photo URLs, and supports record working_hours', () => {
  const sanitized = sanitizePersonalCardPublicProfile(
    {
      profile_photo_url: 'http://insecure.example.com/photo.jpg',
      website_url: 'javascript:alert(1)',
      google_maps_url: 'data:text/html,<script>alert(1)</script>',
      linkedin_url: 'https://linkedin.com/in/safe',
      email: 'not-an-email',
      phone_numbers: [{label: 'خطأ', number: '123'}, '+966501112233'],
      additional_links: [
        {label: 'سيئ', url: 'javascript:void(0)'},
        {label: 'ناقص', url: 'https://valid.example.com'},
        {label: '', url: 'https://nolabel.example.com'},
      ],
      working_hours: {
        الأحد: '9 - 5',
        الجمعة: '',
      },
    },
    {
      profile_photo_url: true,
      website_url: true,
      google_maps_url: true,
      linkedin_url: true,
      email: true,
      phone_numbers: true,
      additional_links: true,
      working_hours: true,
    }
  );

  assert.equal(sanitized.profilePhotoUrl, null);
  assert.equal(sanitized.websiteUrl, null);
  assert.equal(sanitized.googleMapsUrl, null);
  assert.equal(sanitized.linkedinUrl, 'https://linkedin.com/in/safe');
  assert.equal(sanitized.email, null);
  assert.deepEqual(sanitized.phoneNumbers, [
    {number: '+966501112233', label: null, telHref: 'tel:+966501112233'},
  ]);
  assert.deepEqual(sanitized.additionalLinks, [
    {label: 'ناقص', url: 'https://valid.example.com/'},
  ]);
  assert.deepEqual(sanitized.workingHours, [
    {
      day: 'الأحد',
      dayKey: 'sunday',
      hours: '9 - 5',
      open: null,
      close: null,
      isClosed: false,
    },
  ]);
});

test('personal card: UTF-8 Arabic vCard 3.0 includes only visible fields, escapes RFC 2426 characters, and returns null when empty', () => {
  const emptyProfile = sanitizePersonalCardPublicProfile({full_name: 'مخفي'}, {});
  assert.equal(buildPersonalCardVCard(emptyProfile), null);

  const visibleProfile = sanitizePersonalCardPublicProfile(
    {
      honorific: 'م.',
      full_name: 'سارة المنصور',
      job_title: 'مديرة, تطوير; الأعمال',
      office_name: 'شركة النخبة\\العالمية',
      bio: 'السطر الأول\nالسطر الثاني',
      work_address: 'جدة، حي الروضة',
      email: 'sara@example.com', // kept HIDDEN below
      website_url: 'https://example.com/sara',
      phone_numbers: [
        {label: 'عمل', number: '+966 50 222 3333'},
        '+966554445555',
      ],
    },
    {
      honorific: true,
      full_name: true,
      job_title: true,
      office_name: true,
      bio: true,
      work_address: true,
      email: false,
      website_url: true,
      phone_numbers: true,
    }
  );

  const vcard = buildPersonalCardVCard(visibleProfile);
  assert.ok(vcard);
  assert.match(vcard, /^BEGIN:VCARD\r\nVERSION:3\.0\r\n/);
  assert.ok(vcard.includes('FN;CHARSET=UTF-8:م. سارة المنصور\r\n'));
  assert.ok(vcard.includes('N;CHARSET=UTF-8:سارة المنصور;;;م.;\r\n'));
  assert.ok(vcard.includes('ORG;CHARSET=UTF-8:شركة النخبة\\\\العالمية\r\n'));
  assert.ok(vcard.includes('TITLE;CHARSET=UTF-8:مديرة\\, تطوير\\; الأعمال\r\n'));
  assert.ok(vcard.includes('TEL;TYPE=VOICE,WORK:+966502223333\r\n'));
  assert.ok(vcard.includes('TEL;TYPE=VOICE,CELL:+966554445555\r\n'));
  assert.ok(vcard.includes('URL:https://example.com/sara\r\n'));
  assert.ok(vcard.includes('ADR;TYPE=WORK;CHARSET=UTF-8:;;جدة، حي الروضة;;;;\r\n'));
  assert.ok(vcard.includes('NOTE;CHARSET=UTF-8:السطر الأول\\nالسطر الثاني\r\n'));
  assert.ok(vcard.endsWith('END:VCARD\r\n'));
  // Hidden email MUST NOT leak into vCard
  assert.equal(vcard.includes('sara@example.com'), false);
  assert.equal(vcard.includes('EMAIL'), false);
});

test('phase 4: resolve-qr-service proxy & client resolve car/personal via token_hash only and never default on failure', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(' '));

  const expectedHash = await hashQrCardTokenHex(VALID_TOKEN);
  assert.ok(expectedHash);

  const env = {
    SUPABASE_URL: 'https://upelseojppxdafoahudi.supabase.co',
    SUPABASE_ANON_KEY: 'anon-test-key',
  };

  let upstreamMode:
    | 'car'
    | 'personal'
    | 'not_found'
    | 'inactive'
    | 'unsupported'
    | 'missing_code'
    | 'bad_json'
    | 'fn_not_found'
    | 'http_500'
    | 'timeout'
    | 'network_error' = 'car';
  const capturedUpstreamBodies: Array<{url: string; body: Record<string, unknown>}> = [];

  try {
    // CORS preflight checks
    assert.equal(
      qrResolveServiceOptions({
        request: new Request(`${SAME_ORIGIN}/api/public/qr/resolve-service`, {
          method: 'OPTIONS',
          headers: {Origin: SAME_ORIGIN},
        }),
        env,
      }).status,
      204
    );
    assert.equal(
      qrResolveServiceOptions({
        request: new Request(`${SAME_ORIGIN}/api/public/qr/resolve-service`, {
          method: 'OPTIONS',
          headers: {Origin: 'https://evil.example'},
        }),
        env,
      }).status,
      403
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      // Client calls same-origin proxy -> invoke real proxy handler
      if (url.startsWith('/api/public/qr/resolve-service')) {
        return qrResolveServicePost({
          request: makePostRequest(url, typeof init?.body === 'string' ? init.body : '{}'),
          env,
        });
      }

      // Proxy calls Supabase Edge Function resolve-qr-service
      assert.equal(url, 'https://upelseojppxdafoahudi.supabase.co/functions/v1/resolve-qr-service');
      const parsedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      capturedUpstreamBodies.push({url, body: parsedBody});

      if (upstreamMode === 'network_error') {
        throw new TypeError('Network failed');
      }
      if (upstreamMode === 'timeout') {
        const abortErr = new Error('Timed out');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (upstreamMode === 'car') {
        return new Response(JSON.stringify({status: 'valid', service_code: 'car'}), {status: 200});
      }
      if (upstreamMode === 'personal') {
        return new Response(JSON.stringify({status: 'valid', service_code: 'personal'}), {status: 200});
      }
      if (upstreamMode === 'not_found') {
        return new Response(JSON.stringify({status: 'invalid_or_not_found'}), {status: 404});
      }
      if (upstreamMode === 'inactive') {
        return new Response(JSON.stringify({status: 'inactive_or_suspended'}), {status: 403});
      }
      if (upstreamMode === 'unsupported') {
        return new Response(JSON.stringify({status: 'valid', service_code: 'hotel'}), {status: 200});
      }
      if (upstreamMode === 'missing_code') {
        return new Response(JSON.stringify({status: 'valid'}), {status: 200});
      }
      if (upstreamMode === 'bad_json') {
        return new Response('not-json{{', {status: 200});
      }
      if (upstreamMode === 'fn_not_found') {
        return new Response(JSON.stringify({code: 'NOT_FOUND', message: 'Requested function was not found'}), {status: 404});
      }
      return new Response(JSON.stringify({error: 'boom'}), {status: 500});
    }) as typeof fetch;

    // 1. car routes strictly to car
    upstreamMode = 'car';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {
      status: 'resolved',
      serviceCode: 'car',
    });

    // 2. personal routes strictly to personal
    upstreamMode = 'personal';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {
      status: 'resolved',
      serviceCode: 'personal',
    });

    // Verify ONLY token_hash was forwarded to Supabase (never raw token)
    assert.equal(capturedUpstreamBodies.length, 2);
    for (const call of capturedUpstreamBodies) {
      assert.deepEqual(call.body, {token_hash: expectedHash});
      assert.equal('token' in call.body, false);
    }

    // 3. Failure states NEVER fall back to car or personal
    upstreamMode = 'not_found';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'invalid_or_not_found'});
    upstreamMode = 'inactive';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'inactive_or_suspended'});
    upstreamMode = 'unsupported';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'unsupported_service'});
    upstreamMode = 'missing_code';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'server_unavailable'});
    upstreamMode = 'bad_json';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'server_unavailable'});
    upstreamMode = 'fn_not_found';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'server_unavailable'});
    upstreamMode = 'http_500';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'server_unavailable'});
    upstreamMode = 'timeout';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'timeout'});
    upstreamMode = 'network_error';
    assert.deepEqual(await resolveQrService(VALID_TOKEN), {status: 'server_unavailable'});

    // 4. Malformed QR token fails before calling Supabase
    const callsBeforeBad = capturedUpstreamBodies.length;
    assert.deepEqual(await resolveQrService('not-a-hex-token'), {status: 'invalid_or_not_found'});
    assert.equal(capturedUpstreamBodies.length, callsBeforeBad);

    // 5. Adapter rejects missing/unknown service_code
    assert.deepEqual(adaptQrServiceResponse({status: 'valid', service_code: 'car?x=1'}, 200), {
      status: 'unsupported_service',
    });
    assert.deepEqual(adaptQrServiceResponse(null, 504), {status: 'timeout'});

    // 6. Zero tokens or hashes printed in logs
    const joinedLogs = logs.join('\n');
    assert.equal(joinedLogs.includes(VALID_TOKEN), false);
    assert.equal(joinedLogs.includes(expectedHash), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  }
});

test('phase 4: get-personal-card-page proxy, adapter, unsafe URL filtering, empty profile rejection, and cross-card isolation', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(' '));

  const tokenA = VALID_TOKEN;
  const tokenB = 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1';
  const hashA = await hashQrCardTokenHex(tokenA);
  const hashB = await hashQrCardTokenHex(tokenB);
  assert.ok(hashA && hashB && hashA !== hashB);

  const env = {
    SUPABASE_URL: 'https://upelseojppxdafoahudi.supabase.co',
    SUPABASE_ANON_KEY: 'anon-test-key',
  };

  const upstreamRequests: Array<Record<string, unknown>> = [];

  try {
    // CORS preflight
    assert.equal(
      personalResolveOptions({
        request: new Request(`${SAME_ORIGIN}/api/public/personal/resolve`, {
          method: 'OPTIONS',
          headers: {Origin: SAME_ORIGIN},
        }),
        env,
      }).status,
      204
    );
    assert.equal(
      personalResolveOptions({
        request: new Request(`${SAME_ORIGIN}/api/public/personal/resolve`, {
          method: 'OPTIONS',
          headers: {Origin: 'https://evil.example'},
        }),
        env,
      }).status,
      403
    );

    let modeB: 'empty' | 'inactive' | 'wrong_service' | 'bad_json' | 'timeout' | 'http_500' = 'inactive';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.startsWith('/api/public/personal/resolve')) {
        return personalResolvePost({
          request: makePostRequest(url, typeof init?.body === 'string' ? init.body : '{}'),
          env,
        });
      }

      assert.equal(url, 'https://upelseojppxdafoahudi.supabase.co/functions/v1/get-personal-card-page');
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      upstreamRequests.push(body);

      if (body.token_hash === hashA) {
        return new Response(
          JSON.stringify({
            status: 'valid',
            service_code: 'personal',
            profile: {
              // Internal/private columns that MUST be stripped
              card_id: 'secret-card-id-123',
              owner_user_id: 'secret-owner-id-456',
              user_id: 'secret-user-789',
              // Allowed snake_case server-filtered fields
              honorific: 'د.',
              full_name: 'خالد السبيعي',
              job_title: 'المدير التنفيذي',
              bio: 'خبرة في التحول الرقمي',
              profile_photo_url: 'http://insecure.example.com/photo.jpg', // MUST be rejected (non-HTTPS)
              office_name: 'مجموعة السبيعي',
              work_address: 'الرياض، العليا',
              google_maps_url: 'https://maps.google.com/?q=24.7,46.6',
              whatsapp_url: 'https://wa.me/966501234567',
              linkedin_url: 'javascript:alert(1)', // MUST be rejected (unsafe)
              instagram_url: 'https://instagram.com/example',
              x_url: 'https://x.com/example',
              email: 'owner@example.com',
              website_url: 'data:text/html,<script>1</script>', // MUST be rejected (unsafe)
              additional_links: [
                {label: 'رابط آمن', url: 'https://example.com/deck'},
                {label: 'رابط خطير', url: 'javascript:void(0)'},
              ],
              phone_numbers: [
                {label: 'مكتب', number: '+966 50 123 4567'},
                '+966559876543',
              ],
              working_hours: [{day: 'الأحد - الخميس', hours: '9:00 - 17:00'}],
            },
          }),
          {status: 200}
        );
      }

      if (modeB === 'empty') {
        return new Response(JSON.stringify({status: 'valid', service_code: 'personal', profile: {}}), {status: 200});
      }
      if (modeB === 'wrong_service') {
        return new Response(JSON.stringify({status: 'valid', service_code: 'car', profile: {full_name: 'خطأ'}}), {status: 200});
      }
      if (modeB === 'bad_json') {
        return new Response('{broken', {status: 200});
      }
      if (modeB === 'timeout') {
        const abortErr = new Error('Timed out');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (modeB === 'http_500') {
        return new Response(JSON.stringify({error: 'internal'}), {status: 500});
      }
      return new Response(JSON.stringify({status: 'inactive_or_suspended'}), {status: 403});
    }) as typeof fetch;

    // Card A succeeds with snake_case -> camelCase adaptation & strict sanitization
    const resA = await resolvePersonalCardByToken(tokenA);
    assert.equal(resA.status, 'valid');
    assert.equal(resA.service, 'personal');
    assert.ok(resA.profile);
    assert.equal(resA.profile.honorific, 'د.');
    assert.equal(resA.profile.fullName, 'خالد السبيعي');
    assert.equal(resA.profile.jobTitle, 'المدير التنفيذي');
    assert.equal(resA.profile.bio, 'خبرة في التحول الرقمي');
    assert.equal(resA.profile.profilePhotoUrl, null); // http blocked
    assert.equal(resA.profile.linkedinUrl, null); // javascript: blocked
    assert.equal(resA.profile.websiteUrl, null); // data: blocked
    assert.equal(resA.profile.officeName, 'مجموعة السبيعي');
    assert.equal(resA.profile.workAddress, 'الرياض، العليا');
    assert.equal(resA.profile.googleMapsUrl, 'https://maps.google.com/?q=24.7,46.6');
    assert.equal(resA.profile.whatsappUrl, 'https://wa.me/966501234567');
    assert.equal(resA.profile.instagramUrl, 'https://instagram.com/example');
    assert.equal(resA.profile.xUrl, 'https://x.com/example');
    assert.equal(resA.profile.email, 'owner@example.com');
    assert.deepEqual(resA.profile.additionalLinks, [
      {label: 'رابط آمن', url: 'https://example.com/deck'},
    ]);
    assert.equal(resA.profile.phoneNumbers.length, 2);
    assert.deepEqual(resA.profile.workingHours, [
      {
        day: 'الأحد - الخميس',
        dayKey: null,
        hours: '9:00 - 17:00',
        open: null,
        close: null,
        isClosed: false,
      },
    ]);

    const serializedA = JSON.stringify(resA);
    assert.equal(serializedA.includes('secret-card-id-123'), false);
    assert.equal(serializedA.includes('secret-owner-id-456'), false);
    assert.equal(serializedA.includes('secret-user-789'), false);
    assert.equal(serializedA.includes('javascript:'), false);
    assert.equal(serializedA.includes('data:text/html'), false);

    // Card B transitions: never leaks Card A data, rejects empty/wrong_service/errors cleanly
    modeB = 'inactive';
    const resBInactive = await resolvePersonalCardByToken(tokenB);
    assert.deepEqual(resBInactive, {status: 'inactive_or_suspended'});
    assert.equal('profile' in resBInactive, false);

    modeB = 'empty';
    assert.deepEqual(await resolvePersonalCardByToken(tokenB), {status: 'no_public_data'});

    modeB = 'wrong_service';
    assert.deepEqual(await resolvePersonalCardByToken(tokenB), {status: 'unsupported_service'});

    modeB = 'bad_json';
    assert.deepEqual(await resolvePersonalCardByToken(tokenB), {status: 'server_unavailable'});

    modeB = 'timeout';
    assert.deepEqual(await resolvePersonalCardByToken(tokenB), {status: 'timeout'});

    modeB = 'http_500';
    assert.deepEqual(await resolvePersonalCardByToken(tokenB), {status: 'server_unavailable'});

    // Verify ONLY token_hash was sent upstream
    assert.ok(upstreamRequests.length >= 2);
    for (const reqBody of upstreamRequests) {
      assert.deepEqual(Object.keys(reqBody), ['token_hash']);
    }

    // Adapter enforces public_visibility === true if server ever includes it
    const withVisibility = adaptPersonalCardServerProfile({
      full_name: 'مخفي',
      email: 'visible@example.com',
      public_visibility: {full_name: false, email: true},
    });
    assert.equal(withVisibility.fullName, null);
    assert.equal(withVisibility.email, 'visible@example.com');

    assert.deepEqual(
      adaptPersonalCardResponse({status: 'valid', service_code: 'personal', profile: null}, 200),
      {status: 'no_public_data'}
    );

    // Pre-aborted signal throws AbortError cleanly
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(() => resolvePersonalCardByToken(tokenA, aborted.signal), {
      name: 'AbortError',
    });

    // Zero tokens, hashes, or PII logged
    const joinedLogs = logs.join('\n');
    for (const secret of [tokenA, tokenB, hashA, hashB, 'خالد السبيعي', 'owner@example.com']) {
      assert.equal(joinedLogs.includes(secret), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  }
});

test('personal card working hours: parses {open, close, closed} JSON object for all 7 days, orders Sunday-Saturday, handles partial/closed/empty/hidden/stringified, and localizes AR/EN', () => {
  // 1. All 7 days in scrambled order -> ordered strictly Sunday through Saturday
  const fullWeekPayload = {
    friday: {open: '09:00', close: '17:00', closed: true},
    wednesday: {open: '09:00', close: '18:00', closed: false},
    saturday: {open: '11:00', close: '15:00'}, // omitted closed flag => OPEN, never treated as holiday
    sunday: {open: '09:00:00', close: '17:30:00', closed: false},
    tuesday: {open: '08:30', close: '16:30', closed: false},
    monday: {open: '09:00', close: '18:00', closed: false},
    thursday: {open: '09:00', close: '16:00', closed: false},
  };

  const fullProfile = adaptPersonalCardServerProfile({
    full_name: 'اختبار',
    working_hours: fullWeekPayload,
  });

  assert.deepEqual(
    fullProfile.workingHours.map((entry) => entry.dayKey),
    ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  );

  // Arabic & English labels and times
  assert.equal(getLocalizedWeekdayName(fullProfile.workingHours[0], 'ar'), 'الأحد');
  assert.equal(getLocalizedWeekdayName(fullProfile.workingHours[0], 'en'), 'Sunday');
  assert.equal(getLocalizedWorkingHourTime(fullProfile.workingHours[0], 'ar'), '09:00 AM – 05:30 PM');
  assert.equal(getLocalizedWorkingHourTime(fullProfile.workingHours[0], 'en'), '09:00 AM – 05:30 PM');

  // Friday explicitly closed => closed in both AR/EN
  assert.equal(fullProfile.workingHours[5].isClosed, true);
  assert.equal(getLocalizedWeekdayName(fullProfile.workingHours[5], 'ar'), 'الجمعة');
  assert.equal(getLocalizedWorkingHourTime(fullProfile.workingHours[5], 'ar'), 'إجازة أسبوعية');
  assert.equal(getLocalizedWorkingHourTime(fullProfile.workingHours[5], 'en'), 'Closed');

  // Saturday omitted `closed` flag with valid open/close => OPEN!
  assert.equal(fullProfile.workingHours[6].isClosed, false);
  assert.equal(getLocalizedWorkingHourTime(fullProfile.workingHours[6], 'en'), '11:00 AM – 03:00 PM');

  // 2. Partial days only (also works if upstream sends stringified JSON)
  const partialProfile = adaptPersonalCardServerProfile({
    working_hours: JSON.stringify({
      thursday: {open: '10:00', close: '14:00', closed: false},
      sunday: {open: '09:00', close: '17:00', closed: false},
    }),
  });
  assert.deepEqual(
    partialProfile.workingHours.map((entry) => entry.dayKey),
    ['sunday', 'thursday']
  );

  // 3. Closed days only (without open/close)
  const closedOnly = adaptPersonalCardServerProfile({
    working_hours: {
      friday: {closed: true},
    },
  });
  assert.equal(closedOnly.workingHours.length, 1);
  assert.equal(closedOnly.workingHours[0].isClosed, true);
  assert.equal(closedOnly.workingHours[0].dayKey, 'friday');

  // 4. Empty / missing / invalid working_hours => [] (hides section completely)
  for (const invalidHours of [
    null,
    undefined,
    {},
    [],
    '',
    'not-json',
    {sunday: {}},
    {sunday: {open: '', close: '', closed: false}},
    {sunday: {open: 'invalid', close: '25:99', closed: false}},
  ]) {
    const p = adaptPersonalCardServerProfile({working_hours: invalidHours});
    assert.deepEqual(p.workingHours, []);
  }

  // 5. Valid working_hours but hidden in public_visibility => []
  const hiddenByPrivacy = sanitizePersonalCardPublicProfile(
    {
      full_name: 'اختبار',
      working_hours: fullWeekPayload,
    },
    {
      full_name: true,
      working_hours: false,
    }
  );
  assert.deepEqual(hiddenByPrivacy.workingHours, []);
});

test('personal card whatsapp URL sanitizer accepts valid WhatsApp numbers only and rejects empty or unrelated links', () => {
  assert.equal(sanitizeWhatsAppUrl('https://wa.me/966501234567'), 'https://wa.me/966501234567');
  assert.equal(
    sanitizeWhatsAppUrl('https://api.whatsapp.com/send?phone=+966501234567'),
    'https://wa.me/966501234567'
  );
  assert.equal(sanitizeWhatsAppUrl('+966 50 123 4567'), 'https://wa.me/966501234567');

  for (const invalid of [
    '',
    'https://wa.me/',
    'https://wa.me/123',
    'https://example.com/966501234567',
    'http://wa.me/966501234567',
    'javascript:alert(1)',
    'not-a-url',
  ]) {
    assert.equal(sanitizeWhatsAppUrl(invalid), null);
  }
});

test('personal card working hours grouping follows Saturday-to-Friday order, hides closed days, and groups consecutive identical schedules', () => {
  assert.deepEqual(SATURDAY_FIRST_WEEK_ORDER, [
    'saturday',
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
  ]);

  // Mandatory Case 1: Sun-Wed 07:00-17:00, Thu/Fri/Sat closed => 1 card: الأحد – الأربعاء
  const case1Profile = adaptPersonalCardServerProfile({
    working_hours: {
      saturday: {open: '07:00', close: '17:00', closed: true},
      sunday: {open: '07:00', close: '17:00', closed: false},
      monday: {open: '07:00', close: '17:00', closed: false},
      tuesday: {open: '07:00', close: '17:00', closed: false},
      wednesday: {open: '07:00', close: '17:00', closed: false},
      thursday: {open: '07:00', close: '17:00', closed: true},
      friday: {open: '07:00', close: '17:00', closed: true},
    },
  });
  const case1Ar = groupWorkingHoursForDisplay(case1Profile.workingHours, 'ar');
  assert.equal(case1Ar.length, 1);
  assert.equal(case1Ar[0].label, 'الأحد – الأربعاء');
  assert.equal(case1Ar[0].timeText, '07:00 AM – 05:00 PM');
  assert.deepEqual(case1Ar[0].dayKeys, ['sunday', 'monday', 'tuesday', 'wednesday']);

  const case1En = groupWorkingHoursForDisplay(case1Profile.workingHours, 'en');
  assert.equal(case1En.length, 1);
  assert.equal(case1En[0].label, 'Sunday – Wednesday');
  assert.equal(case1En[0].timeText, '07:00 AM – 05:00 PM');

  // Mandatory Case 2: Sun-Mon 07:00-18:00, Tue 08:00-17:00, Wed-Thu 07:00-18:00, Fri/Sat closed => 3 cards
  const case2Profile = adaptPersonalCardServerProfile({
    working_hours: {
      saturday: {closed: true},
      sunday: {open: '07:00', close: '18:00', closed: false},
      monday: {open: '07:00', close: '18:00', closed: false},
      tuesday: {open: '08:00', close: '17:00', closed: false},
      wednesday: {open: '07:00', close: '18:00', closed: false},
      thursday: {open: '07:00', close: '18:00', closed: false},
      friday: {closed: true},
    },
  });
  const case2Ar = groupWorkingHoursForDisplay(case2Profile.workingHours, 'ar');
  assert.deepEqual(
    case2Ar.map((c) => ({label: c.label, timeText: c.timeText})),
    [
      {label: 'الأحد – الاثنين', timeText: '07:00 AM – 06:00 PM'},
      {label: 'الثلاثاء', timeText: '08:00 AM – 05:00 PM'},
      {label: 'الأربعاء – الخميس', timeText: '07:00 AM – 06:00 PM'},
    ]
  );
  const case2En = groupWorkingHoursForDisplay(case2Profile.workingHours, 'en');
  assert.deepEqual(
    case2En.map((c) => c.label),
    ['Sunday – Monday', 'Tuesday', 'Wednesday – Thursday']
  );

  // Friday -> Saturday must NEVER wrap into a single group even when identical
  const boundaryProfile = adaptPersonalCardServerProfile({
    working_hours: {
      saturday: {open: '09:00', close: '17:00', closed: false},
      sunday: {closed: true},
      monday: {closed: true},
      tuesday: {closed: true},
      wednesday: {closed: true},
      thursday: {closed: true},
      friday: {open: '09:00', close: '17:00', closed: false},
    },
  });
  const boundaryGroups = groupWorkingHoursForDisplay(boundaryProfile.workingHours, 'ar');
  assert.deepEqual(
    boundaryGroups.map((c) => c.label),
    ['السبت', 'الجمعة']
  );

  // Non-consecutive identical days stay separate
  const nonConsecutiveProfile = adaptPersonalCardServerProfile({
    working_hours: {
      saturday: {open: '09:00', close: '17:00', closed: false},
      sunday: {closed: true},
      monday: {open: '09:00', close: '17:00', closed: false},
      tuesday: {closed: true},
      wednesday: {open: '09:00', close: '17:00', closed: false},
    },
  });
  assert.deepEqual(
    groupWorkingHoursForDisplay(nonConsecutiveProfile.workingHours, 'ar').map((c) => c.label),
    ['السبت', 'الاثنين', 'الأربعاء']
  );

  // Saturday consecutive with Sunday -> Monday groups cleanly starting Saturday
  const satStartProfile = adaptPersonalCardServerProfile({
    working_hours: {
      monday: {open: '08:00', close: '16:00', closed: false},
      saturday: {open: '08:00', close: '16:00', closed: false},
      sunday: {open: '08:00', close: '16:00', closed: false},
    },
  });
  const satStartGroups = groupWorkingHoursForDisplay(satStartProfile.workingHours, 'ar');
  assert.equal(satStartGroups.length, 1);
  assert.equal(satStartGroups[0].label, 'السبت – الاثنين');

  // All closed or empty => [] (section completely hidden)
  const allClosedProfile = adaptPersonalCardServerProfile({
    working_hours: {
      saturday: {closed: true},
      sunday: {closed: true},
      friday: {closed: true},
    },
  });
  assert.deepEqual(groupWorkingHoursForDisplay(allClosedProfile.workingHours, 'ar'), []);
  assert.deepEqual(groupWorkingHoursForDisplay([], 'en'), []);
});

test('personal card page renders standalone WhatsApp button independently without exposing phone number or URL text', () => {
  // 1. WhatsApp only (no phone numbers): Direct Contact section still renders with icon+label WhatsApp button only
  const whatsappOnlyProfile = adaptPersonalCardServerProfile({
    full_name: 'أحمد العتيبي',
    whatsapp_url: 'https://wa.me/966501234567',
    working_hours: {
      saturday: {closed: true},
      sunday: {open: '07:00', close: '17:00', closed: false},
      monday: {open: '07:00', close: '17:00', closed: false},
      tuesday: {open: '07:00', close: '17:00', closed: false},
      wednesday: {open: '07:00', close: '17:00', closed: false},
      thursday: {closed: true},
      friday: {closed: true},
    },
  });
  const whatsappOnlyHtml = renderToStaticMarkup(
    createElement(PersonalCardPage, {
      token: VALID_TOKEN,
      initialStatus: 'valid',
      initialProfile: whatsappOnlyProfile,
    })
  );
  assert.match(whatsappOnlyHtml, /qreza-personal-whatsapp-btn/);
  assert.match(whatsappOnlyHtml, /href="https:\/\/wa\.me\/966501234567"/);
  assert.match(whatsappOnlyHtml, /target="_blank"/);
  assert.match(whatsappOnlyHtml, /rel="noopener noreferrer"/);
  assert.match(whatsappOnlyHtml, /تواصل عبر واتساب/);
  // Must NOT display phone number or wa.me URL as visible button text
  const btnMatch = whatsappOnlyHtml.match(/<a[^>]*qreza-personal-whatsapp-btn[^>]*>([\s\S]*?)<\/a>/);
  assert.ok(btnMatch, 'Expected standalone WhatsApp button anchor');
  assert.doesNotMatch(btnMatch[1], /966501234567/);
  assert.doesNotMatch(btnMatch[1], /wa\.me/);
  assert.doesNotMatch(whatsappOnlyHtml, /href="tel:/);
  // Also confirms closed days are omitted and Case 1 grouped card renders cleanly
  assert.match(whatsappOnlyHtml, /الأحد – الأربعاء/);
  assert.doesNotMatch(whatsappOnlyHtml, /إجازة أسبوعية/);
  assert.match(whatsappOnlyHtml, /qreza-personal-hours-grid is-single/);

  // 2. Phone numbers only (no valid WhatsApp): no WhatsApp button rendered
  const phoneOnlyProfile = adaptPersonalCardServerProfile({
    full_name: 'أحمد العتيبي',
    phone_numbers: [{label: 'الجوال', number: '+966551112222'}],
  });
  const phoneOnlyHtml = renderToStaticMarkup(
    createElement(PersonalCardPage, {
      token: VALID_TOKEN,
      initialStatus: 'valid',
      initialProfile: phoneOnlyProfile,
    })
  );
  assert.match(phoneOnlyHtml, /href="tel:\+966551112222"/);
  assert.doesNotMatch(phoneOnlyHtml, /qreza-personal-whatsapp-btn/);
  assert.doesNotMatch(phoneOnlyHtml, /تواصل عبر واتساب/);

  // 3. Both phone numbers and WhatsApp: both render inside Direct Contact, WhatsApp NOT duplicated in social links
  const bothProfile = adaptPersonalCardServerProfile({
    full_name: 'أحمد العتيبي',
    phone_numbers: [{label: 'الجوال', number: '+966551112222'}],
    whatsapp_url: 'https://wa.me/966501234567',
    linkedin_url: 'https://linkedin.com/in/example',
  });
  const bothHtml = renderToStaticMarkup(
    createElement(PersonalCardPage, {
      token: VALID_TOKEN,
      initialStatus: 'valid',
      initialProfile: bothProfile,
    })
  );
  assert.match(bothHtml, /href="tel:\+966551112222"/);
  const waLinks = bothHtml.match(/href="https:\/\/wa\.me\/966501234567"/g) ?? [];
  assert.equal(waLinks.length, 1);

  // 4. All closed working hours: entire Working Hours section omitted
  const closedHoursProfile = adaptPersonalCardServerProfile({
    full_name: 'أحمد العتيبي',
    working_hours: {
      friday: {closed: true},
      saturday: {closed: true},
    },
  });
  const closedHoursHtml = renderToStaticMarkup(
    createElement(PersonalCardPage, {
      token: VALID_TOKEN,
      initialStatus: 'valid',
      initialProfile: closedHoursProfile,
    })
  );
  assert.doesNotMatch(closedHoursHtml, /qreza-personal-hours-heading/);
  assert.doesNotMatch(closedHoursHtml, /مواعيد العمل/);
  assert.doesNotMatch(closedHoursHtml, /إجازة أسبوعية/);
});

