/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import { centsToYuan, maskSensitiveSecret, yuanToCents } from '../shared/format';
import type {
  AllocateAmountResult,
  ConnectedApp,
  DashboardMetrics,
  DoloPayOrder,
  FloatStrategy,
  IntegrationProtocol,
  MerchantWebhookEnvelope,
  OrderStatus,
  PaymentChannel,
  SecurityAuditEvent,
  WebhookNotifyPayload,
} from '../shared/types';

export * from '../shared/types';
export * from '../shared/format';

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hmacSha256Hex(message: string, secretKey: string): string {
  return crypto.createHmac('sha256', secretKey).update(message, 'utf8').digest('hex');
}

export function md5Hex(input: string): string {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Perform a dummy constant-time compare to avoid early-return timing leak
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function computeDoloPaySignature(
  channel: PaymentChannel,
  amountYuan: string,
  timestamp: number,
  secretKey: string,
  deviceTxId?: string
): string {
  const normalizedAmount = centsToYuan(yuanToCents(amountYuan));
  const tx = deviceTxId ? String(deviceTxId).trim() : '';
  const canonical = tx
    ? `channel=${channel}&amount=${normalizedAmount}&timestamp=${timestamp}&deviceTxId=${tx}`
    : `channel=${channel}&amount=${normalizedAmount}&timestamp=${timestamp}`;
  return hmacSha256Hex(canonical, secretKey);
}

export function computeCanonicalOpenApiSign(
  params: Record<string, string | number | undefined>,
  appSecret: string,
  mode: 'HMAC-SHA256' | 'MD5' = 'HMAC-SHA256'
): { canonicalString: string; sign: string } {
  const keys = Object.keys(params)
    .filter(
      (k) =>
        k !== 'sign' &&
        k !== 'sign_type' &&
        params[k] !== undefined &&
        String(params[k]).trim() !== ''
    )
    .sort();

  const pairs = keys.map((k) => `${k}=${String(params[k]).trim()}`);
  const baseQuery = pairs.join('&');

  if (mode === 'MD5') {
    const epayString = `${baseQuery}${appSecret}`;
    return {
      canonicalString: `${baseQuery}&key=${appSecret}`,
      sign: md5Hex(epayString),
    };
  }

  const canonicalString = `${baseQuery}&key=${appSecret}`;
  return {
    canonicalString,
    sign: hmacSha256Hex(canonicalString, appSecret),
  };
}

export function signAdminSessionToken(
  subject: string,
  issuedAtMs: number,
  expiresAtMs: number,
  secretKey: string
): string {
  const payload = `${subject}|${issuedAtMs}|${expiresAtMs}`;
  const sig = hmacSha256Hex(payload, secretKey);
  return `dptok_${issuedAtMs}_${expiresAtMs}_${sig.slice(0, 32)}`;
}

export function verifyAdminSessionToken(
  token: string | undefined | null,
  subject: string,
  secretKey: string,
  nowMs: number
): boolean {
  if (!token || !token.startsWith('dptok_')) return false;
  const parts = token.split('_');
  if (parts.length !== 4) return false;
  const issuedAtMs = Number(parts[1]);
  const expiresAtMs = Number(parts[2]);
  const providedSig = parts[3];
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) return false;
  if (nowMs > expiresAtMs) return false;

  const expectedToken = signAdminSessionToken(subject, issuedAtMs, expiresAtMs, secretKey);
  const expectedSig = expectedToken.split('_')[3];
  return constantTimeEqual(providedSig, expectedSig);
}

export function signOrderApprovalToken(
  orderId: string,
  issuedAtMs: number,
  expiresAtMs: number,
  secretKey: string
): string {
  const payload = `approve|${orderId}|${issuedAtMs}|${expiresAtMs}`;
  const sig = hmacSha256Hex(payload, secretKey);
  return `dpap_${issuedAtMs}_${expiresAtMs}_${sig.slice(0, 32)}`;
}

