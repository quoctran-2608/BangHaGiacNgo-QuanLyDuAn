import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response as ExpressResponse } from 'express';
import {
  createLunarStatusHandler,
  DEFAULT_LUNAR_WORKER_HEALTH_URL,
  LunarStatusProxyService,
  validateUpstreamHealthUrl,
  validateWorkerHealthPayload,
} from './lunarStatusProxy.js';

function makeValidHealthBody(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    service: 'tbhgn-notifier-worker',
    version: '2.0.0',
    schedulerConfigured: true,
    enabled: true,
    timezone: 'Asia/Ho_Chi_Minh',
    reminderDays: [14, 28],
    scheduleWindowVN: '07:00-12:00',
    includeLeapMonths: true,
    ...overrides,
  };
}

function makeMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = null;

  const res = {
    setHeader(key: string, value: string) {
      headers[key.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
  } as unknown as ExpressResponse;

  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    get body() {
      return jsonBody as Record<string, unknown>;
    },
  };
}

test('SSRF protection: validateUpstreamHealthUrl allows only fixed HTTPS workers.dev /health', () => {
  assert.equal(
    validateUpstreamHealthUrl(DEFAULT_LUNAR_WORKER_HEALTH_URL),
    DEFAULT_LUNAR_WORKER_HEALTH_URL
  );

  const rejected = [
    'http://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/health',
    'https://127.0.0.1/health',
    'https://localhost:3000/health',
    'https://169.254.169.254/latest/meta-data/',
    'https://evil.example.com/health',
    'https://user:pass@tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/health',
    'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/internal/test-send',
  ];

  for (const url of rejected) {
    assert.throws(() => validateUpstreamHealthUrl(url), `Should reject ${url}`);
  }
});

test('Zero secret exposure: validateWorkerHealthPayload whitelists fields and strips extra secrets', () => {
  const rawWithSecrets = {
    ...makeValidHealthBody(),
    botToken: '123456:SUPER_SECRET_BOT_TOKEN',
    chatId: '-1001234567890',
    hmacSecret: 'super-secret-hmac',
    internalDebug: { ip: '10.0.0.1' },
  };

  const clean = validateWorkerHealthPayload(rawWithSecrets);
  assert.ok(clean);
  assert.deepEqual(Object.keys(clean).sort(), [
    'enabled',
    'includeLeapMonths',
    'ok',
    'reminderDays',
    'scheduleWindowVN',
    'schedulerConfigured',
    'service',
    'timezone',
    'version',
  ]);
  assert.equal('botToken' in clean, false);
  assert.equal('chatId' in clean, false);
  assert.equal('hmacSecret' in clean, false);

  // Reject invalid payloads
  assert.equal(validateWorkerHealthPayload(null), null);
  assert.equal(validateWorkerHealthPayload({ ...makeValidHealthBody(), ok: false }), null);
  assert.equal(
    validateWorkerHealthPayload({ ...makeValidHealthBody(), service: 'zoom-su-phu-giang' }),
    null
  );
  assert.equal(
    validateWorkerHealthPayload({ ...makeValidHealthBody(), timezone: 'UTC' }),
    null
  );
  assert.equal(
    validateWorkerHealthPayload({ ...makeValidHealthBody(), scheduleWindowVN: 'bad-window' }),
    null
  );
  assert.equal(
    validateWorkerHealthPayload({ ...makeValidHealthBody(), reminderDays: [] }),
    null
  );
});

