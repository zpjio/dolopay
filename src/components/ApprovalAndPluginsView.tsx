/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import { isMaskedSecret, MASKED_SECRET_SENTINEL, maskSensitiveSecret } from '../shared/format';
import type {
  ApprovalNotifierId,
  FloatStrategy,
  GatewaySettings,
  IntegrationProtocol,
} from '../shared/types';
import type { OptionalPluginId } from '../core/pluginRegistry';
import { PROTOCOL_META, SMTP_PRESETS } from '../shared/constants';
import type { AdminStatePayload } from '../types/api';

interface ApprovalAndPluginsViewProps {
  adminState: AdminStatePayload;
  onSaveSettings: (patch: Partial<GatewaySettings>) => Promise<{ ok: boolean; msg: string }>;
  onTestNotifier: (channel: ApprovalNotifierId) => Promise<{ ok: boolean; msg: string }>;
  onCreateApp: (payload: {
    name: string;
    protocol: IntegrationProtocol;
    notifyUrl: string;
    returnUrl: string;
  }) => Promise<{ ok: boolean; msg: string; appSecret?: string; appId?: string }>;
  onUpdateApp: (
    id: string,
    patch: { notifyUrl?: string; returnUrl?: string; enabled?: boolean }
  ) => Promise<{ ok: boolean; msg: string }>;
  onRotateAppSecret: (id: string) => Promise<{ ok: boolean; msg: string; appSecret?: string }>;
  onChangePassword: (
    currentPassword: string,
    newPassword: string
  ) => Promise<{ ok: boolean; msg: string }>;
  onNavigateToQrSetup?: () => void;
}

type CoreChannelKey = 'email' | 'feishu' | 'dingtalk' | 'wecom';

const MASKED_PLACEHOLDER = '已安全保存（留空保持不变，输入新值将覆盖）';

function secretInputValue(val: string): string {
  return isMaskedSecret(val) ? '' : val;
}

