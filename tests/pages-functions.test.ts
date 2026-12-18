import assert from 'node:assert/strict';
import test from 'node:test';
import type {CfEnv} from '../functions/_lib/carSecurity';
import {
  CAR_VIEW_SESSION_TTL_MS,
  getCarViewCookieName,
  issueOrResumeCarViewSession,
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
  onRequestOptions as invalidateOptions,
  onRequestPost as invalidatePost,
} from '../functions/api/public/car/session-invalidate';
import {
  invalidateCarViewSession,
  resolveCarVisitorPage,
  submitCarVisitorAlert,
} from '../src/lib/carServiceApi';
import {matchVisitorRoute} from '../src/lib/routeMatcher';
import {
  getOrCreateVisitorKey,
  resetInMemoryVisitorKey,
  VISITOR_KEY_REGEX,
  VISITOR_KEY_STORAGE_KEY,
} from '../src/lib/visitorIdentity';
import {sha256Hex} from '../functions/_lib/carSecurity';

const VALID_TOKEN = 'OpaqueToken_Test_1234567890';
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

test('visitorIdentity 1: localStorage works -> creates >=32-byte key once, saves, and reuses across reloads', () => {
  resetInMemoryVisitorKey();
  const localStorageMock = createMemoryStorage();
  const sessionStorageMock = createMemoryStorage();

  withMockWindow(
    {localStorage: localStorageMock, sessionStorage: sessionStorageMock},
    () => {
      const firstKey = getOrCreateVisitorKey();
      assert.match(firstKey, VISITOR_KEY_REGEX);
      assert.equal(localStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), firstKey);

      const secondKey = getOrCreateVisitorKey();
      assert.equal(secondKey, firstKey);

      // Simulated reload with fresh sessionStorage still reads persisted localStorage key
      withMockWindow(
        {localStorage: localStorageMock, sessionStorage: createMemoryStorage()},
        () => {
          const reloadedKey = getOrCreateVisitorKey();
          assert.equal(reloadedKey, firstKey);
        }
      );
    }
  );
});

test('visitorIdentity 2: accessing window.localStorage getter throws -> falls back to sessionStorage without throwing', () => {
  resetInMemoryVisitorKey();
  const sessionStorageMock = createMemoryStorage();
  const mockWindow = {sessionStorage: sessionStorageMock};
  Object.defineProperty(mockWindow, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: localStorage access denied');
    },
  });

  withMockWindow(mockWindow, () => {
    const key1 = getOrCreateVisitorKey();
    const key2 = getOrCreateVisitorKey();

    assert.match(key1, VISITOR_KEY_REGEX);
    assert.equal(key2, key1);
    assert.equal(sessionStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), key1);
  });
});

test('visitorIdentity 3: localStorage.getItem throws -> falls back to sessionStorage', () => {
  resetInMemoryVisitorKey();
  let setItemCalled = false;
  const brokenReadLocalStorage = {
    getItem() {
      throw new Error('localStorage.getItem blocked');
    },
    setItem() {
      setItemCalled = true;
    },
  };
  const sessionStorageMock = createMemoryStorage();

  const key1 = getOrCreateVisitorKey({
    localStorage: brokenReadLocalStorage,
    sessionStorage: sessionStorageMock,
  });
  const key2 = getOrCreateVisitorKey({
    localStorage: brokenReadLocalStorage,
    sessionStorage: sessionStorageMock,
  });

  assert.match(key1, VISITOR_KEY_REGEX);
  assert.equal(key2, key1);
  assert.equal(setItemCalled, false);
  assert.equal(sessionStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), key1);
});

