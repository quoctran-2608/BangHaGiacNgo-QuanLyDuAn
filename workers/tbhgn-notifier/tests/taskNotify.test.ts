import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DurableObjectNamespaceLike,
  DurableObjectStateLike,
  WorkerEnv,
} from '../src/cfTypes.js';
import { LunarReminderCoordinator } from '../src/deliveryStore.js';
import {
  buildHmacCanonicalPayload,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  signHmacSha256Hex,
} from '../src/security.js';
import { createWorkerHandler } from '../src/index.js';
import {
  formatTaskNotificationMessage,
  validateTaskNotificationPayload,
} from '../src/taskFormatter.js';
import type { TaskNotificationEventPayload } from '../../../shared/taskActivityEvents.js';
import { NodeSqliteDurableStorage } from './sqliteHarness.js';

const FAKE_BOT_TOKEN = '123456789:FAKE_TASK_TEST_TOKEN';
const FAKE_CHAT_ID = '-1009998887776';
const FAKE_ADMIN_SECRET = 'admin_hmac_secret_minimum_32_characters_001';
const FAKE_TASK_SECRET = 'task_notify_hmac_secret_minimum_32_chars_002';

function createMultiInstanceDoEnv(
  overrides: Partial<WorkerEnv> = {},
  deps: { fetchImpl?: typeof fetch; now?: () => Date } = {},
  dbDir?: string
): {
  env: WorkerEnv;
  storages: Map<string, NodeSqliteDurableStorage>;
  closeAll: () => void;
} {
  const storages = new Map<string, NodeSqliteDurableStorage>();
  const coordinators = new Map<string, LunarReminderCoordinator>();
  let env!: WorkerEnv;

  const getCoordinatorForName = (name: string): LunarReminderCoordinator => {
    let coord = coordinators.get(name);
    if (!coord) {
      const dbPath = dbDir ? path.join(dbDir, `${name}.sqlite`) : ':memory:';
      const storage = new NodeSqliteDurableStorage(dbPath);
      storages.set(name, storage);
      const state: DurableObjectStateLike = {
        storage,
        blockConcurrencyWhile: async <T>(cb: () => Promise<T>) => cb(),
      };
      coord = new LunarReminderCoordinator(state, env, deps);
      coordinators.set(name, coord);
    }
    return coord;
  };

  const namespace: DurableObjectNamespaceLike = {
    idFromName: (name: string) => name,
    get: (id: unknown) => ({
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const req =
          input instanceof Request ? input : new Request(String(input), init);
        return getCoordinatorForName(String(id)).fetch(req);
      },
    }),
  };

  env = {
    LUNAR_REMINDER_DO: namespace,
    SERVICE_NAME: 'tbhgn-notifier-worker',
    SERVICE_VERSION: '2.0.0-phase2',
    LUNAR_REMINDER_ENABLED: 'true',
    TASK_NOTIFICATIONS_ENABLED: 'false',
    LUNAR_REMINDER_HOUR: '7',
    LUNAR_REMINDER_MINUTE: '0',
    LUNAR_REMINDER_WINDOW_END_HOUR: '12',
    LUNAR_REMINDER_WINDOW_END_MINUTE: '0',
    LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'true',
    TBHGN_APP_URL: 'https://duan.banghadengiacngo.io.vn',
    ADMIN_TEST_SEND_ENABLED: 'false',
    TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN,
    TELEGRAM_CHAT_ID: FAKE_CHAT_ID,
    ADMIN_HMAC_SECRET: FAKE_ADMIN_SECRET,
    TASK_NOTIFY_HMAC_SECRET: FAKE_TASK_SECRET,
    ...overrides,
  };

  return {
    env,
    storages,
    closeAll: () => {
      for (const s of storages.values()) {
        s.close();
      }
    },
  };
}

async function makeSignedTaskRequest(
  bodyObj: unknown,
  opts: {
    secret?: string;
    timestamp?: string;
    nonce?: string;
  } = {}
): Promise<Request> {
  const bodyText = JSON.stringify(bodyObj);
  const ts = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? crypto.randomBytes(16).toString('hex');
  const canonical = buildHmacCanonicalPayload({
    timestamp: ts,
    nonce,
    method: 'POST',
    pathname: '/internal/task-notify',
    bodyText,
  });
  const sig = await signHmacSha256Hex(opts.secret ?? FAKE_TASK_SECRET, canonical);
  return new Request('https://tbhgn-notifier-worker.example.workers.dev/internal/task-notify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_TIMESTAMP]: ts,
      [HEADER_NONCE]: nonce,
      [HEADER_SIGNATURE]: sig,
    },
    body: bodyText,
  });
}

