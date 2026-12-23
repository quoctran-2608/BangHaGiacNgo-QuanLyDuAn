import type { AppRoute } from '../types/project';

/**
 * Only routes accessible to every authenticated active TBHGN member (admin,
 * moderator, member, viewer) may be requested via URL query deep link.
 * Privileged routes (`admin-settings`, `categories`) and arbitrary strings
 * always fall back safely to `'overview'`.
 */
const ALLOWED_DEEP_LINK_VIEWS: ReadonlySet<string> = new Set(['calendar']);

export function resolveInitialRouteFromSearch(search: string): AppRoute {
  if (!search || typeof search !== 'string') {
    return 'overview';
  }
  try {
    const params = new URLSearchParams(search);
    const view = params.get('view')?.trim().toLowerCase();
    if (view && ALLOWED_DEEP_LINK_VIEWS.has(view)) {
      return view as AppRoute;
    }
  } catch {
    // Malformed search string safely falls back to overview
  }
  return 'overview';
}

const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Safely parses an optional `/?task=<taskId>` deep link parameter.
 * Only accepts Firestore-safe task IDs (`[A-Za-z0-9_-]{1,128}`) and never
 * bypasses Firebase Authentication or RBAC.
 */
export function resolveInitialTaskIdFromSearch(search: string): string | null {
  if (!search || typeof search !== 'string') {
    return null;
  }
  try {
    const params = new URLSearchParams(search);
    const taskId = params.get('task')?.trim() ?? '';
    if (taskId && SAFE_TASK_ID_RE.test(taskId)) {
      return taskId;
    }
  } catch {
    // Malformed search string safely ignored
  }
  return null;
}

