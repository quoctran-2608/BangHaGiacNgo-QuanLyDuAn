import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import type { ActivityLog, TaskItem } from '../../src/types/project.js';
import {
  buildCommentActivityLogId,
  buildTaskNotificationFromActivityLog,
  buildVersionedActivityLogId,
  computeTaskUpdateDiff,
  DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
  DEFAULT_TASK_NOTIFICATION_SETTINGS,
  isExcludedTechnicalActivity,
  isUserOptedInTelegramLogId,
  type TaskNotificationEventModes,
  type TaskNotificationEventPayload,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';
import {
  sanitizeTaskNotificationSettings,
  TaskNotifierStateStore,
} from './stateStore.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  parseTaskNotifierEnvConfig,
  TaskNotificationProcessor,
  validateTaskWorkerUrl,
} from './processor.js';
import {
  createTaskNotificationFirestoreReader,
  type FirestorePaginatedResult,
  type FirestorePaginationCursor,
  type TaskNotificationFirestoreReader,
} from './firestoreReader.js';
import { createTaskNotificationAdminHandlers } from './router.js';

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: 'task_01',
    displayCode: '1.1',
    parentId: null,
    sortOrder: 1,
    categoryId: 'cat_content',
    category: 'Nội dung',
    title: 'Biên tập chương 1',
    assignees: ['Minh An'],
    assigneeUids: ['uid_an'],
    approverUids: ['uid_admin'],
    status: 'Chưa bắt đầu',
    nextStep: 'Đọc bản thảo',
    dueDate: '2026-04-20',
    referenceLinks: [],
    resultLinks: [],
    notes: '',
    reviewFlags: [],
    version: 1,
    updatedAt: '2026-04-10T01:00:00.000Z',
    updatedBy: 'uid_admin',
    archivedAt: null,
    archivedBy: null,
    ...overrides,
  };
}

function makeLog(overrides: Partial<ActivityLog> = {}): ActivityLog {
  return {
    id: 'log_v2_abc123',
    taskId: 'task_01',
    actorUid: 'uid_admin',
    actorName: 'Quốc Trần',
    action: 'update',
    summary: 'Cập nhật công việc',
    createdAt: '2026-04-10T02:00:00.000Z',
    ...overrides,
  };
}

const ALL_CORE_AUTO_MODES: TaskNotificationEventModes = {
  create: 'auto',
  statusChange: 'auto',
  complete: 'auto',
  reopen: 'auto',
  assignee: 'auto',
  dueDate: 'auto',
  comment: 'off',
  archiveRestore: 'off',
  minorUpdate: 'off',
};

function enabledSettings(
  overrides: {
    enabled?: boolean;
    activatedAt?: string | null;
    eventModes?: Partial<TaskNotificationEventModes>;
  } = {}
): TaskNotificationSettings {
  return {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    enabled: overrides.enabled ?? true,
    activatedAt:
      overrides.activatedAt !== undefined
        ? overrides.activatedAt
        : '2026-04-10T01:30:00.000Z',
    eventModes: {
      ...ALL_CORE_AUTO_MODES,
      ...(overrides.eventModes ?? {}),
    },
  };
}

class InMemoryFirestoreReader implements TaskNotificationFirestoreReader {
  tasks: TaskItem[] = [];
  logsByTaskId = new Map<string, ActivityLog[]>();
  commentLogs: Array<{ taskId: string; log: ActivityLog }> = [];
  memberNames = new Map<string, string>([
    ['uid_an', 'Minh An'],
    ['uid_binh', 'Thanh Bình'],
    ['uid_admin', 'Quốc Trần'],
  ]);
  ready = true;

  async listTasksUpdatedSince(sinceIso: string): Promise<TaskItem[]> {
    return this.tasks
      .filter((t) => (t.updatedAt ?? '') >= sinceIso)
      .sort((a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? ''));
  }

  async listTaskActivityLogs(taskId: string): Promise<ActivityLog[]> {
    return [...(this.logsByTaskId.get(taskId) ?? [])];
  }

  async listTaskActivityLogsSince(taskId: string, sinceIso: string): Promise<ActivityLog[]> {
    const sinceMs = Date.parse(sinceIso);
    return [...(this.logsByTaskId.get(taskId) ?? [])].filter(
      (log) => !Number.isFinite(sinceMs) || Date.parse(log.createdAt) >= sinceMs
    );
  }

  async listRecentCommentActivityLogs(
    sinceIso: string
  ): Promise<Array<{ taskId: string; log: ActivityLog }>> {
    return this.commentLogs
      .filter((entry) => entry.log.createdAt >= sinceIso)
      .sort((a, b) => a.log.createdAt.localeCompare(b.log.createdAt));
  }

  async getTaskById(taskId: string): Promise<TaskItem | null> {
    return this.tasks.find((t) => t.id === taskId) ?? null;
  }

  async getMemberDisplayNames(): Promise<Map<string, string>> {
    return new Map(this.memberNames);
  }
}

function makeTempStateFile(): { dir: string; filePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhgn-task-notif-'));
  return { dir, filePath: path.join(dir, 'state.json') };
}

function makeMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = null;
  const headers: Record<string, string> = {};
  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
    getHeaders: () => headers,
  };
}

// ============================================================================
// 1. ENVIRONMENT CONFIG & BRIDGE ISOLATION
// ============================================================================

test('Env config: safe defaults (disabled, 60s poll) and strict independence from MCP Firestore Bridge', () => {
  assert.equal(DEFAULT_POLL_INTERVAL_MS, 60_000);

  // Default disabled even if MCP bridge vars are populated
  const defaultCfg = parseTaskNotifierEnvConfig({
    MCP_FIRESTORE_BRIDGE_MODE: 'service_account_file',
    MCP_FIRESTORE_CREDENTIALS_FILE: '/etc/tbhgn/mcp-sa.json',
  });
  assert.equal(defaultCfg.serverEnvEnabled, false);
  assert.equal(defaultCfg.pollIntervalMs, 60_000);
  assert.equal(defaultCfg.bridgeMode, 'disabled');
  assert.equal(defaultCfg.credentialsFile, undefined);
  assert.equal(defaultCfg.hmacSecret, '');

  // Enabled, but only MCP bridge vars set -> Task Notifier MUST NOT inherit MCP bridge vars
  const enabledNoTaskBridge = parseTaskNotifierEnvConfig({
    TASK_NOTIFIER_ENABLED: 'true',
    MCP_FIRESTORE_BRIDGE_MODE: 'service_account_file',
    MCP_FIRESTORE_CREDENTIALS_FILE: '/etc/tbhgn/mcp-sa.json',
  });
  assert.equal(enabledNoTaskBridge.serverEnvEnabled, true);
  assert.equal(enabledNoTaskBridge.bridgeMode, 'disabled');
  assert.equal(enabledNoTaskBridge.credentialsFile, undefined);

  // Enabled with explicit Task Notifier bridge vars -> works on VPS
  const enabledWithTaskBridge = parseTaskNotifierEnvConfig({
    TASK_NOTIFIER_ENABLED: 'true',
    TASK_NOTIFIER_FIRESTORE_BRIDGE_MODE: 'service_account_file',
    TASK_NOTIFIER_FIRESTORE_CREDENTIALS_FILE: '/etc/tbhgn/task-notifier-sa.json',
    TASK_NOTIFY_HMAC_SECRET: 'secret_0123456789_0123456789_0123456789',
  });
  assert.equal(enabledWithTaskBridge.serverEnvEnabled, true);
  assert.equal(enabledWithTaskBridge.bridgeMode, 'service_account_file');
  assert.equal(
    enabledWithTaskBridge.credentialsFile,
    '/etc/tbhgn/task-notifier-sa.json'
  );
  assert.equal(
    enabledWithTaskBridge.hmacSecret,
    'secret_0123456789_0123456789_0123456789'
  );
});

// ============================================================================
// 2. DEFAULTS, SAFE MIGRATION & DIFF / CLASSIFICATION
// ============================================================================

