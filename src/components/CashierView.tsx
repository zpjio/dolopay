/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ImageOff,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { PaymentChannel } from '../shared/types';
import { CHANNEL_META } from '../shared/constants';
import type { PublicCashierConfig, PublicOrderStatus } from '../types/api';

interface CashierViewProps {
  config: PublicCashierConfig | null;
  loadingConfig: boolean;
  initialOrderId?: string | null;
  onNavigateToQrSetup: () => void;
}

const QUICK_AMOUNTS = ['9.90', '19.90', '49.00', '99.00'];

const CHANNEL_DOT: Record<PaymentChannel, string> = {
  alipay: 'bg-blue-500',
  wechat: 'bg-emerald-500',
  unionpay: 'bg-rose-500',
};

const CHANNEL_BAR: Record<PaymentChannel, string> = {
  alipay: 'bg-blue-600',
  wechat: 'bg-emerald-600',
  unionpay: 'bg-rose-600',
};

export const CashierView: React.FC<CashierViewProps> = ({
  config,
  loadingConfig,
  initialOrderId,
  onNavigateToQrSetup,
}) => {
  const availableChannels = config?.channels.length ? config.channels : (['alipay', 'wechat'] as PaymentChannel[]);

  const [productTitle, setProductTitle] = useState('独立软件永久授权 / 赞赏支持');
  const [amount, setAmount] = useState('19.90');
  const [channel, setChannel] = useState<PaymentChannel>('alipay');
  const [payerNickName, setPayerNickName] = useState('');
  const [payerEmail, setPayerEmail] = useState('');
  const [payerMessage, setPayerMessage] = useState('');
  const [showOptionalFields, setShowOptionalFields] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [markingPaid, setMarkingPaid] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notifyFeedback, setNotifyFeedback] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Floating toast for crisp feedback on copy / submit actions
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const isDirectOrderMode = Boolean(initialOrderId);
  const [activeOrder, setActiveOrder] = useState<PublicOrderStatus | null>(null);
  const [loadingOrder, setLoadingOrder] = useState(Boolean(initialOrderId));
  const [orderLoadError, setOrderLoadError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveMode, setLiveMode] = useState<'sse' | 'poll'>('sse');

  // Sync selected channel if enabled channels change
  useEffect(() => {
    if (availableChannels.length > 0 && !availableChannels.includes(channel)) {
      setChannel(availableChannels[0]);
    }
  }, [availableChannels, channel]);

  // Load direct order from URL query (?orderId=...)
  useEffect(() => {
    if (!initialOrderId) {
      setLoadingOrder(false);
      setOrderLoadError(null);
      return;
    }
    let cancelled = false;
    setLoadingOrder(true);
    setOrderLoadError(null);
    fetch(`/api/v1/orders/${encodeURIComponent(initialOrderId)}/status`)
      .then(async (r) => {
        const res = await r.json().catch(() => null);
        if (cancelled) return;
        if (r.ok && res?.code === 0 && res.data) {
          setActiveOrder(res.data);
          setChannel(res.data.channel);
        } else {
          setActiveOrder(null);
          setOrderLoadError(res?.msg || '未找到该收款订单，可能已失效或订单号不正确');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setActiveOrder(null);
          setOrderLoadError('无法连接服务端获取订单信息，请稍后刷新重试');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingOrder(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialOrderId]);

  // Countdown tick
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Real-time SSE subscription with automatic fallback to 3s polling
  useEffect(() => {
    if (
      !activeOrder ||
      (activeOrder.status !== 'PENDING_PAYMENT' && activeOrder.status !== 'AWAITING_APPROVAL')
    ) {
      return;
    }

    const orderId = activeOrder.orderId;
    let eventSource: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const startPolling = () => {
      if (closed || pollTimer) return;
      setLiveMode('poll');
      pollTimer = setInterval(async () => {
        try {
          const resp = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}/status`);
          if (!resp.ok) return;
          const body = await resp.json();
          if (body.code === 0 && body.data) {
            setActiveOrder(body.data);
          }
        } catch {
          // ignore transient network errors
        }
      }, 3000);
    };

    if (typeof EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(`/api/v1/orders/${encodeURIComponent(orderId)}/events`);
        setLiveMode('sse');
        eventSource.addEventListener('status', (evt) => {
          try {
            const payload = JSON.parse((evt as MessageEvent).data) as PublicOrderStatus;
            if (payload && payload.orderId === orderId) {
              setActiveOrder(payload);
            }
          } catch {
            // ignore malformed event
          }
        });
        eventSource.onerror = () => {
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => {
      closed = true;
      if (eventSource) eventSource.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [activeOrder?.orderId, activeOrder?.status]);

  const handleCopy = (text: string, key: string, label: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(key);
    showToast(true, `已复制${label}`);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionError(null);
    setNotifyFeedback(null);

    const trimmedAmount = amount.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmedAmount) || Number(trimmedAmount) <= 0) {
      setFormError('请输入有效的收款金额（例如 19.90）');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/v1/public/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productTitle: productTitle.trim() || '个人收款项目',
          amount: trimmedAmount,
          channel,
          payerNickName: payerNickName.trim() || '匿名买家',
          payerEmail: payerEmail.trim(),
          payerMessage: payerMessage.trim(),
        }),
      });
      const body = await resp.json();
      if (!resp.ok || body.code !== 0) {
        setFormError(body.msg || '创建收款单失败');
        return;
      }
      setActiveOrder(body.data);
      showToast(true, '收款二维码与 6 位口令已生成');
    } catch {
      setFormError('无法连接到服务端，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeclarePaid = async () => {
    if (!activeOrder) return;
    setMarkingPaid(true);
    setActionError(null);
    try {
      const resp = await fetch(
        `/api/v1/orders/${encodeURIComponent(activeOrder.orderId)}/mark-paid`,
        { method: 'POST' }
      );
      const body = await resp.json();
      if (!resp.ok || body.code !== 0) {
        const msg = body.msg || '提交付款申报失败';
        setActionError(msg);
        showToast(false, msg);
        return;
      }
      setActiveOrder((prev) => (prev ? { ...prev, status: body.data?.status || 'AWAITING_APPROVAL' } : prev));
      const feedback = body.msg || '已通知站长核对入账，页面将自动更新状态';
      setNotifyFeedback(feedback);
      showToast(true, '已通知站长核对入账');
    } catch {
      const msg = '网络请求失败，请稍后重试';
      setActionError(msg);
      showToast(false, msg);
    } finally {
      setMarkingPaid(false);
    }
  };

  const activeQrSlot = activeOrder
    ? config?.qrSlots?.[activeOrder.channel]
    : config?.qrSlots?.[channel];

  const remainingSec = activeOrder
    ? Math.max(0, Math.ceil((activeOrder.expiresAt - nowMs) / 1000))
    : 0;
  const countdownText = `${String(Math.floor(remainingSec / 60)).padStart(2, '0')}:${String(
    remainingSec % 60
  ).padStart(2, '0')}`;
  const isUrgentCountdown = remainingSec > 0 && remainingSec <= 120;

  const optionalFilledCount = [payerNickName.trim(), payerEmail.trim(), payerMessage.trim()].filter(Boolean).length;

  const activeStep =
    activeOrder?.status === 'PAID'
      ? 3
      : activeOrder?.status === 'AWAITING_APPROVAL'
      ? 2
      : 1;

  if (loadingConfig) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" />
        正在加载收银台配置...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Floating Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 max-w-sm px-4 py-2.5 rounded-xl shadow-lg border text-xs flex items-center gap-2 ${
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

      {/* Intro Context Strip (Standalone Cashier Mode Only) */}
      {!isDirectOrderMode && (
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 pb-3 border-b border-slate-200/80">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              {config?.siteTitle || 'DoloPay 个人收银台'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              个人收款码直连 0% 手续费 · 付款备注 6 位口令，站长通过
              {config?.enabledNotifiers.length ? ` ${config.enabledNotifiers.join(' / ')} ` : ' 后台 '}
              收到通知后一键核销
            </p>
          </div>
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white border border-slate-200 text-xs text-slate-600 whitespace-nowrap shrink-0 self-start md:self-auto">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>{config?.centFloatEnabled ? '分位浮动防冲突 (±0.01)' : '原价 + 6位付款口令'}</span>
          </div>
        </div>
      )}

      {/* Main Layout: Centered Single Column for Direct Order (?orderId=...), 2-Column Split for Standalone */}
      <div className={isDirectOrderMode ? 'max-w-2xl mx-auto w-full' : 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start'}>
        {/* Left 5 Cols: Order Form (Standalone Mode Only) */}
        {!isDirectOrderMode && (
          <section
            aria-label="创建收款订单"
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5 shadow-xs"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">填写付款信息</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                提交后立即生成专属 6 位付款口令与个人收款二维码
              </p>
            </div>

            <form onSubmit={handleCreateOrder} className="space-y-4">
              <div>
                <label htmlFor="cashier-title" className="block text-xs font-medium text-slate-700 mb-1.5">
                  商品或支持项目
                </label>
                <input
                  id="cashier-title"
                  type="text"
                  value={productTitle}
                  onChange={(e) => setProductTitle(e.target.value)}
                  placeholder="例如：软件授权、咖啡赞赏"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/15 focus:border-blue-600 transition-colors"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                  <label htmlFor="cashier-amount" className="text-xs font-medium text-slate-700">
                    支付金额
                  </label>
                  <div className="flex items-center gap-1.5">
                    {QUICK_AMOUNTS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmount(preset)}
                        className={`px-2 py-0.5 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                          amount === preset
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        ¥{preset}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-mono font-bold text-slate-400">
                    ¥
                  </span>
                  <input
                    id="cashier-amount"
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full pl-8 pr-3 py-2.5 text-xl font-mono tabular-nums font-bold bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/15 focus:border-blue-600 transition-colors"
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">选择付款方式</span>
                <div className={`grid gap-2 ${availableChannels.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  {availableChannels.map((ch) => {
                    const meta = CHANNEL_META[ch];
                    const selected = channel === ch;
                    return (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setChannel(ch)}
                        className={`py-2.5 px-3 text-sm font-medium rounded-lg border transition-all whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-2 ${
                          selected
                            ? `${meta.softBg} ${meta.border} ${meta.accentText} ring-1 ring-inset ring-current/15`
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className={`w-2 h-2 rounded-full shrink-0 ${CHANNEL_DOT[ch]}`} />
                        <span>{meta.shortName}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Collapsible Optional Payer Info */}
              <div className="border border-slate-200/80 rounded-lg bg-slate-50/50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowOptionalFields((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <span>选填信息（称呼 / 回执邮箱 / 留言）</span>
                    {optionalFilledCount > 0 && (
                      <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                        已填 {optionalFilledCount} 项
                      </span>
                    )}
                  </span>
                  {showOptionalFields ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </button>

                {showOptionalFields && (
                  <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-slate-200/70">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="cashier-nick" className="block text-[11px] font-medium text-slate-600 mb-1">
                          您的称呼
                        </label>
                        <input
                          id="cashier-nick"
                          type="text"
                          value={payerNickName}
                          onChange={(e) => setPayerNickName(e.target.value)}
                          placeholder="方便站长核对"
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                      </div>
                      <div>
                        <label htmlFor="cashier-email" className="block text-[11px] font-medium text-slate-600 mb-1">
                          通知邮箱
                        </label>
                        <input
                          id="cashier-email"
                          type="email"
                          value={payerEmail}
                          onChange={(e) => setPayerEmail(e.target.value)}
                          placeholder="接收确认回执"
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="cashier-msg" className="block text-[11px] font-medium text-slate-600 mb-1">
                        备注说明
                      </label>
                      <input
                        id="cashier-msg"
                        type="text"
                        value={payerMessage}
                        onChange={(e) => setPayerMessage(e.target.value)}
                        placeholder="例如：GitHub 账号、订单备注"
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>
                )}
              </div>

              {formError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors shadow-xs cursor-pointer"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {submitting ? '正在生成...' : '生成收款二维码'}
              </button>
            </form>
          </section>
        )}

        {/* Active Payment QR Desk */}
        <section
          aria-label="扫码付款台"
          className={`${isDirectOrderMode ? '' : 'lg:col-span-7 '}bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs`}
        >
          {/* Subtle top channel color bar when an active order is displayed */}
          {activeOrder && (activeOrder.status === 'PENDING_PAYMENT' || activeOrder.status === 'AWAITING_APPROVAL') && (
            <div className={`h-1 w-full ${CHANNEL_BAR[activeOrder.channel]}`} />
          )}

          <div className="p-6">
            {loadingOrder ? (
              <div className="py-14 flex flex-col items-center justify-center gap-2.5 text-sm text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                <span>正在加载订单信息...</span>
              </div>
            ) : isDirectOrderMode && !activeOrder ? (
              <div className="py-12 flex flex-col items-center text-center space-y-4 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                  <XCircle className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-slate-900">无法加载收款订单</h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {orderLoadError || '未找到该收款订单，请返回原页面重新发起支付。'}
                  </p>
                </div>
                {initialOrderId && (
                  <div className="px-3 py-1 rounded-md bg-slate-50 border border-slate-200 text-xs font-mono text-slate-500">
                    订单号 {initialOrderId}
                  </div>
                )}
              </div>
            ) : !activeOrder ? (
              <div className="py-10 flex flex-col items-center text-center max-w-md mx-auto space-y-4">
                {activeQrSlot?.hasImage && activeQrSlot.imageUrl ? (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                    <img
                      src={activeQrSlot.imageUrl}
                      alt={`${CHANNEL_META[channel].shortName}收款码预览`}
                      referrerPolicy="no-referrer"
                      className="w-44 h-44 object-contain rounded-lg bg-white"
                    />
                  </div>
                ) : (
                  <div className="w-44 h-44 rounded-xl border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center p-4 text-slate-500">
                    <ImageOff className="w-7 h-7 text-slate-400 mb-2" />
                    <span className="text-xs font-medium text-slate-700">尚未配置个人收款码</span>
                    <span className="text-[11px] text-slate-500 mt-1">
                      上传图片或放入 public/qrcodes/
                    </span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold text-slate-900">
                    确认左侧金额后，点击「生成收款二维码」
                  </h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    系统会生成专属 6 位付款口令。付款后点击「我已支付」，站长将在手机端收到审批通知，确认后本页实时同步入账状态。
                  </p>
                </div>

                {/* Compact 3-step flow preview */}
                <div className="w-full grid grid-cols-3 gap-2 pt-1 text-[11px] text-slate-600">
                  <div className="px-2 py-2 rounded-lg bg-slate-50 border border-slate-100">
                    <span className="font-mono font-bold text-slate-900">01</span> 扫码转账
                  </div>
                  <div className="px-2 py-2 rounded-lg bg-slate-50 border border-slate-100">
                    <span className="font-mono font-bold text-slate-900">02</span> 备注口令
                  </div>
                  <div className="px-2 py-2 rounded-lg bg-slate-50 border border-slate-100">
                    <span className="font-mono font-bold text-slate-900">03</span> 实时入账
                  </div>
                </div>

                {!activeQrSlot?.hasImage && (
                  <button
                    type="button"
                    onClick={onNavigateToQrSetup}
                    className="px-4 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
                  >
                    前往「收款码配置」上传我的收款码
                  </button>
                )}
              </div>
            ) : activeOrder.status === 'PAID' ? (
              <div className="py-10 flex flex-col items-center text-center space-y-4 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center ring-4 ring-emerald-50/70">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-slate-900">收款已确认入账</h2>
                  <p className="text-sm text-slate-600">{activeOrder.productTitle}</p>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-emerald-700">
                  ¥{activeOrder.actualAmountYuan}
                </div>
                <div className="w-full p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">订单号</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(activeOrder.orderId, 'paid-order', '订单号')}
                      className="font-mono text-slate-800 hover:text-blue-600 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{activeOrder.orderId}</span>
                      {copiedKey === 'paid-order' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3 text-slate-400" />}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">支付渠道</span>
                    <span className="font-medium text-slate-800">{CHANNEL_META[activeOrder.channel].shortName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">付款口令</span>
                    <span className="font-mono font-semibold text-slate-800">{activeOrder.remarkCode}</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-1">
                  {activeOrder.returnUrl && /^https?:\/\//i.test(activeOrder.returnUrl) && (
                    <a
                      href={activeOrder.returnUrl}
                      rel="noopener noreferrer"
                      className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
                    >
                      返回商户页面
                    </a>
                  )}
                  {!isDirectOrderMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveOrder(null);
                        setNotifyFeedback(null);
                        setActionError(null);
                      }}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
                    >
                      发起新收款
                    </button>
                  )}
                </div>
              </div>
            ) : activeOrder.status === 'REJECTED' || activeOrder.status === 'EXPIRED' ? (
              <div className="py-10 flex flex-col items-center text-center space-y-4 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center ring-4 ring-rose-50/70">
                  <XCircle className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-slate-900">
                    {activeOrder.status === 'REJECTED' ? '付款申报未通过核验' : '收款单已超时关闭'}
                  </h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {activeOrder.status === 'REJECTED'
                      ? '站长未在账单中查找到对应入账，如已扣款请联系站长核实订单号。'
                      : '请在有效期内完成扫码，或重新发起收款单。'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(activeOrder.orderId, 'closed-order', '订单号')}
                  className="px-3 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-xs font-mono text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>订单号 {activeOrder.orderId}</span>
                  {copiedKey === 'closed-order' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3 text-slate-400" />}
                </button>
                {isDirectOrderMode ? (
                  activeOrder.returnUrl && /^https?:\/\//i.test(activeOrder.returnUrl) ? (
                    <a
                      href={activeOrder.returnUrl}
                      rel="noopener noreferrer"
                      className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
                    >
                      返回商户页面
                    </a>
                  ) : (
                    <p className="text-xs text-slate-400">请返回原商户页面重新发起支付</p>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveOrder(null);
                      setNotifyFeedback(null);
                      setActionError(null);
                    }}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    重新创建收款单
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-5">
                {/* Order Header */}
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-4 border-b border-slate-100">
                  <div className="min-w-0">
                    <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${CHANNEL_META[activeOrder.channel].softBg} ${CHANNEL_META[activeOrder.channel].border} ${CHANNEL_META[activeOrder.channel].accentText}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${CHANNEL_DOT[activeOrder.channel]}`} />
                        {CHANNEL_META[activeOrder.channel].name}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(activeOrder.orderId, 'orderId', '订单号')}
                        className="font-mono text-slate-500 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
                        title="点击复制订单号"
                      >
                        <span>{activeOrder.orderId}</span>
                        {copiedKey === 'orderId' ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-400" />
                        )}
                      </button>
                    </div>
                    <h2 className="text-base font-bold text-slate-900 mt-1.5 truncate">
                      {activeOrder.productTitle}
                    </h2>
                  </div>

                  <div
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono tabular-nums border shrink-0 self-start ${
                      isUrgentCountdown
                        ? 'bg-rose-50 border-rose-200 text-rose-700 font-semibold'
                        : 'bg-slate-50 border-slate-200 text-slate-600'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5" />
                    <span>剩余 {countdownText}</span>
                  </div>
                </div>

                {/* Compact 3-Step Indicator */}
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  {[
                    { step: 1, label: '扫码转账' },
                    { step: 2, label: '备注口令并申报' },
                    { step: 3, label: '核销入账' },
                  ].map((s) => {
                    const reached = activeStep >= s.step;
                    const current = activeStep === s.step;
                    return (
                      <div
                        key={s.step}
                        className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 ${
                          current
                            ? 'bg-blue-50/70 border-blue-200 text-blue-800 font-semibold'
                            : reached
                            ? 'bg-emerald-50/60 border-emerald-200 text-emerald-800'
                            : 'bg-slate-50 border-slate-100 text-slate-400'
                        }`}
                      >
                        <span className="font-mono text-[10px]">0{s.step}</span>
                        <span className="truncate">{s.label}</span>
                      </div>
                    );
                  })}
                </div>

                {/* QR Image + Key Payment Info */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                  <div className="md:col-span-5 flex flex-col items-center">
                    {activeQrSlot?.hasImage && activeQrSlot.imageUrl ? (
                      <>
                        <div className="p-3 bg-white border border-slate-200 rounded-2xl shadow-xs">
                          <img
                            src={activeQrSlot.imageUrl}
                            alt={`${CHANNEL_META[activeOrder.channel].shortName}收款二维码`}
                            referrerPolicy="no-referrer"
                            className="w-52 h-52 object-contain rounded-lg"
                          />
                        </div>
                        <a
                          href={activeQrSlot.imageUrl}
                          download={`dolopay-${activeOrder.channel}-qrcode.png`}
                          className="mt-3 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          保存收款码（相册扫码用）
                        </a>
                      </>
                    ) : (
                      <div className="w-52 h-52 rounded-2xl border border-dashed border-amber-300 bg-amber-50/50 flex flex-col items-center justify-center p-4 text-center space-y-2">
                        <ImageOff className="w-7 h-7 text-amber-600" />
                        <div className="text-xs font-semibold text-amber-900">未上传个人收款码图片</div>
                        <p className="text-[11px] text-amber-800 leading-relaxed">
                          请在管理后台「收款码配置」上传原图，或放入{' '}
                          <span className="font-mono">{CHANNEL_META[activeOrder.channel].staticFileHint}</span>
                        </p>
                        {!isDirectOrderMode && (
                          <button
                            type="button"
                            onClick={onNavigateToQrSetup}
                            className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
                          >
                            立即配置收款码
                          </button>
                        )}
                      </div>
                    )}
                    <p className="text-xs text-slate-600 mt-2.5 text-center font-medium">
                      {CHANNEL_META[activeOrder.channel].appHint}
                    </p>
                    {activeQrSlot?.accountMask && (
                      <p className="text-[11px] text-slate-400 mt-0.5 text-center">
                        收款方：{activeQrSlot.accountMask}
                      </p>
                    )}
                  </div>

                  <div className="md:col-span-7 space-y-4">
                    {/* Amount Row */}
                    <div className="pb-3.5 border-b border-slate-100">
                      <div className="text-xs text-slate-500">请支付准确金额</div>
                      <div className="mt-1 flex items-baseline gap-2.5 flex-wrap">
                        <span className="text-3xl font-bold font-mono tabular-nums text-slate-900 tracking-tight">
                          ¥{activeOrder.actualAmountYuan}
                        </span>
                        {activeOrder.actualAmountYuan !== activeOrder.nominalAmountYuan && (
                          <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-800 font-medium">
                            原价 ¥{activeOrder.nominalAmountYuan} · 防冲突微调
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopy(activeOrder.actualAmountYuan, 'amount', '付款金额')}
                          className="ml-auto px-2.5 py-1 rounded-md text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                        >
                          {copiedKey === 'amount' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'amount' ? '已复制' : '复制金额'}
                        </button>
                      </div>
                    </div>

                    {/* 6-Digit Remark Code */}
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-700">
                          付款备注口令（转账时请填在备注栏）
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopy(activeOrder.remarkCode, 'remark', '6 位口令')}
                          className="px-2.5 py-1 rounded-md text-xs font-semibold text-blue-700 bg-white hover:bg-blue-50 border border-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                        >
                          {copiedKey === 'remark' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'remark' ? '已复制' : '复制口令'}
                        </button>
                      </div>
                      <div className="text-2xl font-bold font-mono tabular-nums tracking-[0.22em] text-slate-900 select-all">
                        {activeOrder.remarkCode}
                      </div>
                      <p className="text-xs text-slate-500 leading-relaxed">
                        {activeQrSlot?.paymentTip || '付款后点击下方「我已支付」通知站长核对入账'}
                      </p>
                    </div>

                    {/* Action Area */}
                    {actionError && (
                      <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{actionError}</span>
                      </div>
                    )}

                    {activeOrder.status === 'PENDING_PAYMENT' ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={markingPaid}
                          onClick={handleDeclarePaid}
                          className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors shadow-xs cursor-pointer"
                        >
                          {markingPaid ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Send className="w-4 h-4" />
                          )}
                          {markingPaid ? '正在通知站长...' : '我已完成付款'}
                        </button>
                        {!isDirectOrderMode && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveOrder(null);
                              setActionError(null);
                            }}
                            className="w-full py-2 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            取消并返回修改金额
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="p-3.5 bg-amber-50/80 border border-amber-200 rounded-xl space-y-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-700 shrink-0" />
                          <span>已提交付款申报，等待站长一键核销中...</span>
                        </div>
                        <p className="text-xs text-amber-800 leading-relaxed">
                          {notifyFeedback ||
                            (liveMode === 'sse'
                              ? '已建立实时推送连接，站长在手机点击确认后将秒级同步，无需手动刷新。'
                              : '站长在手机点击审批确认后，本页每 3 秒自动同步状态，无需手动刷新。')}
                        </p>
                        <button
                          type="button"
                          disabled={markingPaid}
                          onClick={handleDeclarePaid}
                          className="text-xs font-semibold text-amber-900 hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {markingPaid ? '正在重新提醒...' : '长时间未收到回应？重新提醒站长'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
