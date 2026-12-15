import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  ExternalLink,
  LogOut,
  RefreshCw,
  ShieldCheck,
  ShieldX,
} from 'lucide-react';
import { AuthResolutionResult } from '../services/firestoreService';
import { TbhgnLogo } from './TbhgnLogo';

export interface InAppBrowserInfo {
  isInApp: boolean;
  appName: string | null;
}

const IN_APP_BROWSER_RULES: Array<{ pattern: RegExp; appName: string }> = [
  {
    pattern: /FBAN\/Messenger|MessengerForiOS|MessengerLite|Orca-Android|\bMessenger\b/i,
    appName: 'Messenger',
  },
  {
    pattern: /FBAN|FBAV|FB_IAB|FBIOS|FB4A/i,
    appName: 'Facebook',
  },
  {
    pattern: /Instagram/i,
    appName: 'Instagram',
  },
  {
    pattern: /Zalo/i,
    appName: 'Zalo',
  },
  {
    pattern: /Telegram/i,
    appName: 'Telegram',
  },
  {
    pattern: /\bLine\//i,
    appName: 'LINE',
  },
];

export function detectInAppBrowser(userAgent: string): InAppBrowserInfo {
  if (!userAgent) {
    return { isInApp: false, appName: null };
  }
  for (const rule of IN_APP_BROWSER_RULES) {
    if (rule.pattern.test(userAgent)) {
      return { isInApp: true, appName: rule.appName };
    }
  }
  return { isInApp: false, appName: null };
}

export function getCleanSignInUrl(loc?: {
  origin?: string;
  pathname?: string;
}): string {
  const target =
    loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!target?.origin) return '';
  const rawPath = target.pathname || '/';
  const safePath = rawPath.startsWith('/__/') ? '/' : rawPath;
  return `${target.origin}${safePath}`;
}

