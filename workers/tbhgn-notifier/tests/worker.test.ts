import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseWorkerConfig,
  type WorkerEnv,
} from '../src/cfTypes.js';
import {
  evaluateLunarReminderSchedule,
  formatLunarReminderMessage,
  type LunarReminderEventPayload,
} from '../src/scheduler.js';
import {
  redactTelegramSecrets,
  sendTelegramReminder,
} from '../src/adapters/telegram.js';
import {
  LunarDeliveryRepository,
  LunarReminderCoordinator,
} from '../src/deliveryStore.js';
import {
  buildDeliveryKey,
  buildHmacCanonicalPayload,
  computeDestinationKey,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  signHmacSha256Hex,
} from '../src/security.js';
import { createWorkerHandler } from '../src/index.js';
import {
  createTestDoBinding,
  NodeSqliteDurableStorage,
} from './sqliteHarness.js';

const FAKE_BOT_TOKEN = '123456789:FAKE_TEST_TOKEN_DO_NOT_USE_IN_PROD';
const FAKE_CHAT_ID = '-1009998887776';
const FAKE_HMAC_SECRET = 'test_hmac_secret_minimum_32_characters_long_001';

function buildBaseEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  const storage = new NodeSqliteDurableStorage(':memory:');
  let env!: WorkerEnv;
  const { namespace } = createTestDoBinding(storage, () => env);
  env = {
    LUNAR_REMINDER_DO: namespace,
    SERVICE_NAME: 'tbhgn-notifier-worker',
    SERVICE_VERSION: '2.0.0-phase2',
    LUNAR_REMINDER_ENABLED: 'true',
    LUNAR_REMINDER_HOUR: '7',
    LUNAR_REMINDER_MINUTE: '0',
    LUNAR_REMINDER_WINDOW_END_HOUR: '12',
    LUNAR_REMINDER_WINDOW_END_MINUTE: '0',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'true',
    TBHGN_APP_URL: 'https://duan.banghadengiacngo.io.vn',
    ADMIN_TEST_SEND_ENABLED: 'false',
    TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN,
    TELEGRAM_CHAT_ID: FAKE_CHAT_ID,
    ADMIN_HMAC_SECRET: FAKE_HMAC_SECRET,
    ...overrides,
  };
  return env;
}

function buildMockTelegramFetch(
  responder: (url: string, init?: RequestInit) => Promise<Response> | Response
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return responder(url, init);
  }) as typeof fetch;
}

// ============================================================================
// 1. SCHEDULER TESTS (Section XI.2)
// ============================================================================

test('Scheduler: lunar days 13, 14, 15, 27, 28, 29 eligibility (March 2026 regular month 1)', () => {
  const config = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'true' });

  // Lunar 2026 Month 1 (Bính Ngọ): 1/1 = 2026-02-17
  // -> 13/1 = 2026-03-01, 14/1 = 2026-03-02, 15/1 = 2026-03-03
  // -> 27/1 = 2026-03-15, 28/1 = 2026-03-16, 29/1 = 2026-03-17
  const d13 = evaluateLunarReminderSchedule(new Date('2026-03-01T07:00:00+07:00'), config);
  assert.equal(d13.lunar.day, 13);
  assert.equal(d13.shouldDispatch, false);
  assert.equal(d13.reason, 'not_reminder_day');

  const d14 = evaluateLunarReminderSchedule(new Date('2026-03-02T07:00:00+07:00'), config);
  assert.equal(d14.lunar.day, 14);
  assert.equal(d14.shouldDispatch, true);
  assert.equal(d14.reason, 'eligible');
  assert.equal(d14.event?.eventId, 'evt_lunar_2026_01_N_14');

  const d15 = evaluateLunarReminderSchedule(new Date('2026-03-03T07:00:00+07:00'), config);
  assert.equal(d15.lunar.day, 15);
  assert.equal(d15.shouldDispatch, false);
  assert.equal(d15.reason, 'not_reminder_day');

  const d27 = evaluateLunarReminderSchedule(new Date('2026-03-15T07:00:00+07:00'), config);
  assert.equal(d27.lunar.day, 27);
  assert.equal(d27.shouldDispatch, false);
  assert.equal(d27.reason, 'not_reminder_day');

  const d28 = evaluateLunarReminderSchedule(new Date('2026-03-16T07:00:00+07:00'), config);
  assert.equal(d28.lunar.day, 28);
  assert.equal(d28.shouldDispatch, true);
  assert.equal(d28.reason, 'eligible');
  assert.equal(d28.event?.eventId, 'evt_lunar_2026_01_N_28');

  const d29 = evaluateLunarReminderSchedule(new Date('2026-03-17T07:00:00+07:00'), config);
  assert.equal(d29.lunar.day, 29);
  assert.equal(d29.shouldDispatch, false);
  assert.equal(d29.reason, 'not_reminder_day');
});

test('Scheduler: time windows (before 07:00, exact 07:00, hourly backup cron, 12:00, after window) & UTC vs UTC+7 crossover', () => {
  const config = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'true' });

  // 2026-03-02 is 14/01/2026 lunar.
  // 2026-03-01T23:59:59.000Z === 2026-03-02 06:59:59 +07:00 (UTC still previous day, VN is 06:59:59)
  const before7 = evaluateLunarReminderSchedule(new Date('2026-03-01T23:59:59.000Z'), config);
  assert.equal(before7.vietnamDateIso, '2026-03-02');
  assert.equal(before7.vietnamTime, '06:59');
  assert.equal(before7.shouldDispatch, false);
  assert.equal(before7.reason, 'before_scheduled_time');

  // 2026-03-02T00:00:00.000Z === 2026-03-02 07:00:00 +07:00 (primary UTC 00:00 / VN 07:00 Cron)
  const exact7 = evaluateLunarReminderSchedule(new Date('2026-03-02T00:00:00.000Z'), config);
  assert.equal(exact7.vietnamDateIso, '2026-03-02');
  assert.equal(exact7.vietnamTime, '07:00');
  assert.equal(exact7.shouldDispatch, true);
  assert.equal(exact7.event?.eventId, 'evt_lunar_2026_01_N_14');
  assert.equal(exact7.event?.scheduledAt, '2026-03-02T07:00:00+07:00');
  assert.equal(exact7.event?.windowExpiresAt, '2026-03-02T12:00:59+07:00');

  // Hourly backup Cron at 08:00 VN (01:00 UTC) -> still eligible for catch-up inside morning window
  const backup8 = evaluateLunarReminderSchedule(new Date('2026-03-02T01:00:00.000Z'), config);
  assert.equal(backup8.vietnamTime, '08:00');
  assert.equal(backup8.shouldDispatch, true);

  // Exact end of window 12:00 VN (05:00 UTC) -> still eligible
  const atWindowEnd = evaluateLunarReminderSchedule(new Date('2026-03-02T05:00:00.000Z'), config);
  assert.equal(atWindowEnd.vietnamTime, '12:00');
  assert.equal(atWindowEnd.shouldDispatch, true);

  // After send window 12:01 VN (05:01 UTC) -> blocked
  const afterWindow = evaluateLunarReminderSchedule(new Date('2026-03-02T05:01:00.000Z'), config);
  assert.equal(afterWindow.vietnamTime, '12:01');
  assert.equal(afterWindow.shouldDispatch, false);
  assert.equal(afterWindow.reason, 'after_send_window');

  // Feature flag disabled -> blocked even on 14th at 07:00 VN
  const disabledConfig = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'false' });
  const disabledEval = evaluateLunarReminderSchedule(new Date('2026-03-02T00:00:00.000Z'), disabledConfig);
  assert.equal(disabledEval.shouldDispatch, false);
  assert.equal(disabledEval.reason, 'disabled');
});