test('Default settings: master enabled=false + 6 OPTIONAL core events + 3 OFF events; legacy boolean migration never auto-upgrades to AUTO', () => {
  assert.equal(DEFAULT_TASK_NOTIFICATION_SETTINGS.enabled, false);
  assert.deepEqual(DEFAULT_TASK_NOTIFICATION_EVENT_MODES, {
    create: 'optional',
    statusChange: 'optional',
    complete: 'optional',
    reopen: 'optional',
    assignee: 'optional',
    dueDate: 'optional',
    comment: 'off',
    archiveRestore: 'off',
    minorUpdate: 'off',
  });

  // Legacy boolean state migration: true -> optional, false -> off (NEVER auto!)
  const migrated = sanitizeTaskNotificationSettings({
    enabled: true,
    notifyCreate: true,
    notifyStatusAndComplete: true,
    notifyAssignee: false,
    notifyDueDate: true,
    notifyComment: true,
    notifyArchiveRestore: false,
  });
  assert.equal(migrated.enabled, true);
  assert.deepEqual(migrated.eventModes, {
    create: 'optional',
    statusChange: 'optional',
    complete: 'optional',
    reopen: 'optional',
    assignee: 'off',
    dueDate: 'optional',
    comment: 'optional',
    archiveRestore: 'off',
    minorUpdate: 'off',
  });
  for (const mode of Object.values(migrated.eventModes)) {
    assert.notEqual(mode, 'auto', 'Legacy boolean migration must NEVER set AUTO');
  }
});

test('computeTaskUpdateDiff detects true no-op edits without emitting changes', () => {
  const existing = makeTask();
  const diff = computeTaskUpdateDiff(
    existing,
    {
      title: existing.title,
      status: existing.status,
      dueDate: existing.dueDate,
      assigneeUids: [...existing.assigneeUids],
      assignees: [...existing.assignees],
      nextStep: '  Đọc bản thảo  ',
      notes: '',
    },
    true
  );
  assert.equal(diff.hasAnyChange, false);
  assert.equal(diff.statusChanged, false);
  assert.equal(diff.dueDateChanged, false);
  assert.equal(diff.assigneesChanged, false);
});

test('computeTaskUpdateDiff consolidates multiple changes into ONE structured Vietnamese message without email PII', () => {
  const existing = makeTask({
    status: 'Chưa bắt đầu',
    dueDate: '2026-04-20',
    assigneeUids: ['uid_an'],
    assignees: ['Minh An'],
  });
  const diff = computeTaskUpdateDiff(
    existing,
    {
      status: 'Đang làm',
      dueDate: '2026-04-25',
      assigneeUids: ['uid_an', 'uid_binh'],
      assignees: ['Minh An', 'Thanh Bình (binh@example.com)'],
    },
    true
  );

  assert.equal(diff.hasAnyChange, true);
  assert.equal(diff.action, 'status_change');
  assert.ok(diff.summary.includes('Trạng thái: Chưa bắt đầu → Đang làm'));
  assert.ok(diff.summary.includes('Hạn hoàn thành: 20/04/2026 → 25/04/2026'));
  assert.ok(diff.summary.includes('Người phụ trách: Minh An, Thanh Bình'));
  assert.equal(diff.summary.includes('@'), false);

  const updatedTask = makeTask({
    status: 'Đang làm',
    dueDate: '2026-04-25',
    assigneeUids: ['uid_an', 'uid_binh'],
    assignees: ['Minh An', 'Thanh Bình'],
  });
  const log = makeLog({ action: diff.action, summary: diff.summary });

  // Mixed modes in ONE save: statusChange=AUTO, dueDate=OPTIONAL (unchecked), assignee=OFF -> 1 message with status only
  const mixedUnchecked = buildTaskNotificationFromActivityLog({
    task: updatedTask,
    log,
    memberNamesByUid: new Map([
      ['uid_an', 'Minh An'],
      ['uid_binh', 'Thanh Bình'],
    ]),
    settings: enabledSettings({
      eventModes: {
        statusChange: 'auto',
        dueDate: 'optional',
        assignee: 'off',
      },
    }),
  });
  assert.ok(mixedUnchecked);
  assert.equal(mixedUnchecked.changes.statusTo, 'Đang làm');
  assert.equal(mixedUnchecked.changes.dueDateTo, undefined);
  assert.equal(mixedUnchecked.changes.assigneesChanged, undefined);

  // Same save WITH user opt-in checkbox -> 1 consolidated message with status + dueDate (assignee still OFF)
  const mixedChecked = buildTaskNotificationFromActivityLog({
    task: updatedTask,
    log: makeLog({
      id: buildVersionedActivityLogId(2, 'checked1', { notifyTelegram: true }),
      action: diff.action,
      summary: diff.summary,
    }),
    memberNamesByUid: new Map([
      ['uid_an', 'Minh An'],
      ['uid_binh', 'Thanh Bình'],
    ]),
    settings: enabledSettings({
      eventModes: {
        statusChange: 'auto',
        dueDate: 'optional',
        assignee: 'off',
      },
    }),
  });
  assert.ok(mixedChecked);
  assert.equal(mixedChecked.changes.statusTo, 'Đang làm');
  assert.equal(mixedChecked.changes.dueDateTo, '25/04/2026');
  assert.equal(mixedChecked.changes.assigneesChanged, undefined);
});

test('Per-event OFF / OPTIONAL / AUTO modes & opt-in log IDs enforce exact behavior for all 9 event types', () => {
  const memberNamesByUid = new Map([
    ['uid_an', 'Minh An'],
    ['uid_binh', 'Thanh Bình'],
  ]);

  const optInCreateId = buildVersionedActivityLogId(1, 'abc123', { notifyTelegram: true });
  const normalCreateId = buildVersionedActivityLogId(1, 'abc123', { notifyTelegram: false });
  const optInUpdateId = buildVersionedActivityLogId(2, 'xyz789', { notifyTelegram: true });
  const normalUpdateId = buildVersionedActivityLogId(2, 'xyz789', { notifyTelegram: false });
  const optInCommentId = buildCommentActivityLogId('c999', true);
  const normalCommentId = buildCommentActivityLogId('c999', false);

  assert.equal(optInCreateId, 'log_v1_tg_abc123');
  assert.equal(normalCreateId, 'log_v1_abc123');
  assert.equal(optInUpdateId, 'log_v2_tg_xyz789');
  assert.equal(normalUpdateId, 'log_v2_xyz789');
  assert.equal(isUserOptedInTelegramLogId(optInCreateId), true);
  assert.equal(isUserOptedInTelegramLogId(normalCreateId), false);
  assert.equal(isUserOptedInTelegramLogId(optInCommentId), true);
  assert.equal(isUserOptedInTelegramLogId(normalCommentId), false);
  assert.equal(isUserOptedInTelegramLogId('init_log_tg_1'), false);
  assert.equal(isUserOptedInTelegramLogId('import_b2_tg_1'), false);
  assert.equal(isUserOptedInTelegramLogId('log_xfer_tg_1'), false);

  // With default per-event modes (6 OPTIONAL, 3 OFF) and master enabled=true:
  const defaultEnabled: TaskNotificationSettings = {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    enabled: true,
    activatedAt: '2026-04-10T01:00:00.000Z',
    eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES },
  };

  // Create: OPTIONAL -> unchecked NOT sent, checked SENT
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: normalCreateId, action: 'create', summary: 'Tạo công việc mới' }),
      memberNamesByUid,
      settings: defaultEnabled,
    }),
    null
  );
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: optInCreateId, action: 'create', summary: 'Tạo công việc mới' }),
      memberNamesByUid,
      settings: defaultEnabled,
    })?.eventKind,
    'created'
  );

  // Minor update: OFF by default -> NOT sent even when user ticked checkbox!
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({
        id: optInUpdateId,
        action: 'update',
        summary: 'Cập nhật ghi chú/tài liệu',
      }),
      memberNamesByUid,
      settings: defaultEnabled,
    }),
    null
  );

  // Minor update when explicitly set to OPTIONAL: sent ONLY when checked, PII stripped
  const minorOptPayload = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: makeLog({
      id: optInUpdateId,
      action: 'update',
      summary: 'Cập nhật bước tiếp theo (email@example.com)',
    }),
    memberNamesByUid,
    settings: enabledSettings({
      eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES, minorUpdate: 'optional' },
    }),
  });
  assert.equal(minorOptPayload?.eventKind, 'updated');
  assert.ok(minorOptPayload?.changes.summaryNote?.includes('Cập nhật bước tiếp theo'));
  assert.equal(minorOptPayload?.changes.summaryNote?.includes('@'), false);

  // Comment: OFF by default -> never sent even if checked; OPTIONAL -> sent when checked
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: optInCommentId, action: 'comment', summary: 'Góp ý mới' }),
      memberNamesByUid,
      settings: defaultEnabled,
    }),
    null
  );
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: optInCommentId, action: 'comment', summary: 'Góp ý mới' }),
      memberNamesByUid,
      settings: enabledSettings({
        eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES, comment: 'optional' },
      }),
    })?.eventKind,
    'commented'
  );

  // Archive / Restore: OFF by default -> never sent even if checked; AUTO -> sent
  const archLog = makeLog({
    id: buildVersionedActivityLogId(4, 'a1', { notifyTelegram: true, tag: 'arch' }),
    action: 'archive',
    summary: 'Chuyển công việc vào lưu trữ',
  });
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: archLog,
      memberNamesByUid,
      settings: defaultEnabled,
    }),
    null
  );
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: archLog,
      memberNamesByUid,
      settings: enabledSettings({
        eventModes: { ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES, archiveRestore: 'auto' },
      }),
    })?.eventKind,
    'archived'
  );
});

