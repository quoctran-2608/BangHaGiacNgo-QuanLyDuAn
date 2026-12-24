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
  DEFAULT_TASK_NOTIFICATION_SETTINGS,
  isUserOptedInTelegramLogId,
  type TaskNotificationEventPayload,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';
import { TaskNotifierStateStore } from './stateStore.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  parseTaskNotifierEnvConfig,
  TaskNotificationProcessor,
  validateTaskWorkerUrl,
} from './processor.js';
import type {
  FirestorePaginatedResult,
  FirestorePaginationCursor,
  TaskNotificationFirestoreReader,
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

function enabledSettings(
  overrides: Partial<TaskNotificationSettings> = {}
): TaskNotificationSettings {
  return {
    ...DEFAULT_TASK_NOTIFICATION_SETTINGS,
    mode: 'auto',
    enabled: true,
    activatedAt: '2026-04-10T01:30:00.000Z',
    ...overrides,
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
      .filter((t) => (t.updatedAt ?? '') > sinceIso)
      .sort((a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? ''));
  }

  async listTaskActivityLogs(taskId: string): Promise<ActivityLog[]> {
    return [...(this.logsByTaskId.get(taskId) ?? [])];
  }

  async listRecentCommentActivityLogs(
    sinceIso: string
  ): Promise<Array<{ taskId: string; log: ActivityLog }>> {
    return this.commentLogs
      .filter((entry) => entry.log.createdAt > sinceIso)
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
// 1. DIFF & NOTIFICATION CLASSIFICATION TESTS
// ============================================================================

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

test('computeTaskUpdateDiff consolidates multiple changes in one save into ONE structured Vietnamese summary without email PII', () => {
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
  assert.equal(diff.statusChanged, true);
  assert.equal(diff.dueDateChanged, true);
  assert.equal(diff.assigneesChanged, true);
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
  const payload = buildTaskNotificationFromActivityLog({
    task: updatedTask,
    log,
    memberNamesByUid: new Map([
      ['uid_an', 'Minh An'],
      ['uid_binh', 'Thanh Bình'],
    ]),
    settings: enabledSettings(),
  });
  assert.ok(payload);
  assert.equal(payload.eventKind, 'updated');
  assert.equal(payload.changes.statusFrom, 'Chưa bắt đầu');
  assert.equal(payload.changes.statusTo, 'Đang làm');
  assert.equal(payload.changes.dueDateFrom, '20/04/2026');
  assert.equal(payload.changes.dueDateTo, '25/04/2026');
  assert.equal(payload.changes.assigneesChanged, true);
  assert.equal(payload.changes.assigneesText, 'Minh An, Thanh Bình');
});

test('Classification covers create, status change, assignee change, due date change, complete, reopen, optional comment & archive/restore', () => {
  const memberNamesByUid = new Map([
    ['uid_an', 'Minh An'],
    ['uid_binh', 'Thanh Bình'],
  ]);
  const settings = enabledSettings();

  // 1. Create
  const created = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: makeLog({ id: 'log_v1_aaa', action: 'create', summary: 'Tạo mới công việc 1.1' }),
    memberNamesByUid,
    settings,
  });
  assert.equal(created?.eventKind, 'created');
  assert.equal(created?.eventId, 'evt_task_task_01_log_v1_aaa');

  // 2. Complete
  const completeDiff = computeTaskUpdateDiff(
    makeTask({ status: 'Đang làm' }),
    { status: 'Hoàn thành' },
    true
  );
  assert.equal(completeDiff.action, 'approve');
  assert.equal(completeDiff.completed, true);
  const completedPayload = buildTaskNotificationFromActivityLog({
    task: makeTask({ status: 'Hoàn thành' }),
    log: makeLog({
      id: 'log_v3_done',
      action: completeDiff.action,
      summary: completeDiff.summary,
    }),
    memberNamesByUid,
    settings,
  });
  assert.equal(completedPayload?.eventKind, 'completed');
  assert.equal(completedPayload?.changes.completed, true);

  // 3. Reopen
  const reopenDiff = computeTaskUpdateDiff(
    makeTask({ status: 'Hoàn thành' }),
    { status: 'Đang làm' },
    true
  );
  assert.equal(reopenDiff.reopened, true);
  assert.equal(reopenDiff.action, 'status_change');
  const reopenedPayload = buildTaskNotificationFromActivityLog({
    task: makeTask({ status: 'Đang làm' }),
    log: makeLog({
      id: 'log_v4_reopen',
      action: reopenDiff.action,
      summary: reopenDiff.summary,
    }),
    memberNamesByUid,
    settings,
  });
  assert.equal(reopenedPayload?.eventKind, 'reopened');
  assert.equal(reopenedPayload?.changes.reopened, true);

  // 4. Assignee only
  const assignDiff = computeTaskUpdateDiff(
    makeTask({ assigneeUids: ['uid_an'], assignees: ['Minh An'] }),
    { assigneeUids: ['uid_binh'], assignees: ['Thanh Bình'] },
    true
  );
  const assignPayload = buildTaskNotificationFromActivityLog({
    task: makeTask({ assigneeUids: ['uid_binh'], assignees: ['Thanh Bình'] }),
    log: makeLog({
      id: 'log_v5_assign',
      action: assignDiff.action,
      summary: assignDiff.summary,
    }),
    memberNamesByUid,
    settings,
  });
  assert.equal(assignPayload?.eventKind, 'updated');
  assert.equal(assignPayload?.changes.assigneesChanged, true);
  assert.equal(assignPayload?.changes.assigneesText, 'Thanh Bình');

  // 5. Due date only
  const dueDiff = computeTaskUpdateDiff(
    makeTask({ dueDate: '2026-04-20' }),
    { dueDate: '2026-05-01' },
    true
  );
  const duePayload = buildTaskNotificationFromActivityLog({
    task: makeTask({ dueDate: '2026-05-01' }),
    log: makeLog({ id: 'log_v6_due', action: dueDiff.action, summary: dueDiff.summary }),
    memberNamesByUid,
    settings,
  });
  assert.equal(duePayload?.eventKind, 'updated');
  assert.equal(duePayload?.changes.dueDateFrom, '20/04/2026');
  assert.equal(duePayload?.changes.dueDateTo, '01/05/2026');

  // 6. Notes-only minor edit does not trigger notification
  const notesDiff = computeTaskUpdateDiff(
    makeTask({ notes: 'A' }),
    { notes: 'B' },
    false
  );
  assert.equal(notesDiff.hasAnyChange, true);
  const notesPayload = buildTaskNotificationFromActivityLog({
    task: makeTask({ notes: 'B' }),
    log: makeLog({ id: 'log_v7_notes', action: notesDiff.action, summary: notesDiff.summary }),
    memberNamesByUid,
    settings,
  });
  assert.equal(notesPayload, null);

  // 7. Comment and Archive/Restore: OFF by default, ON when toggled
  const commentLog = makeLog({
    id: 'log_cmt_1',
    action: 'comment',
    summary: 'Đã bình luận',
  });
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: commentLog,
      memberNamesByUid,
      settings,
    }),
    null
  );
  const commentEnabled = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: commentLog,
    memberNamesByUid,
    settings: enabledSettings({ notifyComment: true }),
  });
  assert.equal(commentEnabled?.eventKind, 'commented');
  assert.equal(commentEnabled?.eventId, 'evt_comment_task_01_log_cmt_1');

  const archiveLog = makeLog({
    id: 'log_v8_arch_1',
    action: 'archive',
    summary: 'Lưu trữ công việc',
  });
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: archiveLog,
      memberNamesByUid,
      settings,
    }),
    null
  );
  const archiveEnabled = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: archiveLog,
    memberNamesByUid,
    settings: enabledSettings({ notifyArchiveRestore: true }),
  });
  assert.equal(archiveEnabled?.eventKind, 'archived');
});