test('Scheduler: leap month enabled vs disabled & no backfill next day', () => {
  // 2025-08-07 is 14/06 (Nhuận) 2025
  const withLeap = parseWorkerConfig({
    LUNAR_REMINDER_ENABLED: 'true',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'true',
  });
  const resWithLeap = evaluateLunarReminderSchedule(new Date('2025-08-07T07:00:00+07:00'), withLeap);
  assert.equal(resWithLeap.shouldDispatch, true);
  assert.equal(resWithLeap.event?.eventId, 'evt_lunar_2025_06_L_14');
  assert.equal(resWithLeap.event?.isLeapMonth, true);

  const formatted = formatLunarReminderMessage(resWithLeap.event!, withLeap.appUrl);
  assert.match(formatted.text, /\(Tháng nhuận\)/);
  assert.equal(formatted.buttonText, '📅 XEM LỊCH ÂM – DƯƠNG');
  assert.equal(formatted.buttonUrl, 'https://duan.banghadengiacngo.io.vn/?view=calendar');

  const withoutLeap = parseWorkerConfig({
    LUNAR_REMINDER_ENABLED: 'true',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'false',
  });
  const resWithoutLeap = evaluateLunarReminderSchedule(new Date('2025-08-07T07:00:00+07:00'), withoutLeap);
  assert.equal(resWithoutLeap.shouldDispatch, false);
  assert.equal(resWithoutLeap.reason, 'leap_month_excluded');

  // Next day (2025-08-08 = 15/06 Nhuận) NEVER backfills missed day 14
  const nextDay = evaluateLunarReminderSchedule(new Date('2025-08-08T07:00:00+07:00'), withLeap);
  assert.equal(nextDay.shouldDispatch, false);
  assert.equal(nextDay.reason, 'not_reminder_day');
});

// ============================================================================
// 2. DURABLE OBJECT REAL-SQLITE TESTS (Section XI.3)
// ============================================================================

test('Durable Object (real SQLite): repeated calls, concurrent requests, and concurrent Cron invocations send strictly once', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    const mockFetch = buildMockTelegramFetch(async () => {
      telegramCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 700 + telegramCalls } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, {
      fetchImpl: mockFetch,
    });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const worker = createWorkerHandler();

    const tickTimeMs = Date.parse('2026-03-02T07:00:00+07:00'); // 14/01/2026 primary 07:00 VN Cron
    const tickDate = new Date(tickTimeMs);

    // Two concurrent Cron invocations at the exact same millisecond
    const [r1, r2] = await Promise.all([
      worker.handleScheduledTick(tickTimeMs, env, tickDate),
      worker.handleScheduledTick(tickTimeMs, env, tickDate),
    ]);

    assert.equal(telegramCalls, 1, 'Concurrent Cron invocations must send strictly 1 Telegram message');
    const outcomes = [r1.outcome, r2.outcome];
    assert.equal(outcomes.filter((o) => o?.action === 'sent').length, 1);
    assert.equal(outcomes.filter((o) => o?.claimReason === 'already_in_flight').length, 1);

    // All remaining hourly Cron runs (08:00, 09:00, 10:00, 11:00, 12:00 VN) MUST NOT duplicate-send
    for (const hour of ['08', '09', '10', '11', '12']) {
      const t = new Date(`2026-03-02T${hour}:00:00+07:00`);
      const res = await worker.handleScheduledTick(t.getTime(), env, t);
      assert.equal(res.outcome?.deliveryStatus, 'sent');
      assert.equal(res.outcome?.claimReason, 'already_sent');
    }
    assert.equal(telegramCalls, 1);
  } finally {
    storage.close();
  }
});