test('Excludes seed, import, migration, test records, disabled master switch, and historical logs before cutoff', () => {
  const settings = enabledSettings({ activatedAt: '2026-04-10T02:00:00.000Z' });
  const memberNamesByUid = new Map([['uid_an', 'Minh An']]);

  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask({ isTestRecord: true }),
      log: makeLog({ id: 'log_v1_tg_test', action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
      memberNamesByUid,
      settings,
    }),
    null
  );

  for (const logId of ['init_log_1', 'import_b2_01', 'log_xfer_99']) {
    assert.equal(
      buildTaskNotificationFromActivityLog({
        task: makeTask(),
        log: makeLog({ id: logId, action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
        memberNamesByUid,
        settings,
      }),
      null
    );
  }

  // Before activatedAt
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: 'log_v1_tg_old', action: 'create', createdAt: '2026-04-10T01:59:59.000Z' }),
      memberNamesByUid,
      settings,
    }),
    null
  );

  // Master switch disabled
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: 'log_v1_tg_new', action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
      memberNamesByUid,
      settings: { ...settings, enabled: false },
    }),
    null
  );
});

// ============================================================================
// 3. PROCESSOR: NO BACKFILL ON ENABLE OR MODE UPGRADE, RESTART DEDUP, 429 RETRY
// ============================================================================

