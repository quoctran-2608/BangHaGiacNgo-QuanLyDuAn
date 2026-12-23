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
    LUNAR_REMINDER_HOUR: '6',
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
  const d13 = evaluateLunarReminderSchedule(new Date('2026-03-01T06:00:00+07:00'), config);
  assert.equal(d13.lunar.day, 13);
  assert.equal(d13.shouldDispatch, false);
  assert.equal(d13.reason, 'not_reminder_day');

  const d14 = evaluateLunarReminderSchedule(new Date('2026-03-02T06:00:00+07:00'), config);
  assert.equal(d14.lunar.day, 14);
  assert.equal(d14.shouldDispatch, true);
  assert.equal(d14.reason, 'eligible');
  assert.equal(d14.event?.eventId, 'evt_lunar_2026_01_N_14');

  const d15 = evaluateLunarReminderSchedule(new Date('2026-03-03T06:00:00+07:00'), config);
  assert.equal(d15.lunar.day, 15);
  assert.equal(d15.shouldDispatch, false);
  assert.equal(d15.reason, 'not_reminder_day');

  const d27 = evaluateLunarReminderSchedule(new Date('2026-03-15T06:00:00+07:00'), config);
  assert.equal(d27.lunar.day, 27);
  assert.equal(d27.shouldDispatch, false);
  assert.equal(d27.reason, 'not_reminder_day');

  const d28 = evaluateLunarReminderSchedule(new Date('2026-03-16T06:00:00+07:00'), config);
  assert.equal(d28.lunar.day, 28);
  assert.equal(d28.shouldDispatch, true);
  assert.equal(d28.reason, 'eligible');
  assert.equal(d28.event?.eventId, 'evt_lunar_2026_01_N_28');

  const d29 = evaluateLunarReminderSchedule(new Date('2026-03-17T06:00:00+07:00'), config);
  assert.equal(d29.lunar.day, 29);
  assert.equal(d29.shouldDispatch, false);
  assert.equal(d29.reason, 'not_reminder_day');
});

test('Scheduler: time windows (before 06:00, exact 06:00, delayed cron catch-up, 12:00, after window) & UTC vs UTC+7 crossover', () => {
  const config = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'true' });

  // 2026-03-02 is 14/01/2026 lunar.
  // 2026-03-01T22:59:00.000Z === 2026-03-02 05:59:00 +07:00 (UTC still previous day, VN is 05:59)
  const before6 = evaluateLunarReminderSchedule(new Date('2026-03-01T22:59:00.000Z'), config);
  assert.equal(before6.vietnamDateIso, '2026-03-02');
  assert.equal(before6.vietnamTime, '05:59');
  assert.equal(before6.shouldDispatch, false);
  assert.equal(before6.reason, 'before_scheduled_time');

  // 2026-03-01T23:00:00.000Z === 2026-03-02 06:00:00 +07:00 (UTC still 2026-03-01, VN is 2026-03-02 06:00!)
  const exact6 = evaluateLunarReminderSchedule(new Date('2026-03-01T23:00:00.000Z'), config);
  assert.equal(exact6.vietnamDateIso, '2026-03-02');
  assert.equal(exact6.vietnamTime, '06:00');
  assert.equal(exact6.shouldDispatch, true);
  assert.equal(exact6.event?.eventId, 'evt_lunar_2026_01_N_14');

  // Delayed Cron at 06:27 VN -> still eligible for catch-up inside morning window
  const delayed = evaluateLunarReminderSchedule(new Date('2026-03-01T23:27:00.000Z'), config);
  assert.equal(delayed.shouldDispatch, true);

  // Exact end of window 12:00 VN -> still eligible
  const atWindowEnd = evaluateLunarReminderSchedule(new Date('2026-03-02T05:00:00.000Z'), config);
  assert.equal(atWindowEnd.vietnamTime, '12:00');
  assert.equal(atWindowEnd.shouldDispatch, true);

  // After send window 12:01 VN -> blocked
  const afterWindow = evaluateLunarReminderSchedule(new Date('2026-03-02T05:01:00.000Z'), config);
  assert.equal(afterWindow.vietnamTime, '12:01');
  assert.equal(afterWindow.shouldDispatch, false);
  assert.equal(afterWindow.reason, 'after_send_window');

  // Feature flag disabled -> blocked even on 14th at 06:00 VN
  const disabledConfig = parseWorkerConfig({ LUNAR_REMINDER_ENABLED: 'false' });
  const disabledEval = evaluateLunarReminderSchedule(new Date('2026-03-01T23:00:00.000Z'), disabledConfig);
  assert.equal(disabledEval.shouldDispatch, false);
  assert.equal(disabledEval.reason, 'disabled');
});