test('Durable Object (real on-disk SQLite): state persists across Worker/DO restart and isolates destinations without storing raw chatId', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-do-restart-'));
  const dbPath = path.join(tmpDir, 'coordinator.sqlite');

  try {
    let telegramCalls = 0;
    const mockFetch = buildMockTelegramFetch(async () => {
      telegramCalls += 1;
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 901 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    // Instance 1: sends event and closes SQLite DB (simulating Worker restart/redeploy)
    const storage1 = new NodeSqliteDurableStorage(dbPath);
    let env1!: WorkerEnv;
    const binding1 = createTestDoBinding(storage1, () => env1, { fetchImpl: mockFetch });
    env1 = buildBaseEnv({ LUNAR_REMINDER_DO: binding1.namespace });
    const worker1 = createWorkerHandler();

    const t0700 = new Date('2026-03-02T07:00:00+07:00');
    const first = await worker1.handleScheduledTick(t0700.getTime(), env1, t0700);
    assert.equal(first.outcome?.deliveryStatus, 'sent');
    assert.equal(first.outcome?.telegramMessageId, 901);
    assert.equal(telegramCalls, 1);

    // Verify raw TELEGRAM_CHAT_ID is NOT stored in plaintext inside SQLite
    const rawRows = storage1.sql.exec<Record<string, unknown>>('SELECT * FROM lunar_deliveries').toArray();
    assert.equal(rawRows.length, 1);
    assert.ok(!JSON.stringify(rawRows).includes(FAKE_CHAT_ID));
    storage1.close();

    // Instance 2: brand new Durable Object + Worker instance reopened on same SQLite DB
    const storage2 = new NodeSqliteDurableStorage(dbPath);
    let env2!: WorkerEnv;
    const binding2 = createTestDoBinding(storage2, () => env2, { fetchImpl: mockFetch });
    env2 = buildBaseEnv({ LUNAR_REMINDER_DO: binding2.namespace });
    const worker2 = createWorkerHandler();

    const t0800 = new Date('2026-03-02T08:00:00+07:00');
    const afterRestart = await worker2.handleScheduledTick(t0800.getTime(), env2, t0800);
    assert.equal(afterRestart.outcome?.deliveryStatus, 'sent');
    assert.equal(afterRestart.outcome?.claimReason, 'already_sent');
    assert.equal(telegramCalls, 1, 'Restarted Worker must NOT resend already-sent event');

    // Different destination chatId (e.g. secret updated from staging -> prod, redeploying DO on same SQLite DB)
    // gets its own deliveryKey and does not collide with the prior destination's `sent` row
    let env3!: WorkerEnv;
    const binding3 = createTestDoBinding(storage2, () => env3, { fetchImpl: mockFetch });
    env3 = buildBaseEnv({
      LUNAR_REMINDER_DO: binding3.namespace,
      TELEGRAM_CHAT_ID: '-1001112223334',
    });
    const t0900 = new Date('2026-03-02T09:00:00+07:00');
    const otherDest = await worker2.handleScheduledTick(t0900.getTime(), env3, t0900);
    assert.equal(otherDest.outcome?.deliveryStatus, 'sent');
    assert.equal(telegramCalls, 2);

    storage2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Durable Object (real SQLite): crash after claim & crash after Telegram 200 before write recover into delivery_unknown without duplicate resend', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    const repo = new LunarDeliveryRepository(storage);
    const config = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'true' });
    const evalRes = evaluateLunarReminderSchedule(new Date('2026-03-02T07:00:00+07:00'), config);
    const event = evalRes.event as LunarReminderEventPayload;
    const destKey = await computeDestinationKey('telegram', FAKE_CHAT_ID);
    const deliveryKey = buildDeliveryKey(event.eventId, 'telegram', destKey);

    // Step 1: Claim succeeds (`status = 'sending'`) -> simulate crash before recordDeliveryOutcome
    // (covers both crash right after claim and crash right after Telegram 200 before DO writes `sent`)
    const t0 = new Date('2026-03-02T07:00:00+07:00');
    const claim1 = repo.claimEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey: destKey,
      now: t0,
      sendingLeaseMs: 30_000,
    });
    assert.equal(claim1.claimed, true);
    assert.equal(claim1.record.status, 'sending');

    // While lease is active (t0 + 10s), another invocation sees `already_in_flight`
    const claimInFlight = repo.claimEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey: destKey,
      now: new Date(t0.getTime() + 10_000),
      sendingLeaseMs: 30_000,
    });
    assert.equal(claimInFlight.claimed, false);
    assert.equal(claimInFlight.reason, 'already_in_flight');

    // After lease expires (t0 + 35s), recovery transitions stale `sending` -> `delivery_unknown`
    // and NEVER blindly retries (preventing duplicate messages after Telegram 200 crash)
    const recovery = repo.claimEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey: destKey,
      now: new Date(t0.getTime() + 35_000),
      sendingLeaseMs: 30_000,
    });
    assert.equal(recovery.claimed, false);
    assert.equal(recovery.reason, 'stale_sending_marked_unknown');
    assert.equal(recovery.record.status, 'delivery_unknown');
    assert.equal(recovery.record.lastErrorCode, 'STALE_SENDING_LEASE_RECOVERED');

    // Subsequent invocations keep `delivery_unknown` and do NOT resend
    const later = repo.claimEventForDelivery({
      deliveryKey,
      event,
      channel: 'telegram',
      destinationKey: destKey,
      now: new Date(t0.getTime() + 600_000),
    });
    assert.equal(later.claimed, false);
    assert.equal(later.reason, 'delivery_unknown_manual_check');
    assert.equal(later.record.status, 'delivery_unknown');
  } finally {
    storage.close();
  }
});

test('Durable Object (real SQLite): bounded retries (429), expired events, delivery_unknown halt, and 400-day retention', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    const mockFetch = buildMockTelegramFetch(async () => {
      telegramCalls += 1;
      const retryAfter = telegramCalls === 1 ? 120 : 60;
      return new Response(
        JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: retryAfter } }),
        { status: 429 }
      );
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, {
      fetchImpl: mockFetch,
      maxAttempts: 3,
    });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const coordinator = new LunarReminderCoordinator({ storage }, env, {
      fetchImpl: mockFetch,
      maxAttempts: 3,
    });

    const config = parseWorkerConfig(env);
    const event = evaluateLunarReminderSchedule(
      new Date('2026-03-02T07:00:00+07:00'),
      config
    ).event!;

    // Attempt 1 at 07:00 -> 429 retry_after=120s -> retry_pending
    const a1 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T07:00:00+07:00'));
    assert.equal(a1.deliveryStatus, 'retry_pending');
    assert.equal(a1.attempts, 1);
    assert.equal(a1.errorCode, 'TELEGRAM_RATE_LIMITED_429');
    assert.equal(telegramCalls, 1);

    // 60s later -> still inside 120s backoff -> skipped
    const duringBackoff = await coordinator.dispatchLunarEvent(
      event,
      new Date('2026-03-02T07:01:00+07:00')
    );
    assert.equal(duringBackoff.claimReason, 'retry_backoff_active');
    assert.equal(telegramCalls, 1);

    // Attempt 2 on next hourly Cron at 08:00 -> 429 -> retry_pending (backoff 300s)
    const a2 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T08:00:00+07:00'));
    assert.equal(a2.deliveryStatus, 'retry_pending');
    assert.equal(a2.attempts, 2);
    assert.equal(telegramCalls, 2);

    // Attempt 3 on next hourly Cron at 09:00 -> 429 -> hits maxAttempts=3 -> terminal `failed`
    const a3 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T09:00:00+07:00'));
    assert.equal(a3.deliveryStatus, 'failed');
    assert.equal(a3.attempts, 3);
    assert.equal(telegramCalls, 3);

    // Attempt 4 at 10:00 -> terminal failed -> NEVER sends again
    const a4 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T10:00:00+07:00'));
    assert.equal(a4.claimReason, 'terminal_failed');
    assert.equal(telegramCalls, 3);

    // Expired event (past windowExpiresAt 12:00:59+07:00) -> marked expired, 0 Telegram calls
    const event28 = evaluateLunarReminderSchedule(
      new Date('2026-03-16T07:00:00+07:00'),
      config
    ).event!;
    const expOutcome = await coordinator.dispatchLunarEvent(
      event28,
      new Date('2026-03-16T12:05:00+07:00')
    );
    assert.equal(expOutcome.deliveryStatus, 'expired');
    assert.equal(telegramCalls, 3);

    // Retention check: records 100 days old are NOT pruned under 400-day policy
    const repo = new LunarDeliveryRepository(storage);
    const prunedEarly = repo.pruneOldRecords(new Date('2026-06-20T00:00:00Z'), 400);
    assert.equal(prunedEarly, 0);
    const prunedAfter400 = repo.pruneOldRecords(new Date('2027-05-01T00:00:00Z'), 400);
    assert.ok(prunedAfter400 >= 2);
  } finally {
    storage.close();
  }
});

