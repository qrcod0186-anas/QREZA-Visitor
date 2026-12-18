import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {
  type CfEnv,
  decodeHex64ToBytes,
  hashQrCardTokenHex,
  QR_CARD_TOKEN_REGEX,
  sanitizeDeviceMetadata,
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
  createCarViewSession,
  invalidateCarViewSession,
  resolveCarViewSession,
  submitCarVisitorAlert,
} from '../src/lib/carServiceApi';
import {matchVisitorRoute} from '../src/lib/routeMatcher';
import {collectVisitorDeviceMetadata} from '../src/lib/visitorDeviceMetadata';
import {
  getOrCreateVisitorKey,
  resetInMemoryVisitorKey,
  VISITOR_KEY_REGEX,
  VISITOR_KEY_STORAGE_KEY,
} from '../src/lib/visitorIdentity';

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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
        {sessionToken: created.sessionToken},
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
        {sessionToken: created.sessionToken},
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
        {sessionToken: created.sessionToken},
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
      env: centralEnv,
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {sessionToken: string};

    // Browser 2 (NO cookies from Browser 1) opens expired /v/:sessionToken after 120s -> 410
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 500;
    const browser2ExpiredRes = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
      }),
      env: centralEnv,
    });
    assert.equal(browser2ExpiredRes.status, 410);
    assert.deepEqual(await browser2ExpiredRes.json(), {status: 'session_expired'});

    // Also verify transitional fail-closed when another browser without cookie opens any /v/:sessionToken
    const transitionalOtherBrowser = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: created.sessionToken,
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
      env,
    });
    const jsonA = (await createA.json()) as {sessionToken: string};
    const cookieA = (createA.headers.get('Set-Cookie') || '').split(';')[0];

    // Visitor B session on the exact same car QR token
    Date.now = () => t0 + 10_000;
    const createB = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
        {sessionToken: jsonA.sessionToken},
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
        {sessionToken: jsonB.sessionToken},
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
      env: centralEnv,
    });
    assert.equal(createFail.status, 503);
    assert.deepEqual(await createFail.json(), {status: 'server_unavailable'});

    const viewFail = await sessionViewPost({
      request: makePostRequest('/api/public/car/session/view', {
        sessionToken: 'ValidLengthSessionToken_ForFailureTest_1234',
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
        {sessionToken: created.sessionToken},
        {Cookie: cookiePair}
      ),
      env: envWithOnlyAnon,
    });
    assert.equal(sameIsolateView.status, 200);

    // If a private secret IS configured, SUPABASE_ANON_KEY cannot tamper/match it
    const mismatchView = await sessionViewPost({
      request: makePostRequest(
        '/api/public/car/session/view',
        {sessionToken: created.sessionToken},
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      request: makePostRequest('/api/public/car/session/view', {sessionToken: sessionTok}),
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
    visitor_code: 'QZ-0000000000000000',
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

test('unified visitor code invariants: same visitor keeps code across cards, repeat visits never overwrite code, and matching IP/device never merges distinct visitors', async () => {
  // Mirrors public.register_or_update_car_visitor_device atomic contract
  interface VisitorRow {
    id: string;
    visitor_code: string;
    network_hash: string | null;
    device_metadata: Record<string, string | null> | null;
    card_ids: string[];
  }
  const byKeyHash = new Map<string, VisitorRow>();
  let idSeq = 0;
  const randomCode = () => {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    return `QZ-${Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  };
  const registerVisitor = (
    visitorKeyHash: string,
    networkHash: string | null,
    deviceMetadata: Record<string, string | null> | null,
    cardId: string
  ) => {
    const existing = byKeyHash.get(visitorKeyHash);
    if (existing) {
      if (networkHash) existing.network_hash = networkHash;
      if (deviceMetadata) existing.device_metadata = deviceMetadata;
      existing.card_ids.push(cardId);
      return {id: existing.id, visitor_code: existing.visitor_code};
    }
    idSeq += 1;
    const row: VisitorRow = {
      id: `dev-${idSeq}`,
      visitor_code: randomCode(),
      network_hash: networkHash,
      device_metadata: deviceMetadata,
      card_ids: [cardId],
    };
    byKeyHash.set(visitorKeyHash, row);
    return {id: row.id, visitor_code: row.visitor_code};
  };

  const hashVisitorA = await sha256Hex('visitor-key-A-0123456789abcdef0123456789');
  const hashVisitorB = await sha256Hex('visitor-key-B-0123456789abcdef0123456789');
  const sharedNetworkHash = await sha256Hex('net:203.0.113.10');
  const sharedMeta = {device_type: 'mobile', vendor: 'Apple', model: 'iPhone'};

  // 5. Same visitor across two different cards keeps same id & QZ- code
  const firstCard = registerVisitor(hashVisitorA, sharedNetworkHash, sharedMeta, 'card-1');
  assert.match(firstCard.visitor_code, /^QZ-[0-9A-F]{16}$/);
  const secondCard = registerVisitor(hashVisitorA, sharedNetworkHash, sharedMeta, 'card-2');
  assert.equal(secondCard.id, firstCard.id);
  assert.equal(secondCard.visitor_code, firstCard.visitor_code);

  // 6. Repeat visit with changed metadata/network still preserves original visitor_code
  const repeatVisit = registerVisitor(
    hashVisitorA,
    await sha256Hex('net:198.51.100.7'),
    {device_type: 'mobile', vendor: 'Apple', model: 'iPhone', browser_version: '18.2'},
    'card-2'
  );
  assert.equal(repeatVisit.id, firstCard.id);
  assert.equal(repeatVisit.visitor_code, firstCard.visitor_code);

  // 7. Distinct visitor with identical IP & identical device metadata is NOT merged
  const visitorB = registerVisitor(hashVisitorB, sharedNetworkHash, sharedMeta, 'card-1');
  assert.notEqual(visitorB.id, firstCard.id);
  assert.notEqual(visitorB.visitor_code, firstCard.visitor_code);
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
          visitor_code: 'QZ-SECRET0000000000',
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
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
          visitor_code: 'QZ-SPOOFED12345678',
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
        {sessionToken: s1.sessionToken},
        {Cookie: cookie1}
      ),
      env,
    });
    assert.equal(expiredView.status, 410);
    assert.deepEqual(await expiredView.json(), {status: 'session_expired'});

    const create2 = await sessionCreatePost({
      request: makePostRequest('/api/public/car/session/create', {token: VALID_TOKEN}),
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
      'QZ-SPOOFED12345678',
      'QZ-SECRET0000000000',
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
