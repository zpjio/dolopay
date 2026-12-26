/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, KeyRound, Loader2, Lock, LogOut, ShieldCheck, User, X } from 'lucide-react';
import type {
  ApprovalNotifierId,
  GatewaySettings,
  IntegrationProtocol,
  PaymentChannel,
} from './shared/types';
import type { AdminStatePayload, PaginatedAdminOrdersPayload, PublicCashierConfig } from './types/api';
import { CashierView } from './components/CashierView';

const MobileApprovePage = lazy(() =>
  import('./components/MobileApprovePage').then((m) => ({ default: m.MobileApprovePage }))
);
const OrdersAndLedgerView = lazy(() =>
  import('./components/OrdersAndLedgerView').then((m) => ({ default: m.OrdersAndLedgerView }))
);
const QrCodeSetupView = lazy(() =>
  import('./components/QrCodeSetupView').then((m) => ({ default: m.QrCodeSetupView }))
);
const ApprovalAndPluginsView = lazy(() =>
  import('./components/ApprovalAndPluginsView').then((m) => ({ default: m.ApprovalAndPluginsView }))
);

type ActiveTab = 'cashier' | 'orders' | 'qrcodes' | 'settings';

const LazyFallback = () => (
  <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
    <Loader2 className="w-4 h-4 animate-spin" />
    正在加载视图模块...
  </div>
);

