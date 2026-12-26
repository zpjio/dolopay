/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import fs from 'fs';
import {
  calculateDashboardMetrics,
  centsToYuan,
  checkSlidingWindowRateLimit,
  signAdminSessionToken,
  verifyAdminSessionToken,
  type ApprovalNotifierId,
  type ConnectedApp,
  type DoloPayOrder,
  type FloatStrategy,
  type GatewaySettings,
  type IntegrationProtocol,
  type PaymentChannel,
} from '../../core/dolopayEngine';
import {
  OPTIONAL_PLUGIN_REGISTRY,
  resolvePluginStates,
  type PluginStates,
} from '../../core/pluginRegistry';
import { CHANNEL_META } from '../../shared/constants';
import type { GatewayContext } from '../context';
import {
  closeCachedEmailTransporter,
  dispatchMerchantWebhook,
  sendSingleTestNotification,
} from '../notifiers';
import {
  generateSecureSecret,
  hashAdminPassword,
  mergeSecretField,
  parseAndValidateQrImageDataUrl,
  resolveConfinedPath,
  sanitizeConnectedAppsForAdmin,
  sanitizeSettingsForAdmin,
  validateSafeHttpUrl,
  validateSafeOutboundUrl,
  validateSafeSmtpHost,
  verifyAdminPasswordHash,
} from '../security';
import { broadcastOrderStatus } from '../sseHub';

const ADMIN_STATE_MAX_RECENT_ORDERS = 500;