export function verifyOrderApprovalToken(
  token: string | undefined | null,
  orderId: string,
  secretKey: string,
  nowMs: number
): boolean {
  if (!token || !token.startsWith('dpap_')) return false;
  const parts = token.split('_');
  if (parts.length !== 4) return false;
  const issuedAtMs = Number(parts[1]);
  const expiresAtMs = Number(parts[2]);
  const providedSig = parts[3];
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) return false;
  if (nowMs > expiresAtMs) return false;

  const expected = signOrderApprovalToken(orderId, issuedAtMs, expiresAtMs, secretKey);
  const expectedSig = expected.split('_')[3];
  return constantTimeEqual(providedSig, expectedSig);
}

/**
 * 校验订单上存储的审批 Token（常数时间比对 + 内嵌过期时间戳校验）
 */
export function isOrderApprovalTokenValid(
  providedToken: string | undefined | null,
  storedToken: string | undefined | null,
  nowMs: number
): boolean {
  if (!providedToken || !storedToken) return false;
  if (!constantTimeEqual(providedToken, storedToken)) return false;
  if (!providedToken.startsWith('dpap_')) return false;
  const parts = providedToken.split('_');
  if (parts.length !== 4) return false;
  const issuedAtMs = Number(parts[1]);
  const expiresAtMs = Number(parts[2]);
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) return false;
  return nowMs <= expiresAtMs;
}

export function buildMerchantWebhookEnvelope(params: {
  order: DoloPayOrder;
  connectedApp?: ConnectedApp;
  fallbackCallbackUrl: string;
  fallbackSecretKey: string;
  nowMs: number;
}): MerchantWebhookEnvelope {
  const { order, connectedApp, fallbackCallbackUrl, fallbackSecretKey, nowMs } = params;
  const protocol: IntegrationProtocol =
    order.protocol || connectedApp?.protocol || 'DOLOPAY_REST_V1';
  const targetUrl = order.notifyUrl || connectedApp?.notifyUrl || fallbackCallbackUrl;
  const secret = connectedApp?.appSecret || fallbackSecretKey;
  const appId = order.appId || connectedApp?.appId || 'app_default';
  // Always sign with fresh dispatch timestamp so manual/automatic retries pass downstream replay windows
  const ts = nowMs;

  if (protocol === 'EPAY_COMPAT') {
    const epayParams: Record<string, string | number> = {
      pid: appId,
      trade_no: order.id,
      out_trade_no: order.outTradeNo,
      type: order.channel === 'wechat' ? 'wxpay' : order.channel,
      name: order.productTitle,
      money: centsToYuan(order.actualAmountCents),
      trade_status: order.status === 'PAID' ? 'TRADE_SUCCESS' : order.status,
      param: order.attach || '',
    };
    const { canonicalString, sign } = computeCanonicalOpenApiSign(epayParams, secret, 'MD5');
    return {
      targetUrl,
      protocol,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'DoloPay-Webhook/3.3 (EPay-Compat-MD5)',
        'X-DoloPay-Delivery-Id': `deliv_${order.id}_${order.webhookAttempts + 1}`,
      },
      body: {
        ...epayParams,
        sign,
        sign_type: 'MD5',
      },
      canonicalString,
      signature: sign,
      signAlgorithm: 'MD5',
    };
  }

  if (protocol === 'STRIPE_WEBHOOK') {
    const bodyObj: Record<string, string | number> = {
      id: `evt_${order.id.toLowerCase()}`,
      type: order.status === 'PAID' ? 'payment_intent.succeeded' : 'payment_intent.updated',
      app_id: appId,
      order_id: order.id,
      out_trade_no: order.outTradeNo,
      channel: order.channel,
      nominal_amount_cents: order.nominalAmountCents,
      actual_amount_cents: order.actualAmountCents,
      actual_amount_yuan: centsToYuan(order.actualAmountCents),
      attach: order.attach || '',
      created: Math.floor(ts / 1000),
    };
    const signedPayload = `${Math.floor(ts / 1000)}.${JSON.stringify(bodyObj)}`;
    const sig = hmacSha256Hex(signedPayload, secret);
    return {
      targetUrl,
      protocol,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DoloPay-Signature': `t=${Math.floor(ts / 1000)},v1=${sig}`,
        'Idempotency-Key': `idem_${order.id}_${order.status}`,
      },
      body: bodyObj,
      canonicalString: signedPayload,
      signature: sig,
      signAlgorithm: 'HMAC-SHA256',
    };
  }

  const v1Params: Record<string, string | number> = {
    appId,
    orderId: order.id,
    outTradeNo: order.outTradeNo,
    channel: order.channel,
    nominalAmountCents: order.nominalAmountCents,
    actualAmountCents: order.actualAmountCents,
    actualAmountYuan: centsToYuan(order.actualAmountCents),
    remarkCode: order.remarkCode,
    attach: order.attach || '',
    status: order.status,
    timestamp: ts,
  };
  const { canonicalString, sign } = computeCanonicalOpenApiSign(v1Params, secret, 'HMAC-SHA256');

  return {
    targetUrl,
    protocol: 'DOLOPAY_REST_V1',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DoloPay-App-Id': appId,
      'X-DoloPay-Timestamp': String(ts),
      'X-DoloPay-Signature': sign,
      'X-DoloPay-Sign-Algorithm': 'HMAC-SHA256',
      'Idempotency-Key': `idem_${order.id}_${order.status}`,
    },
    body: {
      ...v1Params,
      sign,
    },
    canonicalString,
    signature: sign,
    signAlgorithm: 'HMAC-SHA256',
  };
}

