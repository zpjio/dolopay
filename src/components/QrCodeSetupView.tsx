/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FolderOpen,
  ImageOff,
  Loader2,
  Maximize2,
  QrCode,
  Save,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type { PaymentChannel } from '../shared/types';
import { CHANNEL_META } from '../shared/constants';
import type { AdminStatePayload, QrSlotWithImage } from '../types/api';

function buildSampleQrPngDataUrl(channel: PaymentChannel): string {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const colorMap: Record<PaymentChannel, string> = {
    alipay: '#1677ff',
    wechat: '#07c160',
    unionpay: '#e11d48',
  };
  const brandColor = colorMap[channel];

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 320, 320);

  ctx.strokeStyle = brandColor;
  ctx.lineWidth = 10;
  ctx.strokeRect(14, 14, 292, 292);

  // Draw deterministic QR-like finder patterns
  const drawFinder = (x: number, y: number) => {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(x, y, 56, 56);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + 8, y + 8, 40, 40);
    ctx.fillStyle = brandColor;
    ctx.fillRect(x + 16, y + 16, 24, 24);
  };
  drawFinder(36, 36);
  drawFinder(228, 36);
  drawFinder(36, 228);

  // Draw center matrix cells
  ctx.fillStyle = '#0f172a';
  for (let r = 0; r < 15; r++) {
    for (let c = 0; c < 15; c++) {
      const inTopLeft = r < 5 && c < 5;
      const inTopRight = r < 5 && c > 9;
      const inBottomLeft = r > 9 && c < 5;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      if (((r * 17 + c * 31 + channel.length * 7) % 3) !== 0) {
        ctx.fillRect(40 + c * 16, 40 + r * 16, 12, 12);
      }
    }
  }

  // Center badge
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(112, 134, 96, 52);
  ctx.strokeStyle = brandColor;
  ctx.lineWidth = 3;
  ctx.strokeRect(112, 134, 96, 52);
  ctx.fillStyle = brandColor;
  ctx.font = 'bold 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(CHANNEL_META[channel].shortName, 160, 157);
  ctx.fillStyle = '#475569';
  ctx.font = '11px sans-serif';
  ctx.fillText('演示测试收款码', 160, 175);

  return canvas.toDataURL('image/png');
}

const CHANNEL_ACCENT_BAR: Record<PaymentChannel, string> = {
  alipay: 'bg-blue-600',
  wechat: 'bg-emerald-600',
  unionpay: 'bg-rose-600',
};

interface QrCodeSetupViewProps {
  adminState: AdminStatePayload;
  onUploadQrImage: (channel: PaymentChannel, dataUrl: string) => Promise<{ ok: boolean; msg: string }>;
  onDeleteQrImage: (channel: PaymentChannel) => Promise<{ ok: boolean; msg: string }>;
  onUpdateQrMeta: (
    channel: PaymentChannel,
    patch: { enabled?: boolean; displayName?: string; accountMask?: string; paymentTip?: string }
  ) => Promise<{ ok: boolean; msg: string }>;
  onNavigateToPlugins: () => void;
}