export const ApprovalAndPluginsView: React.FC<ApprovalAndPluginsViewProps> = ({
  adminState,
  onSaveSettings,
  onTestNotifier,
  onCreateApp,
  onUpdateApp,
  onRotateAppSecret,
  onChangePassword,
  onNavigateToQrSetup,
}) => {
  const [settings, setSettings] = useState<GatewaySettings>(adminState.settings);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [togglingPluginId, setTogglingPluginId] = useState<OptionalPluginId | null>(null);
  const [pluginFeedback, setPluginFeedback] = useState<{ ok: boolean; text: string; pluginId?: OptionalPluginId } | null>(null);
  const [highlightedPluginPanel, setHighlightedPluginPanel] = useState<string | null>(null);
  const pluginPanelRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Floating toast for immediate feedback regardless of scroll position
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 4000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Accordion states for 4 core approval channels (auto-expand enabled channels by default)
  const [expandedChannels, setExpandedChannels] = useState<Record<CoreChannelKey, boolean>>(() => ({
    email: Boolean(adminState.settings.email.enabled),
    feishu: Boolean(adminState.settings.feishu.enabled),
    dingtalk: Boolean(adminState.settings.dingtalk.enabled),
    wecom: Boolean(adminState.settings.wecom?.enabled),
  }));

  // Collapsible secondary sections (collapsed by default to reduce clutter)
  const [showApiSnippet, setShowApiSnippet] = useState(false);
  const [showPluginsCenter, setShowPluginsCenter] = useState(false);
  const [showPasswordSection, setShowPasswordSection] = useState(false);

  const [testingChannel, setTestingChannel] = useState<ApprovalNotifierId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<ApprovalNotifierId, { ok: boolean; text: string }>>
  >({});

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // One-time revealed secret after creation or rotation
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; value: string } | null>(null);

  // Default primary REST app editing state
  const primaryApp = adminState.connectedApps[0];
  const [primaryNotifyUrl, setPrimaryNotifyUrl] = useState(primaryApp?.notifyUrl || '');
  const [primaryReturnUrl, setPrimaryReturnUrl] = useState(primaryApp?.returnUrl || '');
  const [appFeedback, setAppFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Admin password change state
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [pwdSubmitting, setPwdSubmitting] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setSettings(adminState.settings);
  }, [adminState.settings]);

  useEffect(() => {
    setPrimaryNotifyUrl(primaryApp?.notifyUrl || '');
    setPrimaryReturnUrl(primaryApp?.returnUrl || '');
  }, [primaryApp?.id, primaryApp?.notifyUrl, primaryApp?.returnUrl]);

  // Optional EPay / Stripe new app form
  const [newAppName, setNewAppName] = useState('独角数卡 / 外部发卡站');
  const [newAppProto, setNewAppProto] = useState<IntegrationProtocol>('EPAY_COMPAT');
  const [newAppNotifyUrl, setNewAppNotifyUrl] = useState('');

  const handleCopy = (text: string, key: string) => {
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const toggleChannelAccordion = (key: CoreChannelKey) => {
    setExpandedChannels((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSavePatch = async (
    sectionKey: string,
    patch: Partial<GatewaySettings>,
    successMsg?: string
  ) => {
    setSavingSection(sectionKey);
    try {
      const res = await onSaveSettings(patch);
      showToast(res.ok, res.ok ? successMsg || res.msg || '配置已保存' : res.msg || '保存失败');
      return res;
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveAndTest = async (channel: ApprovalNotifierId) => {
    setTestingChannel(channel);
    setTestResults((prev) => ({ ...prev, [channel]: undefined }));
    try {
      let patch: Partial<GatewaySettings> = {};
      if (channel === 'email') patch = { email: settings.email };
      else if (channel === 'feishu') patch = { feishu: settings.feishu };
      else if (channel === 'dingtalk') patch = { dingtalk: settings.dingtalk };
      else if (channel === 'wecom') patch = { wecom: settings.wecom };
      else if (channel === 'bark') patch = { bark: settings.bark };
      else if (channel === 'telegram') patch = { telegram: settings.telegram };

      const saved = await onSaveSettings(patch);
      if (!saved.ok) {
        setTestResults((prev) => ({ ...prev, [channel]: { ok: false, text: saved.msg } }));
        showToast(false, saved.msg);
        return;
      }
      const res = await onTestNotifier(channel);
      setTestResults((prev) => ({ ...prev, [channel]: { ok: res.ok, text: res.msg } }));
      showToast(res.ok, res.msg);
    } finally {
      setTestingChannel(null);
    }
  };

  const handleTogglePlugin = async (pluginId: OptionalPluginId) => {
    const lockedDisabled = adminState.lockedDisabledPlugins || [];
    const lockedEnabled = adminState.lockedEnabledPlugins || [];
    if (togglingPluginId) return;
    const prevValue = Boolean(settings.plugins[pluginId]);
    const nextValue = !prevValue;
    const pluginMeta = adminState.pluginRegistry.find((p) => p.id === pluginId);
    const pluginName = pluginMeta?.name || pluginId;

    if (lockedDisabled.includes(pluginId)) {
      const lockedMsg = `「${pluginName}」已被环境变量 DOLOPAY_DISABLED_PLUGINS 屏蔽，如需启用请移除该环境变量并重启服务`;
      setPluginFeedback({ ok: false, text: lockedMsg, pluginId });
      showToast(false, lockedMsg);
      return;
    }

    if (!nextValue && lockedEnabled.includes(pluginId)) {
      const lockedMsg = `「${pluginName}」已通过环境变量 DOLOPAY_ENABLED_PLUGINS 强制启用，无法在页面关闭`;
      setPluginFeedback({ ok: false, text: lockedMsg, pluginId });
      showToast(false, lockedMsg);
      return;
    }

    const nextPlugins = {
      ...settings.plugins,
      [pluginId]: nextValue,
    };

    // Optimistic update with rollback on failure
    setSettings((prev) => ({ ...prev, plugins: nextPlugins }));
    setTogglingPluginId(pluginId);
    setPluginFeedback(null);

    try {
      // Send only { plugins } so unrelated fields in other sections cannot block toggling
      const res = await onSaveSettings({ plugins: nextPlugins });
      if (!res.ok) {
        setSettings((prev) => ({
          ...prev,
          plugins: { ...prev.plugins, [pluginId]: prevValue },
        }));
        const errText = `切换「${pluginName}」失败：${res.msg}`;
        setPluginFeedback({ ok: false, text: errText, pluginId });
        showToast(false, errText);
        return;
      }

      let msg = nextValue ? `已启用「${pluginName}」` : `已关闭「${pluginName}」`;
      if (nextValue) {
        if (pluginId === 'unionpay') {
          msg = `已启用「${pluginName}」，请前往「收款码配置」上传云闪付二维码`;
        } else {
          msg = `已启用「${pluginName}」，下方已展开对应配置面板`;
          const panelKey = pluginId === 'epay' || pluginId === 'stripe' ? 'epay_stripe' : pluginId;
          setHighlightedPluginPanel(panelKey);
          setTimeout(() => {
            pluginPanelRefs.current[panelKey]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }, 80);
          setTimeout(() => {
            setHighlightedPluginPanel((curr) => (curr === panelKey ? null : curr));
          }, 2600);
        }
      }
      setPluginFeedback({ ok: true, text: msg, pluginId });
      showToast(true, msg);
    } catch {
      setSettings((prev) => ({
        ...prev,
        plugins: { ...prev.plugins, [pluginId]: prevValue },
      }));
      const errText = `切换「${pluginName}」失败：网络异常或服务不可达`;
      setPluginFeedback({ ok: false, text: errText, pluginId });
      showToast(false, errText);
    } finally {
      setTogglingPluginId(null);
    }
  };

  const handlePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);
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
      const res = await onChangePassword(currentPwd, newPwd);
      setPwdFeedback({ ok: res.ok, text: res.msg });
      showToast(res.ok, res.msg);
      if (res.ok) {
        setCurrentPwd('');
        setNewPwd('');
        setConfirmNewPwd('');
      }
    } finally {
      setPwdSubmitting(false);
    }
  };

  const activeBaseUrl = settings.publicBaseUrl.trim() || adminState.detectedBaseUrl;
  const activeCoreNotifiersCount = [
    settings.email.enabled,
    settings.feishu.enabled,
    settings.dingtalk.enabled,
    settings.wecom?.enabled,
  ].filter(Boolean).length;
  const enabledPluginsCount = adminState.pluginRegistry.filter((p) => Boolean(settings.plugins[p.id])).length;

  return (
    <div className="space-y-6">
      {/* Floating Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl shadow-lg border text-xs flex items-center gap-2.5 ${
            toast.ok
              ? 'bg-slate-900 text-white border-slate-800'
              : 'bg-rose-600 text-white border-rose-700'
          }`}
        >
          {toast.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 text-rose-200 shrink-0" />
          )}
          <span className="leading-snug">{toast.text}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
            className="ml-1 text-white/70 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* SECTION 1: Basic Site & Public URL */}
      {/* =================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h1 className="text-base font-bold text-slate-900">基础站点与公网地址</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              用于展示收银台标题，以及生成推送通知里的手机端一键审批链接
            </p>
          </div>
          <button
            type="button"
            disabled={savingSection === 'base'}
            onClick={() =>
              void handleSavePatch(
                'base',
                { siteTitle: settings.siteTitle, publicBaseUrl: settings.publicBaseUrl },
                '基础站点配置已保存'
              )
            }
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {savingSection === 'base' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            保存基础配置
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">收银台站点标题</label>
            <input
              type="text"
              value={settings.siteTitle}
              onChange={(e) => setSettings({ ...settings, siteTitle: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700">
                公网访问地址 (PUBLIC_BASE_URL)
              </label>
              <button
                type="button"
                onClick={() => setSettings({ ...settings, publicBaseUrl: adminState.detectedBaseUrl })}
                className="text-[11px] text-blue-600 hover:underline cursor-pointer"
              >
                填入当前地址
              </button>
            </div>
            <input
              type="url"
              value={settings.publicBaseUrl}
              onChange={(e) => setSettings({ ...settings, publicBaseUrl: e.target.value })}
              placeholder={`留空自动使用 ${adminState.detectedBaseUrl}`}
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SECTION 2: Core Default Approval Channels (4-Channel Accordion) */}
      {/* =================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">审批通知通道</h2>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                已启用 {activeCoreNotifiersCount} / 4
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              可单选或多选并发推送，买家申报付款后手机端点击通知卡片即可一键核销
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {/* Channel 1: Email SMTP */}
          <div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleChannelAccordion('email')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleChannelAccordion('email');
                }
              }}
              className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">邮件审批（SMTP）</span>
                  <span
                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                      settings.email.enabled
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {settings.email.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {settings.email.host
                    ? `${settings.email.host}:${settings.email.port} · ${settings.email.adminTo || settings.email.user || '待填收件箱'}`
                    : '最轻量零依赖，支持 QQ / 163 / Gmail / Resend'}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <label
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={settings.email.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setSettings({
                        ...settings,
                        email: { ...settings.email, enabled },
                      });
                      if (enabled) setExpandedChannels((p) => ({ ...p, email: true }));
                    }}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  启用
                </label>
                {expandedChannels.email ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </div>

            {expandedChannels.email && (
              <div className="px-5 pb-5 pt-2 bg-slate-50/50 border-t border-slate-100 space-y-4">
                <div className="space-y-1.5">
                  <span className="text-[11px] text-slate-500">一键填入常用邮箱服务器：</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {SMTP_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            email: {
                              ...settings.email,
                              enabled: true,
                              host: p.host,
                              port: p.port,
                              secure: p.secure,
                              user: p.id === 'resend' ? 'resend' : settings.email.user,
                            },
                          })
                        }
                        className="px-2 py-1 text-[11px] font-medium bg-white hover:bg-slate-100 border border-slate-200 rounded text-slate-700 cursor-pointer"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">SMTP 主机</label>
                    <input
                      type="text"
                      value={settings.email.host}
                      onChange={(e) =>
                        setSettings({ ...settings, email: { ...settings.email, host: e.target.value } })
                      }
                      placeholder="smtp.qq.com"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">端口</label>
                    <input
                      type="number"
                      value={settings.email.port}
                      onChange={(e) => {
                        const port = Number(e.target.value) || 465;
                        setSettings({
                          ...settings,
                          email: { ...settings.email, port, secure: port === 465 },
                        });
                      }}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">发件邮箱账号 (SMTP_USER)</label>
                    <input
                      type="text"
                      value={settings.email.user}
                      onChange={(e) =>
                        setSettings({ ...settings, email: { ...settings.email, user: e.target.value } })
                      }
                      placeholder="yourname@qq.com"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">SMTP 授权码 / 密码</label>
                    <input
                      type="password"
                      value={secretInputValue(settings.email.pass)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          email: {
                            ...settings.email,
                            pass:
                              e.target.value === '' && isMaskedSecret(adminState.settings.email.pass)
                                ? MASKED_SECRET_SENTINEL
                                : e.target.value,
                          },
                        })
                      }
                      placeholder={isMaskedSecret(settings.email.pass) ? MASKED_PLACEHOLDER : '填入邮箱 16 位授权码'}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">接收审批的站长邮箱 (ADMIN_EMAIL)</label>
                    <input
                      type="email"
                      value={settings.email.adminTo}
                      onChange={(e) =>
                        setSettings({ ...settings, email: { ...settings.email, adminTo: e.target.value } })
                      }
                      placeholder="可与发件邮箱相同"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.email.sendBuyerReceipt}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        email: { ...settings.email, sendBuyerReceipt: e.target.checked },
                      })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  核销后同时给买家发确认回执邮件
                </label>

                {testResults.email && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] border ${
                      testResults.email.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}
                  >
                    {testResults.email.text}
                  </div>
                )}

                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    disabled={savingSection === 'email'}
                    onClick={() => void handleSavePatch('email', { email: settings.email }, '邮件审批配置已保存')}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {savingSection === 'email' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    保存邮件配置
                  </button>
                  <button
                    type="button"
                    disabled={testingChannel !== null}
                    onClick={() => void handleSaveAndTest('email')}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {testingChannel === 'email' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    保存并发送测试邮件
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Channel 2: Feishu Bot */}
          <div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleChannelAccordion('feishu')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleChannelAccordion('feishu');
                }
              }}
              className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">飞书群机器人审批</span>
                  <span
                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                      settings.feishu.enabled
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {settings.feishu.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {settings.feishu.webhookUrl
                    ? '已配置 Webhook，推送交互审批卡片'
                    : '推送交互审批卡片，手机点按直达确认页'}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <label
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={settings.feishu.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setSettings({
                        ...settings,
                        feishu: { ...settings.feishu, enabled },
                      });
                      if (enabled) setExpandedChannels((p) => ({ ...p, feishu: true }));
                    }}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  启用
                </label>
                {expandedChannels.feishu ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </div>

            {expandedChannels.feishu && (
              <div className="px-5 pb-5 pt-2 bg-slate-50/50 border-t border-slate-100 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      飞书 Webhook 地址 (FEISHU_WEBHOOK_URL)
                    </label>
                    <input
                      type="url"
                      value={settings.feishu.webhookUrl}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          feishu: { ...settings.feishu, webhookUrl: e.target.value },
                        })
                      }
                      placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      签名校验密钥（可选，开启飞书签名校验时填写）
                    </label>
                    <input
                      type="password"
                      value={secretInputValue(settings.feishu.secret)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          feishu: {
                            ...settings.feishu,
                            secret:
                              e.target.value === '' && isMaskedSecret(adminState.settings.feishu.secret)
                                ? MASKED_SECRET_SENTINEL
                                : e.target.value,
                          },
                        })
                      }
                      placeholder={isMaskedSecret(settings.feishu.secret) ? MASKED_PLACEHOLDER : '未开启签名校验请留空'}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  获取步骤：飞书建个人群 → 群设置 → 群机器人 → 添加「自定义机器人」→ 复制 Webhook（可选开启「签名校验」）。
                </p>

                {testResults.feishu && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] border ${
                      testResults.feishu.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}
                  >
                    {testResults.feishu.text}
                  </div>
                )}

                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    disabled={savingSection === 'feishu'}
                    onClick={() => void handleSavePatch('feishu', { feishu: settings.feishu }, '飞书机器人配置已保存')}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {savingSection === 'feishu' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    保存飞书配置
                  </button>
                  <button
                    type="button"
                    disabled={testingChannel !== null}
                    onClick={() => void handleSaveAndTest('feishu')}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {testingChannel === 'feishu' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    保存并发送测试卡片
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Channel 3: DingTalk Bot */}
          <div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleChannelAccordion('dingtalk')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleChannelAccordion('dingtalk');
                }
              }}
              className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">钉钉群机器人审批</span>
                  <span
                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                      settings.dingtalk.enabled
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {settings.dingtalk.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {settings.dingtalk.webhookUrl
                    ? '已配置 Webhook，推送 ActionCard 审批卡片'
                    : '推送 ActionCard 审批卡片，支持加签安全校验'}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <label
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={settings.dingtalk.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setSettings({
                        ...settings,
                        dingtalk: { ...settings.dingtalk, enabled },
                      });
                      if (enabled) setExpandedChannels((p) => ({ ...p, dingtalk: true }));
                    }}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  启用
                </label>
                {expandedChannels.dingtalk ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </div>

            {expandedChannels.dingtalk && (
              <div className="px-5 pb-5 pt-2 bg-slate-50/50 border-t border-slate-100 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      钉钉 Webhook 地址 (DINGTALK_WEBHOOK_URL)
                    </label>
                    <input
                      type="url"
                      value={settings.dingtalk.webhookUrl}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          dingtalk: { ...settings.dingtalk, webhookUrl: e.target.value },
                        })
                      }
                      placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      加签密钥 SEC...（推荐在钉钉安全设置勾选「加签」）
                    </label>
                    <input
                      type="password"
                      value={secretInputValue(settings.dingtalk.secret)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          dingtalk: {
                            ...settings.dingtalk,
                            secret:
                              e.target.value === '' && isMaskedSecret(adminState.settings.dingtalk.secret)
                                ? MASKED_SECRET_SENTINEL
                                : e.target.value,
                          },
                        })
                      }
                      placeholder={isMaskedSecret(settings.dingtalk.secret) ? MASKED_PLACEHOLDER : 'SECxxxxxxxxxxxxxxxx'}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  获取步骤：钉钉群设置 → 智能群助手 → 添加「自定义机器人」→ 安全设置勾选「加签」（或设关键词为 DoloPay）。
                </p>

                {testResults.dingtalk && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] border ${
                      testResults.dingtalk.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}
                  >
                    {testResults.dingtalk.text}
                  </div>
                )}

                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    disabled={savingSection === 'dingtalk'}
                    onClick={() => void handleSavePatch('dingtalk', { dingtalk: settings.dingtalk }, '钉钉机器人配置已保存')}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {savingSection === 'dingtalk' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    保存钉钉配置
                  </button>
                  <button
                    type="button"
                    disabled={testingChannel !== null}
                    onClick={() => void handleSaveAndTest('dingtalk')}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {testingChannel === 'dingtalk' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    保存并发送测试卡片
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Channel 4: WeCom Bot */}
          <div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleChannelAccordion('wecom')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleChannelAccordion('wecom');
                }
              }}
              className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">企业微信群机器人审批</span>
                  <span
                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                      settings.wecom?.enabled
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {settings.wecom?.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {settings.wecom?.webhookUrl
                    ? '已配置 Webhook，支持微信内直接接收提醒'
                    : '微信原生推送，手机端零切换直接核销'}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <label
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(settings.wecom?.enabled)}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setSettings({
                        ...settings,
                        wecom: { ...(settings.wecom || { webhookUrl: '' }), enabled },
                      });
                      if (enabled) setExpandedChannels((p) => ({ ...p, wecom: true }));
                    }}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  启用
                </label>
                {expandedChannels.wecom ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </div>

            {expandedChannels.wecom && (
              <div className="px-5 pb-5 pt-2 bg-slate-50/50 border-t border-slate-100 space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    企业微信 Webhook 地址 (WECOM_WEBHOOK_URL)
                  </label>
                  <input
                    type="url"
                    value={settings.wecom?.webhookUrl || ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        wecom: { ...(settings.wecom || { enabled: false }), webhookUrl: e.target.value },
                      })
                    }
                    placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                  />
                </div>

                <p className="text-[11px] text-slate-500">
                  获取步骤：企业微信建收款群（可在微信内接收提醒）→ 群设置 → 群机器人 → 添加机器人 → 复制 Webhook 地址。
                </p>

                {testResults.wecom && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] border ${
                      testResults.wecom.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}
                  >
                    {testResults.wecom.text}
                  </div>
                )}

                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    type="button"
                    disabled={savingSection === 'wecom'}
                    onClick={() => void handleSavePatch('wecom', { wecom: settings.wecom }, '企业微信机器人配置已保存')}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {savingSection === 'wecom' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    保存企微配置
                  </button>
                  <button
                    type="button"
                    disabled={testingChannel !== null}
                    onClick={() => void handleSaveAndTest('wecom')}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {testingChannel === 'wecom' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    保存并发送测试消息
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* One-time Secret Banner */}
      {oneTimeSecret && (
        <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
              <span>{oneTimeSecret.label}（仅此一次完整明文展示，请立即复制保存）</span>
            </div>
            <button
              type="button"
              onClick={() => setOneTimeSecret(null)}
              className="text-xs text-amber-800 hover:underline cursor-pointer"
            >
              我已保存，关闭
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 bg-white border border-amber-200 rounded-lg px-3 py-2 font-mono text-xs text-slate-900">
            <span className="break-all select-all">{oneTimeSecret.value}</span>
            <button
              type="button"
              onClick={() => handleCopy(oneTimeSecret.value, 'onetime')}
              className="text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedKey === 'onetime' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'onetime' ? '已复制' : '复制密钥'}
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SECTION 3: Core REST Open API Integration */}
      {/* =================================================================== */}
      {primaryApp && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-900">自有网站 REST API 接入（核心内置）</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                1 个下单接口 + 1 个签名回调即可接入个人网站或独立 SaaS（密钥仅展示掩码，重置后可一次性复制）
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowApiSnippet((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              {showApiSnippet ? '收起请求示例' : '查看下单示例'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">AppID</div>
              <div className="font-mono font-semibold text-slate-900 mt-1 flex items-center justify-between gap-2">
                <span className="truncate">{primaryApp.appId}</span>
                <button
                  type="button"
                  onClick={() => handleCopy(primaryApp.appId, 'appid')}
                  className="text-blue-600 cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  {copiedKey === 'appid' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'appid' ? '已复制' : '复制'}</span>
                </button>
              </div>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">AppSecret (HMAC-SHA256)</div>
              <div className="font-mono font-semibold text-slate-900 mt-1 flex items-center justify-between gap-2">
                <span className="truncate">{maskSensitiveSecret(primaryApp.appSecret)}</span>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await onRotateAppSecret(primaryApp.id);
                    setAppFeedback({ ok: res.ok, text: res.msg });
                    showToast(res.ok, res.msg);
                    if (res.ok && res.appSecret) {
                      setOneTimeSecret({
                        label: `${primaryApp.name} (${primaryApp.appId}) 新 AppSecret`,
                        value: res.appSecret,
                      });
                    }
                  }}
                  className="text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 cursor-pointer shrink-0"
                  title="重置并一次性查看新密钥"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>重置密钥</span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                核销后异步回调地址 notifyUrl（选填）
              </label>
              <input
                type="url"
                value={primaryNotifyUrl}
                onChange={(e) => setPrimaryNotifyUrl(e.target.value)}
                placeholder="https://api.yoursite.com/webhooks/dolopay"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                支付成功后买家跳转地址 returnUrl（选填）
              </label>
              <input
                type="url"
                value={primaryReturnUrl}
                onChange={(e) => setPrimaryReturnUrl(e.target.value)}
                placeholder="https://yoursite.com/order/success"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          {appFeedback && (
            <div
              className={`text-xs rounded-lg p-2.5 border ${
                appFeedback.ok
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : 'text-rose-700 bg-rose-50 border-rose-200'
              }`}
            >
              {appFeedback.text}
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={async () => {
                const res = await onUpdateApp(primaryApp.id, {
                  notifyUrl: primaryNotifyUrl,
                  returnUrl: primaryReturnUrl,
                });
                setAppFeedback({ ok: res.ok, text: res.msg });
                showToast(res.ok, res.msg);
              }}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              保存回调配置
            </button>
          </div>

          {showApiSnippet && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="font-medium text-slate-800">极简下单请求示例 (POST /api/v1/orders/create)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      `POST ${activeBaseUrl}/api/v1/orders/create\nContent-Type: application/json\n\n{"appId":"${primaryApp.appId}","outTradeNo":"ORD_1001","channel":"alipay","amount":"19.90","productTitle":"Pro授权","sign":"<HMAC-SHA256>"}`,
                      'snippet'
                    )
                  }
                  className="text-blue-600 hover:underline cursor-pointer"
                >
                  {copiedKey === 'snippet' ? '已复制' : '复制示例'}
                </button>
              </div>
              <pre className="p-3.5 bg-slate-900 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto leading-relaxed">
{`POST ${activeBaseUrl}/api/v1/orders/create
Content-Type: application/json

{
  "appId": "${primaryApp.appId}",
  "outTradeNo": "ORD_20261121_01",
  "channel": "alipay",
  "amount": "19.90",
  "productTitle": "软件永久授权",
  "attach": "userId=1024",
  "sign": "<按参数 ASCII 升序拼接 &key=AppSecret 的 HMAC-SHA256>"
}

// 响应返回 cashierUrl，将买家跳转至该收银台即可`}
              </pre>
            </div>
          )}
        </section>
      )}

      {/* =================================================================== */}
      {/* SECTION 4: Modular Optional Plugins Center (Collapsed by Default) */}
      {/* =================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowPluginsCenter((v) => !v)}
          className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Puzzle className="w-4 h-4 text-slate-600 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold text-slate-900">
                  模块化扩展中心（Plugins · 按需启用）
                </h2>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                  已启用 {enabledPluginsCount} / {adminState.pluginRegistry.length}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                进阶能力默认折叠收起（Bark / Telegram / 易支付 / Stripe / 云闪付 / 安卓监听 / 分位浮动锁）
              </p>
            </div>
          </div>
          {showPluginsCenter ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {showPluginsCenter && (
          <div className="px-5 pb-5 pt-4 border-t border-slate-100 space-y-4 bg-slate-50/40">
            <p className="text-xs text-slate-500">
              开启后立即生效并展开对应配置，也可通过环境变量{' '}
              <span className="font-mono text-slate-800">DOLOPAY_DISABLED_PLUGINS</span> 在部署时完全屏蔽。
            </p>

            {pluginFeedback && (
              <div
                role="status"
                className={`p-3 rounded-lg text-xs border flex items-center justify-between gap-2 ${
                  pluginFeedback.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span>{pluginFeedback.text}</span>
                  {pluginFeedback.ok && pluginFeedback.pluginId === 'unionpay' && settings.plugins.unionpay && onNavigateToQrSetup && (
                    <button
                      type="button"
                      onClick={onNavigateToQrSetup}
                      className="px-2 py-0.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      前往收款码配置 →
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPluginFeedback(null)}
                  className="text-current opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {adminState.pluginRegistry.map((plugin) => {
                const isEnabled = Boolean(settings.plugins[plugin.id]);
                const isLockedDisabled = (adminState.lockedDisabledPlugins || []).includes(plugin.id);
                const isLockedEnabled = (adminState.lockedEnabledPlugins || []).includes(plugin.id);
                const isToggling = togglingPluginId === plugin.id;
                return (
                  <div
                    key={plugin.id}
                    className={`bg-white border rounded-xl p-4 flex items-start justify-between gap-4 transition-colors ${
                      isEnabled ? 'border-emerald-300 bg-emerald-50/20' : 'border-slate-200'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 flex-wrap">
                        <span>{plugin.name}</span>
                        {isLockedDisabled && (
                          <span className="text-[11px] font-normal text-slate-400">
                            (环境变量已屏蔽)
                          </span>
                        )}
                        {isLockedEnabled && !isLockedDisabled && (
                          <span className="text-[11px] font-normal text-blue-600">
                            (环境变量已启用)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 leading-relaxed">{plugin.description}</p>
                    </div>
                    <button
                      type="button"
                      disabled={togglingPluginId !== null}
                      onClick={() => void handleTogglePlugin(plugin.id)}
                      title={
                        isLockedDisabled
                          ? '已通过环境变量 DOLOPAY_DISABLED_PLUGINS 屏蔽'
                          : isEnabled
                          ? '点击关闭此扩展插件'
                          : '点击启用此扩展插件'
                      }
                      className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50 ${
                        isLockedDisabled
                          ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                          : isEnabled
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100 cursor-pointer'
                          : 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700 shadow-xs cursor-pointer'
                      }`}
                    >
                      {isToggling ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : isEnabled && !isLockedDisabled ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : null}
                      {isToggling ? '处理中...' : isLockedDisabled ? '已屏蔽' : isEnabled ? '已启用' : '启用插件'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Expanded Configuration Panels for Enabled Optional Plugins */}
            {settings.plugins.bark && (
              <div ref={(el) => { pluginPanelRefs.current.bark = el; }} className={`bg-white border rounded-xl p-5 space-y-3 transition-all ${highlightedPluginPanel === 'bark' ? 'border-blue-400 ring-2 ring-blue-500/25' : 'border-slate-200'}`}>
                <h3 className="text-sm font-bold text-slate-900">扩展配置：Bark iOS 实时强提醒</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Bark 推送地址 (BARK_PUSH_URL)</label>
                    <input
                      type="url"
                      value={settings.bark.pushUrl}
                      onChange={(e) =>
                        setSettings({ ...settings, bark: { ...settings.bark, pushUrl: e.target.value } })
                      }
                      placeholder="https://api.day.app/你的DeviceKey/"
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">通知分组名</label>
                    <input
                      type="text"
                      value={settings.bark.group}
                      onChange={(e) =>
                        setSettings({ ...settings, bark: { ...settings.bark, group: e.target.value } })
                      }
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
                {testResults.bark && (
                  <div className={`text-xs p-2.5 rounded-lg border ${testResults.bark.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>
                    {testResults.bark.text}
                  </div>
                )}
                <button
                  type="button"
                  disabled={testingChannel !== null}
                  onClick={() => void handleSaveAndTest('bark')}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {testingChannel === 'bark' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  保存并发送 Bark 测试推送
                </button>
              </div>
            )}

            {settings.plugins.telegram && (
              <div ref={(el) => { pluginPanelRefs.current.telegram = el; }} className={`bg-white border rounded-xl p-5 space-y-3 transition-all ${highlightedPluginPanel === 'telegram' ? 'border-blue-400 ring-2 ring-blue-500/25' : 'border-slate-200'}`}>
                <h3 className="text-sm font-bold text-slate-900">扩展配置：Telegram Bot 审批通知</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Bot Token (TELEGRAM_BOT_TOKEN)</label>
                    <input
                      type="password"
                      value={secretInputValue(settings.telegram.botToken)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          telegram: {
                            ...settings.telegram,
                            botToken:
                              e.target.value === '' && isMaskedSecret(adminState.settings.telegram.botToken)
                                ? MASKED_SECRET_SENTINEL
                                : e.target.value,
                          },
                        })
                      }
                      placeholder={isMaskedSecret(settings.telegram.botToken) ? MASKED_PLACEHOLDER : '123456789:AAH...'}
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Chat ID (TELEGRAM_CHAT_ID)</label>
                    <input
                      type="text"
                      value={settings.telegram.chatId}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          telegram: { ...settings.telegram, chatId: e.target.value },
                        })
                      }
                      placeholder="您的个人 Chat ID 或群组 ID"
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
                {testResults.telegram && (
                  <div className={`text-xs p-2.5 rounded-lg border ${testResults.telegram.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>
                    {testResults.telegram.text}
                  </div>
                )}
                <button
                  type="button"
                  disabled={testingChannel !== null}
                  onClick={() => void handleSaveAndTest('telegram')}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {testingChannel === 'telegram' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  保存并发送 Telegram 测试消息
                </button>
              </div>
            )}

            {(settings.plugins.epay || settings.plugins.stripe) && (
              <div ref={(el) => { pluginPanelRefs.current.epay_stripe = el; }} className={`bg-white border rounded-xl p-5 space-y-4 transition-all ${highlightedPluginPanel === 'epay_stripe' ? 'border-blue-400 ring-2 ring-blue-500/25' : 'border-slate-200'}`}>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    扩展配置：多协议应用接入（
                    {[settings.plugins.epay && '易支付 EPay', settings.plugins.stripe && 'Stripe Webhook']
                      .filter(Boolean)
                      .join(' / ')}
                    ）
                  </h3>
                  {settings.plugins.epay && (
                    <p className="text-xs text-slate-500 mt-1">
                      易支付兼容网关地址：<span className="font-mono text-slate-800">{activeBaseUrl}/api/v1/epay/</span>
                      （在独角数卡 / V2Board / WHMCS 填入该 URL、下方生成的 PID 与密钥即可）
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">接入站点名称</label>
                    <input
                      type="text"
                      value={newAppName}
                      onChange={(e) => setNewAppName(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">协议类型</label>
                    <select
                      value={newAppProto}
                      onChange={(e) => setNewAppProto(e.target.value as IntegrationProtocol)}
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                    >
                      {settings.plugins.epay && <option value="EPAY_COMPAT">易支付通用协议 (MD5)</option>}
                      {settings.plugins.stripe && <option value="STRIPE_WEBHOOK">Stripe 风格 Webhook</option>}
                      <option value="DOLOPAY_REST_V1">DoloPay REST v1</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">默认异步回调 URL</label>
                    <input
                      type="url"
                      value={newAppNotifyUrl}
                      onChange={(e) => setNewAppNotifyUrl(e.target.value)}
                      placeholder="https://faka.yoursite.com/notify"
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await onCreateApp({
                        name: newAppName,
                        protocol: newAppProto,
                        notifyUrl: newAppNotifyUrl,
                        returnUrl: '',
                      });
                      showToast(res.ok, res.msg);
                      if (res.ok && res.appSecret) {
                        setOneTimeSecret({
                          label: `${newAppName} (${res.appId || ''}) 初始 AppSecret`,
                          value: res.appSecret,
                        });
                      }
                    }}
                    className="py-2 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    新增协议应用
                  </button>
                </div>

                {adminState.connectedApps.length > 1 && (
                  <div className="divide-y divide-slate-100 border-t border-slate-100 pt-2">
                    {adminState.connectedApps.slice(1).map((app) => (
                      <div key={app.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold text-slate-900">{app.name}</span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span className="text-slate-600">{PROTOCOL_META[app.protocol].shortName}</span>
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                            PID/AppID: {app.appId} · KEY: {maskSensitiveSecret(app.appSecret)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await onRotateAppSecret(app.id);
                            showToast(res.ok, res.msg);
                            if (res.ok && res.appSecret) {
                              setOneTimeSecret({
                                label: `${app.name} (${app.appId}) 新密钥`,
                                value: res.appSecret,
                              });
                            }
                          }}
                          className="text-blue-600 hover:underline cursor-pointer shrink-0 inline-flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" />
                          重置并复制密钥
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {settings.plugins.androidListener && (
              <div ref={(el) => { pluginPanelRefs.current.androidListener = el; }} className={`bg-white border rounded-xl p-5 space-y-4 transition-all ${highlightedPluginPanel === 'androidListener' ? 'border-blue-400 ring-2 ring-blue-500/25' : 'border-slate-200'}`}>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">扩展配置：安卓通知栏监听 Webhook</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    配合闲置安卓机 Tasker / NotificationListener 上报到账通知，支持 ±{settings.webhookReplayWindowSeconds}s 防重放与设备流水号幂等
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Webhook 上报接口</label>
                      <div className="px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800">
                        POST {activeBaseUrl}/api/v1/webhook/notify
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        监听端 HMAC-SHA256 签名密钥 (DOLOPAY_ANDROID_SECRET)
                      </label>
                      <input
                        type="password"
                        value={secretInputValue(settings.androidWebhookSecret)}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            androidWebhookSecret:
                              e.target.value === '' && isMaskedSecret(adminState.settings.androidWebhookSecret)
                                ? MASKED_SECRET_SENTINEL
                                : e.target.value,
                          })
                        }
                        placeholder={isMaskedSecret(settings.androidWebhookSecret) ? MASKED_PLACEHOLDER : '输入自定义强密钥'}
                        className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={savingSection === 'android'}
                      onClick={() =>
                        void handleSavePatch(
                          'android',
                          { androidWebhookSecret: settings.androidWebhookSecret },
                          '安卓监听密钥已保存'
                        )
                      }
                      className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {savingSection === 'android' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      保存监听密钥
                    </button>
                  </div>
                  <pre className="p-3.5 bg-slate-900 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto leading-relaxed">
{`// 安卓监听端 POST 报文格式
{
  "channel": "alipay",
  "amountYuan": "19.90",
  "timestamp": 1794811542137,
  "deviceTxId": "ALI_NOTIFY_99812",
  "sign": "<HMAC_SHA256('channel=alipay&amount=19.90&timestamp=...', secret)>"
}`}
                  </pre>
                </div>
              </div>
            )}

            {settings.plugins.centFloat && (
              <div ref={(el) => { pluginPanelRefs.current.centFloat = el; }} className={`bg-white border rounded-xl p-5 space-y-3 transition-all ${highlightedPluginPanel === 'centFloat' ? 'border-blue-400 ring-2 ring-blue-500/25' : 'border-slate-200'}`}>
                <h3 className="text-sm font-bold text-slate-900">扩展配置：并发分位金额浮动锁 (±0.01)</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">浮动方向策略</label>
                    <select
                      value={settings.floatStrategy}
                      onChange={(e) =>
                        setSettings({ ...settings, floatStrategy: e.target.value as FloatStrategy })
                      }
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
                    >
                      <option value="EXACT_THEN_INCREMENT">优先原价，冲突时向上 +0.01 递增</option>
                      <option value="EXACT_THEN_DECREMENT">优先原价，冲突时向下 -0.01 立减</option>
                      <option value="ALWAYS_INCREMENT">始终从 +0.01 起递增</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">最大浮动步数（分）</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={settings.maxFloatSteps}
                      onChange={(e) =>
                        setSettings({ ...settings, maxFloatSteps: Number(e.target.value) || 10 })
                      }
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingSection === 'centFloat'}
                  onClick={() =>
                    void handleSavePatch(
                      'centFloat',
                      { floatStrategy: settings.floatStrategy, maxFloatSteps: settings.maxFloatSteps },
                      '分位浮动策略已保存'
                    )
                  }
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {savingSection === 'centFloat' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  保存分位浮动策略
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* SECTION 5: Admin Password Rotation (Collapsed by Default) */}
      {/* =================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowPasswordSection((v) => !v)}
          className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <KeyRound className="w-4 h-4 text-slate-600 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900">修改管理后台口令</h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                修改后将自动轮换会话签名密钥，其他设备上已登录的旧会话将立即失效
              </p>
            </div>
          </div>
          {showPasswordSection ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {showPasswordSection && (
          <div className="px-5 pb-5 pt-4 border-t border-slate-100 space-y-4">
            <form onSubmit={handlePasswordChangeSubmit} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">当前口令</label>
                <input
                  type="password"
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  placeholder="输入当前管理员口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">新口令（至少 10 位）</label>
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="输入新强口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">确认新口令</label>
                <input
                  type="password"
                  value={confirmNewPwd}
                  onChange={(e) => setConfirmNewPwd(e.target.value)}
                  placeholder="再次输入新口令"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={pwdSubmitting}
                className="py-2 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {pwdSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                更新口令
              </button>
            </form>

            {pwdFeedback && (
              <div
                role="status"
                className={`p-2.5 rounded-lg text-xs border ${
                  pwdFeedback.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                {pwdFeedback.text}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