export function isOrderHoldingAmountLock(order: DoloPayOrder, nowMs: number): boolean {
  if (order.status === 'PENDING_PAYMENT') {
    return order.expiresAt > nowMs;
  }
  if (order.status === 'AWAITING_APPROVAL') {
    return order.expiresAt + 120_000 > nowMs;
  }
  return false;
}

export function sweepExpiredOrders(
  orders: DoloPayOrder[],
  nowMs: number
): {
  updatedOrders: DoloPayOrder[];
  expiredOrderIds: string[];
} {
  const expiredOrderIds: string[] = [];
  const updatedOrders = orders.map((order) => {
    if (order.status === 'PENDING_PAYMENT' && order.expiresAt <= nowMs) {
      expiredOrderIds.push(order.id);
      return {
        ...order,
        status: 'EXPIRED' as OrderStatus,
      };
    }
    return order;
  });
  return { updatedOrders, expiredOrderIds };
}

/**
 * 分配实付金额：
 * - 默认模式（enableCentFloat=false）：始终返回原价（不改买家金额），使用 6 位付款口令核对
 * - 可选插件模式（enableCentFloat=true）：按分位防冲突算法动态分配唯一实付金额
 */
export function allocatePayableAmount(params: {
  channel: PaymentChannel;
  nominalAmountCents: number;
  clientIp: string;
  existingOrders: DoloPayOrder[];
  maxPendingPerIp: number;
  skipIpPendingLimit?: boolean;
  enableCentFloat: boolean;
  floatStrategy?: FloatStrategy;
  maxFloatSteps?: number;
  nowMs: number;
}): AllocateAmountResult {
  const {
    channel,
    nominalAmountCents,
    clientIp,
    existingOrders,
    maxPendingPerIp,
    skipIpPendingLimit = false,
    enableCentFloat,
    floatStrategy = 'EXACT_THEN_INCREMENT',
    maxFloatSteps = 15,
    nowMs,
  } = params;

  if (!Number.isInteger(nominalAmountCents) || nominalAmountCents <= 0 || nominalAmountCents > 5_000_000) {
    return {
      ok: false,
      errorCode: 'INVALID_AMOUNT',
      errorMessage: '请输入有效的收款金额（0.01 ~ 50,000.00 元）',
    };
  }

  if (!skipIpPendingLimit) {
    const activeFromIp = existingOrders.filter(
      (o) => o.clientIp === clientIp && isOrderHoldingAmountLock(o, nowMs)
    );
    if (activeFromIp.length >= Math.max(1, maxPendingPerIp)) {
      return {
        ok: false,
        errorCode: 'IP_RATE_LIMITED',
        errorMessage: `当前设备待支付订单已达上限 (${maxPendingPerIp} 笔)，请完成支付或稍后再试`,
      };
    }
  }

  if (!enableCentFloat) {
    return {
      ok: true,
      actualAmountCents: nominalAmountCents,
      floatDeltaCents: 0,
    };
  }

  const occupiedCents = new Set<number>();
  for (const order of existingOrders) {
    if (order.channel === channel && isOrderHoldingAmountLock(order, nowMs)) {
      occupiedCents.add(order.actualAmountCents);
    }
  }

  const candidates: number[] = [];
  const maxSteps = Math.max(1, maxFloatSteps);
  if (floatStrategy === 'EXACT_THEN_INCREMENT') {
    for (let step = 0; step <= maxSteps; step++) candidates.push(nominalAmountCents + step);
  } else if (floatStrategy === 'ALWAYS_INCREMENT') {
    for (let step = 1; step <= maxSteps; step++) candidates.push(nominalAmountCents + step);
  } else {
    for (let step = 0; step <= maxSteps; step++) {
      const c = nominalAmountCents - step;
      if (c >= 1) candidates.push(c);
    }
  }

  for (const candidateCents of candidates) {
    if (!occupiedCents.has(candidateCents)) {
      return {
        ok: true,
        actualAmountCents: candidateCents,
        floatDeltaCents: candidateCents - nominalAmountCents,
      };
    }
  }

  return {
    ok: false,
    errorCode: 'AMOUNT_POOL_EXHAUSTED',
    errorMessage: `当前金额区间 (${centsToYuan(nominalAmountCents)} 元) 并发订单已满，请稍候重试`,
  };
}