test('Durable Object (real SQLite): Telegram timeout and HTTP 5xx transition to delivery_unknown and are NEVER unconditionally retried', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    const timeoutFetch = buildMockTelegramFetch((_url, init) => {
      telegramCalls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Request timed out');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, {
      fetchImpl: timeoutFetch,
      telegramTimeoutMs: 15,
    });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const worker = createWorkerHandler();

    const t0700 = new Date('2026-03-02T07:00:00+07:00');
    const first = await worker.handleScheduledTick(t0700.getTime(), env, t0700);
    assert.equal(first.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(first.outcome?.errorCode, 'TELEGRAM_TIMEOUT_UNKNOWN');
    assert.equal(telegramCalls, 1);

    // Subsequent hourly Cron invocations (08:00, 09:00, 10:00, 11:00, 12:00) MUST NOT blindly retry
    for (const hour of ['08', '09', '10', '11', '12']) {
      const t = new Date(`2026-03-02T${hour}:00:00+07:00`);
      const next = await worker.handleScheduledTick(t.getTime(), env, t);
      assert.equal(next.outcome?.deliveryStatus, 'delivery_unknown');
      assert.equal(next.outcome?.claimReason, 'delivery_unknown_manual_check');
    }
    assert.equal(telegramCalls, 1, 'delivery_unknown must never be unconditionally retried');

    // HTTP 500/502/504 on another lunar reminder day -> delivery_unknown, NEVER auto-retried
    let calls5xx = 0;
    const fetch502 = buildMockTelegramFetch(
      () => {
        calls5xx += 1;
        return new Response('Bad Gateway', { status: 502 });
      }
    );
    let env5xx!: WorkerEnv;
    const binding5xx = createTestDoBinding(storage, () => env5xx, { fetchImpl: fetch502 });
    env5xx = buildBaseEnv({ LUNAR_REMINDER_DO: binding5xx.namespace });

    const t28a = new Date('2026-03-16T07:00:00+07:00');
    const t28b = new Date('2026-03-16T08:00:00+07:00');
    const res502a = await worker.handleScheduledTick(t28a.getTime(), env5xx, t28a);
    const res502b = await worker.handleScheduledTick(t28b.getTime(), env5xx, t28b);
    assert.equal(res502a.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(res502a.outcome?.errorCode, 'TELEGRAM_HTTP_502_UNKNOWN');
    assert.equal(res502b.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(res502b.outcome?.claimReason, 'delivery_unknown_manual_check');
    assert.equal(calls5xx, 1, 'HTTP 5xx ambiguous response must never be auto-retried');
  } finally {
    storage.close();
  }
});

// ============================================================================
// 3. TELEGRAM ADAPTER MOCK HTTP TESTS (Section XI.4)
// ============================================================================

test('Telegram adapter: 200 ok, 429 retry_after, 401, 403, 500, timeout, invalid JSON, and secret redaction', async () => {
  // 200 + ok=true -> verifies sendMessage-only endpoint and inline keyboard button
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  const okRes = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test message',
    buttonText: '📅 XEM LỊCH ÂM – DƯƠNG',
    buttonUrl: 'https://duan.banghadengiacngo.io.vn',
    fetchImpl: buildMockTelegramFetch((url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 4242 } }), {
        status: 200,
      });
    }),
  });
  assert.equal(okRes.outcome, 'sent');
  assert.equal(okRes.telegramMessageId, 4242);
  assert.ok(capturedUrl.endsWith('/sendMessage'));
  assert.ok(!capturedUrl.includes('setWebhook') && !capturedUrl.includes('getUpdates'));
  assert.equal(capturedBody.chat_id, FAKE_CHAT_ID);

  // 429 + retry_after
  const rateRes = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(
      () =>
        new Response(
          JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 45 } }),
          { status: 429 }
        )
    ),
  });
  assert.equal(rateRes.outcome, 'retryable_error');
  assert.equal(rateRes.retryAfterSeconds, 45);
  assert.equal(rateRes.errorCode, 'TELEGRAM_RATE_LIMITED_429');

  // 401 Unauthorized
  const r401 = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('{"ok":false}', { status: 401 })),
  });
  assert.equal(r401.outcome, 'permanent_error');
  assert.equal(r401.errorCode, 'TELEGRAM_HTTP_401');

  // 403 Forbidden
  const r403 = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('{"ok":false}', { status: 403 })),
  });
  assert.equal(r403.outcome, 'permanent_error');
  assert.equal(r403.errorCode, 'TELEGRAM_HTTP_403');

  // 500 Internal Server Error -> delivery_unknown (never blindly retried on non-idempotent POST)
  const r500 = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('Server Error', { status: 500 })),
  });
  assert.equal(r500.outcome, 'delivery_unknown');
  assert.equal(r500.errorCode, 'TELEGRAM_HTTP_500_UNKNOWN');

  // 504 Gateway Timeout -> delivery_unknown
  const r504 = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('Gateway Timeout', { status: 504 })),
  });
  assert.equal(r504.outcome, 'delivery_unknown');
  assert.equal(r504.errorCode, 'TELEGRAM_HTTP_504_UNKNOWN');

  // Timeout (AbortError) -> delivery_unknown
  const rTimeout = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    timeoutMs: 15,
    fetchImpl: buildMockTelegramFetch((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }),
  });
  assert.equal(rTimeout.outcome, 'delivery_unknown');
  assert.equal(rTimeout.errorCode, 'TELEGRAM_TIMEOUT_UNKNOWN');

  // Invalid JSON on 200 -> delivery_unknown
  const rInvalidJson = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('<html>bad gateway</html>', { status: 200 })),
  });
  assert.equal(rInvalidJson.outcome, 'delivery_unknown');
  assert.equal(rInvalidJson.errorCode, 'TELEGRAM_INVALID_JSON_200');

  // Secret redaction
  const leaked = `Failed POST https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage token=${FAKE_BOT_TOKEN}`;
  const safe = redactTelegramSecrets(leaked, FAKE_BOT_TOKEN);
  assert.ok(!safe.includes(FAKE_BOT_TOKEN));
  assert.ok(safe.includes('/bot[REDACTED]/sendMessage'));
});