function samplePayload(
  overrides: Partial<TaskNotificationEventPayload> = {}
): TaskNotificationEventPayload {
  return {
    eventId: 'evt_task_task01_log_v2_abc',
    eventKind: 'updated',
    taskId: 'task01',
    displayCode: '1.2',
    taskTitle: 'Hoàn thiện bài giảng tuần này',
    actorName: 'Quốc Trần',
    occurredAtIso: '2026-04-10T03:00:00.000Z',
    changes: {
      statusFrom: 'Chưa bắt đầu',
      statusTo: 'Đang làm',
      dueDateFrom: '20/04/2026',
      dueDateTo: '25/04/2026',
      assigneesChanged: true,
      assigneesText: 'Minh An, Thanh Bình',
    },
    ...overrides,
  };
}

// ============================================================================
// 1. VALIDATION & FORMATTING TESTS
// ============================================================================

test('Task payload validator rejects forbidden override fields and lunar event prefixes', () => {
  for (const badField of [
    { chatId: '-100111' },
    { chat_id: '-100111' },
    { threadId: '99' },
    { text: 'arbitrary text' },
    { html: '<b>bad</b>' },
    { url: 'https://evil.example.com' },
    { botToken: '123:abc' },
  ]) {
    const res = validateTaskNotificationPayload({ ...samplePayload(), ...badField });
    assert.equal(res.ok, false);
  }

  // Must not accept lunar prefix
  const lunarId = validateTaskNotificationPayload(
    samplePayload({ eventId: 'evt_lunar_2026_01_N_14' })
  );
  assert.equal(lunarId.ok, false);

  // Must reject unsafe taskId
  const badTaskId = validateTaskNotificationPayload(
    samplePayload({ taskId: '../admin?x=1' })
  );
  assert.equal(badTaskId.ok, false);
});

test('Task message formatter outputs clean Vietnamese summary, strips HTML/emails, and fixes deep link button', () => {
  const validated = validateTaskNotificationPayload(
    samplePayload({
      taskTitle: '<b>Kiểm tra</b> liên hệ test@example.com',
      actorName: 'Minh An (an@example.com)',
    })
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const formatted = formatTaskNotificationMessage(
    validated.payload,
    'https://duan.banghadengiacngo.io.vn'
  );
  assert.ok(formatted.text.includes('📋 TBHGN — CẬP NHẬT CÔNG VIỆC'));
  assert.ok(formatted.text.includes('Công việc: [1.2] Kiểm tra liên hệ'));
  assert.ok(formatted.text.includes('🔄 Trạng thái: Chưa bắt đầu → Đang làm'));
  assert.ok(formatted.text.includes('📅 Hạn hoàn thành: 20/04/2026 → 25/04/2026'));
  assert.ok(formatted.text.includes('👥 Người phụ trách: Minh An, Thanh Bình'));
  assert.ok(formatted.text.includes('👤 Người cập nhật: Minh An'));
  assert.equal(formatted.text.includes('<b>'), false);
  assert.equal(formatted.text.includes('@'), false);
  assert.equal(formatted.buttonText, '📋 Xem công việc');
  assert.equal(
    formatted.buttonUrl,
    'https://duan.banghadengiacngo.io.vn/?task=task01'
  );
});

// ============================================================================
// 2. ENDPOINT AUTH, DISABLED DEFAULT, DEDUP, DELIVERY_UNKNOWN & LUNAR ISOLATION
// ============================================================================

test('POST /internal/task-notify: disabled by default (503) and requires separate TASK_NOTIFY_HMAC_SECRET', async () => {
  let telegramCalls = 0;
  const mockTelegram = (async () => {
    telegramCalls += 1;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 101 } }), {
      status: 200,
    });
  }) as typeof fetch;

  const { env, closeAll } = createMultiInstanceDoEnv(
    { TASK_NOTIFICATIONS_ENABLED: 'false' },
    { fetchImpl: mockTelegram }
  );
  try {
    const worker = createWorkerHandler({ fetchImpl: mockTelegram });

    // 1. Rejects ADMIN_HMAC_SECRET (must use separate TASK_NOTIFY_HMAC_SECRET)
    const wrongSecretReq = await makeSignedTaskRequest(samplePayload(), {
      secret: FAKE_ADMIN_SECRET,
    });
    const wrongSecretResp = await worker.fetch(wrongSecretReq, env);
    assert.equal(wrongSecretResp.status, 401);

    // 2. Valid TASK_NOTIFY_HMAC_SECRET but flag disabled -> 503 TASK_NOTIFICATIONS_DISABLED
    const validReq = await makeSignedTaskRequest(samplePayload());
    const disabledResp = await worker.fetch(validReq, env);
    assert.equal(disabledResp.status, 503);
    const body = (await disabledResp.json()) as { errorCode?: string };
    assert.equal(body.errorCode, 'TASK_NOTIFICATIONS_DISABLED');
    assert.equal(telegramCalls, 0);
  } finally {
    closeAll();
  }
});