test('Processor: stays idle when serverEnvEnabled=false or master enabled=false', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const store = new TaskNotifierStateStore(filePath);
    const reader = new InMemoryFirestoreReader();
    reader.tasks = [makeTask({ updatedAt: '2026-04-10T03:00:00.000Z' })];
    reader.logsByTaskId.set('task_01', [
      makeLog({ id: 'log_v1_tg_1', action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
    ]);

    let workerCalls = 0;
    const processor = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: false,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'secret_0123456789_0123456789_0123456789',
      allowLoopbackWorkerForTest: true,
      fetchImpl: (async () => {
        workerCalls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    const res = await processor.runTick();
    assert.equal(res.skippedReason, 'server_env_disabled');
    assert.equal(workerCalls, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Processor: upgrading event mode (OPTIONAL -> AUTO) does NOT backfill old unchecked logs, and non-Telegram events still advance checkpoint', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T02:00:00.000Z');
    const reader = new InMemoryFirestoreReader();
    const store = new TaskNotifierStateStore(filePath);

    // Enable master switch at 02:00:00Z (defaults: create='optional')
    store.updateSettings({ enabled: true }, 'uid_admin', new Date(clockMs).toISOString());

    const sentIds: string[] = [];
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      sentIds.push(payload.eventId);
      return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
    }) as typeof fetch;

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    // At 02:05:00Z, user creates a task WITHOUT checking Telegram (non-Telegram event under OPTIONAL)
    clockMs = Date.parse('2026-04-10T02:05:00.000Z');
    reader.tasks.push(makeTask({ id: 'task_unchecked', updatedAt: '2026-04-10T02:05:00.000Z' }));
    reader.logsByTaskId.set('task_unchecked', [
      makeLog({
        id: 'log_v1_unchecked',
        taskId: 'task_unchecked',
        action: 'create',
        createdAt: '2026-04-10T02:05:00.000Z',
      }),
    ]);

    const tick1 = await proc.runTick();
    assert.equal(tick1.delivered, 0);
    assert.equal(sentIds.length, 0);
    // Non-Telegram event MUST still advance checkpoint!
    assert.equal(store.getCheckpointIso(), '2026-04-10T02:05:00.000Z');

    // At 02:10:00Z, Admin switches `create` from OPTIONAL -> AUTO.
    // Historical unchecked log from 02:05:00Z MUST NOT be backfilled!
    clockMs = Date.parse('2026-04-10T02:10:00.000Z');
    store.updateSettings(
      { eventModes: { create: 'auto' } },
      'uid_admin',
      new Date(clockMs).toISOString()
    );
    assert.equal(store.getSettings().activatedAt, '2026-04-10T02:10:00.000Z');
    assert.equal(store.getCheckpointIso(), '2026-04-10T02:10:00.000Z');

    const tick2 = await proc.runTick();
    assert.equal(tick2.delivered, 0);
    assert.equal(sentIds.length, 0);

    // At 02:12:00Z, a new task created without opt-in IS sent under AUTO
    clockMs = Date.parse('2026-04-10T02:12:00.000Z');
    reader.tasks.push(makeTask({ id: 'task_auto', updatedAt: '2026-04-10T02:12:00.000Z' }));
    reader.logsByTaskId.set('task_auto', [
      makeLog({
        id: 'log_v1_auto',
        taskId: 'task_auto',
        action: 'create',
        createdAt: '2026-04-10T02:12:00.000Z',
      }),
    ]);

    const tick3 = await proc.runTick();
    assert.equal(tick3.delivered, 1);
    assert.deepEqual(sentIds, ['evt_task_task_auto_log_v1_auto']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP 429 Retry: honors Retry-After and does NOT drop or burn attempts on Worker retry_backoff_active', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T04:00:00.000Z');
    const reader = new InMemoryFirestoreReader();
    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings(
      { enabled: true, eventModes: { create: 'auto' } },
      'uid_admin',
      '2026-04-10T03:50:00.000Z'
    );

    reader.tasks = [makeTask({ id: 'task_429', updatedAt: '2026-04-10T03:55:00.000Z' })];
    reader.logsByTaskId.set('task_429', [
      makeLog({
        id: 'log_v1_429',
        taskId: 'task_429',
        action: 'create',
        createdAt: '2026-04-10T03:55:00.000Z',
      }),
    ]);

    let callCount = 0;
    const mockFetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            ok: false,
            action: 'retry_scheduled',
            deliveryStatus: 'retry_pending',
            retryAfterSeconds: 45,
            errorCode: 'TELEGRAM_RATE_LIMITED_429',
          }),
          { status: 429, headers: { 'Retry-After': '45' } }
        );
      }
      if (callCount === 2) {
        return new Response(
          JSON.stringify({
            ok: false,
            action: 'retry_scheduled',
            claimReason: 'retry_backoff_active',
            deliveryStatus: 'retry_pending',
            retryAfterSeconds: 20,
          }),
          { status: 429, headers: { 'Retry-After': '20' } }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, action: 'sent', deliveryStatus: 'sent' }),
        { status: 200 }
      );
    }) as typeof fetch;

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    const tick1 = await proc.runTick();
    assert.equal(tick1.retried, 1);
    assert.equal(store.getRetryQueue()[0].attempts, 1);
    assert.equal(Date.parse(store.getRetryQueue()[0].nextAttemptAtIso), clockMs + 45_000);

    clockMs += 45_000;
    const tick2 = await proc.runTick();
    assert.equal(tick2.retried, 1);
    assert.equal(store.getRetryQueue()[0].attempts, 1);
    assert.equal(Date.parse(store.getRetryQueue()[0].nextAttemptAtIso), clockMs + 20_000);

    clockMs += 20_000;
    const tick3 = await proc.runTick();
    assert.equal(tick3.delivered, 1);
    assert.equal(store.getRetryQueue().length, 0);
    assert.equal(callCount, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. RETRY QUEUE OVERFLOW: BACKPRESSURE WITHOUT EVICTING VALID RETRIES
// ============================================================================

test('Retry Queue Overflow: prunes >24h expired items, NEVER evicts valid retries, pauses ingestion, holds checkpoint, and delivers all events once backlog drains', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T06:00:00.000Z');
    const store = new TaskNotifierStateStore(filePath, { maxRetryQueueItems: 3 });
    store.updateSettings(
      { enabled: true, eventModes: { create: 'auto' } },
      'uid_admin',
      '2026-04-10T05:50:00.000Z'
    );

    // Seed 1 truly expired (>24h old) item into retry queue — must be pruned cleanly
    store.upsertRetry(
      {
        event: {
          eventId: 'evt_task_expired_24h',
          eventKind: 'created',
          taskId: 'task_expired',
          displayCode: '0.0',
          taskTitle: 'Old expired retry',
          actorName: 'Admin',
          occurredAtIso: '2026-04-08T01:00:00.000Z',
          changes: {},
        },
        attempts: 1,
        nextAttemptAtIso: '2026-04-10T07:00:00.000Z',
        lastErrorCode: 'WORKER_NETWORK_ERROR',
      },
      clockMs
    );
    assert.equal(store.getRetryQueue().length, 1);

    const reader = new InMemoryFirestoreReader();
    const taskIds = ['task_bp_1', 'task_bp_2', 'task_bp_3', 'task_bp_4', 'task_bp_5'];
    reader.tasks = taskIds.map((id, idx) =>
      makeTask({
        id,
        updatedAt: new Date(
          Date.parse('2026-04-10T05:51:00.000Z') + idx * 1000
        ).toISOString(),
      })
    );
    for (let idx = 0; idx < taskIds.length; idx += 1) {
      const id = taskIds[idx];
      reader.logsByTaskId.set(id, [
        makeLog({
          id: `log_v1_${id}`,
          taskId: id,
          action: 'create',
          createdAt: new Date(
            Date.parse('2026-04-10T05:51:00.000Z') + idx * 1000
          ).toISOString(),
        }),
      ]);
    }

    let rateLimited = true;
    const deliveredIds: string[] = [];
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      if (rateLimited) {
        return new Response(
          JSON.stringify({ ok: false, action: 'retry_scheduled', retryAfterSeconds: 60 }),
          { status: 429, headers: { 'Retry-After': '60' } }
        );
      }
      deliveredIds.push(payload.eventId);
      return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
    }) as typeof fetch;

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    // Tick 1: expired retry pruned; tasks 1..3 fill queue (3/3); task 4 hits queueFull ->
    // MUST NOT evict task 1, MUST NOT mark task 4 processed, MUST hold checkpoint at task 3!
    const tick1 = await proc.runTick();
    assert.equal(tick1.prunedExpiredRetries, 1);
    assert.equal(tick1.retried, 3);
    assert.equal(tick1.pausedForBacklog, true);

    const queueAfter1 = store.getRetryQueue();
    assert.equal(queueAfter1.length, 3);
    assert.deepEqual(
      queueAfter1.map((q) => q.event.eventId),
      [
        'evt_task_task_bp_1_log_v1_task_bp_1',
        'evt_task_task_bp_2_log_v1_task_bp_2',
        'evt_task_task_bp_3_log_v1_task_bp_3',
      ]
    );
    assert.equal(store.hasProcessedEvent('evt_task_task_bp_4_log_v1_task_bp_4'), false);
    assert.equal(store.hasProcessedEvent('evt_task_task_bp_5_log_v1_task_bp_5'), false);
    assert.equal(store.getCheckpointIso(), '2026-04-10T05:51:02.000Z'); // strictly before task_bp_4 (05:51:03Z)

    // Tick 2 at +10s (retries not due yet): queue still full -> pauses immediately, scans 0 tasks, holds checkpoint
    clockMs += 10_000;
    const tick2 = await proc.runTick();
    assert.equal(tick2.skippedReason, 'retry_queue_full');
    assert.equal(tick2.pausedForBacklog, true);
    assert.equal(tick2.scannedTasks, 0);
    assert.equal(store.getCheckpointIso(), '2026-04-10T05:51:02.000Z');

    // Tick 3 at +60s with Telegram recovered -> drains all 3 retries FIRST, then delivers task 4 & task 5!
    clockMs += 60_000;
    rateLimited = false;
    const tick3 = await proc.runTick();
    assert.equal(tick3.pausedForBacklog, false);
    assert.equal(tick3.delivered, 5);
    assert.equal(store.getRetryQueue().length, 0);
    assert.deepEqual(deliveredIds, [
      'evt_task_task_bp_1_log_v1_task_bp_1',
      'evt_task_task_bp_2_log_v1_task_bp_2',
      'evt_task_task_bp_3_log_v1_task_bp_3',
      'evt_task_task_bp_4_log_v1_task_bp_4',
      'evt_task_task_bp_5_log_v1_task_bp_5',
    ]);
    assert.equal(store.getCheckpointIso(), '2026-04-10T05:51:04.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. CHECKPOINT & PAGINATION (>50 IDENTICAL-TS TASKS, IDENTICAL-TS LOGS, >30 LOGS/TASK, MID-PAGINATION RESTART)
// ============================================================================

test('Pagination: 55 tasks with IDENTICAL timestamp, multiple identical-timestamp logs, and simulated restart mid-pagination deliver 100% with zero duplicates', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const baseMs = Date.parse('2026-04-10T05:00:00.000Z');
    const identicalIso = '2026-04-10T05:01:00.000Z';

    const store1 = new TaskNotifierStateStore(filePath);
    store1.updateSettings(
      { enabled: true, eventModes: { create: 'auto', statusChange: 'auto' } },
      'uid_admin',
      new Date(baseMs).toISOString()
    );

    // 55 tasks ALL sharing the EXACT SAME updatedAt timestamp!
    // Plus task_000 has 3 activityLogs sharing the EXACT SAME createdAt timestamp!
    const allTasks: TaskItem[] = [];
    const logsMap = new Map<string, ActivityLog[]>();
    for (let i = 0; i < 55; i += 1) {
      const id = `task_${String(i).padStart(3, '0')}`;
      allTasks.push(makeTask({ id, displayCode: `T.${i}`, updatedAt: identicalIso }));
      if (i === 0) {
        logsMap.set(id, [
          makeLog({ id: 'log_v1_a', taskId: id, action: 'create', createdAt: identicalIso }),
          makeLog({
            id: 'log_v2_b',
            taskId: id,
            action: 'status_change',
            summary: 'Trạng thái: Chưa bắt đầu → Đang làm',
            createdAt: identicalIso,
          }),
          makeLog({
            id: 'log_v3_c',
            taskId: id,
            action: 'status_change',
            summary: 'Trạng thái: Đang làm → Chờ duyệt',
            createdAt: identicalIso,
          }),
        ]);
      } else {
        logsMap.set(id, [
          makeLog({
            id: `log_v1_${id}`,
            taskId: id,
            action: 'create',
            createdAt: identicalIso,
          }),
        ]);
      }
    }

    let crashOnTaskId: string | null = 'task_052';
    const pagedReader: TaskNotificationFirestoreReader = {
      ready: true,
      async listTasksUpdatedSince(sinceIso: string) {
        return allTasks.filter((t) => (t.updatedAt ?? '') >= sinceIso);
      },
      async listTasksUpdatedSincePage(
        sinceIso: string,
        limit = 50,
        cursor: FirestorePaginationCursor | null = null
      ): Promise<FirestorePaginatedResult<TaskItem>> {
        const sorted = allTasks
          .filter((t) => (t.updatedAt ?? '') >= sinceIso)
          .sort((a, b) => {
            const cmp = (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '');
            return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
          });
        const filtered = cursor
          ? sorted.filter((t) => {
              const cmp = (t.updatedAt ?? '').localeCompare(cursor.timestampIso);
              if (cmp > 0) return true;
              if (cmp < 0) return false;
              return `projects/p/databases/d/documents/tasks/${t.id}` > cursor.documentName;
            })
          : sorted;
        const pageItems = filtered.slice(0, limit);
        const hasMore = filtered.length > limit;
        const last = pageItems[pageItems.length - 1];
        return {
          items: pageItems,
          hasMore,
          nextCursor:
            hasMore && last?.updatedAt
              ? {
                  timestampIso: last.updatedAt,
                  documentName: `projects/p/databases/d/documents/tasks/${last.id}`,
                }
              : null,
        };
      },
      async listTaskActivityLogs(taskId: string) {
        if (taskId === crashOnTaskId) throw new Error('Simulated restart interruption');
        return logsMap.get(taskId) ?? [];
      },
      async listTaskActivityLogsSince(taskId: string) {
        if (taskId === crashOnTaskId) throw new Error('Simulated restart interruption');
        return logsMap.get(taskId) ?? [];
      },
      async listRecentCommentActivityLogs() {
        return [];
      },
      async getTaskById(taskId: string) {
        return allTasks.find((t) => t.id === taskId) ?? null;
      },
      async getMemberDisplayNames() {
        return new Map([['uid_an', 'Minh An']]);
      },
    };

    const deliveredIds = new Set<string>();
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      assert.equal(deliveredIds.has(payload.eventId), false, `Duplicate send: ${payload.eventId}`);
      deliveredIds.add(payload.eventId);
      return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
    }) as typeof fetch;

    const proc1 = new TaskNotificationProcessor({
      stateStore: store1,
      reader: pagedReader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => baseMs + 120_000,
    });

    // Tick 1: processes page 1 (tasks 0..49) + tasks 50..51 on page 2, interrupted at task_052!
    // Total expected so far: 3 logs on task_000 + 51 logs on tasks 1..51 = 54 events
    const tick1 = await proc1.runTick();
    assert.equal(tick1.delivered, 54);
    assert.equal(deliveredIds.has('evt_task_task_052_log_v1_task_052'), false);

    // Simulated full process restart with fresh TaskNotifierStateStore reading persisted disk file!
    crashOnTaskId = null;
    const store2 = new TaskNotifierStateStore(filePath);
    const proc2 = new TaskNotificationProcessor({
      stateStore: store2,
      reader: pagedReader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => baseMs + 180_000,
    });

    // Tick 2 after restart: recovers task_052, task_053, task_054 (3 remaining) with ZERO duplicates!
    const tick2 = await proc2.runTick();
    assert.equal(tick2.delivered, 3);
    assert.equal(deliveredIds.size, 57); // 3 logs on task_000 + 54 other tasks
    assert.equal(deliveredIds.has('evt_task_task_052_log_v1_task_052'), true);
    assert.equal(deliveredIds.has('evt_task_task_054_log_v1_task_054'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FirestoreReader.listTaskActivityLogsSince uses POST :runQuery with timestamp+full-ref cursor pagination across >30 logs, identical timestamps, and microsecond precision', async () => {
  const projectId = 'gen-lang-client-0491463422';
  const databaseId = 'ai-studio-tbhgnqunldnsch-a72a3d00-34e2-44ed-b19a-4166785fc8ab';
  const taskId = 'task_c6b330a84d4a';
  const expectedUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}:runQuery`;
  const sinceIso = '2026-04-10T07:00:00.000Z';

  // 35 logs total (>30 logs/task), with pageSize=15 -> 3 pages (15 + 15 + 5).
  // Indices 13, 14 (end of page 1), 15 (start of page 2), 16 share the EXACT SAME microsecond timestamp!
  const sharedMicroTs = '2026-04-10T07:00:14.123456Z';
  const totalLogs = 35;

  const makeRestDoc = (idx: number) => {
    const id =
      idx === 34
        ? 'log_v35_tg_subtask01'
        : `log_v${String(idx + 1).padStart(2, '0')}_id${String(idx).padStart(2, '0')}`;
    const ts =
      idx >= 13 && idx <= 16
        ? sharedMicroTs
        : `2026-04-10T07:00:${String(idx).padStart(2, '0')}.654321Z`;
    return {
      name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}/activityLogs/${id}`,
      fields: {
        id: { stringValue: id },
        taskId: { stringValue: taskId },
        actorUid: { stringValue: 'uid_admin' },
        actorName: { stringValue: 'Quốc Trần' },
        action: { stringValue: idx === 34 ? 'create' : 'status_change' },
        summary: {
          stringValue:
            idx === 34 ? 'Tạo công việc mới' : 'Trạng thái: Đang làm → Chờ duyệt',
        },
        createdAt: { timestampValue: ts },
      },
    };
  };

  // Pre-sorted in Firestore (createdAt ASC, __name__ ASC) order
  const allAsc = Array.from({ length: totalLogs }, (_, i) => makeRestDoc(i)).sort(
    (a, b) => {
      const tsCmp = a.fields.createdAt.timestampValue.localeCompare(
        b.fields.createdAt.timestampValue
      );
      return tsCmp !== 0 ? tsCmp : a.name.localeCompare(b.name);
    }
  );

  const capturedRequests: Array<{
    url: string;
    method: string;
    body: { structuredQuery: Record<string, unknown> };
  }> = [];

  const reader = createTaskNotificationFirestoreReader({
    projectId,
    databaseId,
    activityLogsPageSize: 15,
    bridge: {
      mode: 'service_account_file',
      ready: true,
      async getAccessToken() {
        return 'fake_read_token_secret_do_not_log';
      },
    },
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
        structuredQuery: Record<string, unknown>;
      };
      capturedRequests.push({
        url: String(url),
        method: String(init?.method ?? 'GET'),
        body: parsedBody,
      });

      const sq = parsedBody.structuredQuery as {
        limit: number;
        startAt?: {
          values: [{ timestampValue: string }, { referenceValue: string }];
          before: boolean;
        };
      };

      let filtered = allAsc.filter(
        (doc) => doc.fields.createdAt.timestampValue >= sinceIso
      );
      if (sq.startAt) {
        assert.equal(sq.startAt.before, false);
        const [cursorTs, cursorRef] = [
          sq.startAt.values[0].timestampValue,
          sq.startAt.values[1].referenceValue,
        ];
        filtered = filtered.filter((doc) => {
          const tsCmp = doc.fields.createdAt.timestampValue.localeCompare(cursorTs);
          if (tsCmp > 0) return true;
          if (tsCmp < 0) return false;
          return doc.name.localeCompare(cursorRef) > 0;
        });
      }

      const slice = filtered.slice(0, sq.limit);
      const rows =
        slice.length > 0
          ? slice.map((document) => ({
              document,
              readTime: '2026-04-10T07:05:00.000000Z',
            }))
          : [{ readTime: '2026-04-10T07:05:00.000000Z' }];
      return new Response(JSON.stringify(rows), { status: 200 });
    }) as typeof fetch,
  });

  const logs = await reader.listTaskActivityLogsSince!(taskId, sinceIso);

  // Verify 3 paginated POST :runQuery requests
  assert.equal(capturedRequests.length, 3);
  for (const req of capturedRequests) {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, expectedUrl);
    const sq = req.body.structuredQuery as Record<string, unknown>;
    assert.deepEqual(sq.from, [{ collectionId: 'activityLogs', allDescendants: false }]);
    assert.deepEqual(sq.where, {
      fieldFilter: {
        field: { fieldPath: 'createdAt' },
        op: 'GREATER_THAN_OR_EQUAL',
        value: { timestampValue: sinceIso },
      },
    });
    assert.deepEqual(sq.orderBy, [
      { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
    ]);
    assert.equal(sq.limit, 16); // pageSize (15) + 1 lookahead
  }

  // Page 1 has no startAt cursor
  assert.equal(capturedRequests[0].body.structuredQuery.startAt, undefined);

  // Page 2 cursor MUST preserve exact microsecond timestampValue AND full document referenceValue (never bare logId)
  assert.deepEqual(capturedRequests[1].body.structuredQuery.startAt, {
    values: [
      { timestampValue: sharedMicroTs },
      {
        referenceValue: `projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}/activityLogs/log_v15_id14`,
      },
    ],
    before: false,
  });

  // Page 3 cursor also uses full document referenceValue
  assert.deepEqual(capturedRequests[2].body.structuredQuery.startAt, {
    values: [
      { timestampValue: allAsc[29].fields.createdAt.timestampValue },
      { referenceValue: allAsc[29].name },
    ],
    before: false,
  });

  // All 35 logs returned in exact ascending order with zero drops or duplicates
  assert.equal(logs.length, 35, 'Must NOT truncate tasks with >30 activityLogs');
  assert.equal(logs[0].id, 'log_v01_id00');
  assert.equal(logs[14].id, 'log_v15_id14');
  assert.equal(logs[15].id, 'log_v16_id15');
  assert.equal(logs[34].id, 'log_v35_tg_subtask01');
  assert.equal(isUserOptedInTelegramLogId(logs[34].id), true);
});