export const QrCodeSetupView: React.FC<QrCodeSetupViewProps> = ({
  adminState,
  onUploadQrImage,
  onDeleteQrImage,
  onUpdateQrMeta,
  onNavigateToPlugins,
}) => {
  const visibleChannels: PaymentChannel[] = adminState.settings.plugins.unionpay
    ? ['alipay', 'wechat', 'unionpay']
    : ['alipay', 'wechat'];

  const configuredCount = visibleChannels.filter((ch) => adminState.qrSlots[ch]?.hasImage).length;

  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewModal, setPreviewModal] = useState<{ title: string; imageUrl: string; accountMask?: string } | null>(
    null
  );

  const showToast = (ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  return (
    <div className="space-y-6">
      {/* Floating Toast */}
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

      {/* Zoom Preview Modal for Test-Scanning */}
      {previewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewModal.title}
          onClick={() => setPreviewModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl p-6 max-w-sm w-full space-y-4 text-center"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">{previewModal.title} · 扫码预览</h3>
              <button
                type="button"
                aria-label="关闭预览"
                onClick={() => setPreviewModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl inline-block">
              <img
                src={previewModal.imageUrl}
                alt={previewModal.title}
                referrerPolicy="no-referrer"
                className="w-64 h-64 object-contain bg-white rounded-lg"
              />
            </div>
            <p className="text-xs text-slate-500">
              {previewModal.accountMask
                ? `收款方：${previewModal.accountMask} · 可直接用手机扫码测试识别`
                : '可直接用手机扫码验证清晰度与收款账户是否正确'}
            </p>
          </div>
        </div>
      )}

      {/* Header + Out-of-the-Box Guidance */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-xs">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-base font-bold text-slate-900">个人收款码配置</h1>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                configuredCount === visibleChannels.length
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              已就绪 {configuredCount} / {visibleChannels.length} 个渠道
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            支持拖拽或点击上传支付宝 / 微信收款码原图（实时持久化保存），也可直接将图片放入{' '}
            <span className="font-mono text-slate-900">public/qrcodes/</span> 目录自动读取。
          </p>
        </div>
        {!adminState.settings.plugins.unionpay && (
          <button
            type="button"
            onClick={onNavigateToPlugins}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer self-start lg:self-auto transition-colors"
          >
            需要云闪付？去扩展中心开启
          </button>
        )}
      </section>

      {/* Channel Cards Grid */}
      <div
        className={`grid grid-cols-1 gap-6 ${
          visibleChannels.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2'
        }`}
      >
        {visibleChannels.map((ch) => (
          <QrChannelCard
            key={ch}
            slot={adminState.qrSlots[ch]}
            onUploadQrImage={onUploadQrImage}
            onDeleteQrImage={onDeleteQrImage}
            onUpdateQrMeta={onUpdateQrMeta}
            onToast={showToast}
            onPreview={(title, imageUrl, accountMask) =>
              setPreviewModal({ title, imageUrl, accountMask })
            }
          />
        ))}
      </div>
    </div>
  );
};

interface QrChannelCardProps {
  slot: QrSlotWithImage;
  onUploadQrImage: (channel: PaymentChannel, dataUrl: string) => Promise<{ ok: boolean; msg: string }>;
  onDeleteQrImage: (channel: PaymentChannel) => Promise<{ ok: boolean; msg: string }>;
  onUpdateQrMeta: (
    channel: PaymentChannel,
    patch: { enabled?: boolean; displayName?: string; accountMask?: string; paymentTip?: string }
  ) => Promise<{ ok: boolean; msg: string }>;
  onToast: (ok: boolean, text: string) => void;
  onPreview: (title: string, imageUrl: string, accountMask?: string) => void;
}

const QrChannelCard: React.FC<QrChannelCardProps> = ({
  slot,
  onUploadQrImage,
  onDeleteQrImage,
  onUpdateQrMeta,
  onToast,
  onPreview,
}) => {
  const meta = CHANNEL_META[slot.channel];
  const [enabled, setEnabled] = useState(slot.enabled);
  const [accountMask, setAccountMask] = useState(slot.accountMask);
  const [paymentTip, setPaymentTip] = useState(slot.paymentTip);
  const [togglingEnabled, setTogglingEnabled] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    setEnabled(slot.enabled);
    setAccountMask(slot.accountMask);
    setPaymentTip(slot.paymentTip);
  }, [slot.enabled, slot.accountMask, slot.paymentTip]);

  const isDirty = accountMask !== slot.accountMask || paymentTip !== slot.paymentTip;

  const handleToggleEnabled = async () => {
    if (togglingEnabled) return;
    const prev = enabled;
    const next = !prev;
    setEnabled(next);
    setTogglingEnabled(true);
    try {
      const res = await onUpdateQrMeta(slot.channel, { enabled: next });
      if (!res.ok) {
        setEnabled(prev);
        onToast(false, res.msg || `切换${meta.shortName}状态失败`);
        return;
      }
      onToast(true, next ? `已在收银台启用${meta.shortName}` : `已在收银台停用${meta.shortName}`);
    } catch {
      setEnabled(prev);
      onToast(false, '网络异常，切换状态失败');
    } finally {
      setTogglingEnabled(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      onToast(false, '仅支持 PNG、JPG 或 WebP 格式图片');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      onToast(false, '图片大小不能超过 2MB');
      return;
    }
    setUploading(true);
    setConfirmClear(false);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      const res = await onUploadQrImage(slot.channel, dataUrl);
      onToast(res.ok, res.msg);
    } catch (err) {
      onToast(false, err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const handleGenerateSampleQr = async () => {
    const dataUrl = buildSampleQrPngDataUrl(slot.channel);
    if (!dataUrl) return;
    setUploading(true);
    try {
      const res = await onUploadQrImage(slot.channel, dataUrl);
      onToast(
        res.ok,
        res.ok ? `已生成 ${meta.shortName} 体验测试码（上线前请替换为真实收款码）` : res.msg
      );
    } catch {
      onToast(false, '生成测试码失败');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await onUpdateQrMeta(slot.channel, {
        enabled,
        accountMask,
        paymentTip,
      });
      onToast(res.ok, res.msg);
    } catch {
      onToast(false, '保存失败，请检查网络连接');
    } finally {
      setSaving(false);
    }
  };

  const handleResetUploaded = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 3500);
      return;
    }
    setUploading(true);
    setConfirmClear(false);
    try {
      const res = await onDeleteQrImage(slot.channel);
      onToast(res.ok, res.msg);
    } catch {
      onToast(false, '清除失败，请稍后重试');
    } finally {
      setUploading(false);
    }
  };

  const sourceBadge =
    slot.imageSource === 'uploaded'
      ? { text: '后台上传原图', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
      : slot.imageSource === 'static'
      ? { text: '静态目录图', cls: 'bg-blue-50 text-blue-700 border-blue-200' }
      : { text: '未配置图片', cls: 'bg-slate-100 text-slate-500 border-slate-200' };

  return (
    <section
      aria-label={meta.name}
      className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs flex flex-col"
    >
      {/* Channel brand color top accent */}
      <div className={`h-1 w-full ${enabled ? CHANNEL_ACCENT_BAR[slot.channel] : 'bg-slate-200'}`} />

      <div className="p-6 space-y-5 flex-1 flex flex-col">
        {/* Card Header */}
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-900">{meta.name}</h2>
              <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${sourceBadge.cls}`}>
                {sourceBadge.text}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 truncate">
              {slot.imageSource === 'uploaded'
                ? '已安全持久化至 .data/qrcodes'
                : slot.imageSource === 'static'
                ? `正在读取 ${meta.staticFileHint}`
                : '请上传收款码原图或放入静态目录'}
            </p>
          </div>

          {/* Real Toggle Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={`收银台启用${meta.shortName}`}
            disabled={togglingEnabled}
            onClick={() => void handleToggleEnabled()}
            className="inline-flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-60"
          >
            <span className="text-xs font-medium text-slate-600">{enabled ? '已启用' : '已停用'}</span>
            <span
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                enabled ? 'bg-blue-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  enabled ? 'translate-x-4.5' : 'translate-x-1'
                }`}
              />
            </span>
          </button>
        </div>

        {/* Drag & Drop Preview + Upload Controls */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            void handleFileChange(file);
          }}
          className={`flex flex-col sm:flex-row items-center gap-5 p-3.5 rounded-xl border transition-colors ${
            isDragging
              ? 'border-blue-500 bg-blue-50/50 border-dashed'
              : 'border-slate-100 bg-slate-50/50'
          }`}
        >
          <div className="relative group w-40 h-40 shrink-0 rounded-xl border border-slate-200 bg-white flex items-center justify-center overflow-hidden p-2">
            {slot.hasImage && slot.imageUrl ? (
              <>
                <img
                  src={slot.imageUrl}
                  alt={`${meta.shortName}个人收款码`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain rounded-lg"
                />
                <button
                  type="button"
                  onClick={() => onPreview(meta.name, slot.imageUrl!, accountMask)}
                  title="放大扫码测试"
                  className="absolute inset-0 bg-slate-900/0 group-hover:bg-slate-900/40 text-white opacity-0 group-hover:opacity-100 transition-all flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
                >
                  <Maximize2 className="w-4 h-4" />
                  放大测试
                </button>
              </>
            ) : (
              <div className="text-center px-2 text-slate-400">
                <ImageOff className="w-6 h-6 mx-auto mb-1.5" />
                <div className="text-[11px] font-medium text-slate-600">
                  {isDragging ? '松开即可上传' : '拖入或点击上传'}
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 w-full space-y-2">
            <label className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer">
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              {uploading ? '正在上传...' : slot.hasImage ? '更换收款码原图' : '上传个人收款码原图'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  void handleFileChange(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>

            {!slot.hasImage && (
              <button
                type="button"
                disabled={uploading}
                onClick={handleGenerateSampleQr}
                className="w-full py-2 px-3 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-medium rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <QrCode className="w-3.5 h-3.5 text-slate-500" />
                生成体验样张码（本地联调用）
              </button>
            )}

            {slot.imageSource === 'uploaded' && (
              <button
                type="button"
                disabled={uploading}
                onClick={handleResetUploaded}
                className={`w-full py-2 px-3 text-xs font-medium rounded-lg border inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  confirmClear
                    ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700'
                    : 'bg-white hover:bg-rose-50 text-rose-600 border-rose-200'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                {confirmClear ? '再次点击确认清除上传图' : '清除上传图（回退静态目录）'}
              </button>
            )}

            <div className="text-[11px] text-slate-500 flex items-start gap-1.5 leading-relaxed pt-0.5">
              <FolderOpen className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
              <span>
                静态路径 <span className="font-mono text-slate-700">{meta.staticFileHint}</span> · PNG/JPG/WebP ≤ 2MB
              </span>
            </div>
          </div>
        </div>

        {/* Receiver Metadata Form */}
        <form onSubmit={handleSaveMeta} className="space-y-3 pt-2 border-t border-slate-100 mt-auto">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              收款实名脱敏提示（展示在二维码下方）
            </label>
            <input
              type="text"
              value={accountMask}
              onChange={(e) => setAccountMask(e.target.value)}
              placeholder="例如：张*明 (138****6920)"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/15 focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">买家付款提示语</label>
            <input
              type="text"
              value={paymentTip}
              onChange={(e) => setPaymentTip(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/15 focus:border-blue-600"
            />
          </div>

          <button
            type="submit"
            disabled={saving || !isDirty}
            className="w-full py-2 px-4 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-100 disabled:text-slate-400 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {saving ? '保存中...' : isDirty ? '保存文案修改' : '文案已同步'}
          </button>
        </form>
      </div>
    </section>
  );
};