test('Scheduler: leap month enabled vs disabled & no backfill next day', () => {
  // 2025-08-07 is 14/06 (Nhuận) 2025
  const withLeap = parseWorkerConfig({
    LUNAR_REMINDER_ENABLED: 'true',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'true',
  });
  const resWithLeap = evaluateLunarReminderSchedule(new Date('2025-08-07T06:05:00+07:00'), withLeap);
  assert.equal(resWithLeap.shouldDispatch, true);
  assert.equal(resWithLeap.event?.eventId, 'evt_lunar_2025_06_L_14');
  assert.equal(resWithLeap.event?.isLeapMonth, true);

  const formatted = formatLunarReminderMessage(resWithLeap.event!, withLeap.appUrl);
  assert.match(formatted.text, /\(Tháng nhuận\)/);
  assert.equal(formatted.buttonText, '📅 XEM LỊCH ÂM – DƯƠNG');
  assert.equal(formatted.buttonUrl, 'https://duan.banghadengiacngo.io.vn');

  const withoutLeap = parseWorkerConfig({
    LUNAR_REMINDER_ENABLED: 'true',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'false',
  });
  const resWithoutLeap = evaluateLunarReminderSchedule(new Date('2025-08-07T06:05:00+07:00'), withoutLeap);
  assert.equal(resWithoutLeap.shouldDispatch, false);
  assert.equal(resWithoutLeap.reason, 'leap_month_excluded');

  // Next day (2025-08-08 = 15/06 Nhuận) NEVER backfills missed day 14
  const nextDay = evaluateLunarReminderSchedule(new Date('2025-08-08T06:00:00+07:00'), withLeap);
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

    const tickTimeMs = Date.parse('2026-03-02T06:00:00+07:00'); // 14/01/2026

    // Two concurrent Cron invocations at the exact same millisecond
    const [r1, r2] = await Promise.all([
      worker.handleScheduledTick(tickTimeMs, env),
      worker.handleScheduledTick(tickTimeMs, env),
    ]);

    assert.equal(telegramCalls, 1, 'Concurrent Cron invocations must send strictly 1 Telegram message');
    const outcomes = [r1.outcome, r2.outcome];
    assert.equal(outcomes.filter((o) => o?.action === 'sent').length, 1);
    assert.equal(outcomes.filter((o) => o?.claimReason === 'already_in_flight').length, 1);

    // Subsequent repeated Cron invocations later in the same morning (06:05, 06:10, 09:00)
    const r3 = await worker.handleScheduledTick(Date.parse('2026-03-02T06:05:00+07:00'), env);
    const r4 = await worker.handleScheduledTick(Date.parse('2026-03-02T09:00:00+07:00'), env);
    assert.equal(telegramCalls, 1);
    assert.equal(r3.outcome?.deliveryStatus, 'sent');
    assert.equal(r3.outcome?.claimReason, 'already_sent');
    assert.equal(r4.outcome?.deliveryStatus, 'sent');
    assert.equal(r4.outcome?.claimReason, 'already_sent');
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

    const first = await worker1.handleScheduledTick(Date.parse('2026-03-02T06:00:00+07:00'), env1);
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

    const afterRestart = await worker2.handleScheduledTick(Date.parse('2026-03-02T06:10:00+07:00'), env2);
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
    const otherDest = await worker2.handleScheduledTick(Date.parse('2026-03-02T06:15:00+07:00'), env3);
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
    const evalRes = evaluateLunarReminderSchedule(new Date('2026-03-02T06:00:00+07:00'), config);
    const event = evalRes.event as LunarReminderEventPayload;
    const destKey = await computeDestinationKey('telegram', FAKE_CHAT_ID);
    const deliveryKey = buildDeliveryKey(event.eventId, 'telegram', destKey);

    // Step 1: Claim succeeds (`status = 'sending'`) -> simulate crash before recordDeliveryOutcome
    // (covers both crash right after claim and crash right after Telegram 200 before DO writes `sent`)
    const t0 = new Date('2026-03-02T06:00:00+07:00');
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

test('Durable Object (real SQLite): bounded retries (429/500), expired events, delivery_unknown halt, and 400-day retention', async () => {
  const storage = new NodeSqliteDurableStorage(':memory:');
  try {
    let telegramCalls = 0;
    const mockFetch = buildMockTelegramFetch(async () => {
      telegramCalls += 1;
      if (telegramCalls === 1) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 120 } }),
          { status: 429 }
        );
      }
      return new Response('Internal Server Error', { status: 500 });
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
      new Date('2026-03-02T06:00:00+07:00'),
      config
    ).event!;

    // Attempt 1 -> 429 retry_after=120s -> retry_pending
    const a1 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T06:00:00+07:00'));
    assert.equal(a1.deliveryStatus, 'retry_pending');
    assert.equal(a1.attempts, 1);
    assert.equal(a1.errorCode, 'TELEGRAM_RATE_LIMITED_429');
    assert.equal(telegramCalls, 1);

    // 60s later -> still inside 120s backoff -> skipped
    const duringBackoff = await coordinator.dispatchLunarEvent(
      event,
      new Date('2026-03-02T06:01:00+07:00')
    );
    assert.equal(duringBackoff.claimReason, 'retry_backoff_active');
    assert.equal(telegramCalls, 1);

    // Attempt 2 at +125s -> 500 -> retry_pending (backoff 300s)
    const a2 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T06:02:05+07:00'));
    assert.equal(a2.deliveryStatus, 'retry_pending');
    assert.equal(a2.attempts, 2);
    assert.equal(telegramCalls, 2);

    // Attempt 3 at +10m -> 500 -> hits maxAttempts=3 -> terminal `failed`
    const a3 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T06:10:00+07:00'));
    assert.equal(a3.deliveryStatus, 'failed');
    assert.equal(a3.attempts, 3);
    assert.equal(telegramCalls, 3);

    // Attempt 4 -> terminal failed -> NEVER sends again
    const a4 = await coordinator.dispatchLunarEvent(event, new Date('2026-03-02T07:00:00+07:00'));
    assert.equal(a4.claimReason, 'terminal_failed');
    assert.equal(telegramCalls, 3);

    // Expired event (past windowExpiresAt 12:00:59+07:00) -> marked expired, 0 Telegram calls
    const event28 = evaluateLunarReminderSchedule(
      new Date('2026-03-16T06:00:00+07:00'),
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

test('Durable Object (real SQLite): Telegram timeout transitions to delivery_unknown and is NEVER unconditionally retried', async () => {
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

    const first = await worker.handleScheduledTick(Date.parse('2026-03-02T06:00:00+07:00'), env);
    assert.equal(first.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(first.outcome?.errorCode, 'TELEGRAM_TIMEOUT_UNKNOWN');
    assert.equal(telegramCalls, 1);

    // Subsequent Cron invocations (06:05, 06:30) MUST NOT blindly retry
    const second = await worker.handleScheduledTick(Date.parse('2026-03-02T06:05:00+07:00'), env);
    const third = await worker.handleScheduledTick(Date.parse('2026-03-02T06:30:00+07:00'), env);
    assert.equal(second.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(second.outcome?.claimReason, 'delivery_unknown_manual_check');
    assert.equal(third.outcome?.deliveryStatus, 'delivery_unknown');
    assert.equal(telegramCalls, 1, 'delivery_unknown must never be unconditionally retried');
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

  // 500 Internal Server Error
  const r500 = await sendTelegramReminder({
    botToken: FAKE_BOT_TOKEN,
    chatId: FAKE_CHAT_ID,
    text: 'Test',
    fetchImpl: buildMockTelegramFetch(() => new Response('Server Error', { status: 500 })),
  });
  assert.equal(r500.outcome, 'retryable_error');
  assert.equal(r500.errorCode, 'TELEGRAM_HTTP_500');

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

test('Security: /health & /preview never leak secrets, no public send endpoint, HMAC rejects bad sig / stale ts / nonce replay / chatId override', async () => {
  const fixedNow = new Date('2026-03-02T06:00:00+07:00');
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

  // 1. GET /health exposes strictly minimal metadata, zero secrets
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

  // 2. GET /preview works read-only without calling Telegram or leaking secrets
  const previewRes = await worker.fetch(
    new Request('https://tbhgn-notifier.example/preview?date=2025-08-07&count=4'),
    env
  );
  assert.equal(previewRes.status, 200);
  const previewText = await previewRes.text();
  assert.ok(!previewText.includes(FAKE_BOT_TOKEN));
  assert.ok(!previewText.includes(FAKE_CHAT_ID));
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
    bodyObj: { nowIso: '2026-03-02T06:00:00+07:00' },
    secret: FAKE_HMAC_SECRET,
    timestampSeconds: nowSec,
    nonce: 'nonce_unique_replay_0001',
  });
  const dryRes1 = await worker.fetch(validDryReq1, env);
  assert.equal(dryRes1.status, 200);

  const replayReq = await buildSignedAdminRequest({
    pathname: '/admin/dry-run',
    bodyObj: { nowIso: '2026-03-02T06:00:00+07:00' },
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