test('Excludes seed, import, migration, test records, disabled settings, and old historical events', () => {
  const settings = enabledSettings({ activatedAt: '2026-04-10T02:00:00.000Z' });
  const memberNamesByUid = new Map([['uid_an', 'Minh An']]);

  // Test record
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask({ isTestRecord: true }),
      log: makeLog({ id: 'log_v1_test', action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
      memberNamesByUid,
      settings,
    }),
    null
  );

  // Seed / import / migration prefixes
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

  // Historical event before activatedAt
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({
        id: 'log_v1_old',
        action: 'create',
        createdAt: '2026-04-10T01:59:59.000Z',
      }),
      memberNamesByUid,
      settings,
    }),
    null
  );

  // Disabled master flag / mode
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({
        id: 'log_v1_new',
        action: 'create',
        createdAt: '2026-04-10T03:00:00.000Z',
      }),
      memberNamesByUid,
      settings: { ...settings, mode: 'off', enabled: false },
    }),
    null
  );
});

// ============================================================================
// 2. PROCESSOR END-TO-END, NO BACKFILL, RESTART DEDUP & ERROR ISOLATION
// ============================================================================

test('Processor: stays completely idle when serverEnvEnabled=false or settings.enabled=false', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const store = new TaskNotifierStateStore(filePath);
    const reader = new InMemoryFirestoreReader();
    reader.tasks = [makeTask({ updatedAt: '2026-04-10T03:00:00.000Z' })];
    reader.logsByTaskId.set('task_01', [
      makeLog({ id: 'log_v1_1', action: 'create', createdAt: '2026-04-10T03:00:00.000Z' }),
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

test('Processor: never backfills historical tasks on first enable, sends new consolidated events, and never duplicates across restarts', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T02:00:00.000Z');
    const reader = new InMemoryFirestoreReader();

    // Historical task created BEFORE enable
    reader.tasks = [
      makeTask({
        id: 'task_old',
        displayCode: '0.1',
        title: 'Việc cũ trong lịch sử',
        updatedAt: '2026-04-09T10:00:00.000Z',
      }),
    ];
    reader.logsByTaskId.set('task_old', [
      makeLog({
        id: 'log_v1_old',
        taskId: 'task_old',
        action: 'create',
        createdAt: '2026-04-09T10:00:00.000Z',
      }),
    ]);

    const sentPayloads: TaskNotificationEventPayload[] = [];
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      sentPayloads.push(payload);
      return new Response(
        JSON.stringify({ ok: true, action: 'sent', eventId: payload.eventId }),
        { status: 200 }
      );
    }) as typeof fetch;

    const store1 = new TaskNotifierStateStore(filePath);
    const proc1 = new TaskNotificationProcessor({
      stateStore: store1,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs,
    });

    // Enable at 02:00:00Z -> advances activatedAt & checkpointIso to 02:00:00Z
    store1.updateSettings({ enabled: true }, 'uid_admin', new Date(clockMs).toISOString());

    const firstTick = await proc1.runTick();
    assert.equal(firstTick.delivered, 0);
    assert.equal(sentPayloads.length, 0);

    // Advance time and create a new task at 02:05:00Z
    clockMs = Date.parse('2026-04-10T02:05:00.000Z');
    reader.tasks.push(
      makeTask({
        id: 'task_new',
        displayCode: '2.1',
        title: 'Thiết kế slide buổi giảng',
        updatedAt: '2026-04-10T02:05:00.000Z',
      })
    );
    reader.logsByTaskId.set('task_new', [
      makeLog({
        id: 'log_v1_new1',
        taskId: 'task_new',
        action: 'create',
        summary: 'Tạo mới công việc 2.1',
        createdAt: '2026-04-10T02:05:00.000Z',
      }),
    ]);

    const secondTick = await proc1.runTick();
    assert.equal(secondTick.delivered, 1);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].eventId, 'evt_task_task_new_log_v1_new1');
    assert.equal(sentPayloads[0].eventKind, 'created');

    // Simulate process restart with new state store instance reading same JSON file
    const store2 = new TaskNotifierStateStore(filePath);
    const proc2 = new TaskNotificationProcessor({
      stateStore: store2,
      reader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => clockMs + 30_000,
    });

    // Even if checkpoint were slightly earlier, processedEventIds ring prevents duplicate
    store2.setCheckpointIso('2026-04-10T02:01:00.000Z');
    const afterRestartTick = await proc2.runTick();
    assert.equal(afterRestartTick.delivered, 0);
    assert.equal(sentPayloads.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Processor: isolates Worker/Telegram errors, retries bounded 429, and NEVER blindly retries delivery_unknown', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T03:00:00.000Z');
    const reader = new InMemoryFirestoreReader();
    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings({ enabled: true }, 'uid_admin', '2026-04-10T02:50:00.000Z');

    reader.tasks = [
      makeTask({
        id: 'task_retry',
        updatedAt: '2026-04-10T02:55:00.000Z',
      }),
      makeTask({
        id: 'task_unknown',
        updatedAt: '2026-04-10T02:56:00.000Z',
      }),
    ];
    reader.logsByTaskId.set('task_retry', [
      makeLog({
        id: 'log_v1_r1',
        taskId: 'task_retry',
        action: 'create',
        createdAt: '2026-04-10T02:55:00.000Z',
      }),
    ]);
    reader.logsByTaskId.set('task_unknown', [
      makeLog({
        id: 'log_v1_u1',
        taskId: 'task_unknown',
        action: 'create',
        createdAt: '2026-04-10T02:56:00.000Z',
      }),
    ]);

    const callsByEventId: Record<string, number> = {};
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as TaskNotificationEventPayload;
      callsByEventId[payload.eventId] = (callsByEventId[payload.eventId] ?? 0) + 1;

      if (payload.taskId === 'task_retry') {
        if (callsByEventId[payload.eventId] === 1) {
          return new Response(
            JSON.stringify({ ok: false, action: 'retry_scheduled', retryAfterSeconds: 30 }),
            { status: 502 }
          );
        }
        return new Response(JSON.stringify({ ok: true, action: 'sent' }), { status: 200 });
      }

      // task_unknown: simulate request timeout (AbortError) -> ambiguous delivery_unknown
      const timeoutErr = new Error('Request timed out');
      timeoutErr.name = 'AbortError';
      throw timeoutErr;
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
    assert.equal(tick1.unknown, 1);
    assert.equal(callsByEventId['evt_task_task_retry_log_v1_r1'], 1);
    assert.equal(callsByEventId['evt_task_task_unknown_log_v1_u1'], 1);

    // Advance 35 seconds -> only retryable task retries & succeeds; delivery_unknown is NEVER blindly resent
    clockMs += 35_000;
    const tick2 = await proc.runTick();
    assert.equal(tick2.delivered, 1);
    assert.equal(callsByEventId['evt_task_task_retry_log_v1_r1'], 2);
    assert.equal(callsByEventId['evt_task_task_unknown_log_v1_u1'], 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

// ============================================================================
// 3. ADMIN SETTINGS API AUTHZ & VALIDATION TESTS
// ============================================================================

test('Admin Settings API enforces 401 unauthenticated, 403 non-admin, 400 invalid payload, and 200 admin CRUD', async () => {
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

    // 1. Missing token -> 401
    {
      const mock = makeMockRes();
      await handlers.handleGet({ headers: {} } as Request, mock.res);
      assert.equal(mock.getStatus(), 401);
      assert.equal(mock.getHeaders()['cache-control'], 'no-store');
    }

    // 2. Member token -> 403
    {
      const mock = makeMockRes();
      await handlers.handleGet(
        { headers: { authorization: 'Bearer member_token' } } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 403);
    }

    // 3. Admin GET -> 200 with disabled default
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
      assert.equal(body.settings.notifyComment, false);
      assert.equal(body.settings.notifyArchiveRestore, false);
      assert.equal(body.runtime.serverEnvEnabled, false);
    }

    // 4. Admin PUT unknown field -> 400
    {
      const mock = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { chatId: '-100123' },
        } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 400);
    }

    // 5. Admin PUT valid toggle -> 200 and persisted
    {
      const mock = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { enabled: true, notifyDueDate: false },
        } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 200);
      const body = mock.getBody() as { settings: TaskNotificationSettings };
      assert.equal(body.settings.enabled, true);
      assert.equal(body.settings.mode, 'auto');
      assert.equal(body.settings.notifyDueDate, false);
      assert.ok(body.settings.activatedAt);
    }

    // 6. Admin PUT invalid mode -> 400
    {
      const mock = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { mode: 'always' },
        } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 400);
    }

    // 7. Admin PUT mode='optional' -> 200 and persisted
    {
      const mock = makeMockRes();
      await handlers.handlePut(
        {
          headers: { authorization: 'Bearer admin_token' },
          body: { mode: 'optional' },
        } as Request,
        mock.res
      );
      assert.equal(mock.getStatus(), 200);
      const body = mock.getBody() as { settings: TaskNotificationSettings };
      assert.equal(body.settings.mode, 'optional');
      assert.equal(body.settings.enabled, true);
    }

    // 8. GET /api/notification-mode enforces 401 unauth, returns 'off' when serverEnvEnabled=false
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
        mode: string;
        serverEnvEnabled: boolean;
      };
      assert.equal(body.ok, true);
      assert.equal(body.serverEnvEnabled, false);
      assert.equal(body.mode, 'off');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. OPTIONAL / AUTO / OFF MODES, ENV DEFAULTS & 3 RELIABILITY FIXES
