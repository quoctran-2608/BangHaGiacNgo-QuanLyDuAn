import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Database,
  Download,
  FileJson,
  FolderKanban,
  Shield,
  Users,
} from 'lucide-react';
import { auth } from '../firebase';
import { AuthSettings, ProjectMember } from '../types/project';
import {
  DEFAULT_TASK_NOTIFICATION_SETTINGS,
  type TaskNotificationEventKey,
  type TaskNotificationEventModes,
  type TaskNotificationMode,
  type TaskNotificationSettings,
} from '../../shared/taskActivityEvents';

interface TaskNotificationRuntimeInfo {
  serverEnvEnabled: boolean;
  enabled: boolean;
  workerConfigured: boolean;
  firestoreBridgeReady: boolean;
  statePersisted: boolean;
  pollIntervalMs: number;
  checkpointIso: string | null;
  pendingRetries: number;
  maxRetryQueueItems?: number;
  retryQueueFull?: boolean;
  prunedExpiredRetryCount?: number;
  lastRetryOverflowAtIso?: string | null;
}

type NotificationSavingKey = 'enabled' | TaskNotificationEventKey;

interface AdminSettingsViewProps {
  currentUser: ProjectMember;
  authSettings: AuthSettings;
  members: ProjectMember[];
  categoriesCount: number;
  tasksCount: number;
  onToggleOpenGoogleLogin: (allowOpen: boolean) => Promise<void>;
  onExportCSV: () => void;
  onExportJSON: () => void;
  onNavigateToCategories: () => void;
  onNavigateToMembers: () => void;
  onNotify?: (type: 'success' | 'error', text: string) => void;
  onNotificationConfigChanged?: (config: {
    enabled: boolean;
    eventModes: TaskNotificationEventModes;
  }) => void;
  importPanel: React.ReactNode;
}