/**
 * 可选扩展：处理安卓通知栏监听 Webhook 自动核销
 */
export function processWebhookNotification(params: {
  payload: WebhookNotifyPayload;
  orders: DoloPayOrder[];
  androidWebhookSecret: string;
  webhookReplayWindowSeconds: number;
  nowMs: number;
  requireDeviceTxId?: boolean;
  rejectAmbiguousMatch?: boolean;
}): {
  ok: boolean;
  matchedOrder?: DoloPayOrder;
  updatedOrders: DoloPayOrder[];
  errorCode?:
    | 'INVALID_SIGNATURE'
    | 'TIMESTAMP_EXPIRED'
    | 'DUPLICATE_TX_ID'
    | 'MISSING_DEVICE_TX_ID'
    | 'AMBIGUOUS_ORDER_MATCH'
    | 'NO_MATCHING_ORDER'
    | 'INVALID_AMOUNT';
  message: string;
  auditEvent: SecurityAuditEvent;
} {
  const {
    payload,
    orders,
    androidWebhookSecret,
    webhookReplayWindowSeconds,
    nowMs,
    requireDeviceTxId = true,
    rejectAmbiguousMatch = false,
  } = params;
  const amountCents = yuanToCents(payload.amountYuan);

  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'INVALID_AMOUNT',
      message: `Webhook 金额格式非法: ${payload.amountYuan}`,
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'WARN',
        eventType: 'SIGNATURE_REJECTED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `拦截非法金额格式 Webhook (${payload.amountYuan})`,
      },
    };
  }

  const maxSkewSeconds = Math.max(30, webhookReplayWindowSeconds || 300);
  const skewSeconds = Math.round(Math.abs(nowMs - Number(payload.timestamp)) / 1000);
  if (!Number.isFinite(payload.timestamp) || skewSeconds > maxSkewSeconds) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'TIMESTAMP_EXPIRED',
      message: `报文时间戳偏差 ${skewSeconds}s 超出允许窗口 (±${maxSkewSeconds}s)`,
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'CRITICAL',
        eventType: 'REPLAY_TIMESTAMP_EXPIRED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `拦截过期时间戳重放请求 (${payload.channel} ¥${centsToYuan(amountCents)})`,
      },
    };
  }

  const trimmedTxId = String(payload.deviceTxId || '').trim();
  if (requireDeviceTxId && !trimmedTxId) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'MISSING_DEVICE_TX_ID',
      message: '缺少 deviceTxId 幂等流水号，已拒绝自动核销',
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'WARN',
        eventType: 'SIGNATURE_REJECTED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `拦截缺少 deviceTxId 的安卓监听通知 (${payload.channel} ¥${centsToYuan(amountCents)})`,
      },
    };
  }

  const expectedSignV1 = computeDoloPaySignature(
    payload.channel,
    centsToYuan(amountCents),
    payload.timestamp,
    androidWebhookSecret
  );
  const expectedSignV2 = trimmedTxId
    ? computeDoloPaySignature(
        payload.channel,
        centsToYuan(amountCents),
        payload.timestamp,
        androidWebhookSecret,
        trimmedTxId
      )
    : '';

  const signValid =
    (expectedSignV2 && constantTimeEqual(payload.sign, expectedSignV2)) ||
    constantTimeEqual(payload.sign, expectedSignV1);

  if (!signValid) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'INVALID_SIGNATURE',
      message: 'HMAC-SHA256 签名校验未通过',
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'CRITICAL',
        eventType: 'SIGNATURE_REJECTED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `拦截伪造安卓监听签名 (${payload.channel} ¥${centsToYuan(amountCents)})`,
      },
    };
  }

  if (payload.deviceTxId) {
    const existingDuplicate = orders.find(
      (o) => o.deviceTransactionId === payload.deviceTxId && o.status === 'PAID'
    );
    if (existingDuplicate) {
      return {
        ok: false,
        matchedOrder: existingDuplicate,
        updatedOrders: orders,
        errorCode: 'DUPLICATE_TX_ID',
        message: `流水号 ${payload.deviceTxId} 已核销于订单 ${existingDuplicate.id}，已幂等忽略`,
        auditEvent: {
          id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: nowMs,
          level: 'WARN',
          eventType: 'DUPLICATE_TX_BLOCKED',
          clientIp: payload.deviceName || 'android-listener',
          summary: `幂等拦截重复设备通知流水号 ${payload.deviceTxId}`,
        },
      };
    }
  }

  const candidates = orders
    .filter(
      (o) =>
        o.channel === payload.channel &&
        o.actualAmountCents === amountCents &&
        isOrderHoldingAmountLock(o, nowMs)
    )
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'AWAITING_APPROVAL' ? -1 : 1;
      }
      return b.createdAt - a.createdAt;
    });

  if (rejectAmbiguousMatch && candidates.length > 1) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'AMBIGUOUS_ORDER_MATCH',
      message: `渠道 [${payload.channel}] 金额 ¥${centsToYuan(amountCents)} 存在 ${candidates.length} 笔并发待付订单，已拒绝模糊自动核销，请人工核对口令`,
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'WARN',
        eventType: 'WEBHOOK_VERIFIED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `拦截存在 ${candidates.length} 笔同金额待付单的模糊自动核销 (${payload.channel} ¥${centsToYuan(amountCents)})`,
      },
    };
  }

  const target = candidates[0];
  if (!target) {
    return {
      ok: false,
      updatedOrders: orders,
      errorCode: 'NO_MATCHING_ORDER',
      message: `未找到渠道 [${payload.channel}] 金额 ¥${centsToYuan(amountCents)} 的待付订单`,
      auditEvent: {
        id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        level: 'WARN',
        eventType: 'WEBHOOK_VERIFIED',
        clientIp: payload.deviceName || 'android-listener',
        summary: `收到合法安卓监听通知 (${payload.channel} ¥${centsToYuan(amountCents)})，无匹配待付订单`,
      },
    };
  }

  const settledOrder: DoloPayOrder = {
    ...target,
    status: 'PAID',
    paidAt: nowMs,
    settlementMethod: 'ANDROID_WEBHOOK',
    deviceTransactionId: payload.deviceTxId,
  };

  const updatedOrders = orders.map((o) => (o.id === target.id ? settledOrder : o));

  return {
    ok: true,
    matchedOrder: settledOrder,
    updatedOrders,
    message: `订单 ${settledOrder.id} (¥${centsToYuan(amountCents)}) 已通过安卓通知监听自动核销`,
    auditEvent: {
      id: `sec_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowMs,
      level: 'INFO',
      eventType: 'WEBHOOK_VERIFIED',
      clientIp: payload.deviceName || 'android-listener',
      summary: `订单 ${settledOrder.id} (¥${centsToYuan(amountCents)}) 通过安卓监听自动核销入账`,
    },
  };
}

const DEFAULT_MAX_RATE_LIMIT_BUCKETS = 10_000;

/**
 * 清理过期的限流滑窗桶，防止扫描器/爬虫导致内存泄漏
 */
export function pruneRateLimitBuckets(
  bucketMap: Map<string, number[]>,
  nowMs: number,
  windowMs = 60_000
): number {
  const windowStart = nowMs - windowMs;
  let pruned = 0;
  for (const [key, timestamps] of bucketMap.entries()) {
    const active = timestamps.filter((ts) => ts > windowStart);
    if (active.length === 0) {
      bucketMap.delete(key);
      pruned++;
    } else if (active.length !== timestamps.length) {
      bucketMap.set(key, active);
    }
  }
  return pruned;
}

export function checkSlidingWindowRateLimit(params: {
  bucketMap: Map<string, number[]>;
  clientIp: string;
  limitPerMinute: number;
  nowMs: number;
  maxBuckets?: number;
}): { allowed: boolean; currentCount: number; retryAfterSeconds: number } {
  const {
    bucketMap,
    clientIp,
    limitPerMinute,
    nowMs,
    maxBuckets = DEFAULT_MAX_RATE_LIMIT_BUCKETS,
  } = params;
  const windowStart = nowMs - 60_000;

  if (!bucketMap.has(clientIp) && bucketMap.size >= maxBuckets) {
    pruneRateLimitBuckets(bucketMap, nowMs, 60_000);
    if (bucketMap.size >= maxBuckets) {
      const oldestKey = bucketMap.keys().next().value;
      if (oldestKey !== undefined) {
        bucketMap.delete(oldestKey);
      }
    }
  }

  const history = (bucketMap.get(clientIp) || []).filter((ts) => ts > windowStart);

  if (history.length >= limitPerMinute) {
    const oldest = history[0] || nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
    bucketMap.set(clientIp, history);
    return {
      allowed: false,
      currentCount: history.length,
      retryAfterSeconds,
    };
  }

  history.push(nowMs);
  bucketMap.set(clientIp, history);
  return {
    allowed: true,
    currentCount: history.length,
    retryAfterSeconds: 0,
  };
}

export function calculateDashboardMetrics(orders: DoloPayOrder[], _nowMs?: number): DashboardMetrics {
  const channelStats: DashboardMetrics['channelStats'] = {
    alipay: { paidCents: 0, paidCount: 0 },
    wechat: { paidCents: 0, paidCount: 0 },
    unionpay: { paidCents: 0, paidCount: 0 },
  };

  let paidGmvCents = 0;
  let paidCount = 0;
  let pendingPaymentCount = 0;
  let pendingApprovalCount = 0;
  let expiredCount = 0;

  for (const order of orders) {
    if (order.status === 'PENDING_PAYMENT') pendingPaymentCount++;
    if (order.status === 'AWAITING_APPROVAL') pendingApprovalCount++;
    if (order.status === 'EXPIRED') expiredCount++;
    if (order.status === 'PAID') {
      paidGmvCents += order.actualAmountCents;
      paidCount++;
      channelStats[order.channel].paidCents += order.actualAmountCents;
      channelStats[order.channel].paidCount++;
    }
  }

  const conversionRatePercent =
    orders.length > 0 ? Math.round((paidCount / orders.length) * 1000) / 10 : 0;

  return {
    paidGmvCents,
    paidCount,
    totalOrdersCount: orders.length,
    pendingPaymentCount,
    pendingApprovalCount,
    expiredCount,
    conversionRatePercent,
    channelStats,
  };
}

export { maskSensitiveSecret };
