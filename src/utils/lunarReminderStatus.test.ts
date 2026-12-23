import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LunarCalendarView } from '../components/LunarCalendarView';
import type { ProjectMember, TaskItem } from '../types/project';
import {
  fetchLunarReminderStatus,
  LunarStatusApiPayload,
  LunarStatusInput,
  resolveLunarReminderUiModel,
} from './lunarReminderStatus';

const sampleUser: ProjectMember = {
  uid: 'viewer_1',
  email: 'viewer@example.com',
  displayName: 'Thành viên mẫu',
  sheetAlias: '',
  role: 'viewer',
  canApprove: false,
  isActive: true,
  createdAt: '2025-01-01T00:00:00.000Z',
};

const sampleTasks: TaskItem[] = [
  {
    id: 'task_active',
    displayCode: 'CV-01',
    parentId: null,
    sortOrder: 1,
    title: 'Biên tập chương mẫu',
    category: 'Đề cương',
    assignees: ['Thành viên mẫu'],
    assigneeUids: ['viewer_1'],
    status: 'Đang làm',
    nextStep: null,
    dueDate: '2025-08-07',
    updatedAt: null,
    updatedBy: null,
    version: 1,
    referenceLinks: [],
    resultLinks: [],
    notes: null,
    reviewFlags: [],
    archivedAt: null,
    archivedBy: null,
    isTestRecord: false,
  },
  {
    id: 'task_archived',
    displayCode: 'CV-02',
    parentId: null,
    sortOrder: 2,
    title: 'Công việc lưu trữ ẩn',
    category: 'Đề cương',
    assignees: [],
    assigneeUids: [],
    status: 'Tạm dừng',
    nextStep: null,
    dueDate: '2025-08-07',
    updatedAt: null,
    updatedBy: null,
    version: 1,
    referenceLinks: [],
    resultLinks: [],
    notes: null,
    reviewFlags: [],
    archivedAt: '2025-08-01T00:00:00.000Z',
    archivedBy: 'admin_1',
    isTestRecord: false,
  },
];

function makePayload(
  overrides: Partial<LunarStatusApiPayload> = {},
  healthOverrides: Partial<NonNullable<LunarStatusApiPayload['health']>> = {}
): LunarStatusApiPayload {
  return {
    freshness: 'fresh',
    verifiedAt: '2026-04-12T00:05:00.000Z', // 07:05 Asia/Ho_Chi_Minh
    checkedAt: '2026-04-12T00:05:00.000Z',
    cacheAgeSec: 0,
    health: {
      ok: true,
      service: 'tbhgn-notifier-worker',
      version: '2.0.0',
      schedulerConfigured: true,
      enabled: true,
      timezone: 'Asia/Ho_Chi_Minh',
      reminderDays: [14, 28],
      scheduleWindowVN: '07:00-12:00',
      includeLeapMonths: true,
      ...healthOverrides,
    },
    reasonCode: 'OK',
    ...overrides,
  };
}

function renderCalendar(initialReminderStatus?: LunarStatusInput): string {
  return renderToStaticMarkup(
    React.createElement(LunarCalendarView, {
      tasks: sampleTasks,
      categories: [],
      members: [sampleUser],
      currentUser: sampleUser,
      onSelectTask: () => {},
      referenceDate: new Date('2025-08-07T02:00:00.000Z'),
      initialReminderStatus,
      disableStatusAutoFetch: true,
    })
  );
}

test('State 1 — ACTIVE: shows honest enabled status, 07:00 primary + 08:00–12:00 backup, no fake connection claims', () => {
  const html = renderCalendar({ kind: 'loaded', payload: makePayload() });

  assert.match(html, /data-lunar-status="active"/);
  assert.match(html, /data-lunar-stale="false"/);
  assert.match(html, /Lịch nhắc Telegram đã được bật\./);
  assert.match(html, /Giờ gửi dự kiến: 07:00 vào ngày 14 và 28 âm lịch\./);
  assert.match(html, /08:00–12:00/);
  assert.match(html, /Tích hợp Zoom chưa triển khai\./);
  assert.doesNotMatch(html, /Telegram đã kết nối thành công|Đã kết nối Telegram|Đã kết nối Zoom|Đã gửi thành công/);
  assert.doesNotMatch(html, /Lịch nhắc tự động chưa được kích hoạt\./);
});

test('State 2 — DISABLED: shows disabled copy when schedulerConfigured=true and enabled=false', () => {
  const html = renderCalendar({
    kind: 'loaded',
    payload: makePayload({}, { schedulerConfigured: true, enabled: false }),
  });

  assert.match(html, /data-lunar-status="disabled"/);
  assert.match(html, /Lịch nhắc tự động đang tắt\./);
  assert.doesNotMatch(html, /Lịch nhắc Telegram đã được bật\./);
});

test('State 3 — NOT_CONFIGURED: shows incomplete configuration notice when schedulerConfigured=false', () => {
  const html = renderCalendar({
    kind: 'loaded',
    payload: makePayload({}, { schedulerConfigured: false, enabled: false }),
  });

  assert.match(html, /data-lunar-status="not_configured"/);
  assert.match(html, /Dịch vụ nhắc lịch chưa được cấu hình đầy đủ\./);
  assert.doesNotMatch(html, /Lịch nhắc Telegram đã được bật\./);
});

