import express, { type Request, type Response } from 'express';
import {
  resolveEffectiveNotificationMode,
  type TaskNotificationMode,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents.js';
import type { TaskNotificationProcessor } from './processor.js';

export interface MountTaskNotificationRoutesOptions {
  processor: TaskNotificationProcessor;
  projectId: string;
  databaseId: string;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string }>;
  verifyAdminRole?: (uid: string, idToken: string) => Promise<boolean>;
}

const BOOLEAN_SETTING_KEYS = new Set([
  'enabled',
  'notifyCreate',
  'notifyStatusAndComplete',
  'notifyAssignee',
  'notifyDueDate',
  'notifyComment',
  'notifyArchiveRestore',
]);

const VALID_MODES = new Set<TaskNotificationMode>(['off', 'optional', 'auto']);

async function defaultVerifyAdminInFirestore(
  projectId: string,
  databaseId: string,
  uid: string,
  idToken: string
): Promise<boolean> {
  const userDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(
    uid
  )}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const resp = await fetch(userDocUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: controller.signal,
    });
    if (!resp.ok) return false;
    const doc = (await resp.json()) as {
      fields?: {
        role?: { stringValue?: string };
        isActive?: { booleanValue?: boolean };
      };
    };
    return (
      doc.fields?.role?.stringValue === 'admin' &&
      doc.fields?.isActive?.booleanValue === true
    );
  } finally {
    clearTimeout(timer);
  }
}

export function createTaskNotificationAdminHandlers(
  options: MountTaskNotificationRoutesOptions
) {
  const checkAdmin =
    options.verifyAdminRole ??
    ((uid: string, token: string) =>
      defaultVerifyAdminInFirestore(
        options.projectId,
        options.databaseId,
        uid,
        token
      ));

  async function authenticateUser(
    req: Request,
    res: Response
  ): Promise<{ uid: string; token: string } | null> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Yêu cầu đăng nhập.' });
      return null;
    }

    try {
      const verified = await options.verifyFirebaseIdToken(token);
      return { uid: verified.uid, token };
    } catch {
      res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
      return null;
    }
  }

  async function authenticateAdmin(
    req: Request,
    res: Response
  ): Promise<{ uid: string } | null> {
    const caller = await authenticateUser(req, res);
    if (!caller) return null;

    try {
      const isAdmin = await checkAdmin(caller.uid, caller.token);
      if (!isAdmin) {
        res.status(403).json({
          error: 'Chỉ Quản trị viên đang hoạt động mới được cấu hình thông báo Telegram.',
        });
        return null;
      }
      return { uid: caller.uid };
    } catch {
      res.status(503).json({
        error: 'Không thể xác minh quyền Quản trị viên vào lúc này.',
      });
      return null;
    }
  }

  return {
    async handleGetMode(req: Request, res: Response): Promise<void> {
      const caller = await authenticateUser(req, res);
      if (!caller) return;

      const settings = options.processor.getSettings();
      const runtime = options.processor.getRuntimeStatus();
      const configuredMode = resolveEffectiveNotificationMode(settings);
      // Only expose optional/auto mode to the UI when the server processor is enabled.
      const effectiveMode: TaskNotificationMode = runtime.serverEnvEnabled
        ? configuredMode
        : 'off';

      res.status(200).json({
        ok: true,
        mode: effectiveMode,
        serverEnvEnabled: runtime.serverEnvEnabled,
        notifyCreate: settings.notifyCreate,
        notifyStatusAndComplete: settings.notifyStatusAndComplete,
        notifyAssignee: settings.notifyAssignee,
        notifyDueDate: settings.notifyDueDate,
        notifyComment: settings.notifyComment,
        notifyArchiveRestore: settings.notifyArchiveRestore,
      });
    },

    async handleGet(req: Request, res: Response): Promise<void> {
      const caller = await authenticateAdmin(req, res);
      if (!caller) return;

      res.status(200).json({
        ok: true,
        settings: options.processor.getSettings(),
        runtime: options.processor.getRuntimeStatus(),
      });
    },

    async handlePut(req: Request, res: Response): Promise<void> {
      const caller = await authenticateAdmin(req, res);
      if (!caller) return;

      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        res.status(400).json({ error: 'Dữ liệu cấu hình không hợp lệ.' });
        return;
      }

      const patch: Partial<
        Pick<
          TaskNotificationSettings,
          | 'mode'
          | 'enabled'
          | 'notifyCreate'
          | 'notifyStatusAndComplete'
          | 'notifyAssignee'
          | 'notifyDueDate'
          | 'notifyComment'
          | 'notifyArchiveRestore'
        >
      > = {};

      for (const [key, val] of Object.entries(body as Record<string, unknown>)) {
        if (key === 'mode') {
          if (typeof val !== 'string' || !VALID_MODES.has(val as TaskNotificationMode)) {
            res.status(400).json({
              error: 'Chế độ thông báo phải là off, optional hoặc auto.',
            });
            return;
          }
          patch.mode = val as TaskNotificationMode;
          continue;
        }
        if (!BOOLEAN_SETTING_KEYS.has(key)) {
          res.status(400).json({ error: `Trường cấu hình không được hỗ trợ: ${key}` });
          return;
        }
        if (typeof val !== 'boolean') {
          res.status(400).json({ error: `Giá trị của ${key} phải là boolean.` });
          return;
        }
        (patch as Record<string, boolean>)[key] = val;
      }

      const updated = options.processor.updateSettings(patch, caller.uid);
      res.status(200).json({
        ok: true,
        settings: updated,
        runtime: options.processor.getRuntimeStatus(),
      });
    },
  };
}

export function mountTaskNotificationRoutes(
  app: express.Express,
  options: MountTaskNotificationRoutesOptions
): void {
  const handlers = createTaskNotificationAdminHandlers(options);
  app.get('/api/notification-mode', handlers.handleGetMode);
  app.get('/api/admin/notification-settings', handlers.handleGet);
  app.put('/api/admin/notification-settings', handlers.handlePut);
}