test('visitorIdentity 4: localStorage.setItem throws -> falls back to sessionStorage', () => {
  resetInMemoryVisitorKey();
  const brokenWriteLocalStorage = {
    getItem() {
      return null;
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const sessionStorageMock = createMemoryStorage();

  const key1 = getOrCreateVisitorKey({
    localStorage: brokenWriteLocalStorage,
    sessionStorage: sessionStorageMock,
  });
  const key2 = getOrCreateVisitorKey({
    localStorage: brokenWriteLocalStorage,
    sessionStorage: sessionStorageMock,
  });

  assert.match(key1, VISITOR_KEY_REGEX);
  assert.equal(key2, key1);
  assert.equal(sessionStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), key1);
});

test('visitorIdentity 5: accessing window.sessionStorage getter throws -> falls back to memory without throwing', () => {
  resetInMemoryVisitorKey();
  const mockWindow = {};
  Object.defineProperty(mockWindow, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: localStorage denied');
    },
  });
  Object.defineProperty(mockWindow, 'sessionStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: sessionStorage denied');
    },
  });

  withMockWindow(mockWindow, () => {
    const key = getOrCreateVisitorKey();
    assert.match(key, VISITOR_KEY_REGEX);
  });
});

test('visitorIdentity 6: both storages unavailable -> reuses in-memory fallback key', () => {
  resetInMemoryVisitorKey();
  const throwingStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };

  const key1 = getOrCreateVisitorKey({
    localStorage: throwingStorage,
    sessionStorage: throwingStorage,
  });
  const key2 = getOrCreateVisitorKey({
    localStorage: null,
    sessionStorage: null,
  });

  assert.match(key1, VISITOR_KEY_REGEX);
  assert.equal(key2, key1);
});

test('visitorIdentity 7: localStorage recovers after sessionStorage was used -> promotes same key to localStorage', () => {
  resetInMemoryVisitorKey();
  const sessionStorageMock = createMemoryStorage();

  const unavailableWindow = {sessionStorage: sessionStorageMock};
  Object.defineProperty(unavailableWindow, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError');
    },
  });

  let sessionKey = '';
  withMockWindow(unavailableWindow, () => {
    sessionKey = getOrCreateVisitorKey();
  });
  assert.match(sessionKey, VISITOR_KEY_REGEX);
  assert.equal(sessionStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), sessionKey);

  const recoveredLocalStorage = createMemoryStorage();
  withMockWindow(
    {localStorage: recoveredLocalStorage, sessionStorage: sessionStorageMock},
    () => {
      const promotedKey = getOrCreateVisitorKey();
      assert.equal(promotedKey, sessionKey);
      assert.equal(recoveredLocalStorage.getItem(VISITOR_KEY_STORAGE_KEY), sessionKey);
    }
  );
});

test('visitorIdentity 8: invalid stored key is rejected and replaced with a new secure key', () => {
  resetInMemoryVisitorKey();
  const localStorageMock = createMemoryStorage();
  const sessionStorageMock = createMemoryStorage();
  localStorageMock.setItem(VISITOR_KEY_STORAGE_KEY, 'weak!invalid');
  sessionStorageMock.setItem(VISITOR_KEY_STORAGE_KEY, 'short');

  const key = getOrCreateVisitorKey({
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
  });

  assert.match(key, VISITOR_KEY_REGEX);
  assert.notEqual(key, 'weak!invalid');
  assert.notEqual(key, 'short');
  assert.equal(localStorageMock.getItem(VISITOR_KEY_STORAGE_KEY), key);
});

test('visitorIdentity 9: crypto.getRandomValues unavailable or throws -> throws error without calling Math.random', () => {
  resetInMemoryVisitorKey();
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const originalMathRandom = Math.random;
  let mathRandomCalls = 0;

  Math.random = () => {
    mathRandomCalls += 1;
    return originalMathRandom();
  };

  try {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    assert.throws(
      () =>
        getOrCreateVisitorKey({
          localStorage: createMemoryStorage(),
          sessionStorage: createMemoryStorage(),
        }),
      /Secure cryptographic random generator is unavailable/
    );

    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        getRandomValues() {
          throw new Error('Entropy source unavailable');
        },
      },
    });
    assert.throws(
      () =>
        getOrCreateVisitorKey({
          localStorage: createMemoryStorage(),
          sessionStorage: createMemoryStorage(),
        }),
      /Entropy source unavailable/
    );

    assert.equal(mathRandomCalls, 0);
  } finally {
    Math.random = originalMathRandom;
    if (cryptoDescriptor) {
      Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).crypto;
    }
  }
});