export function createAdminRoutes(ctx: GatewayContext): Router {
  const router = Router();

  // Prevent browser or CDN/proxy caching of admin state & mutations
  router.use('/api/v1/admin', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const resolveAuthMode = (): 'ENV_PASSWORD' | 'CLAIMED_HASH' | 'NEEDS_BOOTSTRAP' => {
    if (process.env.DOLOPAY_ADMIN_PASSWORD?.trim()) return 'ENV_PASSWORD';
    return ctx.adminPasswordHash ? 'CLAIMED_HASH' : 'NEEDS_BOOTSTRAP';
  };

  // Admin Authentication Status
  router.get(['/api/v1/admin/auth-status', '/api/v1/admin/auth/status'], (req, res) => {
    const token = ctx.extractAdminToken(req);
    const mode = resolveAuthMode();
    const authenticated =
      Boolean(ctx.adminPasswordHash) &&
      verifyAdminSessionToken(token, 'dolopay_admin', ctx.sessionSecret, Date.now());
    if (authenticated) {
      ctx.recordTrustedAdminOriginFromRequest(req);
    }
    res.json({
      code: 0,
      data: {
        mode,
        initialized: Boolean(ctx.adminPasswordHash),
        authenticated,
      },
    });
  });

  // First-time Admin Password Bootstrap
  router.post(['/api/v1/admin/bootstrap', '/api/v1/admin/auth/bootstrap'], (req, res) => {
    const nowMsBoot = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipLoginRateLimitBuckets,
      clientIp,
      limitPerMinute: 5,
      nowMs: nowMsBoot,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `操作过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }
    if (ctx.adminPasswordHash) {
      return res.status(400).json({
        code: 400,
        msg: '管理员密码已初始化，请直接登录',
      });
    }
    const password = String(req.body?.password || '').trim();
    if (password.length < 10) {
      return res.status(400).json({
        code: 400,
        msg: '请设置至少 10 位的管理后台密码',
      });
    }
    ctx.adminPasswordHash = hashAdminPassword(password);
    ctx.markCoreDirty();
    ctx.recordTrustedAdminOriginFromRequest(req);
    ctx.appendAuditLog('INFO', 'ADMIN_BOOTSTRAPPED', clientIp, '完成首次管理后台密码初始化');
    void ctx.saveState();

    const nowMs = Date.now();
    const token = signAdminSessionToken('dolopay_admin', nowMs, nowMs + 12 * 3600_000, ctx.sessionSecret);
    return res.json({
      code: 0,
      msg: '管理员密码设置成功',
      data: { token, expiresAt: nowMs + 12 * 3600_000 },
    });
  });

  // Admin Login
  router.post(['/api/v1/admin/login', '/api/v1/admin/auth/login'], (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);

    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipLoginRateLimitBuckets,
      clientIp,
      limitPerMinute: 10,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `登录尝试过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    if (!ctx.adminPasswordHash) {
      return res.status(400).json({
        code: 400,
        errorCode: 'ADMIN_NOT_INITIALIZED',
        msg: '请先设置初始管理员密码',
      });
    }

    const password = String(req.body?.password || '');
    if (!verifyAdminPasswordHash(password, ctx.adminPasswordHash)) {
      ctx.appendAuditLog('WARN', 'ADMIN_LOGIN_FAILED', clientIp, '管理后台登录密码验证失败');
      void ctx.saveState();
      return res.status(401).json({
        code: 401,
        msg: '管理员密码不正确',
      });
    }

    ctx.recordTrustedAdminOriginFromRequest(req);
    const token = signAdminSessionToken('dolopay_admin', nowMs, nowMs + 12 * 3600_000, ctx.sessionSecret);
    ctx.appendAuditLog('INFO', 'ADMIN_LOGIN_SUCCESS', clientIp, '管理员登录后台成功');
    void ctx.saveState();

    return res.json({
      code: 0,
      msg: '登录成功',
      data: { token, expiresAt: nowMs + 12 * 3600_000 },
    });
  });

  // Admin Change Password (rotates sessionSecret to invalidate all old sessions)
  router.post('/api/v1/admin/change-password', ctx.requireAdminAuth, (req, res) => {
    if (process.env.DOLOPAY_ADMIN_PASSWORD?.trim()) {
      return res.status(400).json({
        code: 400,
        errorCode: 'ENV_PASSWORD_MANAGED',
        msg: '当前管理员口令由环境变量 DOLOPAY_ADMIN_PASSWORD 托管，请直接修改 .env 或容器环境变量后重启服务',
      });
    }

    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '').trim();

    if (!ctx.adminPasswordHash || !verifyAdminPasswordHash(currentPassword, ctx.adminPasswordHash)) {
      return res.status(401).json({ code: 401, msg: '当前管理员口令不正确' });
    }
    if (newPassword.length < 10) {
      return res.status(400).json({ code: 400, msg: '新口令长度不能少于 10 位' });
    }

    ctx.adminPasswordHash = hashAdminPassword(newPassword);
    ctx.sessionSecret = generateSecureSecret('dpsess', 24);
    ctx.markCoreDirty();
    ctx.appendAuditLog('INFO', 'ADMIN_PASSWORD_CHANGED', clientIp, '管理员已修改后台口令并吊销旧会话');
    void ctx.saveState();

    const freshToken = signAdminSessionToken('dolopay_admin', nowMs, nowMs + 12 * 3600_000, ctx.sessionSecret);
    return res.json({
      code: 0,
      msg: '管理员口令已更新，所有旧会话已自动失效',
      data: { token: freshToken, expiresAt: nowMs + 12 * 3600_000 },
    });
  });

  // Admin State Snapshot (secrets masked; orders bounded to all active + recent 500 to prevent payload bloat)
  router.get('/api/v1/admin/state', ctx.requireAdminAuth, (_req, res) => {
    const nowMs = Date.now();
    ctx.runMaintenanceSweep(nowMs);

    const resolvedPlugins = resolvePluginStates(
      ctx.settings.plugins,
      process.env.DOLOPAY_ENABLED_PLUGINS,
      process.env.DOLOPAY_DISABLED_PLUGINS
    );
    ctx.settings.plugins = resolvedPlugins.states;

    const baseUrl = ctx.resolveTrustedPublicBaseUrl();

    // Include recent 500 orders plus any older still-active pending/awaiting orders
    const recentSlice = ctx.orders.slice(0, ADMIN_STATE_MAX_RECENT_ORDERS);
    const seenIds = new Set(recentSlice.map((o) => o.id));
    const olderActive = ctx.orders
      .slice(ADMIN_STATE_MAX_RECENT_ORDERS)
      .filter(
        (o) =>
          (o.status === 'PENDING_PAYMENT' || o.status === 'AWAITING_APPROVAL') && !seenIds.has(o.id)
      );
    const boundedOrders = [...recentSlice, ...olderActive];

    res.json({
      code: 0,
      data: {
        settings: sanitizeSettingsForAdmin(ctx.settings),
        detectedBaseUrl: baseUrl,
        storageBackend: ctx.store.backend,
        authMode: resolveAuthMode(),
        pluginRegistry: OPTIONAL_PLUGIN_REGISTRY,
        lockedDisabledPlugins: resolvedPlugins.lockedDisabled,
        lockedEnabledPlugins: resolvedPlugins.lockedEnabled,
        qrSlots: ctx.buildQrSlotsStatusForClient(),
        connectedApps: sanitizeConnectedAppsForAdmin(ctx.connectedApps),
        orders: boundedOrders.map((o) => ({
          ...o,
          approvalUrl: ctx.buildOrderApprovalUrl(baseUrl, o),
        })),
        totalOrdersCount: ctx.orders.length,
        metrics: calculateDashboardMetrics(ctx.orders, nowMs),
        securityAuditLogs: ctx.securityAuditLogs.slice(0, 60),
      },
    });
  });

  // Server-side Paginated & Filterable Admin Orders API
  router.get('/api/v1/admin/orders', ctx.requireAdminAuth, (req, res) => {
    const nowMs = Date.now();
    ctx.runMaintenanceSweep(nowMs);

    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const pageSize = Math.min(
      200,
      Math.max(1, Number.parseInt(String(req.query.pageSize || '50'), 10) || 50)
    );
    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    const channelFilter = String(req.query.channel || '').trim().toLowerCase();
    const q = String(req.query.q || '').trim().toLowerCase();

    let filtered = ctx.orders;
    if (statusFilter && statusFilter !== 'ALL') {
      filtered = filtered.filter((o) => o.status === statusFilter);
    }
    if (channelFilter && channelFilter !== 'all') {
      filtered = filtered.filter((o) => o.channel === channelFilter);
    }
    if (q) {
      filtered = filtered.filter(
        (o) =>
          o.id.toLowerCase().includes(q) ||
          o.outTradeNo.toLowerCase().includes(q) ||
          o.remarkCode.toLowerCase().includes(q) ||
          o.productTitle.toLowerCase().includes(q) ||
          o.payerNickName.toLowerCase().includes(q) ||
          o.payerEmail.toLowerCase().includes(q)
      );
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    const baseUrl = ctx.resolveTrustedPublicBaseUrl();
    const items = filtered.slice(offset, offset + pageSize).map((o) => ({
      ...o,
      approvalUrl: ctx.buildOrderApprovalUrl(baseUrl, o),
    }));

    return res.json({
      code: 0,
      data: {
        items,
        total,
        page,
        pageSize,
        totalPages,
      },
    });
  });

  // Admin Manual Approve Order
  router.post('/api/v1/admin/orders/:id/approve', ctx.requireAdminAuth, async (req, res) => {
    const clientIp = ctx.extractClientIp(req);
    const target = ctx.getOrderById(req.params.id);
    if (!target) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }
    const settled = await ctx.settleAndApproveOrder({
      order: target,
      settlementMethod: 'MANUAL_ADMIN',
      clientIp,
    });
    return res.json({
      code: 0,
      msg: `订单 ${settled.id} 已确认核销入账`,
      data: settled,
    });
  });

  // Admin Manual Reject Order
  router.post('/api/v1/admin/orders/:id/reject', ctx.requireAdminAuth, (req, res) => {
    const clientIp = ctx.extractClientIp(req);
    const target = ctx.getOrderById(req.params.id);
    if (!target) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }
    if (target.status === 'PAID') {
      return res.status(400).json({ code: 400, msg: '已核销入账的订单不能驳回' });
    }
    const rejected: DoloPayOrder = {
      ...target,
      status: 'REJECTED',
      rejectedAt: Date.now(),
    };
    ctx.replaceOrder(rejected);
    broadcastOrderStatus(rejected.id, ctx.buildPublicOrderPayload(rejected));
    ctx.appendAuditLog(
      'WARN',
      'ORDER_REJECTED',
      clientIp,
      `管理员在后台驳回了订单 ${rejected.id} (¥${centsToYuan(rejected.actualAmountCents)})`
    );
    void ctx.saveState();
    return res.json({
      code: 0,
      msg: `订单 ${rejected.id} 已驳回`,
      data: rejected,
    });
  });

  // Admin Retry Downstream Webhook
  router.post('/api/v1/admin/orders/:id/retry-webhook', ctx.requireAdminAuth, async (req, res) => {
    const target = ctx.getOrderById(req.params.id);
    if (!target) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }
    const connectedApp = ctx.connectedApps.find((a) => a.appId === target.appId);
    const result = await dispatchMerchantWebhook({
      order: target,
      connectedApp,
      fallbackSecretKey: connectedApp?.appSecret || ctx.sessionSecret,
      nowMs: Date.now(),
    });
    const updated: DoloPayOrder = {
      ...target,
      webhookStatus: result.status,
      webhookAttempts: (target.webhookAttempts || 0) + 1,
      webhookLastResponse: result.responseText,
      nextWebhookRetryAt: result.status === 'DELIVERED' ? undefined : target.nextWebhookRetryAt,
    };
    ctx.replaceOrder(updated);
    void ctx.saveState();
    return res.json({
      code: 0,
      msg: `回调重发完成: ${result.responseText}`,
      data: updated,
    });
  });

  // Clear Demo Orders
  const handleClearDemoOrders = (_req: Request, res: Response) => {
    const before = ctx.orders.length;
    ctx.setOrders(ctx.orders.filter((o) => !o.isDemo));
    void ctx.saveState();
    return res.json({
      code: 0,
      msg: `已清理 ${before - ctx.orders.length} 笔演示订单`,
    });
  };
  router.post('/api/v1/admin/orders/clear-demo', ctx.requireAdminAuth, handleClearDemoOrders);
  router.delete('/api/v1/admin/orders/demo', ctx.requireAdminAuth, handleClearDemoOrders);

  // Upload Personal QR Code Original Image
  router.post('/api/v1/admin/qrcodes/:channel/upload', ctx.requireAdminAuth, (req, res) => {
    const channel = req.params.channel as PaymentChannel;
    if (!['alipay', 'wechat', 'unionpay'].includes(channel)) {
      return res.status(400).json({ code: 400, msg: '无效的收款渠道' });
    }

    const { dataUrl } = req.body || {};
    const parsed = parseAndValidateQrImageDataUrl(String(dataUrl || ''));
    if (!parsed.ok) {
      return res.status(400).json({ code: 400, msg: parsed.error });
    }

    ctx.ensureDirectories();
    for (const oldExt of ['png', 'jpg', 'jpeg', 'webp']) {
      const oldPath = resolveConfinedPath(ctx.uploadedQrDir, `${channel}.${oldExt}`);
      if (oldPath && fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore
        }
      }
    }

    const fileName = `${channel}.${parsed.ext}`;
    const targetPath = resolveConfinedPath(ctx.uploadedQrDir, fileName);
    if (!targetPath) {
      return res.status(400).json({ code: 400, msg: '文件路径安全校验未通过' });
    }

    fs.writeFileSync(targetPath, parsed.buffer);
    ctx.qrSlots[channel] = {
      ...ctx.qrSlots[channel],
      enabled: true,
      uploadedFileName: fileName,
      updatedAt: Date.now(),
    };
    ctx.markCoreDirty();
    ctx.qrCache.invalidate(channel);
    void ctx.saveState();

    return res.json({
      code: 0,
      msg: `${CHANNEL_META[channel].shortName}个人收款码原图已上传保存`,
      data: ctx.buildQrSlotsStatusForClient()[channel],
    });
  });

  // Remove Uploaded QR Image
  router.delete('/api/v1/admin/qrcodes/:channel/image', ctx.requireAdminAuth, (req, res) => {
    const channel = req.params.channel as PaymentChannel;
    if (!['alipay', 'wechat', 'unionpay'].includes(channel)) {
      return res.status(400).json({ code: 400, msg: '无效的收款渠道' });
    }
    for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
      const filePath = resolveConfinedPath(ctx.uploadedQrDir, `${channel}.${ext}`);
      if (filePath && fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }
    }
    ctx.qrSlots[channel] = {
      ...ctx.qrSlots[channel],
      uploadedFileName: undefined,
      updatedAt: Date.now(),
    };
    ctx.markCoreDirty();
    ctx.qrCache.invalidate(channel);
    void ctx.saveState();

    return res.json({
      code: 0,
      msg: `已清除后台上传的 ${CHANNEL_META[channel].shortName} 收款码（若 public/qrcodes/ 下有静态图将自动使用）`,
      data: ctx.buildQrSlotsStatusForClient()[channel],
    });
  });

  // Update QR Slot Metadata
  const handleUpdateQrSlotMeta = (req: Request, res: Response) => {
    const channel = req.params.channel as PaymentChannel;
    if (!['alipay', 'wechat', 'unionpay'].includes(channel)) {
      return res.status(400).json({ code: 400, msg: '无效的收款渠道' });
    }
    const { enabled, displayName, accountMask, paymentTip } = req.body || {};
    const current = ctx.qrSlots[channel];
    ctx.qrSlots[channel] = {
      ...current,
      enabled: typeof enabled === 'boolean' ? enabled : current.enabled,
      displayName:
        displayName !== undefined ? String(displayName).trim().slice(0, 40) : current.displayName,
      accountMask:
        accountMask !== undefined ? String(accountMask).trim().slice(0, 60) : current.accountMask,
      paymentTip:
        paymentTip !== undefined ? String(paymentTip).trim().slice(0, 100) : current.paymentTip,
      updatedAt: Date.now(),
    };
    ctx.markCoreDirty();
    ctx.qrCache.invalidate(channel);
    void ctx.saveState();

    return res.json({
      code: 0,
      msg: `${CHANNEL_META[channel].shortName}收款设置已更新`,
      data: ctx.buildQrSlotsStatusForClient()[channel],
    });
  };
  router.put('/api/v1/admin/qrcodes/:channel', ctx.requireAdminAuth, handleUpdateQrSlotMeta);
  router.patch('/api/v1/admin/qrcodes/:channel', ctx.requireAdminAuth, handleUpdateQrSlotMeta);

  // Update Gateway Settings (Preserves masked secrets when unchanged)
  router.put('/api/v1/admin/settings', ctx.requireAdminAuth, (req, res) => {
    const body = (req.body || {}) as Partial<GatewaySettings>;

    let validatedPublicBaseUrl = ctx.settings.publicBaseUrl;
    if (body.publicBaseUrl !== undefined) {
      const rawBase = String(body.publicBaseUrl).trim().replace(/\/+$/, '');
      if (rawBase === '') {
        validatedPublicBaseUrl = '';
      } else {
        const check = validateSafeHttpUrl(rawBase);
        if (!check.ok) {
          return res.status(400).json({
            code: 400,
            msg: `PUBLIC_BASE_URL 格式无效: ${check.error}`,
          });
        }
        validatedPublicBaseUrl = check.origin;
      }
    }

    if (body.email?.host?.trim()) {
      const smtpCheck = validateSafeSmtpHost(body.email.host.trim());
      if (!smtpCheck.ok) {
        return res.status(400).json({ code: 400, msg: `SMTP 主机校验失败: ${smtpCheck.error}` });
      }
    }

    if (body.feishu?.webhookUrl?.trim()) {
      const check = validateSafeOutboundUrl(body.feishu.webhookUrl.trim(), [
        'open.feishu.cn',
        'open.larksuite.com',
      ]);
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `飞书 Webhook 校验失败: ${check.error}` });
      }
    }
    if (body.dingtalk?.webhookUrl?.trim()) {
      const check = validateSafeOutboundUrl(body.dingtalk.webhookUrl.trim(), ['oapi.dingtalk.com']);
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `钉钉 Webhook 校验失败: ${check.error}` });
      }
    }
    if (body.wecom?.webhookUrl?.trim()) {
      const check = validateSafeOutboundUrl(body.wecom.webhookUrl.trim(), ['qyapi.weixin.qq.com']);
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `企业微信 Webhook 校验失败: ${check.error}` });
      }
    }
    if (body.bark?.pushUrl?.trim()) {
      const check = validateSafeOutboundUrl(body.bark.pushUrl.trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `Bark 推送地址校验失败: ${check.error}` });
      }
    }

    const nextPlugins: PluginStates = {
      ...ctx.settings.plugins,
      ...(body.plugins || {}),
    };
    const resolvedPlugins = resolvePluginStates(
      nextPlugins,
      process.env.DOLOPAY_ENABLED_PLUGINS,
      process.env.DOLOPAY_DISABLED_PLUGINS
    );

    const allowedStrategies: FloatStrategy[] = [
      'EXACT_THEN_INCREMENT',
      'ALWAYS_INCREMENT',
      'EXACT_THEN_DECREMENT',
    ];

    const nextEmail = body.email
      ? {
          ...ctx.settings.email,
          ...body.email,
          pass: mergeSecretField(ctx.settings.email.pass, body.email.pass),
        }
      : ctx.settings.email;

    if (body.email) {
      closeCachedEmailTransporter();
    }

    ctx.settings = {
      ...ctx.settings,
      siteTitle:
        body.siteTitle !== undefined
          ? String(body.siteTitle).trim().slice(0, 50) || 'DoloPay 个人收银台'
          : ctx.settings.siteTitle,
      publicBaseUrl: validatedPublicBaseUrl,
      orderTtlSeconds: Math.min(
        3600,
        Math.max(120, Number(body.orderTtlSeconds) || ctx.settings.orderTtlSeconds)
      ),
      maxPendingPerIp: Math.min(
        20,
        Math.max(1, Number(body.maxPendingPerIp) || ctx.settings.maxPendingPerIp)
      ),
      rateLimitPerMinute: Math.min(
        120,
        Math.max(5, Number(body.rateLimitPerMinute) || ctx.settings.rateLimitPerMinute)
      ),
      floatStrategy:
        body.floatStrategy && allowedStrategies.includes(body.floatStrategy)
          ? body.floatStrategy
          : ctx.settings.floatStrategy,
      maxFloatSteps: Math.min(
        50,
        Math.max(1, Number(body.maxFloatSteps) || ctx.settings.maxFloatSteps)
      ),
      email: nextEmail,
      feishu: body.feishu
        ? {
            ...ctx.settings.feishu,
            ...body.feishu,
            secret: mergeSecretField(ctx.settings.feishu.secret, body.feishu.secret),
          }
        : ctx.settings.feishu,
      dingtalk: body.dingtalk
        ? {
            ...ctx.settings.dingtalk,
            ...body.dingtalk,
            secret: mergeSecretField(ctx.settings.dingtalk.secret, body.dingtalk.secret),
          }
        : ctx.settings.dingtalk,
      wecom: body.wecom
        ? {
            ...ctx.settings.wecom,
            ...body.wecom,
          }
        : ctx.settings.wecom,
      bark: body.bark ? { ...ctx.settings.bark, ...body.bark } : ctx.settings.bark,
      telegram: body.telegram
        ? {
            ...ctx.settings.telegram,
            ...body.telegram,
            botToken: mergeSecretField(ctx.settings.telegram.botToken, body.telegram.botToken),
          }
        : ctx.settings.telegram,
      androidWebhookSecret: mergeSecretField(
        ctx.settings.androidWebhookSecret,
        body.androidWebhookSecret
      ),
      webhookReplayWindowSeconds: Math.min(
        900,
        Math.max(30, Number(body.webhookReplayWindowSeconds) || ctx.settings.webhookReplayWindowSeconds)
      ),
      plugins: resolvedPlugins.states,
    };

    ctx.markCoreDirty();
    void ctx.saveState();
    return res.json({
      code: 0,
      msg: '审批通道与网关设置已保存生效',
      data: sanitizeSettingsForAdmin(ctx.settings),
    });
  });

  // Test Single Notification Channel (Email / Feishu / DingTalk / WeCom / Bark / Telegram)
  router.post(
    ['/api/v1/admin/notifications/test', '/api/v1/admin/notifiers/test'],
    ctx.requireAdminAuth,
    async (req, res) => {
      const channelId = String(req.body?.channel || 'email') as ApprovalNotifierId;
      const baseUrl = ctx.resolveTrustedPublicBaseUrl();
      const approvalUrl = `${baseUrl}/approve?orderId=DP_TEST&token=test_preview`;

      const result = await sendSingleTestNotification(channelId, ctx.settings, approvalUrl);
      return res.status(result.ok ? 200 : 400).json({
        code: result.ok ? 0 : 400,
        msg: result.message,
      });
    }
  );

  // Connected Apps Management
  router.post('/api/v1/admin/apps', ctx.requireAdminAuth, (req, res) => {
    const { name, protocol, notifyUrl, returnUrl } = req.body || {};
    if (notifyUrl && String(notifyUrl).trim()) {
      const check = validateSafeOutboundUrl(String(notifyUrl).trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `回调 URL 校验未通过: ${check.error}` });
      }
    }
    let safeReturnUrl = '';
    if (returnUrl && String(returnUrl).trim()) {
      const check = validateSafeHttpUrl(String(returnUrl).trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `跳转 returnUrl 校验未通过: ${check.error}` });
      }
      safeReturnUrl = check.normalizedUrl;
    }

    const allowedProtocols: IntegrationProtocol[] = [
      'DOLOPAY_REST_V1',
      'EPAY_COMPAT',
      'STRIPE_WEBHOOK',
    ];
    const targetProto: IntegrationProtocol = allowedProtocols.includes(protocol)
      ? protocol
      : 'DOLOPAY_REST_V1';

    const newApp: ConnectedApp = {
      id: `app_${Date.now()}`,
      name: String(name || '外部接入站点').trim().slice(0, 40),
      appId:
        targetProto === 'EPAY_COMPAT'
          ? String(crypto.randomInt(10000, 99999))
          : `dp_${crypto.randomBytes(4).toString('hex')}`,
      appSecret: generateSecureSecret('sec', 16),
      protocol: targetProto,
      notifyUrl: String(notifyUrl || '').trim(),
      returnUrl: safeReturnUrl,
      enabled: true,
      totalOrders: 0,
      totalPaidCents: 0,
      createdAt: Date.now(),
    };
    ctx.connectedApps = [...ctx.connectedApps, newApp];
    ctx.markCoreDirty();
    void ctx.saveState();
    // Plaintext appSecret returned ONCE upon creation for admin to copy
    return res.status(201).json({ code: 0, msg: '接入应用已创建（请妥善保存下方一次性展示的 AppSecret）', data: newApp });
  });

  router.patch('/api/v1/admin/apps/:id', ctx.requireAdminAuth, (req, res) => {
    const { name, notifyUrl, returnUrl, enabled } = req.body || {};
    if (notifyUrl && String(notifyUrl).trim()) {
      const check = validateSafeOutboundUrl(String(notifyUrl).trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `回调 URL 校验未通过: ${check.error}` });
      }
    }
    let validatedReturnUrl: string | undefined;
    if (returnUrl !== undefined) {
      const rawReturn = String(returnUrl).trim();
      if (rawReturn === '') {
        validatedReturnUrl = '';
      } else {
        const check = validateSafeHttpUrl(rawReturn);
        if (!check.ok) {
          return res.status(400).json({ code: 400, msg: `跳转 returnUrl 校验未通过: ${check.error}` });
        }
        validatedReturnUrl = check.normalizedUrl;
      }
    }

    let found = false;
    ctx.connectedApps = ctx.connectedApps.map((a) => {
      if (a.id !== req.params.id) return a;
      found = true;
      return {
        ...a,
        name: name !== undefined ? String(name).trim().slice(0, 40) : a.name,
        notifyUrl: notifyUrl !== undefined ? String(notifyUrl).trim() : a.notifyUrl,
        returnUrl: validatedReturnUrl !== undefined ? validatedReturnUrl : a.returnUrl,
        enabled: typeof enabled === 'boolean' ? enabled : a.enabled,
      };
    });
    if (!found) return res.status(404).json({ code: 404, msg: '应用不存在' });
    ctx.markCoreDirty();
    void ctx.saveState();
    return res.json({ code: 0, msg: '应用回调配置已更新' });
  });

  router.post('/api/v1/admin/apps/:id/rotate-secret', ctx.requireAdminAuth, (req, res) => {
    let newSecret = '';
    ctx.connectedApps = ctx.connectedApps.map((a) => {
      if (a.id !== req.params.id) return a;
      newSecret = generateSecureSecret('sec', 16);
      return { ...a, appSecret: newSecret };
    });
    if (!newSecret) return res.status(404).json({ code: 404, msg: '应用不存在' });
    ctx.markCoreDirty();
    void ctx.saveState();
    return res.json({
      code: 0,
      msg: '应用签名密钥已重置（请立即复制保存，刷新后将仅显示掩码）',
      data: { appSecret: newSecret },
    });
  });

  return router;
}