// ============================================================================
// 4. SECURITY & HTTP ENDPOINT TESTS (Section XI.5)
// ============================================================================

async function buildSignedAdminRequest(params: {
  pathname: string;
  bodyObj: Record<string, unknown>;
  secret: string;
  timestampSeconds: number;
  nonce: string;
  overrideSignature?: string;
}): Promise<Request> {
  const bodyText = JSON.stringify(params.bodyObj);
  const canonical = buildHmacCanonicalPayload({
    timestamp: String(params.timestampSeconds),
    nonce: params.nonce,
    method: 'POST',
    pathname: params.pathname,
    bodyText,
  });
  const sig = params.overrideSignature ?? (await signHmacSha256Hex(params.secret, canonical));
  return new Request(`https://tbhgn-notifier.example${params.pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_TIMESTAMP]: String(params.timestampSeconds),
      [HEADER_NONCE]: params.nonce,
      [HEADER_SIGNATURE]: sig,
    },
    body: bodyText,
  });
}

test('Security: /health & /preview never leak secrets, report 07:00-12:00 window, no public send endpoint, HMAC rejects bad sig / stale ts / nonce replay / chatId override', async () => {
  const fixedNow = new Date('2026-03-02T07:00:00+07:00');
  const nowSec = Math.floor(fixedNow.getTime() / 1000);
  let telegramCalls = 0;

  const mockFetch = buildMockTelegramFetch(() => {
    telegramCalls += 1;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 555 } }), {
      status: 200,
    });
  });

  const env = buildBaseEnv({ ADMIN_TEST_SEND_ENABLED: 'false' });
  const worker = createWorkerHandler({
    nowProvider: () => fixedNow,
    fetchImpl: mockFetch,
  });

  // 1. GET /health exposes strictly minimal metadata, zero secrets, and 07:00-12:00 window
  const healthRes = await worker.fetch(new Request('https://tbhgn-notifier.example/health'), env);
  assert.equal(healthRes.status, 200);
  const healthText = await healthRes.text();
  assert.ok(!healthText.includes(FAKE_BOT_TOKEN));
  assert.ok(!healthText.includes(FAKE_CHAT_ID));
  assert.ok(!healthText.includes(FAKE_HMAC_SECRET));
  assert.ok(!healthText.includes('api.telegram.org'));
  const healthJson = JSON.parse(healthText);
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.service, 'tbhgn-notifier-worker');
  assert.equal(healthJson.schedulerConfigured, true);
  assert.equal(healthJson.scheduleWindowVN, '07:00-12:00');

  // 2. GET /preview works read-only without calling Telegram, leaking secrets, and aligns on 07:00 VN
  const previewRes = await worker.fetch(
    new Request('https://tbhgn-notifier.example/preview?date=2025-08-07&count=4'),
    env
  );
  assert.equal(previewRes.status, 200);
  const previewText = await previewRes.text();
  assert.ok(!previewText.includes(FAKE_BOT_TOKEN));
  assert.ok(!previewText.includes(FAKE_CHAT_ID));
  const previewJson = JSON.parse(previewText);
  assert.equal(previewJson.preview.vietnamTime, '07:00');
  assert.equal(previewJson.preview.scheduleConfig.hourVN, 7);
  assert.equal(previewJson.preview.scheduleConfig.minuteVN, 0);
  assert.equal(previewJson.preview.schedulerDecision.shouldDispatch, true);
  assert.equal(previewJson.preview.schedulerDecision.reason, 'eligible');
  assert.equal(previewJson.preview.upcomingReminders[0].scheduledTimeVN, '07:00');
  assert.equal(telegramCalls, 0);

  // 3. No public send endpoint
  const unauthSend = await worker.fetch(
    new Request('https://tbhgn-notifier.example/admin/test-send', { method: 'POST', body: '{}' }),
    env
  );
  assert.equal(unauthSend.status, 401);

  const randomSend = await worker.fetch(
    new Request('https://tbhgn-notifier.example/send', { method: 'POST', body: '{}' }),
    env
  );
  assert.equal(randomSend.status, 404);

  // 4. Invalid HMAC signature -> 401
  const badSigReq = await buildSignedAdminRequest({
    pathname: '/admin/dry-run',
    bodyObj: {},
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_bad_signature_0001',
    overrideSignature: '0'.repeat(64),
  });
  const badSigRes = await worker.fetch(badSigReq, env);
  assert.equal(badSigRes.status, 401);

  // 5. Expired timestamp (> 300s skew) -> 401
  const staleReq = await buildSignedAdminRequest({
    pathname: '/admin/dry-run',
    bodyObj: {},
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec - 600,
    nonce: 'nonce_stale_timestamp_001',
  });
  const staleRes = await worker.fetch(staleReq, env);
  assert.equal(staleRes.status, 401);

  // 6. Valid HMAC dry-run succeeds once, then replaying same nonce returns 409 NONCE_REPLAYED
  const validDryReq1 = await buildSignedAdminRequest({
    pathname: '/admin/dry-run',
    bodyObj: { nowIso: '2026-03-02T07:00:00+07:00' },
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_unique_replay_0001',
  });
  const dryRes1 = await worker.fetch(validDryReq1, env);
  assert.equal(dryRes1.status, 200);

  const replayReq = await buildSignedAdminRequest({
    pathname: '/admin/dry-run',
    bodyObj: { nowIso: '2026-03-02T07:00:00+07:00' },
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_unique_replay_0001',
  });
  const replayRes = await worker.fetch(replayReq, env);
  assert.equal(replayRes.status, 409);

  // 7. Caller attempting to inject custom chatId or custom text -> 400 FORBIDDEN_OVERRIDE_FIELD
  const hijackReq = await buildSignedAdminRequest({
    pathname: '/admin/test-send',
    bodyObj: { chatId: '-100123456', text: 'Arbitrary spam' },
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_hijack_attempt_0001',
  });
  const hijackRes = await worker.fetch(hijackReq, env);
  assert.equal(hijackRes.status, 400);
  assert.equal(telegramCalls, 0);

  // 8. Valid HMAC on /admin/test-send while ADMIN_TEST_SEND_ENABLED=false -> 403, 0 Telegram calls
  const disabledSendReq = await buildSignedAdminRequest({
    pathname: '/admin/test-send',
    bodyObj: {},
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_test_send_disabled_01',
  });
  const disabledSendRes = await worker.fetch(disabledSendReq, env);
  assert.equal(disabledSendRes.status, 403);
  assert.equal(telegramCalls, 0);

  // 9. When explicitly enabled for staging, /admin/test-send sends ONLY standard template to env.TELEGRAM_CHAT_ID
  const stagingEnv = buildBaseEnv({
    LUNAR_REMINDER_DO: env.LUNAR_REMINDER_DO,
    ADMIN_TEST_SEND_ENABLED: 'true',
  });
  const stagingSendReq = await buildSignedAdminRequest({
    pathname: '/admin/test-send',
    bodyObj: {},
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_test_send_staging_01',
  });
  const stagingSendRes = await worker.fetch(stagingSendReq, stagingEnv);
  assert.equal(stagingSendRes.status, 200);
  assert.equal(telegramCalls, 1);
});

// ============================================================================
// 5. PHASE 2 FINAL ACCEPTANCE — P0.2 ACTUAL-TIME SAFETY REGRESSION TESTS
// ============================================================================

test('P0.2 Actual-Time Safety: delayed Cron scenarios, post-window retry expiration, UTC vs UTC+7 crossover, and pre-send re-check', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    let nextResponse: () => Response = () =>
      new Response(JSON.stringify({ ok: true, result: { message_id: 1000 + telegramCalls } }), {
        status: 200,
      });

    const mockFetch = buildMockTelegramFetch(() => {
      telegramCalls += 1;
      return nextResponse();
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, {
      fetchImpl: mockFetch,
    });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const worker = createWorkerHandler();

    // Case 1: Cron scheduled 06:55 VN, actually executes at 07:05 VN (14/01/2026) -> DISPATCHES
    const c1Scheduled = Date.parse('2026-03-02T06:55:00+07:00');
    const c1Actual = new Date('2026-03-02T07:05:00+07:00');
    const r1 = await worker.handleScheduledTick(c1Scheduled, env, c1Actual);
    assert.equal(r1.dispatched, true);
    assert.equal(r1.outcome?.deliveryStatus, 'sent');
    assert.equal(r1.cronScheduledAtUtc, new Date(c1Scheduled).toISOString());
    assert.equal(r1.vietnamTime, '07:05');
    assert.equal(telegramCalls, 1);

    // Case 2: Cron scheduled 11:55 VN (28/01/2026), actually executes at 12:05 VN -> BLOCKED (after_send_window)
    const c2Scheduled = Date.parse('2026-03-16T11:55:00+07:00');
    const c2Actual = new Date('2026-03-16T12:05:00+07:00');
    const r2 = await worker.handleScheduledTick(c2Scheduled, env, c2Actual);
    assert.equal(r2.dispatched, false);
    assert.equal(r2.scheduleReason, 'after_send_window');
    assert.equal(telegramCalls, 1);

    // Case 3: Cron scheduled on Lunar Day 14 (2026-04-01T07:00+07:00 = 14/02/2026),
    // actually executes next day (2026-04-02T07:05+07:00 = 15/02/2026) -> BLOCKED (no backfill!)
    const c3Scheduled = Date.parse('2026-04-01T07:00:00+07:00');
    const c3Actual = new Date('2026-04-02T07:05:00+07:00');
    const r3 = await worker.handleScheduledTick(c3Scheduled, env, c3Actual);
    assert.equal(r3.dispatched, false);
    assert.equal(r3.scheduleReason, 'not_reminder_day');
    assert.equal(r3.vietnamDateIso, '2026-04-02');
    assert.equal(telegramCalls, 1);

    // Case 4: Retry scheduled inside window (11:58), then due after window closes (12:05) -> EXPIRED, 0 send
    nextResponse = () =>
      new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 120 } }), {
        status: 429,
      });
    const coordinator = new LunarReminderCoordinator({ storage }, env, {
      fetchImpl: mockFetch,
    });
    const config = parseWorkerConfig(env);
    const eventApr1 = evaluateLunarReminderSchedule(
      new Date('2026-04-01T11:56:00+07:00'),
      config
    ).event!;
    const retryAttempt1 = await coordinator.dispatchLunarEvent(
      eventApr1,
      new Date('2026-04-01T11:56:00+07:00')
    );
    assert.equal(retryAttempt1.deliveryStatus, 'retry_pending');
    assert.equal(telegramCalls, 2);

    // Now window closes at 12:00:59; delayed retry arrives at 12:05:00 -> EXPIRED, 0 extra Telegram calls
    nextResponse = () =>
      new Response(JSON.stringify({ ok: true, result: { message_id: 9999 } }), { status: 200 });
    const retryAfterClose = await coordinator.dispatchLunarEvent(
      eventApr1,
      new Date('2026-04-01T12:05:00+07:00')
    );
    assert.equal(retryAfterClose.deliveryStatus, 'expired');
    assert.equal(retryAfterClose.claimReason, 'expired');
    assert.equal(telegramCalls, 2, 'Retry after window close must NOT call Telegram');

    // Case 4b: 429 near window end where nextRetryAt itself exceeds windowExpiresAt -> immediately EXPIRED
    nextResponse = () =>
      new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 600 } }), {
        status: 429,
      });
    const eventApr15 = evaluateLunarReminderSchedule(
      new Date('2026-04-15T11:58:00+07:00'), // 28/02/2026 lunar
      config
    ).event!;
    const nearEnd429 = await coordinator.dispatchLunarEvent(
      eventApr15,
      new Date('2026-04-15T11:58:00+07:00')
    );
    assert.equal(nearEnd429.deliveryStatus, 'expired');
    assert.equal(telegramCalls, 3);

    // Case 5: UTC date differs from Vietnam UTC+7 business date (exact UTC midnight = 07:00 VN boundary)
    // 2026-04-29T23:59:59Z === 2026-04-30 06:59:59+07:00 (14/03/2026 lunar, 1s before 07:00 -> BLOCKED)
    nextResponse = () =>
      new Response(JSON.stringify({ ok: true, result: { message_id: 2026 } }), { status: 200 });
    const utcPrevDayBefore7 = new Date('2026-04-29T23:59:59.000Z');
    const r5pre = await worker.handleScheduledTick(
      utcPrevDayBefore7.getTime(),
      env,
      utcPrevDayBefore7
    );
    assert.equal(r5pre.vietnamDateIso, '2026-04-30');
    assert.equal(r5pre.vietnamTime, '06:59');
    assert.equal(r5pre.dispatched, false);
    assert.equal(r5pre.scheduleReason, 'before_scheduled_time');
    assert.equal(telegramCalls, 3);

    // 2026-04-30T00:00:00Z === 2026-04-30 07:00:00+07:00 (14/03/2026 lunar -> DISPATCHES)
    const utcMidnightVn7 = new Date('2026-04-30T00:00:00.000Z');
    const r5a = await worker.handleScheduledTick(utcMidnightVn7.getTime(), env, utcMidnightVn7);
    assert.equal(r5a.vietnamDateIso, '2026-04-30');
    assert.equal(r5a.vietnamTime, '07:00');
    assert.equal(r5a.dispatched, true);
    assert.equal(r5a.outcome?.deliveryStatus, 'sent');
    assert.equal(telegramCalls, 4);

    // 2026-04-30T17:05:00Z === 2026-05-01 00:05+07:00 (15/03/2026 lunar -> NOT reminder day)
    const utcNextVnDay = new Date('2026-04-30T17:05:00.000Z');
    const r5b = await worker.handleScheduledTick(utcNextVnDay.getTime(), env, utcNextVnDay);
    assert.equal(r5b.vietnamDateIso, '2026-05-01');
    assert.equal(r5b.dispatched, false);
    assert.equal(r5b.scheduleReason, 'not_reminder_day');
    assert.equal(telegramCalls, 4);

    // Case 6: Pre-send actual-time re-check inside DO when clock advances past window between claim & network send
    let clockStep = 0;
    const advancingCoordinator = new LunarReminderCoordinator({ storage }, env, {
      fetchImpl: mockFetch,
      nowProvider: () => {
        clockStep += 1;
        // 1st call (claim) is 12:00:58+07:00 (valid); 2nd call (pre-send recheck) is 12:01:02+07:00 (expired!)
        return clockStep === 1
          ? new Date('2026-05-14T12:00:58+07:00')
          : new Date('2026-05-14T12:01:02+07:00');
      },
    });
    const eventMay14 = evaluateLunarReminderSchedule(
      new Date('2026-05-14T12:00:00+07:00'), // 28/03/2026 lunar
      config
    ).event!;
    const preSendExp = await advancingCoordinator.dispatchLunarEvent(eventMay14);
    assert.equal(preSendExp.deliveryStatus, 'expired');
    assert.equal(preSendExp.errorCode, 'PRE_SEND_WINDOW_EXPIRED');
    assert.equal(telegramCalls, 4, 'Pre-send window check must abort before Telegram network call');
  } finally {
    storage.close();
  }
});

// ============================================================================
// 6. PHASE 2 FINAL ACCEPTANCE — P0.3 OPERATIONAL VISIBILITY (/admin/status)
// ============================================================================

test('P0.3 Operational Visibility: HMAC-protected POST /admin/status reports sanitized states without leaking secrets or retrying delivery_unknown', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    let mode: 'ok' | '429' | '502' | '403' = 'ok';

    const mockFetch = buildMockTelegramFetch(() => {
      telegramCalls += 1;
      if (mode === 'ok') {
        return new Response(JSON.stringify({ ok: true, result: { message_id: 8801 } }), {
          status: 200,
        });
      }
      if (mode === '429') {
        return new Response(
          JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 180 } }),
          { status: 429 }
        );
      }
      if (mode === '502') {
        return new Response('Bad Gateway', { status: 502 });
      }
      return new Response('Forbidden', { status: 403 });
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, { fetchImpl: mockFetch });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const fixedNow = new Date('2026-06-01T08:00:00+07:00');
    const nowSec = Math.floor(fixedNow.getTime() / 1000);
    const worker = createWorkerHandler({ nowProvider: () => fixedNow });
    const coordinator = new LunarReminderCoordinator({ storage }, env, { fetchImpl: mockFetch });
    const config = parseWorkerConfig(env);

    // Seed all 5 operational statuses: sent, retry_pending, delivery_unknown, failed, expired
    mode = 'ok';
    await coordinator.dispatchLunarEvent(
      evaluateLunarReminderSchedule(new Date('2026-03-02T07:00:00+07:00'), config).event!,
      new Date('2026-03-02T07:00:00+07:00')
    );

    mode = '429';
    await coordinator.dispatchLunarEvent(
      evaluateLunarReminderSchedule(new Date('2026-03-16T07:00:00+07:00'), config).event!,
      new Date('2026-03-16T07:00:00+07:00')
    );

    mode = '502';
    await coordinator.dispatchLunarEvent(
      evaluateLunarReminderSchedule(new Date('2026-04-01T07:00:00+07:00'), config).event!,
      new Date('2026-04-01T07:00:00+07:00')
    );

    mode = '403';
    await coordinator.dispatchLunarEvent(
      evaluateLunarReminderSchedule(new Date('2026-04-15T07:00:00+07:00'), config).event!,
      new Date('2026-04-15T07:00:00+07:00')
    );

    // Expired directly (dispatched past window)
    await coordinator.dispatchLunarEvent(
      evaluateLunarReminderSchedule(new Date('2026-04-30T07:00:00+07:00'), config).event!,
      new Date('2026-04-30T12:30:00+07:00')
    );

    const callsBeforeStatusCheck = telegramCalls;
    assert.equal(callsBeforeStatusCheck, 4);

    // Public /health must NOT expose delivery counts or rows
    const healthRes = await worker.fetch(new Request('https://tbhgn-notifier.example/health'), env);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal('deliveries' in healthJson, false);
    assert.equal('counts' in healthJson, false);

    // Unauthenticated /admin/status -> 401
    const unauthStatus = await worker.fetch(
      new Request('https://tbhgn-notifier.example/admin/status', { method: 'POST', body: '{}' }),
      env
    );
    assert.equal(unauthStatus.status, 401);

    // Valid HMAC POST /admin/status -> 200 with all 5 statuses, attempts, updatedAt, sanitized error codes
    const statusReq = await buildSignedAdminRequest({
      pathname: '/admin/status',
      bodyObj: { limit: 10 },
      secret: FAKE_HMAC_SECRET,
      timestampSeconds: nowSec,
      nonce: 'nonce_admin_status_check_01',
    });
    const statusRes = await worker.fetch(statusReq, env);
    assert.equal(statusRes.status, 200);
    const rawText = await statusRes.text();

    // Must NEVER leak secrets, chatId, deliveryKey, destinationKey, or signatures
    assert.ok(!rawText.includes(FAKE_BOT_TOKEN));
    assert.ok(!rawText.includes(FAKE_CHAT_ID));
    assert.ok(!rawText.includes(FAKE_HMAC_SECRET));
    assert.ok(!rawText.includes('destinationKey'));
    assert.ok(!rawText.includes('deliveryKey'));

    const parsed = JSON.parse(rawText) as {
      ok: boolean;
      mode: string;
      statusReport: {
        counts: Record<string, number>;
        deliveries: Array<{
          eventId: string;
          status: string;
          attempts: number;
          updatedAt: string;
          lastErrorCode: string | null;
        }>;
      };
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.mode, 'admin_status');
    assert.equal(parsed.statusReport.counts.sent, 1);
    assert.equal(parsed.statusReport.counts.retry_pending, 1);
    assert.equal(parsed.statusReport.counts.delivery_unknown, 1);
    assert.equal(parsed.statusReport.counts.failed, 1);
    assert.equal(parsed.statusReport.counts.expired, 1);
    assert.equal(parsed.statusReport.deliveries.length, 5);

    for (const item of parsed.statusReport.deliveries) {
      assert.equal(typeof item.attempts, 'number');
      assert.ok(Date.parse(item.updatedAt) > 0);
    }

    // Filter by status = delivery_unknown
    const unknownReq = await buildSignedAdminRequest({
      pathname: '/admin/status',
      bodyObj: { status: 'delivery_unknown' },
      secret: FAKE_HMAC_SECRET,
      timestampSeconds: nowSec,
      nonce: 'nonce_admin_status_unknown_02',
    });
    const unknownRes = await worker.fetch(unknownReq, env);
    assert.equal(unknownRes.status, 200);
    const unknownJson = (await unknownRes.json()) as {
      statusReport: { deliveries: Array<{ status: string; lastErrorCode: string }> };
    };
    assert.equal(unknownJson.statusReport.deliveries.length, 1);
    assert.equal(unknownJson.statusReport.deliveries[0].status, 'delivery_unknown');
    assert.equal(unknownJson.statusReport.deliveries[0].lastErrorCode, 'TELEGRAM_HTTP_502_UNKNOWN');

    // Status checks NEVER trigger retries or Telegram calls
    assert.equal(telegramCalls, callsBeforeStatusCheck);
  } finally {
    storage.close();
  }
});

// ============================================================================
// 7. PHASE 2 CRON SCHEDULE OPTIMIZATION (0 0-5 * * *, 07:00–12:00 VN)
// ============================================================================

test('Hourly Cron Schedule (0 0-5 * * *): missed 07:00 backup at 08:00 & HTTP 429 retry succeeds on next hourly Cron', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    let return429Once = false;
    const mockFetch = buildMockTelegramFetch(() => {
      telegramCalls += 1;
      if (return429Once) {
        return429Once = false;
        return new Response(
          JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 120 } }),
          { status: 429 }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 7700 + telegramCalls } }),
        { status: 200 }
      );
    });

    let env!: WorkerEnv;
    const { namespace } = createTestDoBinding(storage, () => env, { fetchImpl: mockFetch });
    env = buildBaseEnv({ LUNAR_REMINDER_DO: namespace });
    const worker = createWorkerHandler();

    // Scenario A: 07:00 primary Cron was missed on Lunar Day 14 (2026-03-02);
    // 08:00 backup Cron picks it up and sends once; 09:00–12:00 do NOT duplicate-send.
    const t0800Day14 = new Date('2026-03-02T08:00:00+07:00');
    const backupRes = await worker.handleScheduledTick(t0800Day14.getTime(), env, t0800Day14);
    assert.equal(backupRes.dispatched, true);
    assert.equal(backupRes.outcome?.deliveryStatus, 'sent');
    assert.equal(backupRes.outcome?.claimReason, 'claimed_new');
    assert.equal(telegramCalls, 1);

    for (const hour of ['09', '10', '11', '12']) {
      const t = new Date(`2026-03-02T${hour}:00:00+07:00`);
      const dupCheck = await worker.handleScheduledTick(t.getTime(), env, t);
      assert.equal(dupCheck.outcome?.deliveryStatus, 'sent');
      assert.equal(dupCheck.outcome?.claimReason, 'already_sent');
    }
    assert.equal(telegramCalls, 1);

    // Scenario B: On Lunar Day 28 (2026-03-16), 07:00 Cron hits HTTP 429 -> retry_pending;
    // next hourly Cron at 08:00 (after retry_after=120s backoff has passed) retries and succeeds;
    // remaining Crons 09:00–12:00 return already_sent.
    return429Once = true;
    const t0700Day28 = new Date('2026-03-16T07:00:00+07:00');
    const first429 = await worker.handleScheduledTick(t0700Day28.getTime(), env, t0700Day28);
    assert.equal(first429.outcome?.deliveryStatus, 'retry_pending');
    assert.equal(first429.outcome?.errorCode, 'TELEGRAM_RATE_LIMITED_429');
    assert.equal(first429.outcome?.attempts, 1);
    assert.equal(telegramCalls, 2);

    const t0800Day28 = new Date('2026-03-16T08:00:00+07:00');
    const retryOk = await worker.handleScheduledTick(t0800Day28.getTime(), env, t0800Day28);
    assert.equal(retryOk.outcome?.deliveryStatus, 'sent');
    assert.equal(retryOk.outcome?.claimReason, 'claimed_retry');
    assert.equal(retryOk.outcome?.attempts, 2);
    assert.equal(telegramCalls, 3);

    for (const hour of ['09', '10', '11', '12']) {
      const t = new Date(`2026-03-16T${hour}:00:00+07:00`);
      const afterOk = await worker.handleScheduledTick(t.getTime(), env, t);
      assert.equal(afterOk.outcome?.deliveryStatus, 'sent');
      assert.equal(afterOk.outcome?.claimReason, 'already_sent');
    }
    assert.equal(telegramCalls, 3);
  } finally {
    storage.close();
  }
});