// ============================================================================

test('Env defaults: 60s poll interval and safe zero-credential startup when TASK_NOTIFIER_ENABLED is unset/false', () => {
  assert.equal(DEFAULT_POLL_INTERVAL_MS, 60_000);
  const prevEnabled = process.env.TASK_NOTIFIER_ENABLED;
  const prevPoll = process.env.TASK_NOTIFIER_POLL_INTERVAL_MS;
  const prevSecret = process.env.TASK_NOTIFY_HMAC_SECRET;
  try {
    delete process.env.TASK_NOTIFIER_ENABLED;
    delete process.env.TASK_NOTIFIER_POLL_INTERVAL_MS;
    delete process.env.TASK_NOTIFY_HMAC_SECRET;

    const cfg = parseTaskNotifierEnvConfig();
    assert.equal(cfg.serverEnvEnabled, false);
    assert.equal(cfg.pollIntervalMs, 60_000);
    assert.equal(cfg.hmacSecret, '');
  } finally {
    if (prevEnabled === undefined) delete process.env.TASK_NOTIFIER_ENABLED;
    else process.env.TASK_NOTIFIER_ENABLED = prevEnabled;
    if (prevPoll === undefined) delete process.env.TASK_NOTIFIER_POLL_INTERVAL_MS;
    else process.env.TASK_NOTIFIER_POLL_INTERVAL_MS = prevPoll;
    if (prevSecret === undefined) delete process.env.TASK_NOTIFY_HMAC_SECRET;
    else process.env.TASK_NOTIFY_HMAC_SECRET = prevSecret;
  }
});