test('POST /internal/task-notify: rejects replayed nonce, sends once per eventId across restarts, and isolates Lunar DO', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-worker-task-do-'));
  try {
    const telegramSent: Array<{ chat_id: string; text: string; url?: string }> = [];
    const mockTelegram = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        chat_id: string;
        text: string;
        reply_markup?: { inline_keyboard?: Array<Array<{ url?: string }>> };
      };
      telegramSent.push({
        chat_id: body.chat_id,
        text: body.text,
        url: body.reply_markup?.inline_keyboard?.[0]?.[0]?.url,
      });
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 500 + telegramSent.length } }),
        { status: 200 }
      );
    }) as typeof fetch;

    const env1 = createMultiInstanceDoEnv(
      { TASK_NOTIFICATIONS_ENABLED: 'true' },
      { fetchImpl: mockTelegram },
      tmpDir
    );
    try {
      const worker = createWorkerHandler({ fetchImpl: mockTelegram });
      const payload = samplePayload();

      // 1. First signed request sends Telegram once
      const req1 = await makeSignedTaskRequest(payload, { nonce: 'fixed_nonce_123456' });
      const resp1 = await worker.fetch(req1, env1.env);
      assert.equal(resp1.status, 200);
      const data1 = (await resp1.json()) as { ok: boolean; action: string };
      assert.equal(data1.ok, true);
      assert.equal(data1.action, 'sent');
      assert.equal(telegramSent.length, 1);
      assert.equal(telegramSent[0].chat_id, FAKE_CHAT_ID);
      assert.equal(
        telegramSent[0].url,
        'https://duan.banghadengiacngo.io.vn/?task=task01'
      );

      // 2. Replay same nonce -> 409
      const replayReq = await makeSignedTaskRequest(payload, {
        nonce: 'fixed_nonce_123456',
      });
      const replayResp = await worker.fetch(replayReq, env1.env);
      assert.equal(replayResp.status, 409);
      assert.equal(telegramSent.length, 1);

      // 3. New nonce, SAME eventId -> DO deduplicates (skipped, 0 new Telegram calls)
      const dupReq = await makeSignedTaskRequest(payload, {
        nonce: 'fresh_nonce_222222',
      });
      const dupResp = await worker.fetch(dupReq, env1.env);
      assert.equal(dupResp.status, 200);
      const dupData = (await dupResp.json()) as { action: string; claimReason?: string };
      assert.equal(dupData.action, 'skipped');
      assert.equal(dupData.claimReason, 'already_sent');
      assert.equal(telegramSent.length, 1);

      // 4. Verify Phase 2 Lunar Reminder DO (`tbhgn-lunar-primary`) is completely separate & intact
      const healthResp = await worker.fetch(
        new Request('https://tbhgn-notifier-worker.example.workers.dev/health'),
        env1.env
      );
      assert.equal(healthResp.status, 200);
      assert.ok(env1.storages.has('tbhgn-task-events'));
      assert.equal(env1.storages.has('tbhgn-lunar-primary'), false);
    } finally {
      env1.closeAll();
    }

    // 5. Simulated restart reopening SQLite DO file from disk: same eventId still skipped!
    const env2 = createMultiInstanceDoEnv(
      { TASK_NOTIFICATIONS_ENABLED: 'true' },
      { fetchImpl: mockTelegram },
      tmpDir
    );
    try {
      const worker = createWorkerHandler({ fetchImpl: mockTelegram });
      const postRestartReq = await makeSignedTaskRequest(samplePayload(), {
        nonce: 'fresh_nonce_after_restart_333',
      });
      const postRestartResp = await worker.fetch(postRestartReq, env2.env);
      assert.equal(postRestartResp.status, 200);
      const data = (await postRestartResp.json()) as { action: string; claimReason?: string };
      assert.equal(data.action, 'skipped');
      assert.equal(data.claimReason, 'already_sent');
      assert.equal(telegramSent.length, 1);
    } finally {
      env2.closeAll();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('POST /internal/task-notify: Telegram 5xx marks delivery_unknown and refuses blind retry', async () => {
  let telegramCalls = 0;
  const mockTelegram = (async () => {
    telegramCalls += 1;
    return new Response('Upstream error', { status: 502 });
  }) as typeof fetch;

  const { env, closeAll } = createMultiInstanceDoEnv(
    { TASK_NOTIFICATIONS_ENABLED: 'true' },
    { fetchImpl: mockTelegram }
  );
  try {
    const worker = createWorkerHandler({ fetchImpl: mockTelegram });
    const payload = samplePayload({ eventId: 'evt_task_task01_log_v9_ambig' });

    const req1 = await makeSignedTaskRequest(payload);
    const resp1 = await worker.fetch(req1, env);
    assert.equal(resp1.status, 502);
    const data1 = (await resp1.json()) as { action: string };
    assert.equal(data1.action, 'delivery_unknown');
    assert.equal(telegramCalls, 1);

    // Second attempt for same eventId MUST NOT blindly re-send to Telegram
    const req2 = await makeSignedTaskRequest(payload);
    const resp2 = await worker.fetch(req2, env);
    assert.equal(resp2.status, 502);
    const data2 = (await resp2.json()) as { action: string; claimReason?: string };
    assert.equal(data2.action, 'delivery_unknown');
    assert.equal(data2.claimReason, 'delivery_unknown_manual_check');
    assert.equal(telegramCalls, 1);
  } finally {
    closeAll();
  }
});

test('POST /internal/task-notify: Telegram 429 returns HTTP 429 with Retry-After and retry_backoff_active returns 429 (not 200 skipped)', async () => {
  let nowMs = Date.parse('2026-04-10T04:00:00.000Z');
  let telegramCalls = 0;
  const mockTelegram = (async () => {
    telegramCalls += 1;
    if (telegramCalls === 1) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: 429,
          description: 'Too Many Requests: retry after 40',
          parameters: { retry_after: 40 },
        }),
        { status: 429, headers: { 'Retry-After': '40' } }
      );
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), {
      status: 200,
    });
  }) as typeof fetch;

  const { env, closeAll } = createMultiInstanceDoEnv(
    { TASK_NOTIFICATIONS_ENABLED: 'true' },
    { fetchImpl: mockTelegram, now: () => new Date(nowMs) }
  );
  try {
    const worker = createWorkerHandler({
      fetchImpl: mockTelegram,
      nowProvider: () => new Date(nowMs),
    });
    const payload = samplePayload({ eventId: 'evt_task_task01_log_v10_429' });

    // 1. Initial send hits Telegram 429 -> Worker returns HTTP 429 + Retry-After header
    const req1 = await makeSignedTaskRequest(payload, {
      timestamp: String(Math.floor(nowMs / 1000)),
      nonce: 'nonce_429_attempt_01',
    });
    const resp1 = await worker.fetch(req1, env);
    assert.equal(resp1.status, 429);
    const retryAfter1 = Number.parseInt(resp1.headers.get('retry-after') ?? '0', 10);
    assert.ok(retryAfter1 >= 40, `Expected Retry-After >= 40, got ${retryAfter1}`);
    const data1 = (await resp1.json()) as {
      action: string;
      retryAfterSeconds?: number;
    };
    assert.equal(data1.action, 'retry_scheduled');
    assert.ok((data1.retryAfterSeconds ?? 0) >= 40);
    assert.equal(telegramCalls, 1);

    // 2. Early retry at +10s while DO backoff is active -> MUST return HTTP 429 (NOT 200 skipped) and 0 extra Telegram calls
    nowMs += 10_000;
    const req2 = await makeSignedTaskRequest(payload, {
      timestamp: String(Math.floor(nowMs / 1000)),
      nonce: 'nonce_429_attempt_02',
    });
    const resp2 = await worker.fetch(req2, env);
    assert.equal(resp2.status, 429);
    const data2 = (await resp2.json()) as {
      action: string;
      claimReason?: string;
      retryAfterSeconds?: number;
    };
    assert.equal(data2.action, 'retry_scheduled');
    assert.equal(data2.claimReason, 'retry_backoff_active');
    assert.ok((data2.retryAfterSeconds ?? 0) >= 20);
    assert.equal(telegramCalls, 1);

    // 3. Retry AFTER backoff expires (+55s more -> total +65s > 60s backoff) -> sends once and returns HTTP 200 sent!
    nowMs += 55_000;
    const req3 = await makeSignedTaskRequest(payload, {
      timestamp: String(Math.floor(nowMs / 1000)),
      nonce: 'nonce_429_attempt_03',
    });
    const resp3 = await worker.fetch(req3, env);
    assert.equal(resp3.status, 200);
    const data3 = (await resp3.json()) as { action: string };
    assert.equal(data3.action, 'sent');
    assert.equal(telegramCalls, 2);
  } finally {
    closeAll();
  }
});

test('Task message formatter renders sanitized summaryNote for explicit OPTIONAL opt-in minor edits', () => {
  const validated = validateTaskNotificationPayload(
    samplePayload({
      changes: {
        summaryNote: '<i>Cập nhật bước tiếp theo</i> gửi tới test@example.com',
      },
    })
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;

  const formatted = formatTaskNotificationMessage(
    validated.payload,
    'https://duan.banghadengiacngo.io.vn'
  );
  assert.ok(formatted.text.includes('📝 Chi tiết: Cập nhật bước tiếp theo'));
  assert.equal(formatted.text.includes('<i>'), false);
  assert.equal(formatted.text.includes('@'), false);
});

