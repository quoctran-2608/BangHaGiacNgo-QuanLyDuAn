import type {
  ActivityLog,
  TaskCategory,
  TaskItem,
  TaskStatus,
} from '../../src/types/project.js';
import type { ActivityAction } from '../../shared/taskActivityEvents.js';
import type { McpFirestoreBridge } from '../mcp/firestoreBridge.js';
import { decodeFirestoreFields } from '../mcp/firestoreReadRepo.js';

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, unknown>;
}

interface FirestoreRunQueryRow {
  document?: FirestoreDocument;
  readTime?: string;
}

export interface FirestorePaginationCursor {
  timestampIso: string;
  documentName: string;
}

export interface FirestorePaginatedResult<T> {
  items: T[];
  nextCursor: FirestorePaginationCursor | null;
  hasMore: boolean;
}

const VALID_ACTIONS: ReadonlySet<string> = new Set<ActivityAction>([
  'create',
  'update',
  'status_change',
  'approve',
  'comment',
  'archive',
  'restore',
]);

const VALID_STATUSES: ReadonlySet<string> = new Set<TaskStatus>([
  'Đang làm',
  'Chờ duyệt',
  'Tạm dừng',
  'Hoàn thành',
  'Chưa bắt đầu',
]);

const FETCH_TIMEOUT_MS = 8_000;
const MEMBER_CACHE_TTL_MS = 5 * 60_000;

export interface TaskNotificationFirestoreReader {
  readonly ready: boolean;
  listTasksUpdatedSince(sinceIso: string, limit?: number): Promise<TaskItem[]>;
  listTasksUpdatedSincePage?(
    sinceIso: string,
    limit?: number,
    cursor?: FirestorePaginationCursor | null
  ): Promise<FirestorePaginatedResult<TaskItem>>;
  listTaskActivityLogs(taskId: string, limit?: number): Promise<ActivityLog[]>;
  listTaskActivityLogsSince?(
    taskId: string,
    sinceIso: string
  ): Promise<ActivityLog[]>;
  listRecentCommentActivityLogs(
    sinceIso: string,
    limit?: number
  ): Promise<Array<{ taskId: string; log: ActivityLog }>>;
  listRecentCommentActivityLogsPage?(
    sinceIso: string,
    limit?: number,
    cursor?: FirestorePaginationCursor | null
  ): Promise<FirestorePaginatedResult<{ taskId: string; log: ActivityLog }>>;
  getTaskById(taskId: string): Promise<TaskItem | null>;
  getMemberDisplayNames(): Promise<Map<string, string>>;
}

function extractDocId(name: string | undefined): string {
  if (!name) return '';
  const parts = name.split('/');
  return parts[parts.length - 1] ?? '';
}

function extractParentTaskIdFromLogName(name: string | undefined): string {
  if (!name) return '';
  const parts = name.split('/');
  // .../documents/tasks/{taskId}/activityLogs/{logId}
  const idx = parts.lastIndexOf('activityLogs');
  if (idx >= 2 && parts[idx - 2] === 'tasks') {
    return parts[idx - 1] ?? '';
  }
  return '';
}

/**
 * Extracts the exact raw Firestore `timestampValue` string from REST fields
 * without passing through JS Date (which truncates microsecond/nanosecond precision).
 */
function extractRawTimestampValue(
  fields: Record<string, unknown> | undefined,
  fieldName: string
): string | null {
  const rawField = fields?.[fieldName];
  if (rawField && typeof rawField === 'object' && !Array.isArray(rawField)) {
    const ts = (rawField as { timestampValue?: unknown }).timestampValue;
    if (typeof ts === 'string' && ts.trim().length > 0) {
      return ts.trim();
    }
  }
  return null;
}

function parseTimestampEpochAndNanos(iso: string): { sec: number; nanos: number } | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const sec = Math.floor(ms / 1000);
  const fracMatch = /\.(\d+)/.exec(iso);
  if (!fracMatch) {
    return { sec, nanos: (ms % 1000 + 1000) % 1000 * 1_000_000 };
  }
  const nanos = Number.parseInt(fracMatch[1].slice(0, 9).padEnd(9, '0'), 10);
  return { sec, nanos: Number.isFinite(nanos) ? nanos : 0 };
}

function compareActivityLogsAsc(a: ActivityLog, b: ActivityLog): number {
  const ta = parseTimestampEpochAndNanos(a.createdAt);
  const tb = parseTimestampEpochAndNanos(b.createdAt);
  if (ta && tb) {
    if (ta.sec !== tb.sec) return ta.sec - tb.sec;
    if (ta.nanos !== tb.nanos) return ta.nanos - tb.nanos;
  } else {
    const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (Number.isFinite(diff) && diff !== 0) return diff;
  }
  return a.id.localeCompare(b.id);
}