test('3 Modes (OFF / OPTIONAL / AUTO) + opt-in log ID helpers enforce explicit user opt-in in OPTIONAL mode', () => {
  const memberNamesByUid = new Map([['uid_an', 'Minh An']]);

  const optInCreateId = buildVersionedActivityLogId(1, 'abc123', { notifyTelegram: true });
  const normalCreateId = buildVersionedActivityLogId(1, 'abc123', { notifyTelegram: false });
  const optInCommentId = buildCommentActivityLogId('1710000', true);
  const normalCommentId = buildCommentActivityLogId('1710000', false);

  assert.equal(isUserOptedInTelegramLogId(optInCreateId), true);
  assert.equal(isUserOptedInTelegramLogId(normalCreateId), false);
  assert.equal(isUserOptedInTelegramLogId(optInCommentId), true);
  assert.equal(isUserOptedInTelegramLogId(normalCommentId), false);
  assert.equal(isUserOptedInTelegramLogId('init_log_tg_1'), false);
  assert.equal(isUserOptedInTelegramLogId('import_b2_tg_1'), false);

  // OFF mode -> never sends even when opted in
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: optInCreateId, action: 'create', summary: 'Tạo công việc mới' }),
      memberNamesByUid,
      settings: enabledSettings({ mode: 'off', enabled: false }),
    }),
    null
  );

  // OPTIONAL mode: unchecked create -> NOT sent; checked create -> SENT
  const optionalSettings = enabledSettings({ mode: 'optional', notifyComment: true });
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: normalCreateId, action: 'create', summary: 'Tạo công việc mới' }),
      memberNamesByUid,
      settings: optionalSettings,
    }),
    null
  );
  const optedInCreate = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: makeLog({ id: optInCreateId, action: 'create', summary: 'Tạo công việc mới' }),
    memberNamesByUid,
    settings: optionalSettings,
  });
  assert.equal(optedInCreate?.eventKind, 'created');

  // OPTIONAL mode: user explicitly checks Telegram on a minor edit (e.g. nextStep/notes) -> SENT with summaryNote
  const optedInMinor = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: makeLog({
      id: buildVersionedActivityLogId(2, 'xyz', { notifyTelegram: true }),
      action: 'update',
      summary: 'Cập nhật bước tiếp theo (liên hệ test@example.com)',
    }),
    memberNamesByUid,
    settings: optionalSettings,
  });
  assert.equal(optedInMinor?.eventKind, 'updated');
  assert.ok(optedInMinor?.changes.summaryNote?.includes('Cập nhật bước tiếp theo'));
  assert.equal(optedInMinor?.changes.summaryNote?.includes('@'), false);

  // OPTIONAL mode: comment unchecked -> NOT sent; checked -> SENT
  assert.equal(
    buildTaskNotificationFromActivityLog({
      task: makeTask(),
      log: makeLog({ id: normalCommentId, action: 'comment', summary: 'Góp ý mới' }),
      memberNamesByUid,
      settings: optionalSettings,
    }),
    null
  );
  const optedInComment = buildTaskNotificationFromActivityLog({
    task: makeTask(),
    log: makeLog({ id: optInCommentId, action: 'comment', summary: 'Góp ý mới' }),
    memberNamesByUid,
    settings: optionalSettings,
  });
  assert.equal(optedInComment?.eventKind, 'commented');
});

