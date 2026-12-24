/**
 * Structured Task Notification Validator & Vietnamese Telegram Message Formatter
 *
 * Security & KISS guarantees:
 * - Strictly accepts structured event fields only (rejects raw HTML, arbitrary text,
 *   arbitrary URLs, and destination chatId/threadId overrides).
 * - Sanitizes all string inputs (removes control characters, strips accidental HTML tags
 *   and email addresses, enforces bounded lengths).
 * - Builds safe task deep link exclusively from configured `TBHGN_APP_URL` + validated `taskId`.
 */

import type {
  TaskNotificationChanges,
  TaskNotificationEventKind,
  TaskNotificationEventPayload,
} from '../../../shared/taskActivityEvents.js';
import type { TelegramFormattedMessage } from './scheduler.js';

const TASK_EVENT_ID_REGEX = /^evt_(task|comment)_[A-Za-z0-9_.-]{3,115}$/;
const SAFE_TASK_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

const VALID_EVENT_KINDS: ReadonlySet<string> = new Set<TaskNotificationEventKind>([
  'created',
  'updated',
  'completed',
  'reopened',
  'commented',
  'archived',
  'restored',
]);

const FORBIDDEN_FIELDS = [
  'chatId',
  'chat_id',
  'threadId',
  'message_thread_id',
  'text',
  'message',
  'html',
  'rawHtml',
  'url',
  'buttonUrl',
  'botToken',
  'token',
] as const;

/**
 * Removes control chars, collapses whitespace, strips raw HTML tags & accidental emails,
 * and truncates cleanly for safe plain-text Telegram delivery.
 */
export function sanitizeTelegramPlainText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[ẩn email]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function buildTaskDeepLinkUrl(appUrl: string, taskId: string): string {
  const safeId = SAFE_TASK_ID_REGEX.test(taskId) ? taskId : '';
  try {
    const parsed = new URL(appUrl);
    parsed.pathname = '/';
    parsed.search = '';
    if (safeId) {
      parsed.searchParams.set('task', safeId);
    }
    return parsed.toString();
  } catch {
    return safeId
      ? `https://duan.banghadengiacngo.io.vn/?task=${encodeURIComponent(safeId)}`
      : 'https://duan.banghadengiacngo.io.vn/';
  }
}

export type ValidateTaskPayloadResult =
  | { ok: true; payload: TaskNotificationEventPayload }
  | { ok: false; errorCode: string };

export function validateTaskNotificationPayload(
  raw: unknown
): ValidateTaskPayloadResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errorCode: 'INVALID_JSON_OBJECT' };
  }

  const obj = raw as Record<string, unknown>;

  for (const field of FORBIDDEN_FIELDS) {
    if (field in obj) {
      return { ok: false, errorCode: 'FORBIDDEN_OVERRIDE_FIELD' };
    }
  }

  const eventId = typeof obj.eventId === 'string' ? obj.eventId.trim() : '';
  if (!TASK_EVENT_ID_REGEX.test(eventId)) {
    return { ok: false, errorCode: 'INVALID_EVENT_ID' };
  }

  const eventKind = typeof obj.eventKind === 'string' ? obj.eventKind.trim() : '';
  if (!VALID_EVENT_KINDS.has(eventKind)) {
    return { ok: false, errorCode: 'INVALID_EVENT_KIND' };
  }

  const taskId = typeof obj.taskId === 'string' ? obj.taskId.trim() : '';
  if (!SAFE_TASK_ID_REGEX.test(taskId)) {
    return { ok: false, errorCode: 'INVALID_TASK_ID' };
  }

  const taskTitle = sanitizeTelegramPlainText(obj.taskTitle, 180);
  if (!taskTitle) {
    return { ok: false, errorCode: 'INVALID_TASK_TITLE' };
  }

  const displayCode = sanitizeTelegramPlainText(obj.displayCode, 24);
  const actorName = sanitizeTelegramPlainText(obj.actorName, 80) || 'Thành viên';

  const occurredAtIso =
    typeof obj.occurredAtIso === 'string' &&
    Number.isFinite(Date.parse(obj.occurredAtIso))
      ? new Date(obj.occurredAtIso).toISOString()
      : new Date().toISOString();

  const rawChanges =
    obj.changes && typeof obj.changes === 'object' && !Array.isArray(obj.changes)
      ? (obj.changes as Record<string, unknown>)
      : {};

  for (const field of FORBIDDEN_FIELDS) {
    if (field in rawChanges) {
      return { ok: false, errorCode: 'FORBIDDEN_OVERRIDE_FIELD' };
    }
  }

  const changes: TaskNotificationChanges = {};
  if (typeof rawChanges.statusFrom === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.statusFrom, 40);
    if (v) changes.statusFrom = v;
  }
  if (typeof rawChanges.statusTo === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.statusTo, 40);
    if (v) changes.statusTo = v;
  }
  if (typeof rawChanges.dueDateFrom === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.dueDateFrom, 30);
    if (v) changes.dueDateFrom = v;
  }
  if (typeof rawChanges.dueDateTo === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.dueDateTo, 30);
    if (v) changes.dueDateTo = v;
  }
  if (typeof rawChanges.assigneesText === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.assigneesText, 120);
    if (v) changes.assigneesText = v;
  }
  if (rawChanges.assigneesChanged === true) {
    changes.assigneesChanged = true;
  }
  if (rawChanges.completed === true) {
    changes.completed = true;
  }
  if (rawChanges.reopened === true) {
    changes.reopened = true;
  }
  if (typeof rawChanges.summaryNote === 'string') {
    const v = sanitizeTelegramPlainText(rawChanges.summaryNote, 200);
    if (v) changes.summaryNote = v;
  }

  return {
    ok: true,
    payload: {
      eventId,
      eventKind: eventKind as TaskNotificationEventKind,
      taskId,
      displayCode,
      taskTitle,
      actorName,
      occurredAtIso,
      changes,
    },
  };
}