test('FirestoreReader.listTaskActivityLogs uses POST :runQuery (DESC orderBy, ASC return) and handles empty { readTime } response cleanly', async () => {
  const projectId = 'gen-lang-client-0491463422';
  const databaseId = 'ai-studio-tbhgnqunldnsch-a72a3d00-34e2-44ed-b19a-4166785fc8ab';
  const taskId = 'task_d4f7bfb32ce2';
  const expectedUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}:runQuery`;

  let callNum = 0;
  const capturedBodies: Array<Record<string, unknown>> = [];

  const reader = createTaskNotificationFirestoreReader({
    projectId,
    databaseId,
    bridge: {
      mode: 'service_account_file',
      ready: true,
      async getAccessToken() {
        return 'fake_read_token';
      },
    },
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      callNum += 1;
      assert.equal(String(url), expectedUrl);
      assert.equal(init?.method, 'POST');
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        structuredQuery: Record<string, unknown>;
      };
      capturedBodies.push(parsed.structuredQuery);

      if (callNum === 1) {
        // Valid empty runQuery response containing ONLY readTime and no document
        return new Response(
          JSON.stringify([{ readTime: '2026-04-12T08:00:00.000000Z' }]),
          { status: 200 }
        );
      }

      // DESC order from Firestore -> must be returned in ASC order by listTaskActivityLogs
      return new Response(
        JSON.stringify([
          {
            document: {
              name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}/activityLogs/log_v2_tg_b`,
              fields: {
                id: { stringValue: 'log_v2_tg_b' },
                taskId: { stringValue: taskId },
                actorUid: { stringValue: 'uid_admin' },
                actorName: { stringValue: 'Quốc Trần' },
                action: { stringValue: 'status_change' },
                summary: { stringValue: 'Trạng thái: Chưa bắt đầu → Đang làm' },
                createdAt: { timestampValue: '2026-04-12T08:02:00.200000Z' },
              },
            },
            readTime: '2026-04-12T08:03:00.000000Z',
          },
          {
            document: {
              name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${taskId}/activityLogs/log_v1_tg_a`,
              fields: {
                id: { stringValue: 'log_v1_tg_a' },
                taskId: { stringValue: taskId },
                actorUid: { stringValue: 'uid_admin' },
                actorName: { stringValue: 'Quốc Trần' },
                action: { stringValue: 'create' },
                summary: { stringValue: 'Tạo công việc mới' },
                createdAt: { timestampValue: '2026-04-12T08:01:00.100000Z' },
              },
            },
            readTime: '2026-04-12T08:03:00.000000Z',
          },
        ]),
        { status: 200 }
      );
    }) as typeof fetch,
  });

  // 1. Empty { readTime } response from listTaskActivityLogsSince -> [] (no error)
  const emptySince = await reader.listTaskActivityLogsSince!(
    taskId,
    '2026-04-12T08:00:00.000Z'
  );
  assert.deepEqual(emptySince, []);

  // 2. listTaskActivityLogs -> POST :runQuery with DESC orderBy, returned ASC
  const logs = await reader.listTaskActivityLogs(taskId, 25);
  assert.deepEqual(capturedBodies[1], {
    from: [{ collectionId: 'activityLogs', allDescendants: false }],
    orderBy: [
      { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ],
    limit: 25,
  });
  assert.equal(logs.length, 2);
  assert.equal(logs[0].id, 'log_v1_tg_a');
  assert.equal(logs[1].id, 'log_v2_tg_b');
});

test('FirestoreReader HTTP 400 / pagination cap holds processor checkpoint, logs safe bounded error without leaking secrets, and recovers to deliver _tg_ subtask event', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const projectId = 'gen-lang-client-0491463422';
    const databaseId = 'ai-studio-tbhgnqunldnsch-a72a3d00-34e2-44ed-b19a-4166785fc8ab';
    const subtaskId = 'task_d4f7bfb32ce2';
    const initialCheckpoint = '2026-04-12T08:00:00.000Z';

    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings(
      { enabled: true }, // Default OPTIONAL mode
      'uid_admin',
      initialCheckpoint
    );

    const secretToken = 'ya29.SECRET_OAUTH_TOKEN_MUST_NEVER_APPEAR_IN_LOGS';
    let activityMode: 'fail_400' | 'truncate_cap' | 'ok_tg' = 'fail_400';

    const reader = createTaskNotificationFirestoreReader({
      projectId,
      databaseId,
      activityLogsPageSize: 2,
      activityLogsMaxPages: 1,
      bridge: {
        mode: 'service_account_file',
        ready: true,
        async getAccessToken() {
          return secretToken;
        },
      },
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(url);
        // memberDirectory GET
        if (urlStr.includes('/memberDirectory')) {
          return new Response(
            JSON.stringify({
              documents: [
                {
                  name: `projects/${projectId}/databases/${databaseId}/documents/memberDirectory/uid_admin`,
                  fields: { displayName: { stringValue: 'Quốc Trần' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        // tasks :runQuery
        if (urlStr.endsWith('/documents:runQuery')) {
          return new Response(
            JSON.stringify([
              {
                document: {
                  name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${subtaskId}`,
                  fields: {
                    displayCode: { stringValue: '10.1' },
                    parentId: { stringValue: 'task_c6b330a84d4a' },
                    title: { stringValue: 'Công việc con 10.1' },
                    status: { stringValue: 'Chưa bắt đầu' },
                    assigneeUids: { arrayValue: { values: [{ stringValue: 'uid_admin' }] } },
                    version: { integerValue: '1' },
                    updatedAt: { timestampValue: '2026-04-12T08:01:00.000000Z' },
                  },
                },
                readTime: '2026-04-12T08:02:00.000000Z',
              },
            ]),
            { status: 200 }
          );
        }
        // activityLogs :runQuery for subtask
        if (urlStr.endsWith(`/documents/tasks/${subtaskId}:runQuery`)) {
          assert.equal(init?.method, 'POST');
          if (activityMode === 'fail_400') {
            // Firestore :runQuery frequently returns error wrapped in a JSON array
            return new Response(
              JSON.stringify([
                {
                  error: {
                    code: 400,
                    status: 'INVALID_ARGUMENT',
                    message: `Invalid structuredQuery parameter with Bearer ${secretToken} and admin@example.com`,
                  },
                },
              ]),
              { status: 400 }
            );
          }
          if (activityMode === 'truncate_cap') {
            // Return 3 docs (> pageSize=2) on maxPages=1 -> must throw truncation error
            return new Response(
              JSON.stringify([0, 1, 2].map((i) => ({
                document: {
                  name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${subtaskId}/activityLogs/log_v${i + 1}_tg_cap${i}`,
                  fields: {
                    id: { stringValue: `log_v${i + 1}_tg_cap${i}` },
                    taskId: { stringValue: subtaskId },
                    actorUid: { stringValue: 'uid_admin' },
                    actorName: { stringValue: 'Quốc Trần' },
                    action: { stringValue: 'create' },
                    summary: { stringValue: 'Tạo công việc mới' },
                    createdAt: { timestampValue: `2026-04-12T08:01:0${i}.000000Z` },
                  },
                },
              }))),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify([
              {
                document: {
                  name: `projects/${projectId}/databases/${databaseId}/documents/tasks/${subtaskId}/activityLogs/log_v1_tg_sub101`,
                  fields: {
                    id: { stringValue: 'log_v1_tg_sub101' },
                    taskId: { stringValue: subtaskId },
                    actorUid: { stringValue: 'uid_admin' },
                    actorName: { stringValue: 'Quốc Trần' },
                    action: { stringValue: 'create' },
                    summary: { stringValue: 'Tạo công việc mới' },
                    createdAt: { timestampValue: '2026-04-12T08:01:00.500000Z' },
                  },
                },
                readTime: '2026-04-12T08:02:00.000000Z',
              },
            ]),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected URL: ${urlStr}`);
      }) as typeof fetch,
    });

    // 1. Direct error formatting verification: includes status+message, redacts token & email
    await assert.rejects(
      () => reader.listTaskActivityLogsSince!(subtaskId, initialCheckpoint),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(msg.includes('400 INVALID_ARGUMENT'), `Expected status in error: ${msg}`);
        assert.ok(msg.includes('Invalid structuredQuery parameter'), `Expected safe msg: ${msg}`);
        assert.equal(msg.includes(secretToken), false, 'Must NEVER leak OAuth token');
        assert.equal(msg.includes('admin@example.com'), false, 'Must NEVER leak email');
        return true;
      }
    );

    const deliveredPayloads: TaskNotificationEventPayload[] = [];
    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        deliveredPayloads.push(
          JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload
        );
        return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
      }) as typeof fetch,
      now: () => Date.parse('2026-04-12T08:02:00.000Z'),
    });

    // 2. Processor tick during HTTP 400 -> holds checkpoint at initialCheckpoint, 0 sends
    const tick400 = await proc.runTick();
    assert.equal(tick400.delivered, 0);
    assert.equal(store.getCheckpointIso(), initialCheckpoint);

    // 3. Processor tick when pagination cap hit with remaining data -> throws & holds checkpoint
    activityMode = 'truncate_cap';
    const tickCap = await proc.runTick();
    assert.equal(tickCap.delivered, 0);
    assert.equal(store.getCheckpointIso(), initialCheckpoint);

    // 4. Once POST :runQuery succeeds -> reads _tg_ subtask log, classifies, sends Telegram, advances checkpoint
    activityMode = 'ok_tg';
    const tickOk = await proc.runTick();
    assert.equal(tickOk.delivered, 1);
    assert.equal(deliveredPayloads.length, 1);
    assert.equal(deliveredPayloads[0].taskId, subtaskId);
    assert.equal(deliveredPayloads[0].displayCode, '10.1');
    assert.equal(deliveredPayloads[0].eventKind, 'created');
    assert.equal(
      deliveredPayloads[0].eventId,
      `evt_task_${subtaskId}_log_v1_tg_sub101`
    );
    assert.equal(store.getCheckpointIso(), '2026-04-12T08:01:00.500Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 6. SSRF GUARD & ADMIN SETTINGS / MODE API
// ============================================================================

test('validateTaskWorkerUrl rejects arbitrary SSRF targets and accepts official workers.dev endpoint', () => {
  assert.equal(
    validateTaskWorkerUrl(
      'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/internal/task-notify'
    ),
    'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/internal/task-notify'
  );
  assert.throws(() => validateTaskWorkerUrl('https://evil.example.com/internal/task-notify'));
  assert.throws(() =>
    validateTaskWorkerUrl(
      'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/admin/send-test'
    )
  );
  assert.throws(() => validateTaskWorkerUrl('http://169.254.169.254/internal/task-notify'));
});

test('Admin Settings & /api/notification-mode API enforce 401/403/400 and persist master toggle + per-event modes', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const store = new TaskNotifierStateStore(filePath);
    const reader = new InMemoryFirestoreReader();
    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: false,
    });

    const handlers = createTaskNotificationAdminHandlers({
      processor: proc,
      projectId: 'test-project',
      databaseId: 'test-db',
      verifyFirebaseIdToken: async (token) => {
        if (token === 'admin_token') return { uid: 'uid_admin' };
        if (token === 'member_token') return { uid: 'uid_member' };
        throw new Error('invalid token');
      },
      verifyAdminRole: async (uid) => uid === 'uid_admin',
    });

    // 401 unauth
    {
      const mock = makeMockRes();
      await handlers.handleGet({ headers: {} } as Request, mock.res);
      assert.equal(mock.getStatus(), 401);
      assert.equal(mock.getHeaders()['cache-control'], 'no-store');
    }

    // 403 non-admin
    {
      const mock = makeMockRes();
      await handlers.handleGet(
        { headers: { authorization: 'Bearer member_token' } } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 403);
    }

    // 200 Admin GET defaults
    {
      const mock = makeMockRes();
      await handlers.handleGet(
        { headers: { authorization: 'Bearer admin_token' } } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 200);
      const body = mock.getBody() as {
        ok: boolean;
        settings: TaskNotificationSettings;
        runtime: { serverEnvEnabled: boolean };
      };
      assert.equal(body.ok, true);
      assert.equal(body.settings.enabled, false);
      assert.deepEqual(body.settings.eventModes, DEFAULT_TASK_NOTIFICATION_EVENT_MODES);
      assert.equal(body.runtime.serverEnvEnabled, false);
    }

    // 400 unknown field or invalid eventMode
    {
      const mock1 = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { chatId: '-100123' },
        } as Request,
        mock1.res
      );
      assert.equal(mock1.getStatus(), 400);

      const mock2 = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { eventModes: { create: 'always' } },
        } as Request,
        mock2.res
      );
      assert.equal(mock2.getStatus(), 400);
    }

    // 200 Admin PUT enabled + per-event mode update
    {
      const mock = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: {
            enabled: true,
            eventModes: { complete: 'auto', comment: 'optional', dueDate: 'off' },
          },
        } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 200);
      const body = mock.getBody() as { settings: TaskNotificationSettings };
      assert.equal(body.settings.enabled, true);
      assert.equal(body.settings.eventModes.complete, 'auto');
      assert.equal(body.settings.eventModes.comment, 'optional');
      assert.equal(body.settings.eventModes.dueDate, 'off');
      assert.equal(body.settings.eventModes.create, 'optional');
      assert.ok(body.settings.activatedAt);
    }

    // GET /api/notification-mode: 401 unauth, 200 member (enabled=false because serverEnvEnabled=false)
    {
      const unauth = makeMockRes();
      await handlers.handleGetMode({ headers: {} } as Request, unauth.res);
      assert.equal(unauth.getStatus(), 401);

      const memberMock = makeMockRes();
      await handlers.handleGetMode(
        { headers: { authorization: 'Bearer member_token' } } as Request,
        memberMock.res
      );
      assert.equal(memberMock.getStatus(), 200);
      const body = memberMock.getBody() as {
        ok: boolean;
        enabled: boolean;
        serverEnvEnabled: boolean;
        eventModes: TaskNotificationEventModes;
      };
      assert.equal(body.ok, true);
      assert.equal(body.serverEnvEnabled, false);
      assert.equal(body.enabled, false);
      assert.equal(body.eventModes.complete, 'auto');
      assert.equal(body.eventModes.comment, 'optional');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 7. PHASE 3B FINAL HOTFIX REGRESSIONS (FIX 2 & FIX 3)
// ============================================================================

test('FIX 2: Disabling master toggle cancels pending retries, preserves processedEventIds, enforces new activation cutoff on re-enable, and sends new opt-in events', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-12T08:00:00.000Z');
    const store = new TaskNotifierStateStore(filePath);

    // Seed existing delivery history to verify disabling NEVER wipes processedEventIds
    store.markEventProcessed('evt_task_history_keep_001');

    // Enable with default OPTIONAL mode at 08:00:00Z
    store.updateSettings(
      { enabled: true },
      'uid_admin',
      new Date(clockMs).toISOString()
    );

    const reader = new InMemoryFirestoreReader();
    reader.tasks = [
      makeTask({
        id: 'task_old_retry',
        displayCode: '9.1',
        title: 'Task trước khi tắt',
        updatedAt: '2026-04-12T08:01:00.000Z',
      }),
    ];
    reader.logsByTaskId.set('task_old_retry', [
      makeLog({
        id: 'log_v1_tg_old001',
        taskId: 'task_old_retry',
        action: 'create',
        createdAt: '2026-04-12T08:01:00.000Z',
      }),
    ]);

    const sentEventIds: string[] = [];
    let shouldRateLimit = true;
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      if (shouldRateLimit) {
        return new Response(
          JSON.stringify({ ok: false, action: 'retry_scheduled', retryAfterSeconds: 30 }),
          { status: 429, headers: { 'Retry-After': '30' } }
        );
      }
      sentEventIds.push(payload.eventId);
      return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
    }) as typeof fetch;

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    // 1. Event A enters retryQueue due to 429
    clockMs = Date.parse('2026-04-12T08:02:00.000Z');
    const tick1 = await proc.runTick();
    assert.equal(tick1.retried, 1);
    assert.equal(store.getRetryQueue().length, 1);
    assert.equal(
      store.getRetryQueue()[0].event.eventId,
      'evt_task_task_old_retry_log_v1_tg_old001'
    );

    // 2. Admin disables master toggle -> pending retries cleared immediately; processedEventIds preserved
    clockMs = Date.parse('2026-04-12T08:03:00.000Z');
    proc.updateSettings({ enabled: false }, 'uid_admin');
    assert.equal(store.getRetryQueue().length, 0);
    assert.equal(store.hasProcessedEvent('evt_task_history_keep_001'), true);

    // Reload from disk to confirm atomic JSON persistence cleared retryQueue while preserving history
    const reloadedAfterDisable = new TaskNotifierStateStore(filePath);
    assert.equal(reloadedAfterDisable.getSettings().enabled, false);
    assert.equal(reloadedAfterDisable.getRetryQueue().length, 0);
    assert.equal(reloadedAfterDisable.hasProcessedEvent('evt_task_history_keep_001'), true);

    // 3. Admin re-enables master toggle at 08:05:00Z -> new activation cutoff applied
    clockMs = Date.parse('2026-04-12T08:05:00.000Z');
    shouldRateLimit = false;
    const reenabled = proc.updateSettings({ enabled: true }, 'uid_admin');
    assert.equal(reenabled.enabled, true);
    assert.equal(reenabled.activatedAt, '2026-04-12T08:05:00.000Z');
    assert.equal(store.getCheckpointIso(), '2026-04-12T08:05:00.000Z');

    // 4. Advance clock past old retry window -> old event MUST NOT be sent
    clockMs = Date.parse('2026-04-12T08:06:00.000Z');
    const tick2 = await proc.runTick();
    assert.equal(tick2.dispatched, 0);
    assert.equal(tick2.delivered, 0);
    assert.deepEqual(sentEventIds, []);

    // 5. New event after activation cutoff with valid opt-in IS sent normally
    reader.tasks.push(
      makeTask({
        id: 'task_new_after_reenable',
        displayCode: '9.2',
        title: 'Task mới sau khi bật lại',
        updatedAt: '2026-04-12T08:07:00.000Z',
      })
    );
    reader.logsByTaskId.set('task_new_after_reenable', [
      makeLog({
        id: 'log_v1_tg_new002',
        taskId: 'task_new_after_reenable',
        action: 'create',
        createdAt: '2026-04-12T08:07:00.000Z',
      }),
    ]);

    clockMs = Date.parse('2026-04-12T08:08:00.000Z');
    const tick3 = await proc.runTick();
    assert.equal(tick3.delivered, 1);
    assert.deepEqual(sentEventIds, [
      'evt_task_task_new_after_reenable_log_v1_tg_new002',
    ]);
    assert.equal(store.hasProcessedEvent('evt_task_history_keep_001'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX 2 (in-flight race): In-flight retryable response does NOT write stale retry back after Admin disables notifications mid-request', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-12T09:00:00.000Z');
    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings(
      { enabled: true, eventModes: { create: 'auto' } },
      'uid_admin',
      new Date(clockMs).toISOString()
    );

    const reader = new InMemoryFirestoreReader();
    reader.tasks = [
      makeTask({
        id: 'task_inflight_1',
        updatedAt: '2026-04-12T09:01:00.000Z',
      }),
      makeTask({
        id: 'task_inflight_2',
        updatedAt: '2026-04-12T09:01:05.000Z',
      }),
    ];
    reader.logsByTaskId.set('task_inflight_1', [
      makeLog({
        id: 'log_v1_if1',
        taskId: 'task_inflight_1',
        action: 'create',
        createdAt: '2026-04-12T09:01:00.000Z',
      }),
    ]);
    reader.logsByTaskId.set('task_inflight_2', [
      makeLog({
        id: 'log_v1_if2',
        taskId: 'task_inflight_2',
        action: 'create',
        createdAt: '2026-04-12T09:01:05.000Z',
      }),
    ]);

    const dispatchedIds: string[] = [];
    let procRef: TaskNotificationProcessor | null = null;
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      dispatchedIds.push(payload.eventId);

      // Simulate Admin disabling master toggle WHILE request for task_inflight_1 is in-flight
      clockMs = Date.parse('2026-04-12T09:02:00.000Z');
      procRef?.updateSettings({ enabled: false }, 'uid_admin');

      return new Response(
        JSON.stringify({ ok: false, action: 'retry_scheduled', retryAfterSeconds: 30 }),
        { status: 429, headers: { 'Retry-After': '30' } }
      );
    }) as typeof fetch;

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });
    procRef = proc;

    clockMs = Date.parse('2026-04-12T09:01:30.000Z');
    const tick = await proc.runTick();

    // Only task_inflight_1 was in-flight; task_inflight_2 MUST NOT be dispatched after disable
    assert.deepEqual(dispatchedIds, ['evt_task_task_inflight_1_log_v1_if1']);
    assert.equal(tick.skippedReason, 'admin_setting_disabled');
    assert.equal(tick.retried, 0);
    // In-flight 429 MUST NOT re-populate retryQueue after disable
    assert.equal(store.getRetryQueue().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX 3: Bulk assign prefix log_assign_ is excluded even when assignee mode is AUTO, while normal assignee edits still notify', () => {
  const task = makeTask({
    id: 'task_bulk_01',
    displayCode: '5.1',
    assignees: ['Minh An'],
    assigneeUids: ['uid_an'],
  });
  const memberNames = new Map([
    ['uid_admin', 'Quốc Trần'],
    ['uid_an', 'Minh An'],
  ]);
  const autoAssigneeSettings: TaskNotificationSettings = {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    enabled: true,
    activatedAt: '2026-04-12T00:00:00.000Z',
    eventModes: {
      ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
      assignee: 'auto',
    },
  };

  // Bulk assign activity log produced by Admin bulk assignment tool -> MUST be excluded
  const bulkLog = makeLog({
    id: 'log_assign_m9x3ab_0',
    taskId: 'task_bulk_01',
    action: 'update',
    summary: 'Người phụ trách: Minh An',
    createdAt: '2026-04-12T01:00:00.000Z',
  });
  assert.equal(isExcludedTechnicalActivity(task, bulkLog.id), true);
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task,
      log: bulkLog,
      memberNamesByUid: memberNames,
      settings: autoAssigneeSettings,
    }),
    null
  );

  // Normal single-task assignee change in TaskDetailDrawer under AUTO -> MUST notify
  const normalAutoLog = makeLog({
    id: 'log_v2_norm001',
    taskId: 'task_bulk_01',
    action: 'update',
    summary: 'Người phụ trách: Minh An',
    createdAt: '2026-04-12T01:05:00.000Z',
  });
  assert.equal(isExcludedTechnicalActivity(task, normalAutoLog.id), false);
  const autoPayload = buildTaskNotificationFromActivityLog({
    task,
    log: normalAutoLog,
    memberNamesByUid: memberNames,
    settings: autoAssigneeSettings,
  });
  assert.ok(autoPayload);
  assert.equal(autoPayload.changes.assigneesChanged, true);
  assert.equal(autoPayload.changes.assigneesText, 'Minh An');

  // Normal single-task assignee change under OPTIONAL with checkbox ticked -> MUST notify
  const optionalAssigneeSettings: TaskNotificationSettings = {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    enabled: true,
    activatedAt: '2026-04-12T00:00:00.000Z',
    eventModes: {
      ...DEFAULT_TASK_NOTIFICATION_EVENT_MODES,
      assignee: 'optional',
    },
  };
  const normalOptionalOptInLog = makeLog({
    id: 'log_v3_tg_norm002',
    taskId: 'task_bulk_01',
    action: 'update',
    summary: 'Người phụ trách: Minh An',
    createdAt: '2026-04-12T01:06:00.000Z',
  });
  const optionalPayload = buildTaskNotificationFromActivityLog({
    task,
    log: normalOptionalOptInLog,
    memberNamesByUid: memberNames,
    settings: optionalAssigneeSettings,
  });
  assert.ok(optionalPayload);
  assert.equal(optionalPayload.changes.assigneesChanged, true);
});