test('resolve: rejects malformed token with 404 invalid_or_not_found', async () => {
  const res = await resolvePost({
    request: makePostRequest('/api/public/car/resolve', {token: 'short'}),
    env: {},
  });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), {status: 'invalid_or_not_found'});
});

test('resolve: rejects non-object JSON payload cleanly', async () => {
  const res = await resolvePost({
    request: makePostRequest('/api/public/car/resolve', ['not-an-object']),
    env: {},
  });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), {status: 'invalid_or_not_found'});
});

test('resolve: rejects untrusted cross-origin Origin without ALLOWED_ORIGINS', async () => {
  const res = await resolvePost({
    request: makePostRequest(
      '/api/public/car/resolve',
      {token: VALID_TOKEN},
      {Origin: 'https://untrusted.example'}
    ),
    env: {},
  });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), {status: 'forbidden'});
});

test('resolve: returns 503 server_unavailable when Supabase URL is not configured', async () => {
  const res = await resolvePost({
    request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
    env: {},
  });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), {status: 'server_unavailable'});
});

test('resolve: hashes token with SHA-256 and sanitizes public payload without leaking phone without consent', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        status: 'valid',
        ownerDisplayName: 'أنس',
        owner_id: 'internal-owner-uuid',
        qr_token_hash: 'internal-hash',
        vehicle: {label: 'تويوتا كامري', color: 'أبيض', plateHint: 'أ ب ج 1234'},
        contact: {phoneAllowed: false, phoneE164: '+966500000000'},
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}}
    );
  }) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
    };
    const res = await resolvePost({
      request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
    });

    assert.equal(res.status, 200);
    const forwardedBody = capturedBody as Record<string, unknown> | null;
    if (!forwardedBody) {
      assert.fail('Expected upstream fetch body to be captured');
    }
    assert.equal(typeof forwardedBody.token_hash, 'string');
    assert.equal((forwardedBody.token_hash as string).length, 64);
    assert.equal(forwardedBody.token, undefined);

    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(json.status, 'valid');
    assert.equal(json.ownerDisplayName, 'أنس');
    assert.equal(json.owner_id, undefined);
    assert.equal(json.qr_token_hash, undefined);
    assert.deepEqual(json.contact, {phoneAllowed: false, phoneE164: null});

    const viewSession = json.viewSession as Record<string, unknown> | undefined;
    assert.ok(viewSession);
    assert.equal(typeof viewSession.token, 'string');
    assert.equal(typeof viewSession.sessionId, 'string');
    assert.equal(
      Number(viewSession.expiresAt) - Number(viewSession.issuedAt),
      CAR_VIEW_SESSION_TTL_MS
    );
    assert.equal(
      res.headers.get('Cache-Control'),
      'no-store, no-cache, must-revalidate, private'
    );
    assert.equal(res.headers.get('Pragma'), 'no-cache');
    assert.equal(res.headers.get('Expires'), '0');
    const setCookie = res.headers.get('Set-Cookie') || '';
    assert.match(setCookie, /qreza_cv_[a-f0-9]{12}=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resolve: maps Supabase 404/403/500 responses safely', async () => {
  const originalFetch = globalThis.fetch;
  const env: CfEnv = {SUPABASE_URL: 'https://example.supabase.co'};

  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({status: 'visitor_blocked'}), {
        status: 403,
      })) as typeof fetch;
    const blocked = await resolvePost({
      request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
    });
    assert.equal(blocked.status, 403);
    assert.deepEqual(await blocked.json(), {status: 'visitor_blocked'});

    globalThis.fetch = (async () => new Response('boom', {status: 500})) as typeof fetch;
    const errRes = await resolvePost({
      request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
    });
    assert.equal(errRes.status, 503);
    assert.deepEqual(await errRes.json(), {status: 'server_unavailable'});

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({code: 'NOT_FOUND', message: 'Requested function was not found'}),
        {status: 404}
      )) as typeof fetch;
    const missingFnRes = await resolvePost({
      request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
    });
    assert.equal(missingFnRes.status, 503);
    assert.deepEqual(await missingFnRes.json(), {status: 'server_unavailable'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('alert: rejects missing/invalid visitor_key, invalid alertType, invalid other details, and missing Turnstile token', async () => {
  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
  };

  const missingVisitorKey = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: '',
      alertType: 'lights_on',
      details: '',
      turnstileToken: 'cf-token',
    }),
    env,
  });
  assert.equal(missingVisitorKey.status, 400);
  assert.deepEqual(await missingVisitorKey.json(), {status: 'invalid_request'});

  const shortVisitorKey = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: 'too-short',
      alertType: 'lights_on',
      details: '',
      turnstileToken: 'cf-token',
    }),
    env,
  });
  assert.equal(shortVisitorKey.status, 400);

  const badType = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      alertType: 'invalid_enum',
      details: '',
      turnstileToken: 'cf-token',
    }),
    env,
  });
  assert.equal(badType.status, 400);

  const emptyOther = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      alertType: 'other',
      details: '   ',
      turnstileToken: 'cf-token',
    }),
    env,
  });
  assert.equal(emptyOther.status, 400);
  assert.deepEqual(await emptyOther.json(), {status: 'invalid_details'});

  const tooLongOther = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      alertType: 'other',
      details: 'a'.repeat(1001),
      turnstileToken: 'cf-token',
    }),
    env,
  });
  assert.equal(tooLongOther.status, 400);

  const missingTurnstile = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      alertType: 'lights_on',
      details: '',
      turnstileToken: '',
      turnstile_verified: true,
    }),
    env,
  });
  assert.equal(missingTurnstile.status, 400);
  assert.deepEqual(await missingTurnstile.json(), {status: 'security_failed'});
});