const MAX_SAFE_ERROR_MESSAGE_LEN = 180;

function sanitizeFirestoreErrorMessage(raw: string): string {
  const cleaned = raw
    .replace(/-----BEGIN[\s\S]*?-----END[^\r\n]*/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/"private_key"\s*:\s*"[^"]*"/gi, '"private_key":"[redacted]"')
    .replace(/[?&](?:key|token|access_token)=[^&\s]+/gi, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= MAX_SAFE_ERROR_MESSAGE_LEN) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_SAFE_ERROR_MESSAGE_LEN - 1)}…`;
}

/**
 * Extracts bounded, sanitized error status/code/message from a Firestore REST API error response
 * (supports both `{ error: { ... } }` and `:runQuery` array `[{ error: { ... } }]` formats).
 * Never leaks tokens, headers, service account JSON, private keys, or full document bodies.
 */
async function formatSafeFirestoreError(
  prefix: string,
  resp: Response
): Promise<string> {
  const base = `${prefix} (${resp.status})`;
  let text = '';
  try {
    text = await resp.text();
  } catch {
    return base;
  }
  if (!text || text.trim().length === 0) {
    return base;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return base;
  }

  let errObj: Record<string, unknown> | null = null;
  if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === 'object') {
    const candidate = (parsed[0] as Record<string, unknown>).error;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      errObj = candidate as Record<string, unknown>;
    }
  } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const candidate = (parsed as Record<string, unknown>).error;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      errObj = candidate as Record<string, unknown>;
    }
  }

  if (!errObj) {
    return base;
  }

  const rawStatus = typeof errObj.status === 'string' ? errObj.status : '';
  const safeStatus = rawStatus.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
  const rawCode =
    typeof errObj.code === 'number' && Number.isFinite(errObj.code)
      ? String(errObj.code)
      : '';
  const rawMessage = typeof errObj.message === 'string' ? errObj.message : '';
  const safeMessage = rawMessage ? sanitizeFirestoreErrorMessage(rawMessage) : '';

  const metaParts: string[] = [String(resp.status)];
  if (rawCode && rawCode !== String(resp.status)) {
    metaParts.push(`code=${rawCode}`);
  }
  if (safeStatus) {
    metaParts.push(safeStatus);
  }

  const header = `${prefix} (${metaParts.join(' ')})`;
  return safeMessage ? `${header}: ${safeMessage}` : header;
}

function mapDecodedTask(id: string, data: Record<string, unknown>): TaskItem {
  const rawStatus = typeof data.status === 'string' ? data.status : null;
  const status: TaskStatus | null =
    rawStatus && VALID_STATUSES.has(rawStatus) ? (rawStatus as TaskStatus) : null;

  return {
    id,
    displayCode: String(data.displayCode ?? ''),
    parentId: typeof data.parentId === 'string' ? data.parentId : null,
    sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
    title: String(data.title ?? ''),
    categoryId: typeof data.categoryId === 'string' ? data.categoryId : null,
    category:
      typeof data.category === 'string' ? (data.category as TaskCategory) : null,
    assignees: Array.isArray(data.assignees)
      ? data.assignees.filter((v): v is string => typeof v === 'string')
      : [],
    assigneeUids: Array.isArray(data.assigneeUids)
      ? data.assigneeUids.filter((v): v is string => typeof v === 'string')
      : [],
    approverUids: Array.isArray(data.approverUids)
      ? data.approverUids.filter((v): v is string => typeof v === 'string')
      : undefined,
    status,
    nextStep: typeof data.nextStep === 'string' ? data.nextStep : null,
    dueDate: typeof data.dueDate === 'string' ? data.dueDate : null,
    notes: null, // Never needed for Telegram notifications
    referenceLinks: [],
    resultLinks: [],
    reviewFlags: [],
    version: typeof data.version === 'number' ? data.version : 1,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : null,
    updatedByUid:
      typeof data.updatedByUid === 'string' ? data.updatedByUid : null,
    archivedAt: typeof data.archivedAt === 'string' ? data.archivedAt : null,
    archivedBy: typeof data.archivedBy === 'string' ? data.archivedBy : null,
    isTestRecord: Boolean(data.isTestRecord),
  };
}

function mapDecodedActivityLog(
  docName: string | undefined,
  data: Record<string, unknown>
): ActivityLog | null {
  const id = typeof data.id === 'string' && data.id ? data.id : extractDocId(docName);
  const taskId =
    typeof data.taskId === 'string' && data.taskId
      ? data.taskId
      : extractParentTaskIdFromLogName(docName);
  const rawAction = typeof data.action === 'string' ? data.action : '';
  if (!id || !taskId || !VALID_ACTIONS.has(rawAction)) {
    return null;
  }
  return {
    id,
    taskId,
    actorUid: typeof data.actorUid === 'string' ? data.actorUid : '',
    actorName: typeof data.actorName === 'string' ? data.actorName : 'Thành viên',
    action: rawAction as ActivityAction,
    summary: typeof data.summary === 'string' ? data.summary : '',
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
  };
}

export interface CreateFirestoreReaderOptions {
  projectId: string;
  databaseId: string;
  bridge: McpFirestoreBridge;
  fetchImpl?: typeof fetch;
  now?: () => number;
  activityLogsPageSize?: number;
  activityLogsMaxPages?: number;
}

/**
 * Strictly READ-ONLY Firestore REST API v1 reader for the background task notification processor.
 * Uses only `roles/datastore.viewer` OAuth access tokens (never writes to Firestore).
 */
export function createTaskNotificationFirestoreReader(
  options: CreateFirestoreReaderOptions
): TaskNotificationFirestoreReader {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const documentsBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    options.projectId
  )}/databases/${encodeURIComponent(options.databaseId)}/documents`;

  let memberCache: { map: Map<string, string>; fetchedAtMs: number } | null = null;
  let loggedCommentIndexHint = false;

  async function authedFetch(
    url: string,
    init: { method: 'GET' | 'POST'; body?: string }
  ): Promise<Response> {
    const token = await options.bridge.getAccessToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      return await fetchImpl(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function listTasksUpdatedSincePage(
    sinceIso: string,
    limit = 50,
    cursor: FirestorePaginationCursor | null = null
  ): Promise<FirestorePaginatedResult<TaskItem>> {
    const pageLimit = Math.min(100, Math.max(1, limit));
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: 'tasks' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'updatedAt' },
          op: 'GREATER_THAN_OR_EQUAL',
          value: { timestampValue: sinceIso },
        },
      },
      orderBy: [
        { field: { fieldPath: 'updatedAt' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: pageLimit + 1,
    };

    if (cursor?.timestampIso && cursor?.documentName) {
      structuredQuery.startAt = {
        values: [
          { timestampValue: cursor.timestampIso },
          { referenceValue: cursor.documentName },
        ],
        before: false,
      };
    }

    const resp = await authedFetch(`${documentsBase}:runQuery`, {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    });
    if (!resp.ok) {
      throw new Error(
        await formatSafeFirestoreError('Firestore tasks query failed', resp)
      );
    }

    const rows = (await resp.json()) as FirestoreRunQueryRow[];
    const decoded: Array<{ task: TaskItem; documentName: string }> = [];
    for (const row of rows) {
      if (!row.document?.fields || !row.document.name) continue;
      const id = extractDocId(row.document.name);
      if (!id) continue;
      decoded.push({
        task: mapDecodedTask(
          id,
          decodeFirestoreFields(row.document.fields as Record<string, never>)
        ),
        documentName: row.document.name,
      });
    }

    const hasMore = decoded.length > pageLimit;
    const pageEntries = hasMore ? decoded.slice(0, pageLimit) : decoded;
    const lastEntry = pageEntries[pageEntries.length - 1];
    const nextCursor =
      hasMore && lastEntry?.task.updatedAt
        ? {
            timestampIso: lastEntry.task.updatedAt,
            documentName: lastEntry.documentName,
          }
        : null;

    return {
      items: pageEntries.map((entry) => entry.task),
      nextCursor,
      hasMore: Boolean(nextCursor),
    };
  }

  async function listRecentCommentActivityLogsPage(
    sinceIso: string,
    limit = 50,
    cursor: FirestorePaginationCursor | null = null
  ): Promise<FirestorePaginatedResult<{ taskId: string; log: ActivityLog }>> {
    const pageLimit = Math.min(50, Math.max(1, limit));
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: 'activityLogs', allDescendants: true }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'createdAt' },
          op: 'GREATER_THAN_OR_EQUAL',
          value: { timestampValue: sinceIso },
        },
      },
      orderBy: [
        { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: pageLimit + 1,
    };

    if (cursor?.timestampIso && cursor?.documentName) {
      structuredQuery.startAt = {
        values: [
          { timestampValue: cursor.timestampIso },
          { referenceValue: cursor.documentName },
        ],
        before: false,
      };
    }

    const resp = await authedFetch(`${documentsBase}:runQuery`, {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    });

    if (resp.status === 400) {
      // Collection Group index for activityLogs.createdAt is optional and may not exist yet.
      if (!loggedCommentIndexHint) {
        loggedCommentIndexHint = true;
        console.warn(
          '[TBHGN TaskNotifier] Comment notification polling requires a Firestore Collection Group single-field index on activityLogs.createdAt (ASC). Task create/update notifications continue working normally.'
        );
      }
      return { items: [], nextCursor: null, hasMore: false };
    }
    if (!resp.ok) {
      throw new Error(
        await formatSafeFirestoreError('Firestore comment logs query failed', resp)
      );
    }

    const rows = (await resp.json()) as FirestoreRunQueryRow[];
    const decodedRows: Array<{ log: ActivityLog; documentName: string }> = [];
    for (const row of rows) {
      if (!row.document?.fields || !row.document.name) continue;
      const log = mapDecodedActivityLog(
        row.document.name,
        decodeFirestoreFields(row.document.fields as Record<string, never>)
      );
      if (log) {
        decodedRows.push({ log, documentName: row.document.name });
      }
    }

    const hasMore = decodedRows.length > pageLimit;
    const pageRows = hasMore ? decodedRows.slice(0, pageLimit) : decodedRows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow?.log.createdAt
        ? {
            timestampIso: lastRow.log.createdAt,
            documentName: lastRow.documentName,
          }
        : null;

    const items: Array<{ taskId: string; log: ActivityLog }> = [];
    for (const entry of pageRows) {
      if (entry.log.action === 'comment') {
        items.push({ taskId: entry.log.taskId, log: entry.log });
      }
    }

    return {
      items,
      nextCursor,
      hasMore: Boolean(nextCursor),
    };
  }

  return {
    get ready() {
      return options.bridge.ready;
    },

    listTasksUpdatedSincePage,

    async listTasksUpdatedSince(sinceIso: string, limit = 50): Promise<TaskItem[]> {
      const page = await listTasksUpdatedSincePage(sinceIso, limit, null);
      return page.items;
    },

    async listTaskActivityLogs(taskId: string, limit = 30): Promise<ActivityLog[]> {
      const pageLimit = Math.min(100, Math.max(1, limit));
      const url = `${documentsBase}/tasks/${encodeURIComponent(taskId)}:runQuery`;
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId: 'activityLogs', allDescendants: false }],
        orderBy: [
          { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
          { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
        ],
        limit: pageLimit,
      };

      const resp = await authedFetch(url, {
        method: 'POST',
        body: JSON.stringify({ structuredQuery }),
      });
      if (resp.status === 404) return [];
      if (!resp.ok) {
        throw new Error(
          await formatSafeFirestoreError('Firestore activityLogs read failed', resp)
        );
      }

      const rawJson = (await resp.json()) as unknown;
      const rows = Array.isArray(rawJson) ? (rawJson as FirestoreRunQueryRow[]) : [];
      const logs: ActivityLog[] = [];
      for (const row of rows) {
        if (!row?.document?.fields || !row.document.name) continue;
        const mapped = mapDecodedActivityLog(
          row.document.name,
          decodeFirestoreFields(row.document.fields as Record<string, never>)
        );
        if (mapped) logs.push(mapped);
      }
      return logs.sort(compareActivityLogsAsc);
    },

    async listTaskActivityLogsSince(
      taskId: string,
      sinceIso: string
    ): Promise<ActivityLog[]> {
      const pageSize = Math.min(
        100,
        Math.max(1, options.activityLogsPageSize ?? 100)
      );
      const maxPages = Math.min(
        50,
        Math.max(1, options.activityLogsMaxPages ?? 20)
      );
      const url = `${documentsBase}/tasks/${encodeURIComponent(taskId)}:runQuery`;
      const collected: ActivityLog[] = [];
      const seenDocNames = new Set<string>();
      let cursor: FirestorePaginationCursor | null = null;

      for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
        const structuredQuery: Record<string, unknown> = {
          from: [{ collectionId: 'activityLogs', allDescendants: false }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'createdAt' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { timestampValue: sinceIso },
            },
          },
          orderBy: [
            { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
            { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
          ],
          limit: pageSize + 1,
        };

        if (cursor?.timestampIso && cursor?.documentName) {
          structuredQuery.startAt = {
            values: [
              { timestampValue: cursor.timestampIso },
              { referenceValue: cursor.documentName },
            ],
            before: false,
          };
        }

        const resp = await authedFetch(url, {
          method: 'POST',
          body: JSON.stringify({ structuredQuery }),
        });
        if (resp.status === 404) break;
        if (!resp.ok) {
          throw new Error(
            await formatSafeFirestoreError('Firestore activityLogs read failed', resp)
          );
        }

        const rawJson = (await resp.json()) as unknown;
        const rows = Array.isArray(rawJson) ? (rawJson as FirestoreRunQueryRow[]) : [];

        const docRows: Array<{
          documentName: string;
          rawCreatedAtTimestamp: string | null;
          mapped: ActivityLog | null;
        }> = [];

        for (const row of rows) {
          // Valid empty runQuery response contains only `{ readTime }` with no `document`.
          if (!row?.document?.fields || !row.document.name) continue;
          const rawCreatedAtTimestamp = extractRawTimestampValue(
            row.document.fields,
            'createdAt'
          );
          const mapped = mapDecodedActivityLog(
            row.document.name,
            decodeFirestoreFields(row.document.fields as Record<string, never>)
          );
          docRows.push({
            documentName: row.document.name,
            rawCreatedAtTimestamp,
            mapped,
          });
        }

        const hasMore = docRows.length > pageSize;
        const pageEntries = hasMore ? docRows.slice(0, pageSize) : docRows;

        for (const entry of pageEntries) {
          if (seenDocNames.has(entry.documentName)) continue;
          seenDocNames.add(entry.documentName);
          if (entry.mapped) {
            collected.push(entry.mapped);
          }
        }

        if (!hasMore) {
          return collected.sort(compareActivityLogsAsc);
        }

        if (pageIndex === maxPages - 1) {
          throw new Error(
            `Firestore activityLogs pagination limit reached (${maxPages}x${pageSize}) for task ${taskId}`
          );
        }

        const lastEntry = pageEntries[pageEntries.length - 1];
        const nextTimestamp =
          lastEntry?.rawCreatedAtTimestamp ?? lastEntry?.mapped?.createdAt ?? null;
        if (!lastEntry?.documentName || !nextTimestamp) {
          throw new Error(
            `Firestore activityLogs pagination cursor missing timestamp or document reference for task ${taskId}`
          );
        }

        cursor = {
          timestampIso: nextTimestamp,
          documentName: lastEntry.documentName,
        };
      }

      return collected.sort(compareActivityLogsAsc);
    },

    listRecentCommentActivityLogsPage,

    async listRecentCommentActivityLogs(
      sinceIso: string,
      limit = 30
    ): Promise<Array<{ taskId: string; log: ActivityLog }>> {
      const page = await listRecentCommentActivityLogsPage(sinceIso, limit, null);
      return page.items;
    },

    async getTaskById(taskId: string): Promise<TaskItem | null> {
      const resp = await authedFetch(
        `${documentsBase}/tasks/${encodeURIComponent(taskId)}`,
        { method: 'GET' }
      );
      if (resp.status === 404) return null;
      if (!resp.ok) {
        throw new Error(
          await formatSafeFirestoreError('Firestore task read failed', resp)
        );
      }
      const doc = (await resp.json()) as FirestoreDocument;
      if (!doc.fields) return null;
      return mapDecodedTask(
        taskId,
        decodeFirestoreFields(doc.fields as Record<string, never>)
      );
    },

    async getMemberDisplayNames(): Promise<Map<string, string>> {
      const currentMs = now();
      if (memberCache && currentMs - memberCache.fetchedAtMs < MEMBER_CACHE_TTL_MS) {
        return memberCache.map;
      }
      const resp = await authedFetch(
        `${documentsBase}/memberDirectory?pageSize=200`,
        { method: 'GET' }
      );
      if (!resp.ok) {
        return memberCache?.map ?? new Map();
      }
      const data = (await resp.json()) as { documents?: FirestoreDocument[] };
      const map = new Map<string, string>();
      for (const doc of data.documents ?? []) {
        if (!doc.fields) continue;
        const uid = extractDocId(doc.name);
        const decoded = decodeFirestoreFields(doc.fields as Record<string, never>);
        const displayName =
          typeof decoded.displayName === 'string' ? decoded.displayName.trim() : '';
        if (uid && displayName) {
          map.set(uid, displayName);
        }
      }
      memberCache = { map, fetchedAtMs: currentMs };
      return map;
    },
  };
}
