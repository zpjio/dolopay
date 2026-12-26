/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { Router } from 'express';
import {
  allocatePayableAmount,
  centsToYuan,
  checkSlidingWindowRateLimit,
  computeCanonicalOpenApiSign,
  constantTimeEqual,
  processWebhookNotification,
  signOrderApprovalToken,
  yuanToCents,
  type DoloPayOrder,
  type PaymentChannel,
} from '../../core/dolopayEngine';
import type { GatewayContext } from '../context';
import { validateSafeHttpUrl, validateSafeOutboundUrl } from '../security';

const ALLOWED_EPAY_ACTIONS = new Set(['submit.php', 'mapi.php', 'api.php', 'create', 'submit']);

export function createPluginRoutes(ctx: GatewayContext): Router {
  const router = Router();

  // Optional Plugin: EPay Compatible Protocol (MD5)
  router.all('/api/v1/epay/:action', (req, res) => {
    if (!ctx.settings.plugins.epay) {
      return res.status(403).json({
        code: 403,
        msg: '易支付 (EPay) 兼容插件当前未启用，请在管理后台「扩展中心」开启后再调用',
      });
    }

    const action = String(req.params.action || '').trim().toLowerCase();
    if (!ALLOWED_EPAY_ACTIONS.has(action)) {
      return res.status(404).json({ code: -1, msg: `不支持的易支付接口路径: ${action}` });
    }

    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);

    // Rate-limit EPay requests by IP (60/min) before signature/PID checks
    const ipLimit = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipEpayRateLimitBuckets,
      clientIp: `ip:${clientIp}`,
      limitPerMinute: 60,
      nowMs,
    });
    if (!ipLimit.allowed) {
      return res.status(429).json({
        code: -1,
        msg: `易支付接口请求过于频繁，请 ${ipLimit.retryAfterSeconds} 秒后再试`,
      });
    }

    const params = {
      ...(req.query as Record<string, string>),
      ...(req.body as Record<string, string>),
    };
    const { pid, key, act, type, out_trade_no, trade_no, notify_url, return_url, name, money, param, sign } =
      params;

    const normalizedPid = String(pid || '').trim();
    const epayApp = ctx.connectedApps.find(
      (a) => a.appId === normalizedPid && a.enabled && a.protocol === 'EPAY_COMPAT'
    );

    if (!epayApp) {
      return res.status(401).json({ code: -1, msg: '无效、已禁用或未启用易支付协议的商户 PID' });
    }

    // Rate-limit EPay requests by merchant PID (120/min)
    const pidLimit = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipEpayRateLimitBuckets,
      clientIp: `pid:${epayApp.appId}`,
      limitPerMinute: 120,
      nowMs,
    });
    if (!pidLimit.allowed) {
      return res.status(429).json({
        code: -1,
        msg: `商户 PID 调用过于频繁，请 ${pidLimit.retryAfterSeconds} 秒后再试`,
      });
    }

    // EPay active order query compatibility: /api/v1/epay/api.php?act=order&pid=...&key=...&out_trade_no=...
    if (action === 'api.php') {
      if (String(act || '').toLowerCase() !== 'order') {
        return res.status(400).json({ code: -1, msg: '仅支持 act=order 查单接口' });
      }
      if (!key || !constantTimeEqual(String(key).trim(), epayApp.appSecret)) {
        return res.status(401).json({ code: -1, msg: '商户密钥 key 校验失败' });
      }
      const lookupNo = String(out_trade_no || trade_no || '').trim();
      const found =
        ctx.findOrderByAppAndOutTradeNo(epayApp.appId, lookupNo) ||
        (() => {
          const byId = ctx.getOrderById(lookupNo);
          return byId && byId.appId === epayApp.appId ? byId : undefined;
        })();
      if (!found) {
        return res.status(404).json({ code: -1, msg: '订单不存在' });
      }
      return res.json({
        code: 1,
        msg: 'succ',
        trade_no: found.id,
        out_trade_no: found.outTradeNo,
        type: found.channel === 'wechat' ? 'wxpay' : found.channel,
        pid: epayApp.appId,
        addtime: new Date(found.createdAt).toISOString(),
        endtime: found.paidAt ? new Date(found.paidAt).toISOString() : '',
        name: found.productTitle,
        money: centsToYuan(found.actualAmountCents),
        status: found.status === 'PAID' ? 1 : 0,
        param: found.attach || '',
      });
    }

    if (notify_url && String(notify_url).trim()) {
      const check = validateSafeOutboundUrl(String(notify_url).trim());
      if (!check.ok) {
        return res.status(400).json({ code: -1, msg: `notify_url 安全校验未通过: ${check.error}` });
      }
    }

    let safeReturnUrl = epayApp.returnUrl;
    if (return_url && String(return_url).trim()) {
      const check = validateSafeHttpUrl(String(return_url).trim());
      if (!check.ok) {
        return res.status(400).json({ code: -1, msg: `return_url 安全校验未通过: ${check.error}` });
      }
      safeReturnUrl = check.normalizedUrl;
    }

    const { sign: expectedSign } = computeCanonicalOpenApiSign(params, epayApp.appSecret, 'MD5');
    if (!sign || !constantTimeEqual(String(sign).toLowerCase(), expectedSign.toLowerCase())) {
      return res.status(401).json({ code: -1, msg: '易支付 MD5 签名校验失败' });
    }

    const channelMap: Record<string, PaymentChannel> = {
      alipay: 'alipay',
      wxpay: 'wechat',
      wechat: 'wechat',
      unionpay: 'unionpay',
    };
    const targetChannel = channelMap[type] || 'alipay';
    const nominalCents = yuanToCents(money);
    const trimmedOutTradeNo = String(out_trade_no || '').trim().slice(0, 64);

    if (trimmedOutTradeNo) {
      const existing = ctx.findOrderByAppAndOutTradeNo(epayApp.appId, trimmedOutTradeNo);
      if (existing) {
        if (existing.status === 'PAID') {
          return res.status(409).json({ code: -1, msg: '该商户订单号已支付，请勿重复下单' });
        }
        if (
          (existing.status === 'PENDING_PAYMENT' || existing.status === 'AWAITING_APPROVAL') &&
          existing.expiresAt > nowMs
        ) {
          if (existing.nominalAmountCents !== nominalCents || existing.channel !== targetChannel) {
            return res.status(409).json({ code: -1, msg: '商户订单号已存在但金额或渠道不一致' });
          }
          const baseUrl = ctx.resolveTrustedPublicBaseUrl();
          return res.json({
            code: 1,
            msg: 'success',
            trade_no: existing.id,
            payurl: `${baseUrl}/?orderId=${encodeURIComponent(existing.id)}`,
            money: centsToYuan(existing.actualAmountCents),
            remark_code: existing.remarkCode,
          });
        }
      }
    }

    const alloc = allocatePayableAmount({
      channel: targetChannel,
      nominalAmountCents: nominalCents,
      clientIp,
      existingOrders: ctx.orders,
      maxPendingPerIp: ctx.settings.maxPendingPerIp,
      skipIpPendingLimit: true,
      enableCentFloat: Boolean(ctx.settings.plugins.centFloat),
      floatStrategy: ctx.settings.floatStrategy,
      maxFloatSteps: ctx.settings.maxFloatSteps,
      nowMs,
    });

    if (!alloc.ok || !alloc.actualAmountCents) {
      return res.status(400).json({ code: -1, msg: alloc.errorMessage });
    }

    const orderId = ctx.generateOrderId(nowMs);
    const remarkCode = ctx.generate6DigitRemarkCode(nowMs);
    const approvalToken = signOrderApprovalToken(
      orderId,
      nowMs,
      nowMs + 7 * 86400_000,
      ctx.approvalSecret
    );

    const newOrder: DoloPayOrder = {
      id: orderId,
      outTradeNo: trimmedOutTradeNo || `EPAY_${orderId}`,
      appId: epayApp.appId,
      appName: epayApp.name,
      protocol: 'EPAY_COMPAT',
      attach: param ? String(param) : undefined,
      notifyUrl: notify_url || epayApp.notifyUrl,
      returnUrl: safeReturnUrl,
      productTitle: String(name || '易支付订单').slice(0, 80),
      channel: targetChannel,
      nominalAmountCents: nominalCents,
      actualAmountCents: alloc.actualAmountCents,
      remarkCode,
      payerNickName: '易支付买家',
      payerEmail: '',
      payerMessage: '',
      clientIp,
      status: 'PENDING_PAYMENT',
      createdAt: nowMs,
      expiresAt: nowMs + ctx.settings.orderTtlSeconds * 1000,
      approvalToken,
      notificationLogs: [],
      webhookStatus: 'IDLE',
      webhookAttempts: 0,
    };

    ctx.addOrder(newOrder);
    void ctx.saveState();

    const baseUrl = ctx.resolveTrustedPublicBaseUrl();
    return res.json({
      code: 1,
      msg: 'success',
      trade_no: newOrder.id,
      payurl: `${baseUrl}/?orderId=${encodeURIComponent(newOrder.id)}`,
      money: centsToYuan(newOrder.actualAmountCents),
      remark_code: newOrder.remarkCode,
    });
  });

  // Optional Plugin: Android Notification Listener Webhook
  router.post('/api/v1/webhook/notify', async (req, res) => {
    if (!ctx.settings.plugins.androidListener) {
      return res.status(403).json({
        code: 403,
        msg: '安卓通知栏监听插件当前未启用，请在管理后台「扩展中心」开启后再上报',
      });
    }

    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.ipWebhookRateLimitBuckets,
      clientIp,
      limitPerMinute: 60,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({ code: 429, msg: 'Webhook frequency limit exceeded' });
    }

    const { channel, amountYuan, timestamp, deviceTxId, deviceName, sign } = req.body || {};
    const result = processWebhookNotification({
      payload: {
        channel: channel as PaymentChannel,
        amountYuan: String(amountYuan || ''),
        timestamp: Number(timestamp),
        deviceTxId: String(deviceTxId || ''),
        deviceName: deviceName ? String(deviceName) : clientIp,
        sign: String(sign || ''),
      },
      orders: ctx.orders,
      androidWebhookSecret: ctx.settings.androidWebhookSecret,
      webhookReplayWindowSeconds: ctx.settings.webhookReplayWindowSeconds,
      nowMs,
      requireDeviceTxId: true,
      rejectAmbiguousMatch: !ctx.settings.plugins.centFloat,
    });

    ctx.securityAuditLogs = [result.auditEvent, ...ctx.securityAuditLogs].slice(0, 200);
    ctx.store.markAuditDirty();

    if (!result.ok || !result.matchedOrder) {
      void ctx.saveState();
      const status =
        result.errorCode === 'INVALID_SIGNATURE' || result.errorCode === 'TIMESTAMP_EXPIRED'
          ? 401
          : 200;
      return res.status(status).json({
        code: status === 200 ? 0 : 401,
        errorCode: result.errorCode,
        msg: result.message,
      });
    }

    ctx.setOrders(result.updatedOrders);
    const settled = await ctx.settleAndApproveOrder({
      order: result.matchedOrder,
      settlementMethod: 'ANDROID_WEBHOOK',
      clientIp,
    });

    return res.json({
      code: 0,
      msg: result.message,
      data: {
        orderId: settled.id,
        status: settled.status,
        webhookStatus: settled.webhookStatus,
      },
    });
  });

  return router;
}