function getHeaderByEventKind(kind: TaskNotificationEventKind): string {
  switch (kind) {
    case 'created':
      return '🆕 TBHGN — CÔNG VIỆC MỚI';
    case 'completed':
      return '✅ TBHGN — HOÀN THÀNH CÔNG VIỆC';
    case 'reopened':
      return '🔁 TBHGN — MỞ LẠI CÔNG VIỆC';
    case 'commented':
      return '💬 TBHGN — BÌNH LUẬN MỚI';
    case 'archived':
      return '📦 TBHGN — LƯU TRỮ CÔNG VIỆC';
    case 'restored':
      return '♻️ TBHGN — KHÔI PHỤC CÔNG VIỆC';
    default:
      return '📋 TBHGN — CẬP NHẬT CÔNG VIỆC';
  }
}

function getActorLabelByEventKind(kind: TaskNotificationEventKind): string {
  switch (kind) {
    case 'created':
      return 'Người tạo';
    case 'commented':
      return 'Người bình luận';
    default:
      return 'Người cập nhật';
  }
}

/**
 * Formats a concise, readable Vietnamese Telegram notification from a validated
 * structured task event payload.
 */
export function formatTaskNotificationMessage(
  event: TaskNotificationEventPayload,
  appUrl: string
): TelegramFormattedMessage {
  const titleLine = event.displayCode
    ? `[${event.displayCode}] ${event.taskTitle}`
    : event.taskTitle;

  const lines: string[] = [
    getHeaderByEventKind(event.eventKind),
    '',
    `Công việc: ${titleLine}`,
    `👤 ${getActorLabelByEventKind(event.eventKind)}: ${event.actorName}`,
  ];

  const { changes } = event;

  if (event.eventKind === 'created') {
    if (changes.assigneesText) {
      lines.push(`👥 Người phụ trách: ${changes.assigneesText}`);
    }
    if (changes.statusTo) {
      lines.push(`🔄 Trạng thái: ${changes.statusTo}`);
    }
    if (changes.dueDateTo) {
      lines.push(`📅 Hạn hoàn thành: ${changes.dueDateTo}`);
    }
  } else if (event.eventKind === 'commented') {
    lines.push('💬 Có bình luận mới trên công việc này.');
  } else if (event.eventKind === 'archived') {
    lines.push('📦 Công việc đã được chuyển vào mục lưu trữ.');
  } else if (event.eventKind === 'restored') {
    lines.push('♻️ Công việc đã được khôi phục từ mục lưu trữ.');
  } else {
    if (changes.statusFrom && changes.statusTo) {
      lines.push(`🔄 Trạng thái: ${changes.statusFrom} → ${changes.statusTo}`);
    } else if (changes.statusTo) {
      lines.push(`🔄 Trạng thái: ${changes.statusTo}`);
    }

    if (changes.assigneesChanged) {
      lines.push(
        `👥 Người phụ trách: ${changes.assigneesText || 'Chưa phân công'}`
      );
    }

    if (changes.dueDateFrom && changes.dueDateTo) {
      lines.push(`📅 Hạn hoàn thành: ${changes.dueDateFrom} → ${changes.dueDateTo}`);
    } else if (changes.dueDateTo) {
      lines.push(`📅 Hạn hoàn thành: ${changes.dueDateTo}`);
    }

    if (changes.summaryNote) {
      lines.push(`📝 Chi tiết: ${changes.summaryNote}`);
    }
  }

  return {
    text: lines.join('\n'),
    buttonText: '📋 Xem công việc',
    buttonUrl: buildTaskDeepLinkUrl(appUrl, event.taskId),
  };
}
