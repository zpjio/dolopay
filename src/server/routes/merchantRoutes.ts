/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Router } from 'express';
import {
  allocatePayableAmount,
  centsToYuan,
  checkSlidingWindowRateLimit,
  computeCanonicalOpenApiSign,
  constantTimeEqual,
  signOrderApprovalToken,
  yuanToCents,
  type DoloPayOrder,
  type PaymentChannel,
} from '../../core/dolopayEngine';
import type { GatewayContext } from '../context';
import { validateSafeHttpUrl, validateSafeOutboundUrl } from '../security';

export function createMerchantRoutes(ctx: GatewayContext): Router {
  const router = Router();

  // Core REST v1 Merchant Order Creation API (External App Integration)
  router.post('/api/v1/orders/create', (req, res) => {
    const nowMs = Date.now();
    const clientIp = ctx.extractClientIp(req);
    const {
      appId,
      outTradeNo,
      channel,
      amount,
      productTitle,
      attach,
      notifyUrl,
      returnUrl,
      payerNickName,
      payerEmail,
      timestamp,
      sign,
    } = req.body || {};

    const normalizedAppId = String(appId || '').trim();
    const connectedApp = ctx.connectedApps.find(
      (a) => a.appId === normalizedAppId && a.enabled && a.protocol !== 'EPAY_COMPAT'
    );
    if (!connectedApp) {
      return res.status(401).json({ code: 401, msg: '无效、已禁用或协议不匹配的 appId' });
    }

    // Per-app rate limit to protect against runaway clients or replay floods
    const rateCheck = checkSlidingWindowRateLimit({
      bucketMap: ctx.appOrderRateLimitBuckets,
      clientIp: connectedApp.appId,
      limitPerMinute: 120,
      nowMs,
    });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        code: 429,
        msg: `商户下单过于频繁，请 ${rateCheck.retryAfterSeconds} 秒后再试`,
      });
    }

    // Optional anti-replay timestamp check (±300s) when header or body timestamp is provided
    const rawHeaderTs = req.headers['x-dolopay-timestamp'];
    const rawBodyTs = timestamp !== undefined && String(timestamp).trim() !== '' ? String(timestamp).trim() : '';
    const effectiveTsRaw =
      (typeof rawHeaderTs === 'string' && rawHeaderTs.trim()) || rawBodyTs;
    if (effectiveTsRaw) {
      const tsNum = Number(effectiveTsRaw);
      if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 300_000) {
        ctx.appendAuditLog(
          'WARN',
          'REPLAY_TIMESTAMP_EXPIRED',
          clientIp,
          `外部应用 [${connectedApp.name}] 下单请求时间戳无效或已过期`
        );
        return res.status(401).json({
          code: 401,
          errorCode: 'TIMESTAMP_EXPIRED',
          msg: '下单请求时间戳无效或超出 ±300 秒允许窗口',
        });
      }
    }

    if (notifyUrl && String(notifyUrl).trim()) {
      const check = validateSafeOutboundUrl(String(notifyUrl).trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `notifyUrl 安全校验未通过: ${check.error}` });
      }
    }

    let safeReturnUrl = connectedApp.returnUrl;
    if (returnUrl && String(returnUrl).trim()) {
      const check = validateSafeHttpUrl(String(returnUrl).trim());
      if (!check.ok) {
        return res.status(400).json({ code: 400, msg: `returnUrl 安全校验未通过: ${check.error}` });
      }
      safeReturnUrl = check.normalizedUrl;
    }

    const signParams: Record<string, string | number | undefined> = {
      appId: connectedApp.appId,
      outTradeNo: String(outTradeNo || ''),
      channel: String(channel || 'alipay'),
      amount: String(amount || ''),
      productTitle: String(productTitle || ''),
      attach: attach ? String(attach) : undefined,
      notifyUrl: notifyUrl ? String(notifyUrl) : undefined,
      returnUrl: returnUrl ? String(returnUrl) : undefined,
      ...(rawBodyTs ? { timestamp: rawBodyTs } : {}),
    };

    const { sign: expectedSign } = computeCanonicalOpenApiSign(
      signParams,
      connectedApp.appSecret,
      'HMAC-SHA256'
    );

    if (!sign || !constantTimeEqual(String(sign), expectedSign)) {
      ctx.appendAuditLog(
        'WARN',
        'SIGNATURE_REJECTED',
        clientIp,
        `外部应用 [${connectedApp.name}] 下单接口签名校验未通过`
      );
      return res.status(401).json({
        code: 401,
        errorCode: 'INVALID_OPENAPI_SIGNATURE',
        msg: 'OpenAPI HMAC-SHA256 签名校验未通过',
      });
    }

    const validChannels = ctx.getEnabledChannels();
    const targetChannel: PaymentChannel = validChannels.includes(channel) ? channel : 'alipay';
    const nominalCents = yuanToCents(amount);

    const trimmedOutTradeNo = String(outTradeNo || '').trim().slice(0, 64);
    if (trimmedOutTradeNo) {
      const existing = ctx.findOrderByAppAndOutTradeNo(connectedApp.appId, trimmedOutTradeNo);
      if (existing) {
        // Prevent duplicate order creation for already-PAID outTradeNo
        if (existing.status === 'PAID') {
          return res.status(409).json({
            code: 409,
            errorCode: 'OUT_TRADE_NO_ALREADY_PAID',
            msg: '该商户订单号已完成核销入账，请勿重复创建收款单',
            data: {
              orderId: existing.id,
              outTradeNo: existing.outTradeNo,
              status: existing.status,
              paidAt: existing.paidAt,
            },
          });
        }
        if (
          (existing.status === 'PENDING_PAYMENT' || existing.status === 'AWAITING_APPROVAL') &&
          existing.expiresAt > nowMs
        ) {
          if (existing.nominalAmountCents !== nominalCents || existing.channel !== targetChannel) {
            return res.status(409).json({
              code: 409,
              errorCode: 'OUT_TRADE_NO_CONFLICT',
              msg: '商户订单号已存在但金额或支付渠道不一致',
            });
          }
          const baseUrl = ctx.resolveTrustedPublicBaseUrl();
          return res.status(200).json({
            code: 0,
            msg: 'ok',
            data: {
              orderId: existing.id,
              outTradeNo: existing.outTradeNo,
              channel: existing.channel,
              nominalAmountYuan: centsToYuan(existing.nominalAmountCents),
              actualAmountYuan: centsToYuan(existing.actualAmountCents),
              remarkCode: existing.remarkCode,
              expiresAt: existing.expiresAt,
              cashierUrl: `${baseUrl}/?orderId=${encodeURIComponent(existing.id)}`,
            },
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
      outTradeNo: trimmedOutTradeNo || `API_${orderId}`,
      appId: connectedApp.appId,
      appName: connectedApp.name,
      protocol: connectedApp.protocol,
      attach: attach ? String(attach).slice(0, 200) : undefined,
      notifyUrl: notifyUrl ? String(notifyUrl).trim() : connectedApp.notifyUrl,
      returnUrl: safeReturnUrl,
      productTitle: String(productTitle || 'API 收款项目').trim().slice(0, 80),
      channel: targetChannel,
      nominalAmountCents: nominalCents,
      actualAmountCents: alloc.actualAmountCents,
      remarkCode,
      payerNickName: String(payerNickName || '外部商户买家').trim().slice(0, 40),
      payerEmail: String(payerEmail || '').trim().slice(0, 80),
      payerMessage: attach ? `业务参数: ${String(attach).slice(0, 80)}` : '',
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

    const baseUrl = ctx.resolveTrustedPublicBaseUrl();
    return res.status(201).json({
      code: 0,
      msg: 'ok',
      data: {
        orderId: newOrder.id,
        outTradeNo: newOrder.outTradeNo,
        channel: newOrder.channel,
        nominalAmountYuan: centsToYuan(newOrder.nominalAmountCents),
        actualAmountYuan: centsToYuan(newOrder.actualAmountCents),
        remarkCode: newOrder.remarkCode,
        expiresAt: newOrder.expiresAt,
        cashierUrl: `${baseUrl}/?orderId=${encodeURIComponent(newOrder.id)}`,
      },
    });
  });

  // Signed Merchant Order Query API (Active Reconciliation by outTradeNo or orderId)
  router.get('/api/v1/merchant/orders/:outTradeNo', (req, res) => {
    const nowMs = Date.now();
    const outTradeNo = String(req.params.outTradeNo || '').trim();
    const auth = ctx.verifyMerchantHeaderAuth(req, { outTradeNo }, nowMs);
    if (!auth.ok) {
      return res.status(401).json({ code: 401, msg: auth.error });
    }

    let order =
      ctx.findOrderByAppAndOutTradeNo(auth.app.appId, outTradeNo) ||
      (() => {
        const byId = ctx.getOrderById(outTradeNo);
        return byId && byId.appId === auth.app.appId ? byId : undefined;
      })();

    if (!order) {
      return res.status(404).json({ code: 404, msg: '未找到该商户订单' });
    }

    if (order.status === 'PENDING_PAYMENT' && order.expiresAt <= nowMs) {
      order = { ...order, status: 'EXPIRED' };
      ctx.replaceOrder(order);
      void ctx.saveState();
    }

    return res.json({
      code: 0,
      data: {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        appId: order.appId,
        channel: order.channel,
        nominalAmountCents: order.nominalAmountCents,
        actualAmountCents: order.actualAmountCents,
        actualAmountYuan: centsToYuan(order.actualAmountCents),
        remarkCode: order.remarkCode,
        attach: order.attach || '',
        status: order.status,
        createdAt: order.createdAt,
        expiresAt: order.expiresAt,
        paidAt: order.paidAt,
        webhookStatus: order.webhookStatus,
      },
    });
  });

  return router;
}
