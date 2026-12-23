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
  listTaskActivityLogs(taskId: string, limit?: number): Promise<ActivityLog[]>;
  listRecentCommentActivityLogs(
    sinceIso: string,
    limit?: number
  ): Promise<Array<{ taskId: string; log: ActivityLog }>>;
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

  return {
    get ready() {
      return options.bridge.ready;
    },

    async listTasksUpdatedSince(sinceIso: string, limit = 50): Promise<TaskItem[]> {
      const resp = await authedFetch(`${documentsBase}:runQuery`, {
        method: 'POST',
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'tasks' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'updatedAt' },
                op: 'GREATER_THAN',
                value: { timestampValue: sinceIso },
              },
            },
            orderBy: [
              { field: { fieldPath: 'updatedAt' }, direction: 'ASCENDING' },
            ],
            limit: Math.min(100, Math.max(1, limit)),
          },
        }),
      });
      if (!resp.ok) {
        throw new Error(`Firestore tasks query failed (${resp.status})`);
      }
      const rows = (await resp.json()) as FirestoreRunQueryRow[];
      const tasks: TaskItem[] = [];
      for (const row of rows) {
        if (!row.document?.fields) continue;
        const id = extractDocId(row.document.name);
        if (!id) continue;
        tasks.push(
          mapDecodedTask(
            id,
            decodeFirestoreFields(row.document.fields as Record<string, never>)
          )
        );
      }
      return tasks;
    },

    async listTaskActivityLogs(taskId: string, limit = 30): Promise<ActivityLog[]> {
      const url = `${documentsBase}/tasks/${encodeURIComponent(
        taskId
      )}/activityLogs?pageSize=${Math.min(100, Math.max(1, limit))}&orderBy=createdAt%20desc`;
      const resp = await authedFetch(url, { method: 'GET' });
      if (resp.status === 404) return [];
      if (!resp.ok) {
        throw new Error(`Firestore activityLogs read failed (${resp.status})`);
      }
      const data = (await resp.json()) as { documents?: FirestoreDocument[] };
      const logs: ActivityLog[] = [];
      for (const doc of data.documents ?? []) {
        if (!doc.fields) continue;
        const mapped = mapDecodedActivityLog(
          doc.name,
          decodeFirestoreFields(doc.fields as Record<string, never>)
        );
        if (mapped) logs.push(mapped);
      }
      return logs.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    },

    async listRecentCommentActivityLogs(
      sinceIso: string,
      limit = 30
    ): Promise<Array<{ taskId: string; log: ActivityLog }>> {
      const resp = await authedFetch(`${documentsBase}:runQuery`, {
        method: 'POST',
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'activityLogs', allDescendants: true }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'createdAt' },
                op: 'GREATER_THAN',
                value: { timestampValue: sinceIso },
              },
            },
            orderBy: [
              { field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' },
            ],
            limit: Math.min(50, Math.max(1, limit)),
          },
        }),
      });

      if (resp.status === 400) {
        // Collection Group index for activityLogs.createdAt is optional and may not exist yet.
        if (!loggedCommentIndexHint) {
          loggedCommentIndexHint = true;
          console.warn(
            '[TBHGN TaskNotifier] Comment notification polling requires a Firestore Collection Group single-field index on activityLogs.createdAt (ASC). Task create/update notifications continue working normally.'
          );
        }
        return [];
      }
      if (!resp.ok) {
        throw new Error(`Firestore comment logs query failed (${resp.status})`);
      }

      const rows = (await resp.json()) as FirestoreRunQueryRow[];
      const items: Array<{ taskId: string; log: ActivityLog }> = [];
      for (const row of rows) {
        if (!row.document?.fields) continue;
        const log = mapDecodedActivityLog(
          row.document.name,
          decodeFirestoreFields(row.document.fields as Record<string, never>)
        );
        if (log && log.action === 'comment') {
          items.push({ taskId: log.taskId, log });
        }
      }
      return items;
    },

    async getTaskById(taskId: string): Promise<TaskItem | null> {
      const resp = await authedFetch(
        `${documentsBase}/tasks/${encodeURIComponent(taskId)}`,
        { method: 'GET' }
      );
      if (resp.status === 404) return null;
      if (!resp.ok) {
        throw new Error(`Firestore task read failed (${resp.status})`);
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