export default function App() {
  // Detect standalone mobile approval confirmation route (/approve?orderId=...&token=...)
  const [approveRoute, setApproveRoute] = useState<{ orderId: string; token: string } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname === '/approve') {
      const orderId = params.get('orderId') || '';
      const token = params.get('token') || '';
      if (orderId && token) return { orderId, token };
    }
    return null;
  });

  const initialOrderIdFromQuery = new URLSearchParams(window.location.search).get('orderId');

  const [activeTab, setActiveTab] = useState<ActiveTab>('cashier');
  const [publicConfig, setPublicConfig] = useState<PublicCashierConfig | null>(null);
  const [loadingPublic, setLoadingPublic] = useState(true);

  // Admin auth token stays strictly in React memory (never persisted in localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'ENV_PASSWORD' | 'CLAIMED_HASH' | 'NEEDS_BOOTSTRAP'>(
    'NEEDS_BOOTSTRAP'
  );
  const [authChecked, setAuthChecked] = useState(false);
  const [adminState, setAdminState] = useState<AdminStatePayload | null>(null);
  const [loadingAdmin, setLoadingAdmin] = useState(false);

  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Top-right admin account dropdown & password rotation modal
  const [showAdminMenu, setShowAdminMenu] = useState(false);
  const adminMenuRef = useRef<HTMLDivElement | null>(null);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [pwdSubmitting, setPwdSubmitting] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const fetchPublicConfig = useCallback(async () => {
    try {
      const resp = await fetch('/api/v1/public/config', { cache: 'no-store' });
      const body = await resp.json();
      if (resp.ok && body.code === 0) {
        setPublicConfig(body.data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingPublic(false);
    }
  }, []);

  const fetchAuthStatus = useCallback(async (token?: string | null) => {
    try {
      const resp = await fetch('/api/v1/admin/auth-status', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = await resp.json();
      if (resp.ok && body.code === 0 && body.data) {
        setAuthMode(body.data.mode);
        if (!body.data.authenticated && token) {
          setAdminToken(null);
        }
      }
    } catch {
      // ignore
    } finally {
      setAuthChecked(true);
    }
  }, []);

  const fetchAdminState = useCallback(
    async (tokenOverride?: string) => {
      const tok = tokenOverride ?? adminToken;
      if (!tok) return;
      setLoadingAdmin(true);
      try {
        const resp = await fetch('/api/v1/admin/state', {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${tok}` },
        });
        if (resp.status === 401) {
          setAdminToken(null);
          setAdminState(null);
          return;
        }
        const body = await resp.json();
        if (resp.ok && body.code === 0) {
          setAdminState(body.data);
        }
      } finally {
        setLoadingAdmin(false);
      }
    },
    [adminToken]
  );

  useEffect(() => {
    void fetchPublicConfig();
    void fetchAuthStatus();
  }, [fetchPublicConfig, fetchAuthStatus]);

  useEffect(() => {
    if (adminToken && activeTab !== 'cashier') {
      void fetchAdminState();
    }
  }, [adminToken, activeTab, fetchAdminState]);

  useEffect(() => {
    if (!showAdminMenu && !showPasswordModal) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (showAdminMenu && adminMenuRef.current && !adminMenuRef.current.contains(e.target as Node)) {
        setShowAdminMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAdminMenu(false);
        setShowPasswordModal(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showAdminMenu, showPasswordModal]);

  const adminFetch = async (url: string, init: RequestInit = {}) => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
          ...(init.headers || {}),
        },
      });
      const body = await resp.json().catch(() => ({ code: 5000, msg: '服务端响应异常' }));
      if (resp.status === 401) {
        setAdminToken(null);
        setAdminState(null);
      }
      return { ok: resp.ok && body.code === 0, body };
    } catch (err) {
      const isTimeout = err instanceof DOMException && err.name === 'AbortError';
      return {
        ok: false,
        body: {
          code: 5000,
          msg: isTimeout ? '请求超时，请检查服务端状态后重试' : '无法连接服务端，请检查网络或服务状态',
        },
      };
    } finally {
      window.clearTimeout(timer);
    }
  };

  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    if (authMode === 'NEEDS_BOOTSTRAP') {
      if (passwordInput.trim().length < 10) {
        setAuthError('请设置至少 10 位的管理员口令');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setAuthError('两次输入的口令不一致');
        return;
      }
      setAuthSubmitting(true);
      try {
        const resp = await fetch('/api/v1/admin/bootstrap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: passwordInput }),
        });
        const body = await resp.json();
        if (!resp.ok || body.code !== 0) {
          setAuthError(body.msg || '初始化管理员口令失败');
          return;
        }
        setAdminToken(body.data.token);
        setAuthMode('CLAIMED_HASH');
        setPasswordInput('');
        setConfirmPasswordInput('');
        await fetchAdminState(body.data.token);
      } catch {
        setAuthError('无法连接服务端');
      } finally {
        setAuthSubmitting(false);
      }
      return;
    }

    setAuthSubmitting(true);
    try {
      const resp = await fetch('/api/v1/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const body = await resp.json();
      if (!resp.ok || body.code !== 0) {
        setAuthError(body.msg || '管理员口令不正确');
        return;
      }
      setAdminToken(body.data.token);
      setPasswordInput('');
      await fetchAdminState(body.data.token);
    } catch {
      setAuthError('无法连接服务端');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleOpenPasswordModal = () => {
    setShowAdminMenu(false);
    setCurrentPwd('');
    setNewPwd('');
    setConfirmNewPwd('');
    setPwdFeedback(null);
    setShowPasswordModal(true);
  };

  const handleLogout = () => {
    setShowAdminMenu(false);
    setShowPasswordModal(false);
    setAdminToken(null);
    setAdminState(null);
  };

  const handlePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);
    if (!currentPwd.trim()) {
      setPwdFeedback({ ok: false, text: '请输入当前管理员口令' });
      return;
    }
    if (newPwd.trim().length < 10) {
      setPwdFeedback({ ok: false, text: '新管理员口令不能少于 10 位' });
      return;
    }
    if (newPwd !== confirmNewPwd) {
      setPwdFeedback({ ok: false, text: '两次输入的新口令不一致' });
      return;
    }
    setPwdSubmitting(true);
    try {
      const { ok, body } = await adminFetch('/api/v1/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPwd, newPassword: newPwd }),
      });
      const msg = body.msg || (ok ? '管理员口令已更新，其他设备旧会话已失效' : '修改失败');
      setPwdFeedback({ ok, text: msg });
      if (ok && body.data?.token) {
        setAdminToken(body.data.token);
        await fetchAdminState(body.data.token);
        setCurrentPwd('');
        setNewPwd('');
        setConfirmNewPwd('');
      }
    } finally {
      setPwdSubmitting(false);
    }
  };

  // Render standalone Mobile Approval Confirmation Page when opened via Feishu / Email / DingTalk / WeCom link
  if (approveRoute) {
    return (
      <Suspense fallback={<LazyFallback />}>
        <MobileApprovePage
          orderId={approveRoute.orderId}
          token={approveRoute.token}
          onExitToHome={() => {
            setApproveRoute(null);
            window.history.replaceState({}, '', '/');
            void fetchPublicConfig();
            if (adminToken) void fetchAdminState();
          }}
        />
      </Suspense>
    );
  }

  const isProtectedTab = activeTab !== 'cashier';
  const isBuyerCheckoutMode = Boolean(initialOrderIdFromQuery) && !adminToken && activeTab === 'cashier';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5">
        <div className="max-w-[1280px] mx-auto w-full flex items-center justify-between gap-6">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('cashier');
              void fetchPublicConfig();
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            DoloPay
          </a>

          {!isBuyerCheckoutMode && (
            <div className="flex items-center gap-4 sm:gap-6 min-w-0">
              <nav aria-label="主导航" className="flex items-center gap-5 sm:gap-6 text-sm font-medium text-slate-600 overflow-x-auto">
                {(
                  [
                    { id: 'cashier', label: '收银台' },
                    { id: 'orders', label: '订单与核销' },
                    { id: 'qrcodes', label: '收款码配置' },
                    { id: 'settings', label: '审批与接入' },
                  ] as const
                ).map((nav) => {
                  const active = activeTab === nav.id;
                  return (
                    <button
                      key={nav.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(nav.id);
                        if (nav.id === 'cashier') void fetchPublicConfig();
                      }}
                      className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                        active
                          ? 'text-slate-900 font-semibold border-blue-600'
                          : 'text-slate-600 hover:text-slate-900 border-transparent'
                      }`}
                    >
                      {nav.label}
                    </button>
                  );
                })}
              </nav>

              {adminToken && (
                <div ref={adminMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    aria-label="管理员账户菜单"
                    aria-expanded={showAdminMenu}
                    onClick={() => setShowAdminMenu((v) => !v)}
                    className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full border border-slate-200 bg-slate-50 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <span className="w-6 h-6 rounded-full bg-slate-900 text-white inline-flex items-center justify-center">
                      <User className="w-3.5 h-3.5" />
                    </span>
                    <span className="hidden sm:inline text-xs font-medium text-slate-700">管理员</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform ${showAdminMenu ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {showAdminMenu && (
                    <div
                      role="menu"
                      className="absolute right-0 mt-2 w-48 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-40"
                    >
                      <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span className="text-[11px] font-medium text-slate-600">管理员已登录</span>
                      </div>
                      <div className="py-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleOpenPasswordModal}
                          className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-2 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                          修改管理口令
                        </button>
                      </div>
                      <div className="border-t border-slate-100 pt-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleLogout}
                          className="w-full px-3 py-2 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 inline-flex items-center gap-2 cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5 text-rose-500" />
                          退出登录
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1280px] w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'cashier' && (
          <CashierView
            config={publicConfig}
            loadingConfig={loadingPublic}
            initialOrderId={initialOrderIdFromQuery}
            onNavigateToQrSetup={() => setActiveTab('qrcodes')}
          />
        )}

        {isProtectedTab && !adminToken && (
          <section
            aria-label="管理后台认证"
            className="max-w-md mx-auto my-12 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-base font-bold text-slate-900">
                  {authMode === 'NEEDS_BOOTSTRAP'
                    ? '首次使用：设置管理后台口令'
                    : '管理后台口令验证'}
                </h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  {authMode === 'NEEDS_BOOTSTRAP'
                    ? '未检测到 DOLOPAY_ADMIN_PASSWORD 环境变量，请先为您的实例设置管理员口令'
                    : '收银台保持公开访问，订单核销与收款码配置需管理员登录'}
                </p>
              </div>
            </div>

            {!authChecked ? (
              <div className="py-6 flex justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
              </div>
            ) : (
              <form onSubmit={handleAdminAuthSubmit} className="space-y-3.5">
                <div>
                  <label htmlFor="admin-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                    {authMode === 'NEEDS_BOOTSTRAP' ? '设置管理员口令（至少 10 位）' : '管理员口令'}
                  </label>
                  <input
                    id="admin-pwd"
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={
                      authMode === 'NEEDS_BOOTSTRAP' ? '输入至少 10 位管理口令' : '输入管理员口令'
                    }
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                {authMode === 'NEEDS_BOOTSTRAP' && (
                  <div>
                    <label htmlFor="admin-pwd-confirm" className="block text-xs font-medium text-slate-700 mb-1">
                      再次确认口令
                    </label>
                    <input
                      id="admin-pwd-confirm"
                      type="password"
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="再次输入口令确认"
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                )}

                {authError && (
                  <div role="alert" className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg">
                    {authError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  {authSubmitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  {authMode === 'NEEDS_BOOTSTRAP' ? '保存口令并进入后台' : '验证口令并登录'}
                </button>
              </form>
            )}
          </section>
        )}

        {isProtectedTab && adminToken && loadingAdmin && !adminState && (
          <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            正在同步服务端账单与配置...
          </div>
        )}

        <Suspense fallback={<LazyFallback />}>
          {activeTab === 'orders' && adminToken && adminState && (
            <OrdersAndLedgerView
              adminState={adminState}
              onFetchOrdersPage={async (params) => {
                const qs = new URLSearchParams({
                  page: String(params.page),
                  pageSize: String(params.pageSize),
                  status: params.status,
                  channel: params.channel,
                  q: params.q,
                });
                const { ok, body } = await adminFetch(`/api/v1/admin/orders?${qs.toString()}`);
                return ok && body.data ? (body.data as PaginatedAdminOrdersPayload) : null;
              }}
              onApproveOrder={async (orderId) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/approve`, {
                  method: 'POST',
                });
                if (ok) await fetchAdminState();
                return { ok, msg: body.msg || (ok ? '订单已核销放行' : '核销失败') };
              }}
              onRejectOrder={async (orderId) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/reject`, {
                  method: 'POST',
                });
                if (ok) await fetchAdminState();
                return { ok, msg: body.msg || (ok ? '订单已驳回' : '驳回失败') };
              }}
              onRetryWebhook={async (orderId) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/retry-webhook`, {
                  method: 'POST',
                });
                if (ok) await fetchAdminState();
                return { ok, msg: body.msg || (ok ? '回调已重发' : '重发回调失败') };
              }}
              onClearDemoOrders={async () => {
                const { ok, body } = await adminFetch('/api/v1/admin/orders/clear-demo', { method: 'POST' });
                if (ok) await fetchAdminState();
                return { ok, msg: body.msg || (ok ? '已清空演示订单' : '清空失败') };
              }}
              onOpenMobileApprovePreview={(orderId, token) => {
                setApproveRoute({ orderId, token });
                window.history.pushState(
                  {},
                  '',
                  `/approve?orderId=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}`
                );
              }}
              onRefresh={() => fetchAdminState()}
            />
          )}

          {activeTab === 'qrcodes' && adminToken && adminState && (
            <QrCodeSetupView
              adminState={adminState}
              onUploadQrImage={async (channel: PaymentChannel, dataUrl: string) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/qrcodes/${channel}/upload`, {
                  method: 'POST',
                  body: JSON.stringify({ dataUrl }),
                });
                if (ok) {
                  await fetchAdminState();
                  await fetchPublicConfig();
                }
                return { ok, msg: body.msg || (ok ? '上传成功' : '上传失败') };
              }}
              onDeleteQrImage={async (channel: PaymentChannel) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/qrcodes/${channel}/image`, {
                  method: 'DELETE',
                });
                if (ok) {
                  await fetchAdminState();
                  await fetchPublicConfig();
                }
                return { ok, msg: body.msg || (ok ? '已清除' : '操作失败') };
              }}
              onUpdateQrMeta={async (channel, patch) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/qrcodes/${channel}`, {
                  method: 'PUT',
                  body: JSON.stringify(patch),
                });
                if (ok) {
                  await fetchAdminState();
                  await fetchPublicConfig();
                }
                return { ok, msg: body.msg || (ok ? '已保存' : '保存失败') };
              }}
              onNavigateToPlugins={() => setActiveTab('settings')}
            />
          )}

          {activeTab === 'settings' && adminToken && adminState && (
            <ApprovalAndPluginsView
              adminState={adminState}
              onNavigateToQrSetup={() => setActiveTab('qrcodes')}
              onSaveSettings={async (patch: Partial<GatewaySettings>) => {
                const { ok, body } = await adminFetch('/api/v1/admin/settings', {
                  method: 'PUT',
                  body: JSON.stringify(patch),
                });
                if (ok) {
                  if (body.data) {
                    setAdminState((prev) => (prev ? { ...prev, settings: body.data as GatewaySettings } : prev));
                  }
                  await fetchAdminState();
                  await fetchPublicConfig();
                }
                return { ok, msg: body.msg || (ok ? '已保存' : '保存失败') };
              }}
              onTestNotifier={async (channel: ApprovalNotifierId) => {
                const { ok, body } = await adminFetch('/api/v1/admin/notifications/test', {
                  method: 'POST',
                  body: JSON.stringify({ channel }),
                });
                return { ok, msg: body.msg || (ok ? '测试发送成功' : '测试发送失败') };
              }}
              onCreateApp={async (payload: {
                name: string;
                protocol: IntegrationProtocol;
                notifyUrl: string;
                returnUrl: string;
              }) => {
                const { ok, body } = await adminFetch('/api/v1/admin/apps', {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                if (ok) await fetchAdminState();
                return {
                  ok,
                  msg: body.msg || (ok ? '创建成功' : '创建失败'),
                  appSecret: body.data?.appSecret as string | undefined,
                  appId: body.data?.appId as string | undefined,
                };
              }}
              onUpdateApp={async (id, patch) => {
                const { ok, body } = await adminFetch(`/api/v1/admin/apps/${encodeURIComponent(id)}`, {
                  method: 'PATCH',
                  body: JSON.stringify(patch),
                });
                if (ok) await fetchAdminState();
                return { ok, msg: body.msg || (ok ? '已更新' : '更新失败') };
              }}
              onRotateAppSecret={async (id) => {
                const { ok, body } = await adminFetch(
                  `/api/v1/admin/apps/${encodeURIComponent(id)}/rotate-secret`,
                  { method: 'POST' }
                );
                if (ok) await fetchAdminState();
                return {
                  ok,
                  msg: body.msg || (ok ? '密钥已重置' : '操作失败'),
                  appSecret: body.data?.appSecret as string | undefined,
                };
              }}
            />
          )}
        </Suspense>
      </main>

      {/* Quiet Footer */}
      <footer className="bg-white border-t border-slate-200 px-6 py-4 mt-8">
        <div className="max-w-[1280px] mx-auto flex items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>DoloPay（独行付）· 面向独立开发者的轻量个人收款码与多渠道审批网关</span>
          </div>
        </div>
      </footer>

      {/* Admin Password Rotation Modal */}
      {showPasswordModal && adminToken && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwd-modal-title"
          onClick={() => setShowPasswordModal(false)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-slate-900 text-white inline-flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </span>
                <div>
                  <h2 id="pwd-modal-title" className="text-sm font-bold text-slate-900">
                    修改管理后台口令
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    修改后自动轮换会话密钥，其他设备旧会话将立即失效
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setShowPasswordModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePasswordChangeSubmit} className="p-5 space-y-3.5">
              <div>
                <label htmlFor="modal-current-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                  当前口令
                </label>
                <input
                  id="modal-current-pwd"
                  type="password"
                  autoComplete="current-password"
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  placeholder="输入当前管理员口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="modal-new-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                  新口令（至少 10 位）
                </label>
                <input
                  id="modal-new-pwd"
                  type="password"
                  autoComplete="new-password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="输入新强口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label htmlFor="modal-confirm-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                  确认新口令
                </label>
                <input
                  id="modal-confirm-pwd"
                  type="password"
                  autoComplete="new-password"
                  value={confirmNewPwd}
                  onChange={(e) => setConfirmNewPwd(e.target.value)}
                  placeholder="再次输入新口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                />
              </div>

              {pwdFeedback && (
                <div
                  role="status"
                  className={`p-2.5 rounded-lg text-xs border flex items-center gap-2 ${
                    pwdFeedback.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {pwdFeedback.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  <span>{pwdFeedback.text}</span>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPasswordModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg cursor-pointer"
                >
                  {pwdFeedback?.ok ? '完成' : '取消'}
                </button>
                <button
                  type="submit"
                  disabled={pwdSubmitting}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {pwdSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                  更新口令
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