export const AdminSettingsView: React.FC<AdminSettingsViewProps> = ({
  currentUser,
  authSettings,
  members,
  categoriesCount,
  tasksCount,
  onToggleOpenGoogleLogin,
  onExportCSV,
  onExportJSON,
  onNavigateToCategories,
  onNavigateToMembers,
  onNotify,
  onNotificationConfigChanged,
  importPanel,
}) => {
  const isAdmin = currentUser.role === 'admin' && currentUser.isActive;
  const [togglingOpenLogin, setTogglingOpenLogin] = useState(false);

  const [notifSettings, setNotifSettings] = useState<TaskNotificationSettings>(
    DEFAULT_TASK_NOTIFICATION_SETTINGS
  );
  const [notifRuntime, setNotifRuntime] =
    useState<TaskNotificationRuntimeInfo | null>(null);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifSavingKey, setNotifSavingKey] =
    useState<NotificationSavingKey | null>(null);
  const [notifError, setNotifError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;

    const loadNotificationSettings = async () => {
      setNotifLoading(true);
      setNotifError(null);
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          throw new Error('Không lấy được phiên đăng nhập Quản trị viên.');
        }
        const resp = await fetch('/api/admin/notification-settings', {
          method: 'GET',
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          settings?: TaskNotificationSettings;
          runtime?: TaskNotificationRuntimeInfo;
        };
        if (!resp.ok || !data.settings) {
          throw new Error(
            data.error || `Không tải được cấu hình thông báo (HTTP ${resp.status}).`
          );
        }
        if (!cancelled) {
          setNotifSettings(data.settings);
          setNotifRuntime(data.runtime ?? null);
          onNotificationConfigChanged?.({
            enabled: Boolean(data.runtime?.serverEnvEnabled && data.settings.enabled),
            eventModes: data.settings.eventModes,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setNotifError(
            err instanceof Error
              ? err.message
              : 'Không thể kết nối máy chủ để tải cấu hình thông báo Telegram.'
          );
        }
      } finally {
        if (!cancelled) {
          setNotifLoading(false);
        }
      }
    };

    void loadNotificationSettings();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, currentUser.uid]);

  if (!isAdmin) {
    return (
      <div className="bg-surface-muted border border-nga-xam rounded-xl px-4 py-3 text-xs sm:text-sm text-huyen-lam/85">
        Chỉ tài khoản có vai trò <strong>Admin</strong> mới được truy cập Cài đặt quản trị.
      </div>
    );
  }

  const handleToggle = async () => {
    if (togglingOpenLogin) return;
    setTogglingOpenLogin(true);
    try {
      await onToggleOpenGoogleLogin(!authSettings.allowOpenGoogleLogin);
    } finally {
      setTogglingOpenLogin(false);
    }
  };

  const saveNotificationPatch = async (
    savingKey: NotificationSavingKey,
    patch: { enabled?: boolean; eventModes?: Partial<TaskNotificationEventModes> }
  ) => {
    if (notifSavingKey) return;
    setNotifSavingKey(savingKey);
    setNotifError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('Không lấy được phiên đăng nhập Quản trị viên.');
      }
      const resp = await fetch('/api/admin/notification-settings', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(patch),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        settings?: TaskNotificationSettings;
        runtime?: TaskNotificationRuntimeInfo;
      };
      if (!resp.ok || !data.settings) {
        throw new Error(
          data.error || `Không lưu được cấu hình thông báo (HTTP ${resp.status}).`
        );
      }
      setNotifSettings(data.settings);
      setNotifRuntime(data.runtime ?? null);
      onNotificationConfigChanged?.({
        enabled: Boolean(data.runtime?.serverEnvEnabled && data.settings.enabled),
        eventModes: data.settings.eventModes,
      });
      onNotify?.('success', 'Đã lưu cấu hình thông báo Telegram');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không lưu được cấu hình thông báo Telegram.';
      setNotifError(msg);
      onNotify?.('error', msg);
    } finally {
      setNotifSavingKey(null);
    }
  };

  const activeCount = members.filter((m) => m.isActive).length;
  const moderatorCount = members.filter(
    (m) => m.isActive && m.role === 'moderator'
  ).length;

  const modeChoices: Array<{ value: TaskNotificationMode; label: string }> = [
    { value: 'off', label: 'OFF' },
    { value: 'optional', label: 'OPTIONAL' },
    { value: 'auto', label: 'AUTO' },
  ];

  const eventModeRows: Array<{
    key: TaskNotificationEventKey;
    label: string;
    description: string;
  }> = [
    {
      key: 'create',
      label: 'Tạo công việc',
      description: 'Mặc định OPTIONAL. Tạo đầu việc chính hoặc việc con mới.',
    },
    {
      key: 'statusChange',
      label: 'Thay đổi trạng thái',
      description: 'Mặc định OPTIONAL. Chuyển đổi trạng thái thực hiện công việc.',
    },
    {
      key: 'complete',
      label: 'Hoàn thành',
      description: 'Mặc định OPTIONAL. Đánh dấu công việc hoàn thành.',
    },
    {
      key: 'reopen',
      label: 'Mở lại',
      description: 'Mặc định OPTIONAL. Mở lại công việc đã hoàn thành.',
    },
    {
      key: 'assignee',
      label: 'Thay đổi người phụ trách',
      description: 'Mặc định OPTIONAL. Phân công hoặc đổi người phụ trách.',
    },
    {
      key: 'dueDate',
      label: 'Thay đổi hạn hoàn thành',
      description: 'Mặc định OPTIONAL. Đặt mới, điều chỉnh hoặc gỡ hạn xử lý.',
    },
    {
      key: 'comment',
      label: 'Bình luận',
      description: 'Mặc định OFF. Nếu bật cần chỉ mục Collection Group trên activityLogs.createdAt.',
    },
    {
      key: 'archiveRestore',
      label: 'Lưu trữ / khôi phục',
      description: 'Mặc định OFF. Khi lưu trữ hoặc khôi phục đầu việc.',
    },
    {
      key: 'minorUpdate',
      label: 'Chỉnh sửa nhỏ',
      description: 'Mặc định OFF. Sửa ghi chú, bước tiếp theo, tên hoặc liên kết tài liệu.',
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-2xl font-bold text-huyen-lam tracking-tight">
            Cài đặt quản trị
          </h1>
          <p className="text-xs sm:text-sm text-ink-muted mt-0.5">
            Thiết lập đăng nhập hệ thống, thông báo Telegram, sao lưu dữ liệu và tổng quan phân quyền.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onNavigateToMembers}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-nga-xam text-xs font-medium text-huyen-lam hover:bg-nga-thien transition-colors min-h-[40px]"
          >
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span>Thành viên ({activeCount})</span>
          </button>
          <button
            type="button"
            onClick={onNavigateToCategories}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-nga-xam text-xs font-medium text-huyen-lam hover:bg-nga-thien transition-colors min-h-[40px]"
          >
            <FolderKanban className="w-3.5 h-3.5 shrink-0" />
            <span>Hạng mục ({categoriesCount})</span>
          </button>
        </div>
      </div>

      {/* 1. Open Google Login Toggle */}
      <section className="bg-white border border-nga-xam rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-huyen-lam">
              Cho phép người mới đăng nhập bằng Google
            </h2>
            <p className="text-xs text-ink-muted">
              {authSettings.allowOpenGoogleLogin
                ? 'Đang BẬT: Mọi tài khoản Google hợp lệ chưa được mời trước sẽ tự vào ở quyền Viewer (Chỉ đọc) để Admin xác nhận nâng quyền sau.'
                : 'Đang TẮT: Chỉ tài khoản đã được Admin mời hoặc đã có trong hệ thống mới đăng nhập được. Tắt không khóa thành viên cũ.'}
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={authSettings.allowOpenGoogleLogin}
            aria-label="Cho phép người mới đăng nhập bằng Google"
            disabled={togglingOpenLogin}
            onClick={handleToggle}
            className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors shrink-0 min-h-[40px] disabled:opacity-50 ${
              authSettings.allowOpenGoogleLogin
                ? 'bg-huyen-lam text-white border-huyen-lam'
                : 'bg-nga-thien text-huyen-lam border-nga-xam hover:bg-surface-muted'
            }`}
          >
            <span
              className={`w-8 h-4 rounded-full relative transition-colors ${
                authSettings.allowOpenGoogleLogin ? 'bg-minh-kim' : 'bg-nga-xam'
              }`}
            >
              <span
                className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                  authSettings.allowOpenGoogleLogin ? 'left-4' : 'left-0.5'
                }`}
              />
            </span>
            <span>
              {togglingOpenLogin
                ? 'Đang lưu...'
                : authSettings.allowOpenGoogleLogin
                ? 'Đang BẬT (Viewer)'
                : 'Đang TẮT'}
            </span>
          </button>
        </div>

        {authSettings.allowOpenGoogleLogin && (
          <div className="p-2.5 bg-minh-kim-soft border border-minh-kim-border rounded-lg text-xs text-minh-kim-ink flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Lưu ý bảo mật: Khi bật chế độ này, bất kỳ tài khoản Gmail hợp lệ nào đều có thể xem dữ liệu công việc ở quyền Chỉ đọc (Viewer), nhưng không thể tạo, sửa, bình luận hay duyệt công việc.
            </span>
          </div>
        )}
      </section>

      {/* 2. Simple Telegram Task Notifications Settings */}
      <section className="bg-white border border-nga-xam rounded-xl p-4 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-huyen-lam flex items-center gap-2">
              <Bell className="w-4 h-4 text-minh-kim-ink shrink-0" />
              <span>Thông báo Telegram công việc</span>
            </h2>
            <p className="text-xs text-ink-muted">
              Công tắc tổng mặc định TẮT. Mỗi loại sự kiện bên dưới có thể chọn riêng: <strong>OFF</strong> (không gửi), <strong>OPTIONAL</strong> (hiện ô tích mặc định chưa chọn), hoặc <strong>AUTO</strong> (tự động gửi).
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={notifSettings.enabled}
            aria-label="Bật thông báo Telegram công việc"
            disabled={notifLoading || notifSavingKey !== null}
            onClick={() =>
              void saveNotificationPatch('enabled', {
                enabled: !notifSettings.enabled,
              })
            }
            className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors shrink-0 min-h-[40px] disabled:opacity-50 ${
              notifSettings.enabled
                ? 'bg-huyen-lam text-white border-huyen-lam'
                : 'bg-nga-thien text-huyen-lam border-nga-xam hover:bg-surface-muted'
            }`}
          >
            <span
              className={`w-8 h-4 rounded-full relative transition-colors ${
                notifSettings.enabled ? 'bg-minh-kim' : 'bg-nga-xam'
              }`}
            >
              <span
                className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                  notifSettings.enabled ? 'left-4' : 'left-0.5'
                }`}
              />
            </span>
            <span>
              {notifSavingKey === 'enabled'
                ? 'Đang lưu...'
                : notifSettings.enabled
                ? 'Đang BẬT'
                : 'Đang TẮT'}
            </span>
          </button>
        </div>

        {notifRuntime && !notifRuntime.serverEnvEnabled && (
          <div className="p-2.5 bg-surface-muted border border-nga-xam rounded-lg text-xs text-huyen-lam/85 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-minh-kim-ink shrink-0 mt-0.5" />
            <span>
              Tính năng gửi thông báo hiện đang tắt ở mức máy chủ (
              <code className="font-mono text-[11px]">TASK_NOTIFIER_ENABLED=false</code>
              ). Cấu hình đã chọn vẫn được lưu sẵn và chỉ bắt đầu gửi tin sau khi bật trên máy chủ và Cloudflare Worker. Lịch sử công việc cũ sẽ không bị gửi bù.
            </span>
          </div>
        )}

        {notifRuntime &&
          notifRuntime.serverEnvEnabled &&
          (!notifRuntime.workerConfigured || !notifRuntime.firestoreBridgeReady) && (
            <div className="p-2.5 bg-minh-kim-soft border border-minh-kim-border rounded-lg text-xs text-minh-kim-ink flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Máy chủ chưa đủ cấu hình kết nối (
                {!notifRuntime.workerConfigured ? 'thiếu TASK_NOTIFY_HMAC_SECRET' : ''}
                {!notifRuntime.workerConfigured && !notifRuntime.firestoreBridgeReady
                  ? ' và '
                  : ''}
                {!notifRuntime.firestoreBridgeReady
                  ? 'chưa bật Service Account đọc Firestore'
                  : ''}
                ). Hệ thống sẽ chưa gửi tin cho tới khi hoàn tất cấu hình.
              </span>
            </div>
          )}

        {notifError && (
          <div
            role="alert"
            className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-900"
          >
            {notifError}
          </div>
        )}

        <div className="space-y-2 pt-1">
          <div className="text-[11.5px] font-semibold text-huyen-lam/80">
            Chế độ theo từng loại sự kiện (tối đa 1 tin nhắn cho mỗi lần lưu)
          </div>
          <div className="divide-y divide-nga-xam/70 border border-nga-xam rounded-xl overflow-hidden bg-white">
            {eventModeRows.map((row) => {
              const currentMode = notifSettings.eventModes[row.key];
              const busy = notifLoading || notifSavingKey !== null;
              return (
                <div
                  key={row.key}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2.5 hover:bg-nga-thien/30 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-huyen-lam">
                      {row.label}
                    </div>
                    <div className="text-[11px] text-ink-muted leading-relaxed">
                      {row.description}
                    </div>
                  </div>

                  <div
                    role="radiogroup"
                    aria-label={`Chế độ thông báo: ${row.label}`}
                    className="inline-flex items-center p-0.5 rounded-lg bg-[#EFEAE0] border border-[#E3DDD0] shrink-0 self-start sm:self-center"
                  >
                    {modeChoices.map((choice) => {
                      const selected = currentMode === choice.value;
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={busy}
                          onClick={() => {
                            if (selected) return;
                            void saveNotificationPatch(row.key, {
                              eventModes: { [row.key]: choice.value },
                            });
                          }}
                          className={`h-[28px] px-2.5 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap disabled:opacity-60 ${
                            selected
                              ? choice.value === 'auto'
                                ? 'bg-huyen-lam text-white shadow-xs'
                                : choice.value === 'optional'
                                ? 'bg-white text-huyen-lam border border-minh-kim-border shadow-xs'
                                : 'bg-white text-[#5E697A] shadow-xs'
                              : 'text-[#6E7889] hover:text-huyen-lam'
                          }`}
                        >
                          {choice.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>


      {/* 2. System Backup & Role Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        <section className="bg-white border border-nga-xam rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-huyen-lam flex items-center gap-2">
              <Database className="w-4 h-4 text-huyen-lam shrink-0" />
              <span>Sao lưu &amp; xuất dữ liệu hệ thống</span>
            </h2>
            <p className="text-xs text-ink-muted leading-relaxed">
              Xuất dữ liệu công việc ({tasksCount} bản ghi trên Firestore) ra CSV để xem trên bảng tính hoặc xuất JSON đầy đủ (gồm danh mục &amp; cấu trúc trường gốc) dành riêng cho Admin.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onExportCSV}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-nga-thien border border-nga-xam text-xs font-medium text-huyen-lam hover:bg-surface-muted transition-colors min-h-[40px]"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Xuất bảng tính CSV</span>
            </button>
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-huyen-lam text-white text-xs font-medium hover:bg-lam-tri-tue transition-colors min-h-[40px]"
            >
              <FileJson className="w-3.5 h-3.5 shrink-0" />
              <span>Sao lưu JSON (Admin)</span>
            </button>
          </div>
        </section>

        <section className="bg-white border border-nga-xam rounded-xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-huyen-lam flex items-center gap-2">
              <Shield className="w-4 h-4 text-minh-kim-ink shrink-0" />
              <span>Phân quyền 4 vai trò hiện tại</span>
            </h2>
            <span className="text-[11px] font-mono-tabular text-ink-muted">
              {moderatorCount} Moderator · {activeCount} hoạt động
            </span>
          </div>
          <ul className="space-y-1.5 text-xs text-huyen-lam/90 leading-relaxed">
            <li>
              <strong>Admin:</strong> Toàn quyền tài khoản thành viên, lời mời, cài đặt hệ thống, hạng mục và mọi công việc.
            </li>
            <li>
              <strong>Moderator:</strong> Thay Admin quản lý hạng mục (thêm/sửa/ẩn/xóa hạng mục chưa dùng) và quản lý, giao việc, phê duyệt tất cả công việc; không sửa tài khoản thành viên hay cài đặt Admin.
            </li>
            <li>
              <strong>Member:</strong> Xem toàn bộ dự án, tạo việc con &amp; cập nhật các công việc được gán UID.
            </li>
            <li>
              <strong>Viewer:</strong> Chỉ xem dữ liệu công việc và góp ý hiện có.
            </li>
          </ul>
        </section>
      </div>

      {/* 3. Project Import & Firestore Verification */}
      <section className="space-y-2.5" aria-label="Nhập dữ liệu dự án">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-huyen-lam">
              Nhập dữ liệu dự án &amp; Đối chiếu Firestore
            </h2>
            <p className="text-xs text-ink-muted">
              Công cụ chỉ dành cho Admin để rà soát hoặc đối chiếu 20 đầu việc chính thức trên Firestore.
            </p>
          </div>
        </div>
        {importPanel}
      </section>
    </div>
  );
};