test('alert: forwards exact 5 Supabase fields without double Turnstile verification and without spoofing Origin', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const logCalls: string[] = [];

  console.log = (...args: unknown[]) => logCalls.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => logCalls.push(args.map(String).join(' '));

  let turnstileSiteVerifyCalls = 0;
  let supabaseCalls = 0;
  let capturedSupabaseBody: Record<string, unknown> | null = null;
  let capturedSupabaseHeaders: Record<string, string> | null = null;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.includes('challenges.cloudflare.com/turnstile')) {
      turnstileSiteVerifyCalls += 1;
      return new Response(JSON.stringify({success: true}), {status: 200});
    }
    supabaseCalls += 1;
    capturedSupabaseBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    capturedSupabaseHeaders = (init?.headers || {}) as Record<string, string>;
    return new Response(JSON.stringify({status: 'ok'}), {status: 200});
  }) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key',
      TURNSTILE_SECRET_KEY: 'should-not-be-used-here',
      CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    };

    const tokenHash = await sha256Hex(VALID_TOKEN);
    const issued = await issueOrResumeCarViewSession(
      makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
      tokenHash
    );
    if (!issued.ok) {
      assert.fail('Expected active view session to be issued');
    }

    const res = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        visitorKey: VALID_VISITOR_KEY,
        viewSessionToken: issued.signedToken,
        alertType: 'other',
        details: 'ملاحظة مهمة',
        turnstileToken: 'browser-cf-token',
        turnstile_verified: true,
      }),
      env,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {status: 'alert_success'});
    assert.equal(turnstileSiteVerifyCalls, 0);
    assert.equal(supabaseCalls, 1);

    const sent = capturedSupabaseBody as Record<string, unknown> | null;
    if (!sent) {
      assert.fail('Expected upstream body to be captured');
    }

    assert.deepEqual(Object.keys(sent).sort(), [
      'alert_type',
      'card_token',
      'custom_details',
      'turnstile_token',
      'visitor_key',
    ]);
    assert.equal(sent.card_token, VALID_TOKEN);
    assert.equal(sent.visitor_key, VALID_VISITOR_KEY);
    assert.equal(sent.alert_type, 'other');
    assert.equal(sent.custom_details, 'ملاحظة مهمة');
    assert.equal(sent.turnstile_token, 'browser-cf-token');
    assert.equal(sent.token_hash, undefined);
    assert.equal(sent.details, undefined);
    assert.equal(sent.turnstile_verified, undefined);

    const headersSent = capturedSupabaseHeaders as Record<string, string> | null;
    assert.equal(headersSent?.Origin, undefined);
    assert.equal(headersSent?.origin, undefined);

    const combinedLogs = logCalls.join('\n');
    assert.equal(combinedLogs.includes(VALID_TOKEN), false);
    assert.equal(combinedLogs.includes(VALID_VISITOR_KEY), false);
    assert.equal(combinedLogs.includes(issued.signedToken), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
  }
});

