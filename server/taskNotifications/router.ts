import express, { type Request, type Response } from 'express';
import {
  isValidTaskNotificationMode,
  TASK_NOTIFICATION_EVENT_MODE_KEYS,
  type TaskNotificationEventKey,
  type TaskNotificationEventModes,
} from '../../shared/taskActivityEvents.js';
import type { TaskNotificationProcessor } from './processor.js';
import type { TaskNotificationSettingsPatch } from './stateStore.js';

export interface MountTaskNotificationRoutesOptions {
  processor: TaskNotificationProcessor;
  projectId: string;
  databaseId: string;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string }>;
  verifyAdminRole?: (uid: string, idToken: string) => Promise<boolean>;
}

const VALID_EVENT_MODE_KEY_SET = new Set<string>(TASK_NOTIFICATION_EVENT_MODE_KEYS);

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
      const effectiveEnabled = runtime.serverEnvEnabled && settings.enabled;

      res.status(200).json({
        ok: true,
        enabled: effectiveEnabled,
        serverEnvEnabled: runtime.serverEnvEnabled,
        eventModes: settings.eventModes,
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

      const patch: TaskNotificationSettingsPatch = {};

      for (const [key, val] of Object.entries(body as Record<string, unknown>)) {
        if (key === 'enabled') {
          if (typeof val !== 'boolean') {
            res.status(400).json({ error: 'Giá trị của enabled phải là boolean.' });
            return;
          }
          patch.enabled = val;
          continue;
        }
        if (key === 'eventModes') {
          if (!val || typeof val !== 'object' || Array.isArray(val)) {
            res.status(400).json({ error: 'Trường eventModes phải là một đối tượng hợp lệ.' });
            return;
          }
          const modesPatch: Partial<TaskNotificationEventModes> = {};
          for (const [evKey, evMode] of Object.entries(val as Record<string, unknown>)) {
            if (!VALID_EVENT_MODE_KEY_SET.has(evKey)) {
              res.status(400).json({ error: `Loại sự kiện không được hỗ trợ: ${evKey}` });
              return;
            }
            if (!isValidTaskNotificationMode(evMode)) {
              res.status(400).json({
                error: `Chế độ của ${evKey} phải là off, optional hoặc auto.`,
              });
              return;
            }
            modesPatch[evKey as TaskNotificationEventKey] = evMode;
          }
          patch.eventModes = modesPatch;
          continue;
        }
        res.status(400).json({ error: `Trường cấu hình không được hỗ trợ: ${key}` });
        return;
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