test('Proxy caches fresh status for 60s, coalesces concurrent requests, and strips client headers', async () => {
  let currentMs = Date.parse('2026-04-12T00:00:00.000Z');
  let fetchCalls = 0;
  let capturedInit: RequestInit | undefined;

  const mockFetch: typeof fetch = async (_input, init) => {
    fetchCalls += 1;
    capturedInit = init;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(JSON.stringify(makeValidHealthBody()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const service = new LunarStatusProxyService({
    fetchImpl: mockFetch,
    now: () => currentMs,
    cacheTtlMs: 60_000,
  });

  // Single-flight coalescing across 3 concurrent calls
  const [r1, r2, r3] = await Promise.all([
    service.getStatus(),
    service.getStatus(),
    service.getStatus(),
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(r1.freshness, 'fresh');
  assert.equal(r2.freshness, 'fresh');
  assert.equal(r3.freshness, 'fresh');
  assert.equal(r1.health?.enabled, true);

  // Outbound fetch sends no Authorization/Cookie and disables redirects
  assert.equal(capturedInit?.redirect, 'error');
  assert.deepEqual(capturedInit?.headers, { Accept: 'application/json' });

  // Cached hit at +30s
  currentMs += 30_000;
  const r4 = await service.getStatus();
  assert.equal(fetchCalls, 1);
  assert.equal(r4.freshness, 'fresh');
  assert.equal(r4.cacheAgeSec, 30);

  // Cache expired at +61s -> triggers new upstream fetch
  currentMs += 31_000;
  const r5 = await service.getStatus();
  assert.equal(fetchCalls, 2);
  assert.equal(r5.freshness, 'fresh');
  assert.equal(r5.cacheAgeSec, 0);
});

test('Proxy maps timeout, HTTP error, invalid JSON, and invalid schema to UNKNOWN when uncached', async () => {
  // 1. Timeout
  const timeoutService = new LunarStatusProxyService({
    upstreamTimeoutMs: 25,
    fetchImpl: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  const timeoutRes = await timeoutService.getStatus();
  assert.equal(timeoutRes.freshness, 'unknown');
  assert.equal(timeoutRes.health, null);
  assert.equal(timeoutRes.reasonCode, 'UPSTREAM_TIMEOUT');

  // 2. HTTP 503
  const httpErrService = new LunarStatusProxyService({
    fetchImpl: async () => new Response('Service Unavailable', { status: 503 }),
  });
  const httpErrRes = await httpErrService.getStatus();
  assert.equal(httpErrRes.freshness, 'unknown');
  assert.equal(httpErrRes.health, null);
  assert.equal(httpErrRes.reasonCode, 'UPSTREAM_HTTP_ERROR');

  // 3. Invalid JSON
  const invalidJsonService = new LunarStatusProxyService({
    fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
  });
  const invalidJsonRes = await invalidJsonService.getStatus();
  assert.equal(invalidJsonRes.freshness, 'unknown');
  assert.equal(invalidJsonRes.reasonCode, 'INVALID_JSON');

  // 4. Invalid schema
  const invalidSchemaService = new LunarStatusProxyService({
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, service: 'other-worker' }), { status: 200 }),
  });
  const invalidSchemaRes = await invalidSchemaService.getStatus();
  assert.equal(invalidSchemaRes.freshness, 'unknown');
  assert.equal(invalidSchemaRes.reasonCode, 'INVALID_SCHEMA');
});

test('Proxy falls back to STALE with verifiedAt on upstream outage, then expires to UNKNOWN after stale window', async () => {
  let currentMs = Date.parse('2026-04-12T00:00:00.000Z');
  let upstreamOk = true;

  const service = new LunarStatusProxyService({
    now: () => currentMs,
    cacheTtlMs: 60_000,
    staleMaxAgeMs: 10 * 60_000,
    failureCooldownMs: 1_000,
    fetchImpl: async () => {
      if (upstreamOk) {
        return new Response(JSON.stringify(makeValidHealthBody()), { status: 200 });
      }
      throw new Error('ECONNRESET');
    },
  });

  // Initial verified fetch
  const first = await service.getStatus();
  assert.equal(first.freshness, 'fresh');
  assert.equal(first.verifiedAt, '2026-04-12T00:00:00.000Z');

  // 2 minutes later, upstream fails -> STALE with preserved verifiedAt
  currentMs += 2 * 60_000;
  upstreamOk = false;
  const stale = await service.getStatus();
  assert.equal(stale.freshness, 'stale');
  assert.equal(stale.verifiedAt, '2026-04-12T00:00:00.000Z');
  assert.equal(stale.health?.enabled, true);
  assert.equal(stale.reasonCode, 'UPSTREAM_NETWORK_ERROR');

  // 15 minutes after initial verification (past 10m staleMaxAgeMs) -> UNKNOWN
  currentMs += 13 * 60_000;
  const expired = await service.getStatus();
  assert.equal(expired.freshness, 'unknown');
  assert.equal(expired.health, null);
  assert.equal(expired.verifiedAt, null);
});

test('Express handler enforces Firebase Bearer Auth (401), sets security headers, and enforces rate limits (429)', async () => {
  let currentMs = Date.parse('2026-04-12T00:00:00.000Z');
  let forwardedAuthSeen = false;

  const handler = createLunarStatusHandler({
    now: () => currentMs,
    maxRequestsPerUidPerWindow: 2,
    maxRequestsPerIpPerWindow: 10,
    verifyFirebaseIdToken: async (token) => {
      if (token === 'valid-id-token') {
        return { uid: 'user_123', email: 'member@example.com' };
      }
      throw new Error('Invalid token');
    },
    fetchImpl: async (_url, init) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs && ('Authorization' in hdrs || 'authorization' in hdrs || 'Cookie' in hdrs)) {
        forwardedAuthSeen = true;
      }
      return new Response(
        JSON.stringify({
          ...makeValidHealthBody(),
          secretLeakAttempt: 'must-be-stripped',
        }),
        { status: 200 }
      );
    },
  });

  // 1. Missing Authorization -> 401
  const missingAuthRes = makeMockRes();
  await handler(
    { headers: {}, ip: '203.0.113.10' } as unknown as Request,
    missingAuthRes.res
  );
  assert.equal(missingAuthRes.statusCode, 401);
  assert.equal(missingAuthRes.headers['cache-control'], 'no-store');
  assert.equal(missingAuthRes.headers['x-content-type-options'], 'nosniff');

  // 2. Invalid Bearer token -> 401
  const invalidAuthRes = makeMockRes();
  await handler(
    {
      headers: { authorization: 'Bearer forged-token' },
      ip: '203.0.113.10',
    } as unknown as Request,
    invalidAuthRes.res
  );
  assert.equal(invalidAuthRes.statusCode, 401);

  // 3. Valid token -> 200, no leaked secrets, no forwarded auth/cookie
  const okRes1 = makeMockRes();
  await handler(
    {
      headers: {
        authorization: 'Bearer valid-id-token',
        cookie: 'session=should-not-forward',
      },
      ip: '203.0.113.10',
    } as unknown as Request,
    okRes1.res
  );
  assert.equal(okRes1.statusCode, 200);
  assert.equal(forwardedAuthSeen, false);
  assert.equal(okRes1.body.freshness, 'fresh');
  assert.equal(
    'secretLeakAttempt' in ((okRes1.body.health as Record<string, unknown>) || {}),
    false
  );

  // 4. Second call within limit -> 200
  const okRes2 = makeMockRes();
  await handler(
    {
      headers: { authorization: 'Bearer valid-id-token' },
      ip: '203.0.113.10',
    } as unknown as Request,
    okRes2.res
  );
  assert.equal(okRes2.statusCode, 200);

  // 5. Third call exceeds per-UID limit -> 429 with Retry-After
  const limitedRes = makeMockRes();
  await handler(
    {
      headers: { authorization: 'Bearer valid-id-token' },
      ip: '203.0.113.10',
    } as unknown as Request,
    limitedRes.res
  );
  assert.equal(limitedRes.statusCode, 429);
  assert.ok(Number(limitedRes.headers['retry-after']) >= 1);

  // After window expires, allowed again
  currentMs += 61_000;
  const okRes3 = makeMockRes();
  await handler(
    {
      headers: { authorization: 'Bearer valid-id-token' },
      ip: '203.0.113.10',
    } as unknown as Request,
    okRes3.res
  );
  assert.equal(okRes3.statusCode, 200);
});
