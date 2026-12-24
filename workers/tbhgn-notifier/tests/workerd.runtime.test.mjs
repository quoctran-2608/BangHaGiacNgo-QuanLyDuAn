/**
 * Cloudflare Native Runtime Verification Suite (Phase 2 Final Acceptance)
 *
 * Executes the REAL Wrangler-compiled ESM Worker bundle (`dist/index.js`) inside
 * Cloudflare's native `workerd` runtime (via Miniflare v5 bundled with Wrangler v4)
 * with REAL SQLite-backed Durable Objects (`useSQLite: true`), REAL
 * `storage.transactionSync`, REAL on-disk SQLite persistence across `workerd`
 * restarts, and REAL `wrangler dev --test-scheduled` CLI verification.
 *
 * Security & Isolation:
 * - Uses ONLY synthetic test tokens/chat IDs/HMAC secrets.
 * - Intercepts ALL outbound `fetch()` at the `workerd` runtime boundary via
 *   `outboundService` so ZERO requests can ever reach real `api.telegram.org`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, '..');
const DIST_ENTRY = path.join(WORKER_ROOT, 'dist', 'index.js');

const require = createRequire(import.meta.url);
const { Miniflare, Response: MfResponse, convertV4MiniflareOptions } = require(
  path.join(WORKER_ROOT, 'node_modules', 'miniflare')
);

const FAKE_BOT_TOKEN = '987654321:WORKERD_NATIVE_TEST_TOKEN_NEVER_PROD';
const FAKE_CHAT_ID = '-1007776665554';
const FAKE_HMAC_SECRET = 'workerd_native_hmac_secret_at_least_32_chars_01';
const FAKE_TASK_HMAC_SECRET = 'workerd_task_notify_hmac_secret_at_least_32_c';

function signHmac(secret, timestamp, nonce, method, pathname, bodyText) {
  const canonical = `${timestamp}.${nonce}.${method.toUpperCase()}.${pathname}.${bodyText}`;
  return crypto.createHmac('sha256', secret).update(canonical).digest('hex');
}

function buildAdminHeaders(pathname, bodyText, nonce, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const sig = signHmac(FAKE_HMAC_SECRET, ts, nonce, 'POST', pathname, bodyText);
  return {
    'Content-Type': 'application/json',
    'x-tbhgn-timestamp': ts,
    'x-tbhgn-nonce': nonce,
    'x-tbhgn-signature': sig,
  };
}

function buildTaskNotifyHeaders(bodyText, nonce, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const sig = signHmac(
    FAKE_TASK_HMAC_SECRET,
    ts,
    nonce,
    'POST',
    '/internal/task-notify',
    bodyText
  );
  return {
    'Content-Type': 'application/json',
    'x-tbhgn-timestamp': ts,
    'x-tbhgn-nonce': nonce,
    'x-tbhgn-signature': sig,
  };
}

function createMiniflareInstance(options) {
  const {
    persistDir,
    enabled = 'false',
    adminTestSendEnabled = 'false',
    taskNotifyEnabled = 'false',
    onOutbound,
  } = options;

  const v4Opts = {
    modules: true,
    scriptPath: DIST_ENTRY,
    compatibilityDate: '2025-02-01',
    durableObjects: {
      LUNAR_REMINDER_DO: {
        className: 'LunarReminderCoordinator',
        useSQLite: true,
      },
    },
    durableObjectsPersist: persistDir,
    bindings: {
      SERVICE_NAME: 'tbhgn-notifier-worker',
      SERVICE_VERSION: '2.0.0-phase2',
      LUNAR_REMINDER_ENABLED: enabled,
      LUNAR_REMINDER_HOUR: '7',
      LUNAR_REMINDER_MINUTE: '0',
      LUNAR_REMINDER_WINDOW_END_HOUR: '12',
      LUNAR_REMINDER_WINDOW_END_MINUTE: '0',
      LUNAR_REMINDER_INCLUDE_LEAP_MONTHS: 'true',
      LUNAR_REMINDER_RETENTION_DAYS: '400',
      TBHGN_APP_URL: 'https://duan.banghadengiacngo.io.vn',
      ADMIN_TEST_SEND_ENABLED: adminTestSendEnabled,
      TASK_NOTIFICATIONS_ENABLED: taskNotifyEnabled,
      TASK_NOTIFY_HMAC_SECRET: FAKE_TASK_HMAC_SECRET,
      TELEGRAM_BOT_TOKEN: FAKE_BOT_TOKEN,
      TELEGRAM_CHAT_ID: FAKE_CHAT_ID,
      ADMIN_HMAC_SECRET: FAKE_HMAC_SECRET,
    },
    outboundService: async (request) => {
      if (onOutbound) {
        return onOutbound(request);
      }
      return new MfResponse(
        JSON.stringify({ ok: false, error_code: 500, description: 'Blocked in test' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    },
  };

  const finalOpts =
    typeof convertV4MiniflareOptions === 'function'
      ? {
          ...convertV4MiniflareOptions(v4Opts),
          resourcePersistencePath: persistDir,
          unsafeTriggerHandlers: true,
        }
      : v4Opts;

  return new Miniflare(finalOpts);
}

test('Cloudflare workerd native runtime: /health, /preview, SQLite DO migration & transactionSync, concurrency, restart persistence, crash recovery, Telegram mock, and /admin/status', async () => {
  assert.ok(
    fs.existsSync(DIST_ENTRY),
    `Expected Wrangler dry-run bundle at ${DIST_ENTRY}. Run "npm run deploy:dry-run" first.`
  );

  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-workerd-do-'));
  const capturedOutbound = [];
  let outboundResponder = async (req) => {
    const body = await req.json();
    capturedOutbound.push({ url: req.url, body });
    return new MfResponse(
      JSON.stringify({ ok: true, result: { message_id: 5000 + capturedOutbound.length } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  let mf1;
  let mf2;
  let mf3;

  try {
    // ------------------------------------------------------------------------
    // Boot Instance 1 (LUNAR_REMINDER_ENABLED = "false" first to verify kill-switch)
    // ------------------------------------------------------------------------
    mf1 = createMiniflareInstance({
      persistDir,
      enabled: 'false',
      onOutbound: (req) => outboundResponder(req),
    });

    // 1 & 2. Worker starts & GET /health returns sanitized minimal metadata
    const healthRes = await mf1.dispatchFetch('https://tbhgn-notifier.local/health');
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.ok(!healthText.includes(FAKE_BOT_TOKEN));
    assert.ok(!healthText.includes(FAKE_CHAT_ID));
    assert.ok(!healthText.includes(FAKE_HMAC_SECRET));
    const health = JSON.parse(healthText);
    assert.equal(health.ok, true);
    assert.equal(health.service, 'tbhgn-notifier-worker');
    assert.equal(health.schedulerConfigured, true);
    assert.equal(health.enabled, false);
    assert.equal(health.timezone, 'Asia/Ho_Chi_Minh');
    assert.equal(health.scheduleWindowVN, '07:00-12:00');

    // 3. GET /preview works with leap month, aligns on 07:00 VN, and emits /?view=calendar deep link
    const previewRes = await mf1.dispatchFetch(
      'https://tbhgn-notifier.local/preview?date=2025-08-07&count=4'
    );
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.ok, true);
    assert.equal(preview.preview.todayLunar.day, 14);
    assert.equal(preview.preview.todayLunar.month, 6);
    assert.equal(preview.preview.todayLunar.isLeapMonth, true);
    assert.equal(preview.preview.vietnamTime, '07:00');
    assert.equal(preview.preview.scheduleConfig.hourVN, 7);
    assert.equal(preview.preview.upcomingReminders[0].scheduledTimeVN, '07:00');
    assert.equal(
      preview.preview.sampleMessage.buttonUrl,
      'https://duan.banghadengiacngo.io.vn/?view=calendar'
    );

    // 4 & 10. Cron handler executes under workerd; disabled flag prevents any Telegram send
    const scheduledRes = await mf1.dispatchFetch(
      'https://tbhgn-notifier.local/cdn-cgi/local/scheduled?cron=0+0-5+*+*+*'
    );
    assert.equal(scheduledRes.status, 200);
    assert.equal(capturedOutbound.length, 0, 'Disabled flag must prevent any scheduled Telegram send');

    // 5, 6, 7, 11, 12. Real SQLite DO migration + storage.transactionSync + concurrent atomic claim
    const ns1 = await mf1.getDurableObjectNamespace('LUNAR_REMINDER_DO');
    const stub1 = ns1.get(ns1.idFromName('tbhgn-lunar-primary'));

    const sampleEvent14 = {
      eventId: 'evt_lunar_2026_01_N_14',
      lunarYear: 2026,
      lunarMonth: 1,
      lunarDay: 14,
      isLeapMonth: false,
      solarDate: { year: 2026, month: 3, day: 2 },
      solarIso: '2026-03-02',
      weekdayName: 'Thứ Hai',
      canChiYear: 'Bính Ngọ',
      scheduledAt: '2026-03-02T07:00:00+07:00',
      windowExpiresAt: '2026-03-02T12:00:59+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
    };

    // Delay first mock Telegram response slightly to verify true concurrent duplicate protection
    outboundResponder = async (req) => {
      const body = await req.json();
      capturedOutbound.push({ url: req.url, body });
      await new Promise((r) => setTimeout(r, 60));
      return new MfResponse(
        JSON.stringify({ ok: true, result: { message_id: 5000 + capturedOutbound.length } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const [cRes1, cRes2] = await Promise.all([
      stub1.fetch('https://do.internal/internal/dispatch-lunar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: sampleEvent14,
          nowIso: '2026-03-02T07:00:00+07:00',
        }),
      }),
      stub1.fetch('https://do.internal/internal/dispatch-lunar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: sampleEvent14,
          nowIso: '2026-03-02T07:00:00+07:00',
        }),
      }),
    ]);

    const cJson1 = await cRes1.json();
    const cJson2 = await cRes2.json();
    const outcomes = [cJson1, cJson2];

    assert.equal(capturedOutbound.length, 1, 'Concurrent invocations in real workerd must send strictly once');
    assert.equal(outcomes.filter((o) => o.action === 'sent').length, 1);
    assert.equal(
      outcomes.filter((o) => o.claimReason === 'already_in_flight' || o.claimReason === 'already_sent').length,
      1
    );

    // Verify Telegram adapter sent strictly to /sendMessage with /?view=calendar button
    assert.equal(
      capturedOutbound[0].url,
      `https://api.telegram.org/bot${FAKE_BOT_TOKEN}/sendMessage`
    );
    assert.equal(capturedOutbound[0].body.chat_id, FAKE_CHAT_ID);
    assert.equal(
      capturedOutbound[0].body.reply_markup.inline_keyboard[0][0].url,
      'https://duan.banghadengiacngo.io.vn/?view=calendar'
    );

    // Verify HMAC-protected POST /admin/status works in real workerd & replay nonce is persisted in SQLite
    const statusBody = JSON.stringify({ limit: 10 });
    const statusNonce = 'workerd_status_nonce_000001';
    const statusRes = await mf1.dispatchFetch('https://tbhgn-notifier.local/admin/status', {
      method: 'POST',
      headers: buildAdminHeaders('/admin/status', statusBody, statusNonce),
      body: statusBody,
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.statusReport.counts.sent, 1);
    assert.equal(statusJson.statusReport.deliveries[0].eventId, 'evt_lunar_2026_01_N_14');

    // Replay exact same nonce -> 409 NONCE_REPLAYED
    const replayRes = await mf1.dispatchFetch('https://tbhgn-notifier.local/admin/status', {
      method: 'POST',
      headers: buildAdminHeaders('/admin/status', statusBody, statusNonce),
      body: statusBody,
    });
    assert.equal(replayRes.status, 409);

    // ------------------------------------------------------------------------
    // 8. Shut down workerd Instance 1 & start fresh Instance 2 on same SQLite disk
    // ------------------------------------------------------------------------
    await mf1.dispose();
    mf1 = null;

    mf2 = createMiniflareInstance({
      persistDir,
      enabled: 'true',
      onOutbound: (req) => outboundResponder(req),
    });

    const ns2 = await mf2.getDurableObjectNamespace('LUNAR_REMINDER_DO');
    const stub2 = ns2.get(ns2.idFromName('tbhgn-lunar-primary'));

    // Re-dispatch same lunar event after full workerd restart -> MUST be `already_sent`
    const afterRestartRes = await stub2.fetch('https://do.internal/internal/dispatch-lunar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: sampleEvent14,
        nowIso: '2026-03-02T08:00:00+07:00',
      }),
    });
    const afterRestartJson = await afterRestartRes.json();
    assert.equal(afterRestartJson.deliveryStatus, 'sent');
    assert.equal(afterRestartJson.claimReason, 'already_sent');
    assert.equal(capturedOutbound.length, 1, 'Restarted workerd DO must preserve sent state and NOT resend');

    // ------------------------------------------------------------------------
    // 9. Crash mid-send (stale sending lease) recovery in real workerd SQLite DO
    // ------------------------------------------------------------------------
    const sampleEvent28 = {
      eventId: 'evt_lunar_2026_01_N_28',
      lunarYear: 2026,
      lunarMonth: 1,
      lunarDay: 28,
      isLeapMonth: false,
      solarDate: { year: 2026, month: 3, day: 16 },
      solarIso: '2026-03-16',
      weekdayName: 'Thứ Hai',
      canChiYear: 'Bính Ngọ',
      scheduledAt: '2026-03-16T07:00:00+07:00',
      windowExpiresAt: '2026-03-16T12:00:59+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
    };

    let releaseHangingOutbound;
    let outboundStartedResolve;
    const outboundStarted = new Promise((r) => {
      outboundStartedResolve = r;
    });

    outboundResponder = async (req) => {
      const body = await req.json();
      capturedOutbound.push({ url: req.url, body });
      outboundStartedResolve();
      await new Promise((resolve) => {
        releaseHangingOutbound = resolve;
      });
      return new MfResponse(JSON.stringify({ ok: true, result: { message_id: 9999 } }), {
        status: 200,
      });
    };

    // Start dispatch that claims `sending` in SQLite and starts outbound Telegram request
    const inFlightPromise = stub2
      .fetch('https://do.internal/internal/dispatch-lunar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: sampleEvent28,
          nowIso: '2026-03-16T07:00:00+07:00',
        }),
      })
      .catch(() => null);

    await outboundStarted;
    assert.equal(capturedOutbound.length, 2);

    // Abruptly terminate workerd Instance 2 while row is committed as `sending` on SQLite disk!
    await mf2.dispose();
    mf2 = null;
    if (releaseHangingOutbound) releaseHangingOutbound();
    await inFlightPromise;

    // Boot Instance 3 on the same SQLite disk -> evaluate on next hourly Cron after 30s lease has expired (08:00:00)
    mf3 = createMiniflareInstance({
      persistDir,
      enabled: 'true',
      onOutbound: async () => {
        capturedOutbound.push({ url: 'SHOULD_NEVER_BE_CALLED', body: null });
        return new MfResponse('unexpected', { status: 500 });
      },
    });

    const ns3 = await mf3.getDurableObjectNamespace('LUNAR_REMINDER_DO');
    const stub3 = ns3.get(ns3.idFromName('tbhgn-lunar-primary'));
    const recoveryRes = await stub3.fetch('https://do.internal/internal/dispatch-lunar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: sampleEvent28,
        nowIso: '2026-03-16T08:00:00+07:00',
      }),
    });
    const recoveryJson = await recoveryRes.json();
    assert.equal(recoveryJson.deliveryStatus, 'delivery_unknown');
    assert.equal(recoveryJson.claimReason, 'stale_sending_marked_unknown');
    assert.equal(recoveryJson.errorCode, 'STALE_SENDING_LEASE_RECOVERED');
    assert.equal(
      capturedOutbound.length,
      2,
      'Stale sending lease recovery must NEVER trigger a duplicate Telegram resend'
    );

    // Confirm /admin/status sees both `sent` (evt 14) and `delivery_unknown` (evt 28)
    const finalStatusBody = JSON.stringify({ limit: 10 });
    const finalStatusRes = await mf3.dispatchFetch('https://tbhgn-notifier.local/admin/status', {
      method: 'POST',
      headers: buildAdminHeaders('/admin/status', finalStatusBody, 'workerd_status_nonce_000002'),
      body: finalStatusBody,
    });
    assert.equal(finalStatusRes.status, 200);
    const finalStatus = await finalStatusRes.json();
    assert.equal(finalStatus.statusReport.counts.sent, 1);
    assert.equal(finalStatus.statusReport.counts.delivery_unknown, 1);
  } finally {
    if (mf1) await mf1.dispose();
    if (mf2) await mf2.dispose();
    if (mf3) await mf3.dispose();
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
});

test('Cloudflare wrangler dev --test-scheduled CLI smoke verification (ephemeral port, clean teardown)', async () => {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-wrangler-cli-'));
  const port = 18787 + Math.floor(Math.random() * 1000);
  const wranglerBin = path.join(WORKER_ROOT, 'node_modules', '.bin', 'wrangler');

  const child = spawn(
    wranglerBin,
    [
      'dev',
      '--test-scheduled',
      '--local',
      '--port',
      String(port),
      '--persist-to',
      persistDir,
      '--var',
      'LUNAR_REMINDER_ENABLED:false',
    ],
    {
      cwd: WORKER_ROOT,
      env: { ...process.env, CLOUDFLARE_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    // Wait up to 20s for wrangler dev HTTP server to answer /health
    const baseUrl = `http://127.0.0.1:${port}`;
    let ready = false;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`wrangler dev exited early (${child.exitCode}):\n${logs}`);
      }
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.ok) {
          ready = true;
          const json = await res.json();
          assert.equal(json.ok, true);
          assert.equal(json.service, 'tbhgn-notifier-worker');
          assert.equal(json.enabled, false);
          assert.equal(json.scheduleWindowVN, '07:00-12:00');
          break;
        }
      } catch {
        // Still booting
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(ready, true, `wrangler dev did not become ready in time:\n${logs}`);

    // Verify /preview via wrangler dev
    const prevRes = await fetch(`${baseUrl}/preview?date=2026-03-02&count=2`);
    assert.equal(prevRes.status, 200);
    const prevJson = await prevRes.json();
    assert.equal(prevJson.ok, true);
    assert.equal(prevJson.preview.todayLunar.day, 14);
    assert.equal(prevJson.preview.scheduleConfig.hourVN, 7);

    // Verify /__scheduled Cron trigger endpoint via wrangler dev --test-scheduled
    const schedRes = await fetch(`${baseUrl}/__scheduled?cron=0+0-5+*+*+*`);
    assert.equal(schedRes.status, 200);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const killer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(killer);
        resolve();
      });
    });
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
});

test('Cloudflare workerd native runtime: /internal/task-notify (disabled, HMAC, duplicate dedup, HTTP 429 retry, delivery_unknown, and DO isolation from Lunar)', async () => {
  assert.ok(
    fs.existsSync(DIST_ENTRY),
    `Expected Wrangler dry-run bundle at ${DIST_ENTRY}. Run "npm run deploy:dry-run" first.`
  );

  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-workerd-task-'));
  const capturedOutbound = [];
  let outboundHandler = async (req) => {
    const body = await req.json();
    capturedOutbound.push({ url: req.url, body });
    return new MfResponse(
      JSON.stringify({ ok: true, result: { message_id: 7000 + capturedOutbound.length } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  let mfDisabled;
  let mfEnabled;

  try {
    // 1. Disabled by default (TASK_NOTIFICATIONS_ENABLED=false) -> 503 TASK_NOTIFICATIONS_DISABLED, zero Telegram calls
    mfDisabled = createMiniflareInstance({
      persistDir,
      enabled: 'false',
      taskNotifyEnabled: 'false',
      onOutbound: (req) => outboundHandler(req),
    });

    const samplePayload = {
      eventId: 'evt_task_workerd_01_log_v1_tg_a1',
      eventKind: 'created',
      taskId: 'task_workerd_01',
      displayCode: '1.1',
      taskTitle: 'Biên tập chương 1 (workerd test)',
      actorName: 'Quốc Trần',
      occurredAtIso: '2026-04-12T03:00:00.000Z',
      changes: {
        statusTo: 'Đang làm',
        dueDateTo: '20/04/2026',
        assigneesText: 'Minh An',
      },
    };
    const sampleBody = JSON.stringify(samplePayload);

    const disabledRes = await mfDisabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(sampleBody, 'task_wd_nonce_disabled_01'),
        body: sampleBody,
      }
    );
    assert.equal(disabledRes.status, 503);
    const disabledJson = await disabledRes.json();
    assert.equal(disabledJson.errorCode, 'TASK_NOTIFICATIONS_DISABLED');
    assert.equal(capturedOutbound.length, 0);

    await mfDisabled.dispose();
    mfDisabled = null;

    // 2. Enabled instance (TASK_NOTIFICATIONS_ENABLED=true)
    mfEnabled = createMiniflareInstance({
      persistDir,
      enabled: 'false',
      taskNotifyEnabled: 'true',
      onOutbound: (req) => outboundHandler(req),
    });

    // 2a. Missing / invalid HMAC -> 401
    const unauthRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: sampleBody,
      }
    );
    assert.equal(unauthRes.status, 401);

    const badSigRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: {
          ...buildTaskNotifyHeaders(sampleBody, 'task_wd_nonce_badsig_01'),
          'x-tbhgn-signature': '0'.repeat(64),
        },
        body: sampleBody,
      }
    );
    assert.equal(badSigRes.status, 401);

    // 2b. Valid HMAC -> 200 sent with deep link /?task=task_workerd_01
    const sentRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(sampleBody, 'task_wd_nonce_valid_001'),
        body: sampleBody,
      }
    );
    assert.equal(sentRes.status, 200);
    const sentJson = await sentRes.json();
    assert.equal(sentJson.ok, true);
    assert.equal(sentJson.action, 'sent');
    assert.equal(capturedOutbound.length, 1);
    assert.equal(
      capturedOutbound[0].body.reply_markup.inline_keyboard[0][0].url,
      'https://duan.banghadengiacngo.io.vn/?task=task_workerd_01'
    );

    // 2c. Replay exact same nonce -> 409 NONCE_REPLAYED
    const replayRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(sampleBody, 'task_wd_nonce_valid_001'),
        body: sampleBody,
      }
    );
    assert.equal(replayRes.status, 409);

    // 2d. Duplicate eventId with fresh nonce -> 200 skipped (already_sent), zero duplicate send
    const dupRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(sampleBody, 'task_wd_nonce_valid_002'),
        body: sampleBody,
      }
    );
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.action, 'skipped');
    assert.equal(dupJson.claimReason, 'already_sent');
    assert.equal(capturedOutbound.length, 1);

    // 3. HTTP 429 rate-limit -> 429 retry_scheduled + Retry-After, immediate retry returns 429 retry_backoff_active
    const payload429 = {
      ...samplePayload,
      eventId: 'evt_task_workerd_429_log_v2_tg_b2',
      taskId: 'task_workerd_429',
    };
    const body429 = JSON.stringify(payload429);

    outboundHandler = async (req) => {
      const body = await req.json();
      capturedOutbound.push({ url: req.url, body });
      return new MfResponse(
        JSON.stringify({
          ok: false,
          error_code: 429,
          description: 'Too Many Requests: retry after 12',
          parameters: { retry_after: 12 },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '12' } }
      );
    };

    const rateRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(body429, 'task_wd_nonce_429_00001'),
        body: body429,
      }
    );
    assert.equal(rateRes.status, 429);
    const rateJson = await rateRes.json();
    assert.equal(rateJson.action, 'retry_scheduled');
    assert.equal(rateJson.deliveryStatus, 'retry_pending');
    assert.ok(Number(rateRes.headers.get('retry-after')) >= 12);
    assert.equal(capturedOutbound.length, 2);

    // Immediate re-dispatch while DO backoff is active -> 429 retry_backoff_active, zero extra Telegram call
    const earlyRetryRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(body429, 'task_wd_nonce_429_00002'),
        body: body429,
      }
    );
    assert.equal(earlyRetryRes.status, 429);
    const earlyRetryJson = await earlyRetryRes.json();
    assert.equal(earlyRetryJson.action, 'retry_scheduled');
    assert.equal(earlyRetryJson.claimReason, 'retry_backoff_active');
    assert.equal(capturedOutbound.length, 2);

    // 4. Ambiguous upstream failure -> delivery_unknown (NEVER blindly resent!)
    const payloadUnknown = {
      ...samplePayload,
      eventId: 'evt_task_workerd_unk_log_v3_tg_c3',
      taskId: 'task_workerd_unk',
    };
    const bodyUnknown = JSON.stringify(payloadUnknown);

    outboundHandler = async (req) => {
      const body = await req.json();
      capturedOutbound.push({ url: req.url, body });
      return new MfResponse('upstream gateway timeout', { status: 504 });
    };

    const unkRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(bodyUnknown, 'task_wd_nonce_unk_00001'),
        body: bodyUnknown,
      }
    );
    assert.equal(unkRes.status, 502);
    const unkJson = await unkRes.json();
    assert.equal(unkJson.action, 'delivery_unknown');
    assert.equal(unkJson.deliveryStatus, 'delivery_unknown');
    assert.equal(capturedOutbound.length, 3);

    // Re-dispatch unknown event -> 502 delivery_unknown (delivery_unknown_manual_check), zero extra Telegram call
    const unkAgainRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/internal/task-notify',
      {
        method: 'POST',
        headers: buildTaskNotifyHeaders(bodyUnknown, 'task_wd_nonce_unk_00002'),
        body: bodyUnknown,
      }
    );
    assert.equal(unkAgainRes.status, 502);
    const unkAgainJson = await unkAgainRes.json();
    assert.equal(unkAgainJson.action, 'delivery_unknown');
    assert.equal(unkAgainJson.deliveryStatus, 'delivery_unknown');
    assert.equal(unkAgainJson.claimReason, 'delivery_unknown_manual_check');
    assert.equal(capturedOutbound.length, 3);

    // 5. Strict DO isolation: Lunar DO (`tbhgn-lunar-primary`) via /admin/status must have ZERO task records
    const statusBody = JSON.stringify({ limit: 20 });
    const lunarStatusRes = await mfEnabled.dispatchFetch(
      'https://tbhgn-notifier.local/admin/status',
      {
        method: 'POST',
        headers: buildAdminHeaders('/admin/status', statusBody, 'task_wd_lunar_iso_0001'),
        body: statusBody,
      }
    );
    assert.equal(lunarStatusRes.status, 200);
    const lunarStatus = await lunarStatusRes.json();
    assert.equal(lunarStatus.ok, true);
    assert.equal(lunarStatus.statusReport.deliveries.length, 0);
    assert.equal(lunarStatus.statusReport.counts.sent, 0);
    assert.equal(lunarStatus.statusReport.counts.delivery_unknown, 0);
  } finally {
    if (mfDisabled) await mfDisabled.dispose();
    if (mfEnabled) await mfEnabled.dispose();
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
});