interface AuthGateProps {
  loading: boolean;
  authEmail: string | null;
  resolution: AuthResolutionResult | null;
  authError: string | null;
  onSignInPopup: () => Promise<void>;
  onSignInRedirect: () => Promise<boolean | void>;
  onBootstrapAdmin: (sheetAlias: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  onRetryCheck: () => Promise<void>;
}

type BusyAction =
  | null
  | 'popup'
  | 'redirect'
  | 'bootstrap'
  | 'retry'
  | 'signout';

type CopyState = 'idle' | 'copied' | 'manual';

export const AuthGate: React.FC<AuthGateProps> = ({
  loading,
  authEmail,
  resolution,
  authError,
  onSignInPopup,
  onSignInRedirect,
  onBootstrapAdmin,
  onSignOut,
  onRetryCheck,
}) => {
  const [sheetAlias, setSheetAlias] = useState('Admin');
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');

  const copyResetTimerRef = useRef<number | null>(null);
  const redirectFallbackTimerRef = useRef<number | null>(null);
  const manualUrlInputRef = useRef<HTMLInputElement | null>(null);

  const busy = busyAction !== null;

  const inAppBrowser = useMemo<InAppBrowserInfo>(() => {
    if (typeof navigator === 'undefined') {
      return { isInApp: false, appName: null };
    }
    return detectInAppBrowser(navigator.userAgent || '');
  }, []);

  const cleanSignInUrl = useMemo(() => getCleanSignInUrl(), []);

  useEffect(() => {
    const handlePageShow = () => {
      setBusyAction(null);
      if (redirectFallbackTimerRef.current !== null) {
        window.clearTimeout(redirectFallbackTimerRef.current);
        redirectFallbackTimerRef.current = null;
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
      if (redirectFallbackTimerRef.current !== null) {
        window.clearTimeout(redirectFallbackTimerRef.current);
      }
    };
  }, []);

  const handlePopup = async () => {
    if (busy) return;
    setBusyAction('popup');
    try {
      await onSignInPopup();
    } finally {
      setBusyAction(null);
    }
  };

  const handleRedirect = async () => {
    if (busy) return;
    setBusyAction('redirect');
    try {
      const started = await onSignInRedirect();
      if (started === false) {
        setBusyAction(null);
      } else {
        if (redirectFallbackTimerRef.current !== null) {
          window.clearTimeout(redirectFallbackTimerRef.current);
        }
        redirectFallbackTimerRef.current = window.setTimeout(() => {
          setBusyAction((curr) => (curr === 'redirect' ? null : curr));
          redirectFallbackTimerRef.current = null;
        }, 8000);
      }
    } catch {
      setBusyAction(null);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusyAction('bootstrap');
    try {
      await onBootstrapAdmin(sheetAlias);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetry = async () => {
    if (busy) return;
    setBusyAction('retry');
    try {
      await onRetryCheck();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignOutClick = async () => {
    if (busy) return;
    setBusyAction('signout');
    try {
      await onSignOut();
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopySignInLink = async () => {
    if (!cleanSignInUrl) return;
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }

    let copied = false;
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(cleanSignInUrl);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopyState('copied');
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        copyResetTimerRef.current = null;
      }, 3200);
      return;
    }

    setCopyState('manual');
    window.requestAnimationFrame(() => {
      manualUrlInputRef.current?.focus();
      manualUrlInputRef.current?.select();
    });
  };

  const renderManualCopyFallback = () => {
    if (copyState !== 'manual' || !cleanSignInUrl) return null;
    return (
      <div className="p-2.5 rounded-lg bg-nga-thien border border-nga-xam space-y-1.5">
        <p className="text-[11px] font-medium text-huyen-lam">
          Trình duyệt chưa cho phép sao chép tự động. Chạm giữ vào đường dẫn bên dưới để sao chép thủ công rồi dán vào Safari hoặc Chrome:
        </p>
        <input
          ref={manualUrlInputRef}
          type="text"
          readOnly
          value={cleanSignInUrl}
          aria-label="Liên kết đăng nhập để sao chép thủ công"
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.currentTarget.select()}
          className="w-full px-2.5 py-1.5 rounded-md bg-white border border-nga-xam font-mono-tabular text-xs text-huyen-lam select-all focus:outline-none focus:ring-2 focus:ring-lam-tri-tue"
        />
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-nga-thien flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-nga-xam rounded-2xl overflow-hidden shadow-sm">
        {/* Restrained three-tone editorial seal line */}
        <div className="h-1 flex w-full" aria-hidden="true">
          <div className="flex-1 bg-huyen-lam" />
          <div className="w-16 bg-minh-kim" />
          <div className="w-8 bg-chu-sa" />
        </div>

        <div className="p-6 space-y-5">
          <div className="flex items-center gap-3.5">
            <TbhgnLogo size={40} variant="light" className="shrink-0" />
            <div className="min-w-0">
              <h1 className="text-base font-bold text-huyen-lam tracking-tight">
                Từ Băng Hà Đến Giác Ngộ (TBHGN)
              </h1>
              <p className="text-xs text-ink-muted mt-0.5">
                Hệ thống quản lý tiến độ biên soạn sách
              </p>
            </div>
          </div>

          {authError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 leading-relaxed break-words"
            >
              {authError}
            </div>
          )}

          {loading ? (
            <div className="py-6 text-center text-sm text-ink-muted">
              Đang kiểm tra phiên đăng nhập và quyền truy cập...
            </div>
          ) : !authEmail ? (
            inAppBrowser.isInApp ? (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-minh-kim-soft border border-minh-kim-border text-minh-kim-ink space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <Compass className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-sm font-semibold">
                        Vui lòng mở bằng Safari hoặc Chrome để đăng nhập
                      </div>
                      <p className="text-xs leading-relaxed">
                        Bạn đang mở trang trong trình duyệt nhúng của{' '}
                        <strong>{inAppBrowser.appName}</strong>. Google không hỗ trợ đăng nhập an toàn bên trong cửa sổ ứng dụng này.
                      </p>
                    </div>
                  </div>

                  <ol className="text-xs space-y-1 pl-6 list-decimal leading-relaxed">
                    <li>
                      Bấm biểu tượng <strong>dấu ba chấm (••• / ⋮)</strong> hoặc nút <strong>Chia sẻ</strong> ở góc màn hình.
                    </li>
                    <li>
                      Chọn <strong>Mở bằng Safari</strong> (iPhone) hoặc <strong>Mở bằng Chrome</strong> (Android).
                    </li>
                  </ol>
                </div>

                <button
                  type="button"
                  onClick={handleCopySignInLink}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-huyen-lam text-nga-thien text-sm font-semibold hover:bg-lam-tri-tue transition-colors min-h-[46px]"
                >
                  {copyState === 'copied' ? (
                    <>
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Đã sao chép liên kết đăng nhập</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4 shrink-0" />
                      <span>Sao chép liên kết đăng nhập</span>
                    </>
                  )}
                </button>

                {copyState === 'copied' && (
                  <p
                    role="status"
                    className="text-xs text-center text-ink-muted"
                  >
                    Hãy mở Safari hoặc Chrome, dán liên kết vào thanh địa chỉ để đăng nhập bằng Google.
                  </p>
                )}

                {renderManualCopyFallback()}
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-sm text-slate-700 leading-relaxed">
                  Vui lòng đăng nhập bằng tài khoản Google để truy cập tiến độ dự án.
                </p>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePopup}
                    className="w-full py-2.5 px-4 rounded-xl bg-huyen-lam text-nga-thien text-sm font-semibold hover:bg-lam-tri-tue transition-colors disabled:opacity-50 min-h-[46px]"
                  >
                    {busyAction === 'popup'
                      ? 'Đang mở đăng nhập Google...'
                      : 'Đăng nhập bằng Google'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRedirect}
                    className="w-full py-2 px-3 rounded-lg border border-nga-xam bg-nga-thien/60 text-xs font-medium text-huyen-lam hover:bg-surface-muted transition-colors disabled:opacity-50 min-h-[40px]"
                  >
                    {busyAction === 'redirect'
                      ? 'Đang chuyển hướng sang Google...'
                      : 'Trình duyệt di động chặn popup? Chuyển hướng đăng nhập Google'}
                  </button>
                </div>

                <div
                  className={`p-3 rounded-xl border space-y-2 transition-colors ${
                    authError
                      ? 'bg-minh-kim-soft border-minh-kim-border text-minh-kim-ink'
                      : 'bg-nga-thien/70 border-nga-xam text-ink-muted'
                  }`}
                >
                  <div className="flex items-start gap-2 text-xs leading-relaxed">
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5 text-minh-kim-ink" />
                    <p>
                      <strong className="text-huyen-lam">
                        Mở từ Telegram, Zalo hoặc mạng xã hội?
                      </strong>{' '}
                      Nếu không đăng nhập được, hãy bấm dấu ba chấm (••• / ⋮) để mở bằng <strong>Safari</strong> hoặc <strong>Chrome</strong>, hoặc sao chép liên kết bên dưới.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopySignInLink}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-nga-xam bg-white text-xs font-medium text-huyen-lam hover:bg-nga-thien transition-colors min-h-[38px]"
                  >
                    {copyState === 'copied' ? (
                      <>
                        <Check className="w-3.5 h-3.5 shrink-0 text-thanh-ngoc" />
                        <span>Đã sao chép liên kết đăng nhập</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                        <span>Sao chép liên kết đăng nhập</span>
                      </>
                    )}
                  </button>

                  {renderManualCopyFallback()}
                </div>
              </div>
            )
          ) : resolution?.status === 'bootstrap_eligible' ? (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div className="p-3 rounded-lg bg-minh-kim-soft border border-minh-kim-border text-xs text-minh-kim-ink flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Xác minh Quản trị viên đầu tiên
                  </div>
                  <p className="mt-1">
                    Tài khoản <strong>{resolution.email}</strong> khớp với chủ dự án được chỉ định. Thao tác này sẽ xác minh Firebase ID Token phía máy chủ trước khi tạo hồ sơ Admin trong Firestore.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-huyen-lam mb-1">
                  Tên đối chiếu trong Sheet (nếu có)
                </label>
                <input
                  type="text"
                  value={sheetAlias}
                  onChange={(e) => setSheetAlias(e.target.value)}
                  placeholder="VD: Khánh hoặc Sư phụ"
                  className="w-full px-3 py-2 text-sm bg-nga-thien/40 border border-nga-xam rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-lam-tri-tue"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-huyen-lam text-nga-thien text-sm font-semibold hover:bg-lam-tri-tue transition-colors disabled:opacity-50 min-h-[44px]"
                >
                  {busyAction === 'bootstrap'
                    ? 'Đang xác minh...'
                    : 'Khởi tạo Quản trị viên đầu tiên'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSignOutClick}
                  className="px-3 py-2.5 rounded-xl border border-nga-xam text-xs font-medium text-ink-muted hover:bg-nga-thien hover:text-huyen-lam transition-colors disabled:opacity-50 min-h-[44px]"
                >
                  Đăng xuất
                </button>
              </div>
            </form>
          ) : resolution?.status === 'locked' ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900 flex items-start gap-2.5">
                <ShieldX className="w-5 h-5 shrink-0 mt-0.5 text-red-700" />
                <div>
                  <div className="font-semibold">Tài khoản đã bị khóa</div>
                  <p className="text-xs text-red-800 mt-1">
                    Tài khoản <strong>{authEmail}</strong> hiện đang bị tạm khóa quyền đọc và chỉnh sửa dữ liệu. Vui lòng liên hệ quản trị viên.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleSignOutClick}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-nga-xam text-sm font-medium text-huyen-lam hover:bg-nga-thien transition-colors disabled:opacity-50 min-h-[44px]"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>Đăng xuất</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-surface-muted border border-nga-xam text-sm text-huyen-lam flex items-start gap-2.5">
                <ShieldX className="w-5 h-5 shrink-0 mt-0.5 text-ink-muted" />
                <div>
                  <div className="font-semibold">
                    Tài khoản chưa được cấp quyền truy cập
                  </div>
                  <p className="text-xs text-ink-muted mt-1">
                    Tài khoản Google <strong>{authEmail}</strong> chưa được quản trị viên thêm vào danh sách thành viên dự án TBHGN.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRetry}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-huyen-lam text-nga-thien text-xs font-semibold hover:bg-lam-tri-tue transition-colors disabled:opacity-50 min-h-[44px]"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${
                      busyAction === 'retry' ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {busyAction === 'retry'
                      ? 'Đang kiểm tra...'
                      : 'Kiểm tra lại quyền'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSignOutClick}
                  className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl border border-nga-xam text-xs font-medium text-huyen-lam hover:bg-nga-thien transition-colors disabled:opacity-50 min-h-[44px]"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>Đăng xuất</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