test('Bug Fix #1 (HTTP 429 Retry): honors Retry-After and does NOT drop or burn attempts on Worker retry_backoff_active', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    let clockMs = Date.parse('2026-04-10T04:00:00.000Z');
    const reader = new InMemoryFirestoreReader();
    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings({ mode: 'auto' }, 'uid_admin', '2026-04-10T03:50:00.000Z');

    reader.tasks = [
      makeTask({ id: 'task_429', updatedAt: '2026-04-10T03:55:00.000Z' }),
    ];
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
        // First dispatch hits Telegram 429 -> Worker responds 429 + Retry-After: 45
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
        // Early poll while Worker DO backoff is still active -> must NOT mark delivered or burn attempts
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

    // Tick 1: scheduled for +45s (honoring Retry-After)
    const tick1 = await proc.runTick();
    assert.equal(tick1.retried, 1);
    assert.equal(tick1.delivered, 0);
    assert.equal(store.hasProcessedEvent('evt_task_task_429_log_v1_429'), false);
    const queued1 = store.getRetryQueue();
    assert.equal(queued1.length, 1);
    assert.equal(queued1[0].attempts, 1);
    assert.equal(Date.parse(queued1[0].nextAttemptAtIso), clockMs + 45_000);

    // Tick 2 at +45s: Worker responds retry_backoff_active (20s remaining) -> attempts stays 1!
    clockMs += 45_000;
    const tick2 = await proc.runTick();
    assert.equal(tick2.retried, 1);
    assert.equal(tick2.delivered, 0);
    assert.equal(store.hasProcessedEvent('evt_task_task_429_log_v1_429'), false);
    const queued2 = store.getRetryQueue();
    assert.equal(queued2.length, 1);
    assert.equal(queued2[0].attempts, 1);
    assert.equal(Date.parse(queued2[0].nextAttemptAtIso), clockMs + 20_000);

    // Tick 3 at +20s: succeeds and marks processed!
    clockMs += 20_000;
    const tick3 = await proc.runTick();
    assert.equal(tick3.delivered, 1);
    assert.equal(store.getRetryQueue().length, 0);
    assert.equal(store.hasProcessedEvent('evt_task_task_429_log_v1_429'), true);
    assert.equal(callCount, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Bug Fix #2 (Checkpoint & Pagination): paginates >50 tasks with equal-timestamp boundary, includes same-ms logs, and preserves checkpoint on mid-tick error', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const baseMs = Date.parse('2026-04-10T05:00:00.000Z');
    const store = new TaskNotifierStateStore(filePath);
    store.updateSettings({ mode: 'auto' }, 'uid_admin', new Date(baseMs).toISOString());

    // Build 62 tasks; tasks 48..52 share the EXACT SAME updatedAt timestamp across the 50-item page boundary!
    const allTasks: TaskItem[] = [];
    const logsMap = new Map<string, ActivityLog[]>();
    const tieIso = new Date(baseMs + 50_000).toISOString();

    for (let i = 0; i < 62; i += 1) {
      const id = `task_${String(i).padStart(3, '0')}`;
      // Task 0 has exact same timestamp as checkpointIso (baseMs) to test >= boundary
      const updatedIso =
        i === 0
          ? new Date(baseMs).toISOString()
          : i >= 48 && i <= 52
          ? tieIso
          : new Date(baseMs + i * 1000).toISOString();
      allTasks.push(makeTask({ id, displayCode: `B.${i}`, updatedAt: updatedIso }));
      logsMap.set(id, [
        makeLog({
          id: `log_v1_${id}`,
          taskId: id,
          action: 'create',
          createdAt: updatedIso,
        }),
      ]);
    }

    let failTaskId: string | null = 'task_051';
    const pagedReader: TaskNotificationFirestoreReader = {
      ready: true,
      async listTasksUpdatedSince(sinceIso: string): Promise<TaskItem[]> {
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
      async listTaskActivityLogs(taskId: string): Promise<ActivityLog[]> {
        if (taskId === failTaskId) {
          throw new Error('Simulated transient Firestore read error');
        }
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

    const proc = new TaskNotificationProcessor({
      stateStore: store,
      reader: pagedReader,
      serverEnvEnabled: true,
      workerUrl: 'http://127.0.0.1:8787/internal/task-notify',
      hmacSecret: 'task_secret_minimum_32_characters_long_001',
      allowLoopbackWorkerForTest: true,
      fetchImpl: mockFetch,
      now: () => baseMs + 120_000,
    });

    // Tick 1: fails mid-way on task_051 (page 2, sharing tieIso with 48..52).
    // Tasks 0..50 (51 tasks) delivered; checkpoint MUST NOT skip task_051!
    const tick1 = await proc.runTick();
    assert.equal(tick1.delivered, 51);
    assert.equal(deliveredIds.has('evt_task_task_000_log_v1_task_000'), true);
    assert.equal(deliveredIds.has('evt_task_task_050_log_v1_task_050'), true);
    assert.equal(deliveredIds.has('evt_task_task_051_log_v1_task_051'), false);

    // Tick 2: transient error cleared -> recovers task_051..task_061 (11 remaining) with ZERO duplicates!
    failTaskId = null;
    const tick2 = await proc.runTick();
    assert.equal(tick2.delivered, 11);
    assert.equal(deliveredIds.size, 62);
    assert.equal(deliveredIds.has('evt_task_task_051_log_v1_task_051'), true);
    assert.equal(deliveredIds.has('evt_task_task_061_log_v1_task_061'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Bug Fix #3 (Retry Queue Overflow): prunes expired items, tracks droppedRetryCount, and prevents evicted-item oscillation', async () => {
  const { dir, filePath } = makeTempStateFile();
  try {
    const nowMs = Date.parse('2026-04-10T06:00:00.000Z');
    const store = new TaskNotifierStateStore(filePath, { maxRetryQueueItems: 3 });
    store.updateSettings({ mode: 'auto' }, 'uid_admin', '2026-04-10T05:50:00.000Z');

    const reader = new InMemoryFirestoreReader();
    const taskIds = ['task_ov_1', 'task_ov_2', 'task_ov_3', 'task_ov_4'];
    reader.tasks = taskIds.map((id, idx) =>
      makeTask({
        id,
        updatedAt: new Date(Date.parse('2026-04-10T05:51:00.000Z') + idx * 1000).toISOString(),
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

    const mockFetch = (async () => {
      return new Response(
        JSON.stringify({ ok: false, action: 'retry_scheduled', retryAfterSeconds: 60 }),
        { status: 429, headers: { 'Retry-After': '60' } }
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
      now: () => nowMs,
    });

    const tick = await proc.runTick();
    assert.equal(tick.retried, 4);
    assert.equal(tick.overflowDropped, 1);

    // Queue remains strictly bounded at 3; oldest event was evicted & marked processed (no oscillation!)
    const queue = store.getRetryQueue();
    assert.equal(queue.length, 3);
    assert.equal(
      queue.some((q) => q.event.eventId === 'evt_task_task_ov_1_log_v1_task_ov_1'),
      false
    );
    assert.equal(
      store.hasProcessedEvent('evt_task_task_ov_1_log_v1_task_ov_1'),
      true
    );

    const status = proc.getRuntimeStatus();
    assert.equal(status.droppedRetryCount, 1);
    assert.equal(status.lastRetryOverflowAtIso, new Date(nowMs).toISOString());

    // Re-running with same state persisted on disk preserves overflow count and does not re-queue evicted event
    const reloaded = new TaskNotifierStateStore(filePath, { maxRetryQueueItems: 3 });
    assert.equal(reloaded.getOverflowStats().droppedRetryCount, 1);
    assert.equal(
      reloaded.hasProcessedEvent('evt_task_task_ov_1_log_v1_task_ov_1'),
      true
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
