/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { Router } from 'express';
import {
  allocatePayableAmount,
  centsToYuan,
  checkSlidingWindowRateLimit,
  isOrderApprovalTokenValid,
  signOrderApprovalToken,
  yuanToCents,
  type DoloPayOrder,
  type PaymentChannel,
} from '../../core/dolopayEngine';
import { CHANNEL_META } from '../../shared/constants';
import type { GatewayContext } from '../context';
import { dispatchApprovalNotifications } from '../notifiers';
import { maskEmailForPrivacy } from '../security';
import {
  broadcastOrderStatus,
  canAcceptSseConnection,
  getActiveSseConnectionCount,
  subscribeOrderEvents,
} from '../sseHub';

const TERMINAL_PRIVACY_WINDOW_MS = 3600_000; // 1 hour

export function createPublicRoutes(ctx: GatewayContext): Router {
  const router = Router();

  // Health check (verifies storage liveness & exposes operational telemetry; supports both /api/health and /healthz)
  router.get(['/api/health', '/healthz'], (_req, res) => {
    const storageOk = ctx.store.ping();
    const payload = {
      status: storageOk ? 'ok' : 'degraded',
      service: 'DoloPay Indie Personal Payment Gateway',
      version: '3.3.0',
      storage: ctx.store.backend,
      storageOk,
      uptimeSeconds: Math.floor(process.uptime()),
      activeSseConnections: getActiveSseConnectionCount(),
      pendingWebhookRetries: ctx.getPendingWebhookRetryCount(),
    };
    res.setHeader('Cache-Control', 'no-store');
    res.status(storageOk ? 200 : 503).json(payload);
  });

  // Public cashier configuration
  router.get(['/api/v1/public/config', '/api/v1/public/cashier-config'], (_req, res) => {
    const qrStatus = ctx.buildQrSlotsStatusForClient();
    const enabledChannels = ctx.getEnabledChannels();
    const enabledNotifiers: string[] = [];
    if (ctx.settings.email.enabled) enabledNotifiers.push('邮件');
    if (ctx.settings.feishu.enabled) enabledNotifiers.push('飞书');
    if (ctx.settings.dingtalk.enabled) enabledNotifiers.push('钉钉');
    if (ctx.settings.wecom?.enabled) enabledNotifiers.push('企业微信');
    if (ctx.settings.plugins.bark) enabledNotifiers.push('Bark');
    if (ctx.settings.plugins.telegram) enabledNotifiers.push('Telegram');

    res.json({
      code: 0,
      data: {
        siteTitle: ctx.settings.siteTitle,
        orderTtlSeconds: ctx.settings.orderTtlSeconds,
        centFloatEnabled: Boolean(ctx.settings.plugins.centFloat),
        channels: enabledChannels,
        enabledNotifiers,
        qrSlots: {
          alipay: {
            enabled: qrStatus.alipay.enabled,
            displayName: qrStatus.alipay.displayName,
            accountMask: qrStatus.alipay.accountMask,
            paymentTip: qrStatus.alipay.paymentTip,
            hasImage: qrStatus.alipay.hasImage,
            imageSource: qrStatus.alipay.imageSource,
            imageUrl: qrStatus.alipay.imageUrl,
          },
          wechat: {
            enabled: qrStatus.wechat.enabled,
            displayName: qrStatus.wechat.displayName,
            accountMask: qrStatus.wechat.accountMask,
            paymentTip: qrStatus.wechat.paymentTip,
            hasImage: qrStatus.wechat.hasImage,
            imageSource: qrStatus.wechat.imageSource,
            imageUrl: qrStatus.wechat.imageUrl,
          },
          ...(ctx.settings.plugins.unionpay
            ? {
                unionpay: {
                  enabled: qrStatus.unionpay.enabled,
                  displayName: qrStatus.unionpay.displayName,
                  accountMask: qrStatus.unionpay.accountMask,
                  paymentTip: qrStatus.unionpay.paymentTip,
                  hasImage: qrStatus.unionpay.hasImage,
                  imageSource: qrStatus.unionpay.imageSource,
                  imageUrl: qrStatus.unionpay.imageUrl,
                },
              }
            : {}),
        },
      },
    });
  });

  // Serve Personal QR Code Image (cached metadata + immutable cache header when versioned)
  router.get('/api/v1/public/qrcode/:channel', (req, res) => {
    const channel = req.params.channel as PaymentChannel;
    if (!['alipay', 'wechat', 'unionpay'].includes(channel)) {
      return res.status(400).send('Invalid payment channel');
    }
    const resolved = ctx.qrCache.resolve(channel, ctx.qrSlots[channel]);
    if (!resolved.exists || !resolved.filePath) {
      return res.status(404).json({
        code: 404,
        msg: `尚未上传 ${CHANNEL_META[channel].shortName} 个人收款码图片`,
      });
    }
    res.setHeader('Content-Type', resolved.mime || 'image/png');
    res.setHeader(
      'Cache-Control',
      req.query.v ? 'public, max-age=86400, immutable' : 'no-cache'
    );
    return res.sendFile(resolved.filePath);
  });

  // Public Cashier Order Creation
  router.post('/api/v1/public/orders', (req, res) => {
    if (!ctx.publicCashierEnabled) {
      return res.status(403).json({
        code: 403,
        errorCode: 'PUBLIC_CASHIER_DISABLED',
        msg: '当前网关已关闭匿名公共收银台，请通过商户签名接口下单',
      });
    }
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);

    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipOrderRateLimitBuckets,
      clientIp,
      limitPerMinute: ctx.settings.rateLimitPerMinute,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `请求过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    const { productTitle, amount, channel, payerNickName, payerEmail, payerMessage } =
      req.body || {};
    const validChannels = ctx.getEnabledChannels();
    const targetChannel: PaymentChannel = validChannels.includes(channel)
      ? channel
      : validChannels[0] || 'alipay';

    const nominalCents = yuanToCents(amount);
    const alloc = allocatePayableAmount({
      channel: targetChannel,
      nominalAmountCents: nominalCents,
      clientIp,
      existingOrders: ctx.orders,
      maxPendingPerIp: ctx.settings.maxPendingPerIp,
      enableCentFloat: Boolean(ctx.settings.plugins.centFloat),
      floatStrategy: ctx.settings.floatStrategy,
      maxFloatSteps: ctx.settings.maxFloatSteps,
      nowMs,
    });

    if (!alloc.ok || !alloc.actualAmountCents) {
      return res.status(400).json({
        code: 400,
        errorCode: alloc.errorCode,
        msg: alloc.errorMessage,
      });
    }

    const orderId = ctx.generateOrderId(nowMs);
    const remarkCode = ctx.generate6DigitRemarkCode(nowMs);
    const expiresAt = nowMs + ctx.settings.orderTtlSeconds * 1000;
    const approvalToken = signOrderApprovalToken(
      orderId,
      nowMs,
      nowMs + 7 * 86400_000,
      ctx.approvalSecret
    );

    const newOrder: DoloPayOrder = {
      id: orderId,
      outTradeNo: `CASHIER_${orderId}`,
      appId: ctx.connectedApps[0]?.appId || 'dolopay_main',
      appName: ctx.connectedApps[0]?.name || '个人收银台',
      protocol: 'DOLOPAY_REST_V1',
      productTitle: String(productTitle || '个人收款项目').trim().slice(0, 80),
      channel: targetChannel,
      nominalAmountCents: nominalCents,
      actualAmountCents: alloc.actualAmountCents,
      remarkCode,
      payerNickName: String(payerNickName || '匿名买家').trim().slice(0, 40),
      payerEmail: String(payerEmail || '').trim().slice(0, 80),
      payerMessage: String(payerMessage || '').trim().slice(0, 140),
      clientIp,
      status: 'PENDING_PAYMENT',
      createdAt: nowMs,
      expiresAt,
      approvalToken,
      notificationLogs: [],
      webhookStatus: 'IDLE',
      webhookAttempts: 0,
    };

    ctx.addOrder(newOrder);
    void ctx.saveState();

    return res.status(201).json({
      code: 0,
      data: ctx.buildPublicOrderPayload(newOrder),
    });
  });

  // Public Order Status Polling (Rate-limited, O(1) lookup by orderId only to prevent outTradeNo enumeration)
  router.get('/api/v1/orders/:id/status', (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipStatusRateLimitBuckets,
      clientIp,
      limitPerMinute: 60,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `查询过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    let order = ctx.getOrderById(req.params.id);
    if (!order) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }

    // Lazy single-order expiry check (avoids O(N) full-table sweep on every poll)
    if (order.status === 'PENDING_PAYMENT' && order.expiresAt <= nowMs) {
      order = { ...order, status: 'EXPIRED' };
      ctx.replaceOrder(order);
      void ctx.saveState();
    }

    return res.json({
      code: 0,
      data: ctx.buildPublicOrderPayload(order),
    });
  });

  // Real-Time Order Status SSE Stream (Instant redirect on approval, eliminates 3s polling wait)
  router.get('/api/v1/orders/:id/events', (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipStatusRateLimitBuckets,
      clientIp,
      limitPerMinute: 60,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({ code: 429, msg: '连接过于频繁，请稍后再试' });
    }

    let order = ctx.getOrderById(req.params.id);
    if (!order) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }
    if (order.status === 'PENDING_PAYMENT' && order.expiresAt <= nowMs) {
      order = { ...order, status: 'EXPIRED' };
      ctx.replaceOrder(order);
      void ctx.saveState();
    }

    if (
      (order.status === 'PENDING_PAYMENT' || order.status === 'AWAITING_APPROVAL') &&
      !canAcceptSseConnection()
    ) {
      return res.status(503).json({
        code: 503,
        msg: '实时推送通道当前较忙，前端将自动回退轮询查询状态',
      });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const initialPayload = ctx.buildPublicOrderPayload(order);
    res.write(`event: status\ndata: ${JSON.stringify(initialPayload)}\n\n`);

    if (order.status !== 'PENDING_PAYMENT' && order.status !== 'AWAITING_APPROVAL') {
      res.end();
      return;
    }

    subscribeOrderEvents(order.id, res);
  });

  // Buyer clicks "我已支付" -> Dispatches Email / Feishu / DingTalk / WeCom notifications
  router.post('/api/v1/orders/:id/mark-paid', async (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);

    const merchantAuth = ctx.verifyMerchantHeaderAuth(req, { orderId: req.params.id }, nowMs);
    if (!merchantAuth.ok && merchantAuth.present) {
      return res.status(401).json({ code: 401, msg: merchantAuth.error });
    }

    if (!merchantAuth.ok) {
      const rateCheck = checkSlidingWindowRateLimit({
        bucketMap: ctx.ipMarkPaidRateLimitBuckets,
        clientIp,
        limitPerMinute: 10,
        nowMs,
      });
      if (!rateCheck.allowed) {
        return res.status(429).json({
          code: 429,
          msg: `提醒过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
        });
      }
    }

    const target = ctx.getOrderById(req.params.id);
    if (!target) {
      return res.status(404).json({ code: 404, msg: '订单不存在' });
    }
    if (merchantAuth.ok && target.appId !== merchantAuth.app.appId) {
      return res.status(403).json({ code: 403, msg: '无权操作其他商户应用的订单' });
    }
    if (target.status === 'PAID') {
      return res.json({
        code: 0,
        msg: '该订单已核销通过',
        data: { orderId: target.id, status: target.status },
      });
    }
    if (target.status === 'EXPIRED' || target.status === 'REJECTED') {
      return res.status(400).json({
        code: 400,
        msg: `当前订单状态 (${target.status}) 无法提交付款确认`,
      });
    }
    if (target.status === 'PENDING_PAYMENT' && target.expiresAt <= nowMs) {
      const expired: DoloPayOrder = { ...target, status: 'EXPIRED' };
      ctx.replaceOrder(expired);
      void ctx.saveState();
      return res.status(400).json({
        code: 400,
        msg: '该收款单已超时过期，请重新发起收款单',
      });
    }

    // Per-order concurrency lock prevents duplicate notification storms from simultaneous clicks
    if (ctx.notifyingOrderIds.has(target.id)) {
      return res.status(429).json({
        code: 429,
        msg: '正在发送核销提醒，请勿重复点击',
      });
    }

    const currentNotifyCount = target.notifyCount || 0;
    if (currentNotifyCount >= 3) {
      return res.status(429).json({
        code: 429,
        msg: '该订单已多次发送核销提醒，请耐心等待站长核对处理',
      });
    }
    if (target.lastNotifiedAt && nowMs - target.lastNotifiedAt < 60_000) {
      const waitSec = Math.max(1, Math.ceil((60_000 - (nowMs - target.lastNotifiedAt)) / 1000));
      return res.status(429).json({
        code: 429,
        msg: `已发送核销提醒，请勿重复点击（${waitSec} 秒后可再次提醒）`,
      });
    }

    ctx.notifyingOrderIds.add(target.id);
    try {
      const baseUrl = ctx.resolveTrustedPublicBaseUrl();
      const approvalUrl = ctx.buildOrderApprovalUrl(baseUrl, target);

      // Update order state synchronously BEFORE awaiting outbound notifications
      const preDispatchOrder: DoloPayOrder = {
        ...target,
        status: 'AWAITING_APPROVAL',
        expiresAt: Math.max(target.expiresAt, nowMs + 600_000),
        lastNotifiedAt: nowMs,
        notifyCount: currentNotifyCount + 1,
      };
      ctx.replaceOrder(preDispatchOrder);
      broadcastOrderStatus(preDispatchOrder.id, ctx.buildPublicOrderPayload(preDispatchOrder));

      const logs = await dispatchApprovalNotifications(ctx.settings, {
        order: preDispatchOrder,
        approvalUrl,
      });

      // Re-read latest order in case admin approved/rejected concurrently while dispatching
      const latestOrder = ctx.getOrderById(target.id) || preDispatchOrder;
      const mergedOrder: DoloPayOrder = {
        ...latestOrder,
        notificationLogs: [...logs, ...(latestOrder.notificationLogs || [])].slice(0, 15),
      };
      ctx.replaceOrder(mergedOrder);

      const deliveredNames = logs
        .filter((l) => l.ok && !l.skipped)
        .map((l) => l.channelName)
        .join(' / ');

      ctx.appendAuditLog(
        'INFO',
        'NOTIFIER_DISPATCHED',
        clientIp,
        `买家申报订单 ${mergedOrder.id} (¥${centsToYuan(mergedOrder.actualAmountCents)} · 口令 ${mergedOrder.remarkCode}) 已支付${deliveredNames ? `，已推送至 [${deliveredNames}]` : ''}`
      );
      void ctx.saveState();

      return res.json({
        code: 0,
        msg: deliveredNames
          ? `已通过 ${deliveredNames} 发送核销提醒，站长确认后本页自动跳转`
          : '已提交付款申报，等待站长确认核销',
        data: {
          orderId: mergedOrder.id,
          status: mergedOrder.status,
        },
      });
    } finally {
      ctx.notifyingOrderIds.delete(target.id);
    }
  });

  // Mobile Two-Step Signed Approval Inspection (Read-Only)
  router.get('/api/v1/approve/inspect', (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipApprovalRateLimitBuckets,
      clientIp,
      limitPerMinute: 30,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `请求过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    const orderId = String(req.query.orderId || '').trim();
    const token = String(req.query.token || '').trim();

    const order = ctx.getOrderById(orderId);
    if (!order) {
      return res.status(404).json({ code: 404, msg: '未找到该收款订单' });
    }

    if (!isOrderApprovalTokenValid(token, order.approvalToken, nowMs)) {
      return res.status(403).json({
        code: 403,
        msg: '审批签名链接无效或已过期，请从最新通知卡片打开或登录后台处理',
      });
    }

    const terminalAt = order.paidAt || order.rejectedAt || (order.status === 'EXPIRED' ? order.expiresAt : 0);
    const isStaleTerminal =
      (order.status === 'PAID' || order.status === 'REJECTED' || order.status === 'EXPIRED') &&
      terminalAt > 0 &&
      nowMs - terminalAt > TERMINAL_PRIVACY_WINDOW_MS;

    return res.json({
      code: 0,
      data: {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        productTitle: order.productTitle,
        channel: order.channel,
        channelName: CHANNEL_META[order.channel].name,
        nominalAmountYuan: centsToYuan(order.nominalAmountCents),
        actualAmountYuan: centsToYuan(order.actualAmountCents),
        remarkCode: order.remarkCode,
        payerNickName: order.payerNickName,
        payerEmail: isStaleTerminal ? maskEmailForPrivacy(order.payerEmail) : order.payerEmail,
        payerMessage: isStaleTerminal ? '' : order.payerMessage,
        status: order.status,
        createdAt: order.createdAt,
        paidAt: order.paidAt ?? null,
        rejectedAt: order.rejectedAt ?? null,
        settlementMethod: order.settlementMethod,
      },
    });
  });

  // Mobile Two-Step Signed Approval Decision (POST only)
  router.post('/api/v1/approve/decide', async (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipApprovalRateLimitBuckets,
      clientIp,
      limitPerMinute: 20,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `操作过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    const { orderId, token, decision, action } = req.body || {};
    const order = ctx.getOrderById(String(orderId || '').trim());
    if (!order) {
      return res.status(404).json({ code: 404, msg: '未找到该收款订单' });
    }

    if (!isOrderApprovalTokenValid(String(token || '').trim(), order.approvalToken, nowMs)) {
      return res.status(403).json({ code: 403, msg: '审批签名校验未通过或已过期' });
    }

    const normalizedDecision = String(decision || action || '').trim().toUpperCase();
    if (normalizedDecision !== 'APPROVE' && normalizedDecision !== 'REJECT') {
      return res.status(400).json({ code: 400, msg: 'action/decision 参数必须为 approve 或 reject' });
    }

    if (order.status === 'PAID') {
      return res.json({
        code: 0,
        msg: '该订单此前已完成核销入账（幂等返回）',
        data: { orderId: order.id, status: order.status, paidAt: order.paidAt },
      });
    }
    if (order.status === 'REJECTED' || order.status === 'EXPIRED') {
      return res.status(400).json({
        code: 400,
        msg: `订单当前状态为 ${order.status}，无法通过快捷审批链接再次变更，请在管理后台核实`,
      });
    }

    if (normalizedDecision === 'APPROVE') {
      const settled = await ctx.settleAndApproveOrder({
        order,
        settlementMethod: 'APPROVAL_LINK',
        clientIp,
      });
      return res.json({
        code: 0,
        msg: `订单 ${settled.id} (¥${centsToYuan(settled.actualAmountCents)}) 已核销入账！`,
        data: {
          orderId: settled.id,
          status: settled.status,
          paidAt: settled.paidAt,
          webhookStatus: settled.webhookStatus,
          webhookLastResponse: settled.webhookLastResponse,
        },
      });
    }

    const rejectedOrder: DoloPayOrder = {
      ...order,
      status: 'REJECTED',
      rejectedAt: nowMs,
    };
    ctx.replaceOrder(rejectedOrder);
    broadcastOrderStatus(rejectedOrder.id, ctx.buildPublicOrderPayload(rejectedOrder));
    ctx.appendAuditLog(
      'WARN',
      'ORDER_REJECTED',
      clientIp,
      `管理员通过审批页驳回了订单 ${rejectedOrder.id} (¥${centsToYuan(rejectedOrder.actualAmountCents)})`
    );
    void ctx.saveState();

    return res.json({
      code: 0,
      msg: `订单 ${rejectedOrder.id} 已驳回`,
      data: {
        orderId: rejectedOrder.id,
        status: rejectedOrder.status,
        rejectedAt: rejectedOrder.rejectedAt,
      },
    });
  });

  return router;
}
