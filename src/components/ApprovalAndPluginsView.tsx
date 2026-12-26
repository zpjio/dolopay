/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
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
}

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
}) => {
  const [settings, setSettings] = useState<GatewaySettings>(adminState.settings);
  const [savingAll, setSavingAll] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);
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
  const [appFeedback, setAppFeedback] = useState<string | null>(null);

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

  const handleSave = async (customSettings?: GatewaySettings) => {
    const payload = customSettings || settings;
    setSavingAll(true);
    setSaveFeedback(null);
    try {
      const res = await onSaveSettings(payload);
      setSaveFeedback({ ok: res.ok, text: res.msg });
      return res.ok;
    } finally {
      setSavingAll(false);
    }
  };

  const handleSaveAndTest = async (channel: ApprovalNotifierId) => {
    setTestingChannel(channel);
    setTestResults((prev) => ({ ...prev, [channel]: undefined }));
    try {
      const savedOk = await handleSave();
      if (!savedOk) return;
      const res = await onTestNotifier(channel);
      setTestResults((prev) => ({ ...prev, [channel]: { ok: res.ok, text: res.msg } }));
    } finally {
      setTestingChannel(null);
    }
  };

  const handleTogglePlugin = async (pluginId: OptionalPluginId) => {
    if (adminState.lockedDisabledPlugins.includes(pluginId)) return;
    const nextSettings: GatewaySettings = {
      ...settings,
      plugins: {
        ...settings.plugins,
        [pluginId]: !settings.plugins[pluginId],
      },
    };
    setSettings(nextSettings);
    await handleSave(nextSettings);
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

  return (
    <div className="space-y-8">
      {/* =================================================================== */}
      {/* SECTION 1: Core Default Approval Channels (Email / Feishu / DingTalk / WeCom) */}
      {/* =================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h1 className="text-lg font-bold text-slate-900">
              默认核心审批通道（邮件 / 飞书 / 钉钉 / 企业微信）
            </h1>
            <p className="text-xs text-slate-600 mt-1">
              默认开启零风险的轻量审批方案：可单选也可同时勾选多个通道并发推送，点击通知里的签名链接即可在手机端一键核销（当前已开启 {activeCoreNotifiersCount} 个默认通道）
            </p>
          </div>
          <button
            type="button"
            disabled={savingAll}
            onClick={() => void handleSave()}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {savingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            保存全部配置
          </button>
        </div>

        {saveFeedback && (
          <div
            role="status"
            className={`p-3 rounded-lg text-xs border ${
              saveFeedback.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-700'
            }`}
          >
            {saveFeedback.text}
          </div>
        )}

        {/* Base Site & Public URL Bar */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">收银台站点标题</label>
            <input
              type="text"
              value={settings.siteTitle}
              onChange={(e) => setSettings({ ...settings, siteTitle: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-slate-700">
                公网访问地址 PUBLIC_BASE_URL（用于生成通知里的手机审批链接）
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
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
            />
          </div>
        </div>

        {/* 4 Core Default Approval Cards (2x2 Grid) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
          {/* Card A: Email SMTP */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">1. 邮件审批（SMTP）</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  最轻量零依赖，支持 QQ / 163 / Gmail / Resend
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={settings.email.enabled}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      email: { ...settings.email, enabled: e.target.checked },
                    })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                启用
              </label>
            </div>

            {/* One-Click SMTP Presets */}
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
                    className="px-2 py-1 text-[11px] font-medium bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded text-slate-700 cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">SMTP 主机</label>
                  <input
                    type="text"
                    value={settings.email.host}
                    onChange={(e) =>
                      setSettings({ ...settings, email: { ...settings.email, host: e.target.value } })
                    }
                    placeholder="smtp.qq.com"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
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
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">SMTP 授权码 / 密码 (SMTP_PASS)</label>
                <input
                  type="password"
                  value={secretInputValue(settings.email.pass)}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      email: {
                        ...settings.email,
                        pass: e.target.value === '' && isMaskedSecret(adminState.settings.email.pass)
                          ? MASKED_SECRET_SENTINEL
                          : e.target.value,
                      },
                    })
                  }
                  placeholder={isMaskedSecret(settings.email.pass) ? MASKED_PLACEHOLDER : '填入邮箱 16 位授权码'}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">接收审批的站长邮箱 (ADMIN_EMAIL)</label>
                <input
                  type="email"
                  value={settings.email.adminTo}
                  onChange={(e) =>
                    setSettings({ ...settings, email: { ...settings.email, adminTo: e.target.value } })
                  }
                  placeholder="可与发件邮箱相同"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer pt-1">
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
            </div>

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

            <button
              type="button"
              disabled={testingChannel !== null}
              onClick={() => void handleSaveAndTest('email')}
              className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {testingChannel === 'email' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              保存并发送测试邮件
            </button>
          </div>

          {/* Card B: Feishu Bot */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">2. 飞书群机器人审批</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  推送交互审批卡片，手机点按直达确认页
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={settings.feishu.enabled}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      feishu: { ...settings.feishu, enabled: e.target.checked },
                    })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                启用
              </label>
            </div>

            <div className="space-y-3">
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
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
                        secret: e.target.value === '' && isMaskedSecret(adminState.settings.feishu.secret)
                          ? MASKED_SECRET_SENTINEL
                          : e.target.value,
                      },
                    })
                  }
                  placeholder={isMaskedSecret(settings.feishu.secret) ? MASKED_PLACEHOLDER : '未开启签名校验请留空'}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 leading-relaxed space-y-1">
                <div className="font-semibold text-slate-800">30 秒获取步骤：</div>
                <div>1. 在飞书建一个只有自己的个人群（或团队收款群）；</div>
                <div>2. 群设置 → 群机器人 → 添加「自定义机器人」；</div>
                <div>3. 复制 Webhook 地址（可选勾选「签名校验」）粘贴到上方即可。</div>
              </div>
            </div>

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

            <button
              type="button"
              disabled={testingChannel !== null}
              onClick={() => void handleSaveAndTest('feishu')}
              className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {testingChannel === 'feishu' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              保存并发送测试卡片
            </button>
          </div>

          {/* Card C: DingTalk Bot */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">3. 钉钉群机器人审批</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  推送 ActionCard 审批卡片，支持加签安全校验
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={settings.dingtalk.enabled}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      dingtalk: { ...settings.dingtalk, enabled: e.target.checked },
                    })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                启用
              </label>
            </div>

            <div className="space-y-3">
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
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
                        secret: e.target.value === '' && isMaskedSecret(adminState.settings.dingtalk.secret)
                          ? MASKED_SECRET_SENTINEL
                          : e.target.value,
                      },
                    })
                  }
                  placeholder={isMaskedSecret(settings.dingtalk.secret) ? MASKED_PLACEHOLDER : 'SECxxxxxxxxxxxxxxxx'}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 leading-relaxed space-y-1">
                <div className="font-semibold text-slate-800">30 秒获取步骤：</div>
                <div>1. 钉钉群设置 → 智能群助手 → 添加「自定义机器人」；</div>
                <div>2. 安全设置勾选「加签」（或设关键词为 DoloPay）；</div>
                <div>3. 复制 Webhook 与 SEC 密钥粘贴到上方并测试即可。</div>
              </div>
            </div>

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

            <button
              type="button"
              disabled={testingChannel !== null}
              onClick={() => void handleSaveAndTest('dingtalk')}
              className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {testingChannel === 'dingtalk' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              保存并发送测试卡片
            </button>
          </div>

          {/* Card D: WeCom Bot */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">4. 企业微信群机器人审批</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  微信原生推送，手机端零切换直接核销
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={Boolean(settings.wecom?.enabled)}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      wecom: { ...(settings.wecom || { webhookUrl: '' }), enabled: e.target.checked },
                    })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                启用
              </label>
            </div>

            <div className="space-y-3">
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
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 leading-relaxed space-y-1">
                <div className="font-semibold text-slate-800">30 秒获取步骤：</div>
                <div>1. 在企业微信建一个个人收款群（可同步在微信内接收提醒）；</div>
                <div>2. 群设置 → 群机器人 → 添加机器人 → 复制 Webhook 地址；</div>
                <div>3. 粘贴到上方并点击下方测试即可收到 Markdown 审批通知。</div>
              </div>
            </div>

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

            <button
              type="button"
              disabled={testingChannel !== null}
              onClick={() => void handleSaveAndTest('wecom')}
              className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {testingChannel === 'wecom' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              保存并发送测试消息
            </button>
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
      {/* SECTION 2: Core REST Open API Integration */}
      {/* =================================================================== */}
      {primaryApp && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-900">自有网站 REST API 接入（核心内置）</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                只需 1 个下单接口 + 1 个签名回调即可把 DoloPay 嵌入您的个人网站或独立 SaaS（后台列表仅显示密钥掩码，点击重置可生成并一次性复制新密钥）
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 space-y-3">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                  <div className="text-slate-500">AppID</div>
                  <div className="font-mono font-semibold text-slate-900 mt-1 flex items-center justify-between gap-2">
                    <span className="truncate">{primaryApp.appId}</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(primaryApp.appId, 'appid')}
                      className="text-blue-600 cursor-pointer shrink-0"
                    >
                      {copiedKey === 'appid' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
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
                        setAppFeedback(res.msg);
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
                      <span>重置</span>
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  核销后异步回调地址 notifyUrl（留空则仅作纯收银台不发回调）
                </label>
                <input
                  type="url"
                  value={primaryNotifyUrl}
                  onChange={(e) => setPrimaryNotifyUrl(e.target.value)}
                  placeholder="https://api.yoursite.com/webhooks/dolopay"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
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
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              {appFeedback && (
                <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                  {appFeedback}
                </div>
              )}

              <button
                type="button"
                onClick={async () => {
                  const res = await onUpdateApp(primaryApp.id, {
                    notifyUrl: primaryNotifyUrl,
                    returnUrl: primaryReturnUrl,
                  });
                  setAppFeedback(res.msg);
                }}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                保存回调配置
              </button>
            </div>

            <div className="lg:col-span-6 space-y-2">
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
          </div>
        </section>
      )}

      {/* =================================================================== */}
      {/* SECTION 3: Modular Optional Plugins Center (Toggleable & Prunable) */}
      {/* =================================================================== */}
      <section className="space-y-4">
        <div className="pb-3 border-b border-slate-200">
          <h2 className="text-lg font-bold text-slate-900">
            模块化扩展中心（Plugins · 按需启用 / 可轻松剪除）
          </h2>
          <p className="text-xs text-slate-600 mt-1">
            以下进阶能力默认关闭，不占用主界面视觉空间；开启后立即展开对应配置，也可通过环境变量{' '}
            <span className="font-mono text-slate-900">DOLOPAY_DISABLED_PLUGINS</span> 在部署时完全屏蔽
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {adminState.pluginRegistry.map((plugin) => {
            const isEnabled = Boolean(settings.plugins[plugin.id]);
            const isLocked = adminState.lockedDisabledPlugins.includes(plugin.id);
            return (
              <div
                key={plugin.id}
                className={`bg-white border rounded-xl p-4 flex items-start justify-between gap-4 transition-colors ${
                  isEnabled ? 'border-blue-300' : 'border-slate-200'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span>{plugin.name}</span>
                    {isLocked && (
                      <span className="text-[11px] font-normal text-slate-400">
                        (环境变量已屏蔽)
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 leading-relaxed">{plugin.description}</p>
                </div>
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => void handleTogglePlugin(plugin.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                    isEnabled
                      ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {isEnabled ? '已启用' : '启用插件'}
                </button>
              </div>
            );
          })}
        </div>

        {/* Expanded Configuration Panels for Enabled Optional Plugins */}
        {settings.plugins.bark && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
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
              <Send className="w-3.5 h-3.5" />
              保存并发送 Bark 测试推送
            </button>
          </div>
        )}

        {settings.plugins.telegram && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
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
              <Send className="w-3.5 h-3.5" />
              保存并发送 Telegram 测试消息
            </button>
          </div>
        )}

        {(settings.plugins.epay || settings.plugins.stripe) && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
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
                  setAppFeedback(res.msg);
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
                        setAppFeedback(res.msg);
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
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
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
                  onClick={() => void handleSave()}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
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
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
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
              onClick={() => void handleSave()}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              保存分位浮动策略
            </button>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* SECTION 4: Admin Password Rotation */}
      {/* =================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
          <KeyRound className="w-4 h-4 text-slate-700" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">修改管理后台口令</h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              修改后将自动轮换会话签名密钥，其他设备上已登录的旧会话将立即失效
            </p>
          </div>
        </div>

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
      </section>
    </div>
  );
};
