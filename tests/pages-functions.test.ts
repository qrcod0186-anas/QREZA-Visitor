import assert from 'node:assert/strict';
import test from 'node:test';
import type {CfEnv} from '../functions/_lib/carSecurity';
import {
  onRequestOptions as alertOptions,
  onRequestPost as alertPost,
} from '../functions/api/public/car/alert';
import {
  onRequestOptions as resolveOptions,
  onRequestPost as resolvePost,
} from '../functions/api/public/car/resolve';

const VALID_TOKEN = 'OpaqueToken_Test_1234567890';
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

test('alert: validates alertType, other details, and missing Turnstile token', async () => {
  const env: CfEnv = {
    SUPABASE_URL: 'https://example.supabase.co',
    TURNSTILE_SECRET_KEY: 'secret-key',
  };

  const badType = await alertPost({
    request: makePostRequest('/api/public/car/alert', {
      token: VALID_TOKEN,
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

test('alert: rejects failed Turnstile server verification even when client claims turnstile_verified: true', async () => {
  const originalFetch = globalThis.fetch;
  let calledUpstream = 0;

  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes('challenges.cloudflare.com/turnstile')) {
      return new Response(JSON.stringify({success: false}), {status: 200});
    }
    calledUpstream += 1;
    return new Response(JSON.stringify({ok: true}), {status: 200});
  }) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      TURNSTILE_SECRET_KEY: 'secret-key',
    };
    const res = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        alertType: 'blocking_road',
        details: '',
        turnstileToken: 'forged-token',
        turnstile_verified: true,
      }),
      env,
    });

    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), {status: 'security_failed'});
    assert.equal(calledUpstream, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('alert: verifies Turnstile on server then forwards to submit-car-visitor-alert and handles 200 & 429', async () => {
  const originalFetch = globalThis.fetch;
  let supabaseBody: Record<string, unknown> | null = null;
  let upstreamStatus = 200;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target.includes('challenges.cloudflare.com/turnstile')) {
      return new Response(JSON.stringify({success: true}), {status: 200});
    }
    supabaseBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({status: 'ok'}), {status: upstreamStatus});
  }) as typeof fetch;

  try {
    const env: CfEnv = {
      SUPABASE_URL: 'https://example.supabase.co',
      TURNSTILE_SECRET_KEY: 'secret-key',
    };

    const okRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        alertType: 'doors_open',
        details: 'ignored',
        turnstileToken: 'valid-cf-token',
      }),
      env,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), {status: 'alert_success'});
    const forwardedAlert = supabaseBody as Record<string, unknown> | null;
    if (!forwardedAlert) {
      assert.fail('Expected upstream alert body to be captured');
    }
    assert.equal(forwardedAlert.alert_type, 'doors_open');
    assert.equal(forwardedAlert.details, null);
    assert.equal(forwardedAlert.turnstile_verified, undefined);

    upstreamStatus = 429;
    const rateRes = await alertPost({
      request: makePostRequest('/api/public/car/alert', {
        token: VALID_TOKEN,
        alertType: 'doors_open',
        details: '',
        turnstileToken: 'valid-cf-token',
      }),
      env,
    });
    assert.equal(rateRes.status, 429);
    assert.deepEqual(await rateRes.json(), {status: 'rate_limited'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OPTIONS preflight allows Same-Origin and rejects untrusted cross-origin', async () => {
  const okOptions = await resolveOptions({
    request: new Request(`${SAME_ORIGIN}/api/public/car/resolve`, {
      method: 'OPTIONS',
      headers: {Origin: SAME_ORIGIN},
    }),
    env: {},
  });
  assert.equal(okOptions.status, 204);

  const badOptions = await alertOptions({
    request: new Request(`${SAME_ORIGIN}/api/public/car/alert`, {
      method: 'OPTIONS',
      headers: {Origin: 'https://evil.example'},
    }),
    env: {},
  });
  assert.equal(badOptions.status, 403);
});