test('alert: maps rate_limited, duplicate_cooldown with retry_after_seconds, blocked_visitor, security_failed, and rejects unconfirmed 200 responses', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamResponseFactory: () => Response = () =>
    new Response(JSON.stringify({status: 'ok'}), {status: 200});

  globalThis.fetch = (async () => upstreamResponseFactory()) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    };

    const tokenHash = await sha256Hex(VALID_TOKEN);
    const issued = await issueOrResumeCarViewSession(
      makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
      tokenHash
    );
    if (!issued.ok) {
      assert.fail('Expected active view session to be issued');
    }

    const basePayload = {
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      viewSessionToken: issued.signedToken,
      alertType: 'doors_open',
      details: '',
      turnstileToken: 'valid-cf-token',
    };

    upstreamResponseFactory = () =>
      new Response(
        JSON.stringify({status: 'rate_limited', retry_after_seconds: 1200}),
        {status: 429}
      );
    const rateRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(rateRes.status, 429);
    assert.deepEqual(await rateRes.json(), {
      status: 'rate_limited',
      retry_after_seconds: 1200,
    });

    upstreamResponseFactory = () =>
      new Response(
        JSON.stringify({status: 'duplicate_cooldown', retry_after_seconds: 1800}),
        {status: 429}
      );
    const dupRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(dupRes.status, 429);
    assert.deepEqual(await dupRes.json(), {
      status: 'duplicate_cooldown',
      retry_after_seconds: 1800,
    });

    upstreamResponseFactory = () =>
      new Response(JSON.stringify({status: 'blocked'}), {status: 403});
    const blockedRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(blockedRes.status, 403);
    assert.deepEqual(await blockedRes.json(), {status: 'blocked_visitor'});

    upstreamResponseFactory = () =>
      new Response(JSON.stringify({status: 'security_failed'}), {status: 403});
    const secRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(secRes.status, 403);
    assert.deepEqual(await secRes.json(), {status: 'security_failed'});

    // Non-confirmed 200 payloads must NOT be treated as alert_success
    upstreamResponseFactory = () =>
      new Response(JSON.stringify({ok: false, error: 'insert_failed'}), {status: 200});
    const fakeSuccessRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(fakeSuccessRes.status, 503);
    assert.deepEqual(await fakeSuccessRes.json(), {status: 'server_unavailable'});

    upstreamResponseFactory = () => new Response('not-json', {status: 200});
    const nonJsonRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', basePayload),
      env,
    });
    assert.equal(nonJsonRes.status, 503);
    assert.deepEqual(await nonJsonRes.json(), {status: 'server_unavailable'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('viewSession: resumes same 120s deadline on refresh without extending, and blocks expired or invalidated cookie with 410 session_expired', async () => {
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

    const firstRes = await resolvePost({
      request: makePostRequest('/api/public/car/resolve', {token: VALID_TOKEN}),
      env,
    });
    assert.equal(firstRes.status, 200);
    const firstJson = (await firstRes.json()) as {
      viewSession: {token: string; sessionId: string; issuedAt: number; expiresAt: number};
    };
    const setCookie = firstRes.headers.get('Set-Cookie') || '';
    const cookiePair = setCookie.split(';')[0];
    assert.ok(cookiePair.startsWith('qreza_cv_'));

    // Refresh 45s later -> resumes SAME expiresAt (does not reset 120s)
    Date.now = () => t0 + 45_000;
    const refreshRes = await resolvePost({
      request: makePostRequest(
        '/api/public/car/resolve',
        {token: VALID_TOKEN},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(refreshRes.status, 200);
    assert.equal(refreshRes.headers.get('Set-Cookie'), null);
    const refreshJson = (await refreshRes.json()) as {
      viewSession: {sessionId: string; issuedAt: number; expiresAt: number};
    };
    assert.equal(refreshJson.viewSession.sessionId, firstJson.viewSession.sessionId);
    assert.equal(refreshJson.viewSession.expiresAt, firstJson.viewSession.expiresAt);
    assert.equal(supabaseCalls, 2);

    // Refresh at t0 + 120_001 -> rejected immediately with 410 without touching Supabase
    Date.now = () => t0 + CAR_VIEW_SESSION_TTL_MS + 1;
    const expiredResolveRes = await resolvePost({
      request: makePostRequest(
        '/api/public/car/resolve',
        {token: VALID_TOKEN},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(expiredResolveRes.status, 410);
    assert.deepEqual(await expiredResolveRes.json(), {status: 'session_expired'});
    assert.equal(supabaseCalls, 2);

    // Alert after expiry is rejected with 410 without calling Supabase
    const expiredAlertRes = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          token: VALID_TOKEN,
          visitorKey: VALID_VISITOR_KEY,
          viewSessionToken: firstJson.viewSession.token,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'cf-token',
        },
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(expiredAlertRes.status, 410);
    assert.deepEqual(await expiredAlertRes.json(), {status: 'session_expired'});
    assert.equal(supabaseCalls, 2);

    // Invalidation marks session cookie revoked even before 120s elapses
    Date.now = () => t0 + 10_000;
    const invRes = await invalidatePost({
      request: makePostRequest(
        '/api/public/car/session-invalidate',
        {token: VALID_TOKEN, viewSessionToken: firstJson.viewSession.token},
        {Cookie: cookiePair}
      ),
      env,
    });
    assert.equal(invRes.status, 200);
    assert.deepEqual(await invRes.json(), {status: 'session_expired'});
    const revokedCookiePair = (invRes.headers.get('Set-Cookie') || '').split(';')[0];
    assert.ok(revokedCookiePair.startsWith(`${getCarViewCookieName(await sha256Hex(VALID_TOKEN))}=`));

    const afterRevokeResolve = await resolvePost({
      request: makePostRequest(
        '/api/public/car/resolve',
        {token: VALID_TOKEN},
        {Cookie: revokedCookiePair}
      ),
      env,
    });
    assert.equal(afterRevokeResolve.status, 410);
    assert.deepEqual(await afterRevokeResolve.json(), {status: 'session_expired'});

    const afterRevokeAlert = await alertPost({
      request: makePostRequest(
        '/api/public/car/alert',
        {
          token: VALID_TOKEN,
          visitorKey: VALID_VISITOR_KEY,
          viewSessionToken: firstJson.viewSession.token,
          alertType: 'lights_on',
          details: '',
          turnstileToken: 'cf-token',
        },
        {Cookie: revokedCookiePair}
      ),
      env,
    });
    assert.equal(afterRevokeAlert.status, 410);
    assert.deepEqual(await afterRevokeAlert.json(), {status: 'session_expired'});
    assert.equal(supabaseCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
});

test('alert: rejects missing viewSessionToken and cross-token viewSessionToken with 410 session_expired', async () => {
  const originalFetch = globalThis.fetch;
  let supabaseCalls = 0;
  globalThis.fetch = (async () => {
    supabaseCalls += 1;
    return new Response(JSON.stringify({status: 'ok'}), {status: 200});
  }) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      CAR_VIEW_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    };

    const missingSessionRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        visitorKey: VALID_VISITOR_KEY,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-token',
      }),
      env,
    });
    assert.equal(missingSessionRes.status, 410);
    assert.deepEqual(await missingSessionRes.json(), {status: 'session_expired'});

    const otherToken = 'DifferentOpaqueToken_9876543210';
    const otherHash = await sha256Hex(otherToken);
    const otherSession = await issueOrResumeCarViewSession(
      makePostRequest('/api/public/car/resolve', {token: otherToken}),
      env,
      otherHash
    );
    if (!otherSession.ok) {
      assert.fail('Expected session for otherToken');
    }

    const mismatchedRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        visitorKey: VALID_VISITOR_KEY,
        viewSessionToken: otherSession.signedToken,
        alertType: 'lights_on',
        details: '',
        turnstileToken: 'cf-token',
      }),
      env,
    });
    assert.equal(mismatchedRes.status, 410);
    assert.deepEqual(await mismatchedRes.json(), {status: 'session_expired'});
    assert.equal(supabaseCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('client API: resolveCarVisitorPage, submitCarVisitorAlert, and invalidateCarViewSession handle 410 session_expired cleanly', async () => {
  const originalFetch = globalThis.fetch;
  let capturedClientBody: Record<string, unknown> | null = null;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(JSON.stringify({status: 'session_expired'}), {
        status: 410,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    const expiredResolve = await resolveCarVisitorPage(VALID_TOKEN);
    assert.deepEqual(expiredResolve, {status: 'session_expired'});
    assert.equal(capturedUrl, '/api/public/car/resolve');
    assert.equal(capturedInit?.credentials, 'same-origin');
    assert.equal(capturedInit?.cache, 'no-store');

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedClientBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({status: 'duplicate_cooldown', retry_after_seconds: 900}),
        {status: 429, headers: {'Content-Type': 'application/json'}}
      );
    }) as typeof fetch;

    const result = await submitCarVisitorAlert({
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      viewSessionToken: 'signed.view.session',
      alertType: 'blocking_road',
      details: 'ignored',
      turnstileToken: 'cf-token-123',
    });

    assert.deepEqual(result, {
      status: 'duplicate_cooldown',
      retryAfterSeconds: 900,
    });
    const sent = capturedClientBody as Record<string, unknown> | null;
    assert.equal(sent?.token, VALID_TOKEN);
    assert.equal(sent?.visitorKey, VALID_VISITOR_KEY);
    assert.equal(sent?.viewSessionToken, 'signed.view.session');
    assert.equal(sent?.details, '');
    assert.equal(sent?.turnstileToken, 'cf-token-123');

    const emptySessionResult = await submitCarVisitorAlert({
      token: VALID_TOKEN,
      visitorKey: VALID_VISITOR_KEY,
      viewSessionToken: '',
      alertType: 'lights_on',
      details: '',
      turnstileToken: 'cf-token-123',
    });
    assert.deepEqual(emptySessionResult, {status: 'session_expired'});

    await invalidateCarViewSession(VALID_TOKEN, 'signed.view.session');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('routeMatcher: matches homepage, /q/:token, and unknown paths accurately', () => {
  assert.deepEqual(matchVisitorRoute('/'), {kind: 'home'});
  assert.deepEqual(matchVisitorRoute('///'), {kind: 'home'});
  assert.deepEqual(matchVisitorRoute(`/q/${VALID_TOKEN}`), {
    kind: 'qr',
    token: VALID_TOKEN,
  });
  assert.deepEqual(matchVisitorRoute('/unknown/path'), {kind: 'not_found'});
});

test('OPTIONS preflight allows Same-Origin and rejects untrusted cross-origin', async () => {
  for (const [path, handler] of [
    ['/api/public/car/resolve', resolveOptions],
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