test('State 4 — LOADING & SSR default: renders compact loading status without crashing or blocking calendar', () => {
  const html = renderCalendar(undefined);

  assert.match(html, /data-lunar-status="loading"/);
  assert.match(html, /Đang kiểm tra trạng thái lịch nhắc\.\.\./);
  assert.match(html, /Lịch Âm – Dương/);
  assert.match(html, /Biên tập chương mẫu/);
});

test('State 5 — UNKNOWN: error/timeout/unverified NEVER claims disabled and keeps calendar usable', () => {
  const htmlError = renderCalendar({ kind: 'error' });
  assert.match(htmlError, /data-lunar-status="unknown"/);
  assert.match(htmlError, /Chưa xác minh được trạng thái lịch nhắc\./);
  assert.doesNotMatch(htmlError, /Lịch nhắc tự động đang tắt\./);
  assert.doesNotMatch(htmlError, /Lịch nhắc Telegram đã được bật\./);

  // Calendar grid and authorized tasks still render cleanly when status endpoint is unavailable
  assert.match(htmlError, /Lịch Âm – Dương/);
  assert.match(htmlError, /Biên tập chương mẫu/);
  assert.doesNotMatch(htmlError, /Công việc lưu trữ ẩn/);

  // Explicit proxy unknown payload
  const htmlUnknownPayload = renderCalendar({
    kind: 'loaded',
    payload: {
      freshness: 'unknown',
      verifiedAt: null,
      checkedAt: '2026-04-12T00:10:00.000Z',
      cacheAgeSec: null,
      health: null,
      reasonCode: 'UPSTREAM_TIMEOUT',
    },
  });
  assert.match(htmlUnknownPayload, /data-lunar-status="unknown"/);
  assert.match(htmlUnknownPayload, /Chưa xác minh được trạng thái lịch nhắc\./);
});

test('State 6 — STALE: renders explicit stale warning and verifiedAt timestamp, never pretending fresh', () => {
  const html = renderCalendar({
    kind: 'loaded',
    payload: makePayload({
      freshness: 'stale',
      verifiedAt: '2026-04-12T00:05:00.000Z',
      checkedAt: '2026-04-12T00:15:00.000Z',
      cacheAgeSec: 600,
      reasonCode: 'UPSTREAM_TIMEOUT',
    }),
  });

  assert.match(html, /data-lunar-status="active"/);
  assert.match(html, /data-lunar-stale="true"/);
  assert.match(html, /Dữ liệu lưu tạm — xác minh lần cuối lúc/);
  assert.match(html, /07:05/);
});

test('Schedule hour mismatch: detects runtime 08:00-12:00 vs preview 07:00 and surfaces explicit mismatch warning', () => {
  const model = resolveLunarReminderUiModel(
    {
      kind: 'loaded',
      payload: makePayload({}, { scheduleWindowVN: '08:00-12:00' }),
    },
    '07:00'
  );

  assert.equal(model.state, 'active');
  assert.equal(model.runtimePrimaryTime, '08:00');
  assert.ok(model.scheduleMismatchNotice);
  assert.match(model.scheduleMismatchNotice, /08:00/);
  assert.match(model.scheduleMismatchNotice, /07:00/);

  const html = renderCalendar({
    kind: 'loaded',
    payload: makePayload({}, { scheduleWindowVN: '08:00-12:00' }),
  });
  assert.match(html, /Cấu hình giờ gửi trên dịch vụ \(08:00\) đang khác giờ xem trước trên lịch \(07:00\)/);
  assert.match(html, /Giờ gửi dự kiến: 08:00 vào ngày 14 và 28 âm lịch\./);
});

test('fetchLunarReminderStatus handles auth token, timeout, HTTP error, invalid JSON/schema safely', async () => {
  // Missing auth token -> error (no network call)
  let called = false;
  const noToken = await fetchLunarReminderStatus({
    getAuthToken: async () => null,
    fetchImpl: async () => {
      called = true;
      return new Response('{}');
    },
  });
  assert.equal(noToken.kind, 'error');
  assert.equal(called, false);

  // Valid token + valid payload -> loaded
  let sentAuthHeader = '';
  const loaded = await fetchLunarReminderStatus({
    getAuthToken: async () => 'token-abc',
    fetchImpl: async (_url, init) => {
      sentAuthHeader = (init?.headers as Record<string, string>)?.Authorization || '';
      return new Response(JSON.stringify(makePayload()), { status: 200 });
    },
  });
  assert.equal(sentAuthHeader, 'Bearer token-abc');
  assert.equal(loaded.kind, 'loaded');

  // Timeout -> error
  const timedOut = await fetchLunarReminderStatus({
    getAuthToken: async () => 'token-abc',
    timeoutMs: 20,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  assert.equal(timedOut.kind, 'error');

  // Invalid schema -> error
  const badSchema = await fetchLunarReminderStatus({
    getAuthToken: async () => 'token-abc',
    fetchImpl: async () =>
      new Response(JSON.stringify({ freshness: 'fresh', checkedAt: 'now', verifiedAt: null, cacheAgeSec: null, health: null }), {
        status: 200,
      }),
  });
  assert.equal(badSchema.kind, 'error');

  // HTTP 401 -> error
  const unauth = await fetchLunarReminderStatus({
    getAuthToken: async () => 'expired-token',
    fetchImpl: async () => new Response('{"error":"Unauthorized"}', { status: 401 }),
  });
  assert.equal(unauth.kind, 'error');
});
