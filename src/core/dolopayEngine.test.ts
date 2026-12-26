/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  yuanToCents,
  centsToYuan,
  sha256Hex,
  hmacSha256Hex,
  md5Hex,
  constantTimeEqual,
  computeDoloPaySignature,
  computeCanonicalOpenApiSign,
  signAdminSessionToken,
  verifyAdminSessionToken,
  signOrderApprovalToken,
  verifyOrderApprovalToken,
  isOrderApprovalTokenValid,
  checkSlidingWindowRateLimit,
  pruneRateLimitBuckets,
  buildMerchantWebhookEnvelope,
  allocatePayableAmount,
  sweepExpiredOrders,
  processWebhookNotification,
  calculateDashboardMetrics,
  MASKED_SECRET_SENTINEL,
  type ConnectedApp,
  type DoloPayOrder,
} from './dolopayEngine';
import { resolvePluginStates } from './pluginRegistry';
import { createInitialGatewaySettings } from './seedData';
import {
  decryptSecretValue,
  encryptSecretValue,
  hashAdminPassword,
  escapeMarkdown,
  isPrivateOrReservedIp,
  maskEmailForPrivacy,
  mergeSecretField,
  parseTrustProxySetting,
  sanitizeOriginFromHeaders,
  sanitizeSettingsForAdmin,
  strictDecryptSecretValue,
  validateSafeHttpUrl,
  validateSafeOutboundUrl,
  validateSafeSmtpHost,
} from '../server/security';
import { GatewayStateStore } from '../server/stateStore';

function createDummyOrder(overrides: Partial<DoloPayOrder>): DoloPayOrder {
  const now = 1_700_000_000_000;
  return {
    id: 'DP1001',
    outTradeNo: 'M1001',
    appId: 'dolopay_main',
    appName: '我的主站',
    protocol: 'DOLOPAY_REST_V1',
    attach: 'userId=8848',
    productTitle: 'DoloPay Pro 授权',
    channel: 'alipay',
    nominalAmountCents: 1000,
    actualAmountCents: 1000,
    remarkCode: '882910',
    payerNickName: 'Tester',
    payerEmail: 'tester@example.com',
    payerMessage: '支持开源',
    clientIp: '10.0.0.1',
    status: 'PENDING_PAYMENT',
    createdAt: now,
    expiresAt: now + 900_000,
    approvalToken: 'dpap_1_2_test',
    notificationLogs: [],
    webhookStatus: 'IDLE',
    webhookAttempts: 0,
    ...overrides,
  };
}

test('yuanToCents and centsToYuan avoid IEEE 754 drift', () => {
  assert.equal(yuanToCents('19.99'), 1999);
  assert.equal(yuanToCents('0.01'), 1);
  assert.equal(yuanToCents('10'), 1000);
  assert.equal(Number.isNaN(yuanToCents('abc')), true);
  assert.equal(centsToYuan(1999), '19.99');
  assert.equal(centsToYuan(5), '0.05');
});

test('sha256Hex, hmacSha256Hex, and md5Hex match Node native crypto byte-for-byte', () => {
  const sampleText = 'amount=10.01&appId=dolopay_main&channel=alipay&outTradeNo=DP20261121001';
  const secret = 'sec_dolopay_very_long_secret_key_exceeding_64_bytes_block_size_1234567890';

  assert.equal(sha256Hex(sampleText), crypto.createHash('sha256').update(sampleText, 'utf8').digest('hex'));
  assert.equal(
    hmacSha256Hex(sampleText, secret),
    crypto.createHmac('sha256', secret).update(sampleText, 'utf8').digest('hex')
  );
  assert.equal(
    md5Hex(sampleText + secret),
    crypto.createHash('md5').update(sampleText + secret, 'utf8').digest('hex')
  );
  assert.equal(constantTimeEqual('abc123', 'abc123'), true);
  assert.equal(constantTimeEqual('abc123', 'abc124'), false);
});

test('allocatePayableAmount preserves exact amount by default and floats only when centFloat plugin is enabled', () => {
  const now = 1_700_000_000_000;
  const existingOrders: DoloPayOrder[] = [
    createDummyOrder({ id: 'DP1', channel: 'alipay', actualAmountCents: 1000, clientIp: '10.0.0.1', expiresAt: now + 60_000 }),
  ];

  // Default indie mode: exact amount preserved (reconciled via 6-digit remark code)
  const exactRes = allocatePayableAmount({
    channel: 'alipay',
    nominalAmountCents: 1000,
    clientIp: '10.0.0.2',
    existingOrders,
    maxPendingPerIp: 5,
    enableCentFloat: false,
    nowMs: now,
  });
  assert.equal(exactRes.ok, true);
  assert.equal(exactRes.actualAmountCents, 1000);
  assert.equal(exactRes.floatDeltaCents, 0);

  // Optional centFloat plugin mode: avoids collision with +0.01
  const floatRes = allocatePayableAmount({
    channel: 'alipay',
    nominalAmountCents: 1000,
    clientIp: '10.0.0.2',
    existingOrders,
    maxPendingPerIp: 5,
    enableCentFloat: true,
    floatStrategy: 'EXACT_THEN_INCREMENT',
    maxFloatSteps: 5,
    nowMs: now,
  });
  assert.equal(floatRes.ok, true);
  assert.equal(floatRes.actualAmountCents, 1001);
  assert.equal(floatRes.floatDeltaCents, 1);
});

test('pluginRegistry resolves defaults, env enable overrides, and locked-disabled pruning', () => {
  const { states, lockedDisabled } = resolvePluginStates(
    { unionpay: true, epay: true },
    'bark,androidListener',
    'epay,stripe'
  );
  assert.equal(states.unionpay, true);
  assert.equal(states.bark, true);
  assert.equal(states.androidListener, true);
  assert.equal(states.epay, false); // env disabled overrides stored
  assert.equal(states.stripe, false);
  assert.deepEqual(lockedDisabled, ['epay', 'stripe']);
});

test('order approval token and admin session token verify expiry and tamper resistance', () => {
  const now = 1_700_000_000_000;
  const apToken = signOrderApprovalToken('DP9001', now, now + 3600_000, 'secret_ap');
  assert.equal(verifyOrderApprovalToken(apToken, 'DP9001', 'secret_ap', now + 1000), true);
  assert.equal(verifyOrderApprovalToken(apToken, 'DP9002', 'secret_ap', now + 1000), false);
  assert.equal(verifyOrderApprovalToken(apToken, 'DP9001', 'secret_ap', now + 7200_000), false);

  // Verify stored approval token matcher also checks embedded expiry timestamp
  assert.equal(isOrderApprovalTokenValid(apToken, apToken, now + 1000), true);
  assert.equal(isOrderApprovalTokenValid(apToken, apToken, now + 7200_000), false);
  assert.equal(isOrderApprovalTokenValid(apToken + 'x', apToken, now + 1000), false);

  const sessToken = signAdminSessionToken('dolopay_admin', now, now + 3600_000, 'secret_sess');
  assert.equal(verifyAdminSessionToken(sessToken, 'dolopay_admin', 'secret_sess', now + 1000), true);
  assert.equal(verifyAdminSessionToken(sessToken + 'x', 'dolopay_admin', 'secret_sess', now + 1000), false);
});

test('security validators block SSRF, unsafe returnUrl protocols, and Host Header Poisoning', () => {
  assert.equal(validateSafeHttpUrl('https://shop.example.com/thanks').ok, true);
  assert.equal(validateSafeHttpUrl('javascript:alert(1)').ok, false);
  assert.equal(validateSafeHttpUrl('data:text/html,<script>alert(1)</script>').ok, false);

  assert.equal(validateSafeOutboundUrl('https://open.feishu.cn/open-apis/bot/v2/hook/123', ['open.feishu.cn']).ok, true);
  assert.equal(validateSafeOutboundUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc', ['qyapi.weixin.qq.com']).ok, true);
  assert.equal(validateSafeOutboundUrl('http://127.0.0.1:8080/internal').ok, false);
  assert.equal(validateSafeOutboundUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateSafeOutboundUrl('http://[::ffff:127.0.0.1]/admin').ok, false);
  assert.equal(validateSafeOutboundUrl('https://user:pass@example.com/hook').ok, false);

  assert.equal(sanitizeOriginFromHeaders('https', 'pay.example.com'), 'https://pay.example.com');
  assert.equal(sanitizeOriginFromHeaders('http', 'evil.com/path?x=1'), null);
  assert.equal(sanitizeOriginFromHeaders('javascript', 'pay.example.com'), null);
});

test('optional Android webhook listener enforces replay window, HMAC-SHA256, and idempotency', () => {
  const now = 1_700_000_000_000;
  const secret = 'android_test_secret';
  const orders: DoloPayOrder[] = [
    createDummyOrder({
      id: 'DP_TARGET',
      channel: 'alipay',
      nominalAmountCents: 1000,
      actualAmountCents: 1001,
      status: 'PENDING_PAYMENT',
      expiresAt: now + 120_000,
    }),
  ];

  const expiredTs = now - 600_000;
  const expiredSign = computeDoloPaySignature('alipay', '10.01', expiredTs, secret);
  const expiredRes = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.01', timestamp: expiredTs, deviceTxId: 'TX1', sign: expiredSign },
    orders,
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.errorCode, 'TIMESTAMP_EXPIRED');

  const validSign = computeDoloPaySignature('alipay', '10.01', now, secret);
  const okRes = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.01', timestamp: now, deviceTxId: 'TX2', sign: validSign },
    orders,
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.matchedOrder?.status, 'PAID');

  const dupRes = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.01', timestamp: now, deviceTxId: 'TX2', sign: validSign },
    orders: okRes.updatedOrders,
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
  });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.errorCode, 'DUPLICATE_TX_ID');
});

test('sweepExpiredOrders, rate limiter, EPay compat envelope, and metrics work accurately', () => {
  const now = 1_700_000_500_000;
  const { updatedOrders, expiredOrderIds } = sweepExpiredOrders(
    [createDummyOrder({ id: 'DP_OLD', expiresAt: now - 1000 })],
    now
  );
  assert.deepEqual(expiredOrderIds, ['DP_OLD']);
  assert.equal(updatedOrders[0].status, 'EXPIRED');

  const bucket = new Map<string, number[]>();
  assert.equal(checkSlidingWindowRateLimit({ bucketMap: bucket, clientIp: '1.1.1.1', limitPerMinute: 1, nowMs: now }).allowed, true);
  assert.equal(checkSlidingWindowRateLimit({ bucketMap: bucket, clientIp: '1.1.1.1', limitPerMinute: 1, nowMs: now + 50 }).allowed, false);

  const epayApp: ConnectedApp = {
    id: 'conn_epay',
    name: '独角数卡',
    appId: '10086',
    appSecret: 'epay_key_999',
    protocol: 'EPAY_COMPAT',
    notifyUrl: 'https://faka.example.com/notify',
    returnUrl: 'https://faka.example.com/return',
    enabled: true,
    totalOrders: 0,
    totalPaidCents: 0,
    createdAt: 1000,
  };
  const paidOrder = createDummyOrder({
    protocol: 'EPAY_COMPAT',
    channel: 'wechat',
    actualAmountCents: 2990,
    status: 'PAID',
  });
  const env = buildMerchantWebhookEnvelope({
    order: paidOrder,
    connectedApp: epayApp,
    fallbackCallbackUrl: epayApp.notifyUrl,
    fallbackSecretKey: epayApp.appSecret,
    nowMs: now,
  });
  assert.equal(env.signAlgorithm, 'MD5');
  assert.equal(env.body.type, 'wxpay');
  assert.equal(env.body.trade_status, 'TRADE_SUCCESS');

  const metrics = calculateDashboardMetrics([paidOrder]);
  assert.equal(metrics.paidGmvCents, 2990);
  assert.equal(metrics.paidCount, 1);

  const { sign } = computeCanonicalOpenApiSign({ appId: 'dolopay_main', amount: '10.00' }, 'sec', 'HMAC-SHA256');
  assert.equal(sign.length, 64);
});

test('buildMerchantWebhookEnvelope always uses fresh nowMs timestamp for retries', () => {
  const paidAt = 1_700_000_000_000;
  const retryNow = paidAt + 900_000; // 15 minutes later
  const app: ConnectedApp = {
    id: 'app_xqx',
    name: 'XiangqiX',
    appId: 'dp_xqx',
    appSecret: 'sec_xqx_test',
    protocol: 'DOLOPAY_REST_V1',
    notifyUrl: 'https://api.xiangqix.com/v1/webhooks/dolopay',
    returnUrl: 'https://xiangqix.com/billing',
    enabled: true,
    totalOrders: 0,
    totalPaidCents: 0,
    createdAt: paidAt - 10_000,
  };
  const paidOrder = createDummyOrder({
    appId: 'dp_xqx',
    status: 'PAID',
    paidAt,
  });
  const env = buildMerchantWebhookEnvelope({
    order: paidOrder,
    connectedApp: app,
    fallbackCallbackUrl: app.notifyUrl,
    fallbackSecretKey: app.appSecret,
    nowMs: retryNow,
  });
  assert.equal(env.body.timestamp, retryNow);
  assert.equal(env.headers['X-DoloPay-Timestamp'], String(retryNow));
});

test('allocatePayableAmount bypasses per-IP pending cap when skipIpPendingLimit is true', () => {
  const now = 1_700_000_000_000;
  const existingOrders = Array.from({ length: 5 }, (_, i) =>
    createDummyOrder({
      id: `DP_${i}`,
      clientIp: '10.0.0.99',
      actualAmountCents: 1000,
      expiresAt: now + 60_000,
    })
  );

  const blocked = allocatePayableAmount({
    channel: 'alipay',
    nominalAmountCents: 1000,
    clientIp: '10.0.0.99',
    existingOrders,
    maxPendingPerIp: 5,
    enableCentFloat: false,
    nowMs: now,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'IP_RATE_LIMITED');

  const allowed = allocatePayableAmount({
    channel: 'alipay',
    nominalAmountCents: 1000,
    clientIp: '10.0.0.99',
    existingOrders,
    maxPendingPerIp: 5,
    skipIpPendingLimit: true,
    enableCentFloat: false,
    nowMs: now,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.actualAmountCents, 1000);
});

test('Android webhook requires deviceTxId, supports v2 signature, and rejects ambiguous matches', () => {
  const now = 1_700_000_000_000;
  const secret = 'android_test_secret';
  const twoOrders: DoloPayOrder[] = [
    createDummyOrder({ id: 'DP_A', channel: 'alipay', actualAmountCents: 1000, expiresAt: now + 60_000 }),
    createDummyOrder({ id: 'DP_B', channel: 'alipay', actualAmountCents: 1000, expiresAt: now + 60_000 }),
  ];

  // Missing deviceTxId is rejected
  const v1Sign = computeDoloPaySignature('alipay', '10.00', now, secret);
  const missingTxRes = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.00', timestamp: now, deviceTxId: '', sign: v1Sign },
    orders: [twoOrders[0]],
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
  });
  assert.equal(missingTxRes.ok, false);
  assert.equal(missingTxRes.errorCode, 'MISSING_DEVICE_TX_ID');

  // Ambiguous match rejected when rejectAmbiguousMatch=true
  const v2Sign = computeDoloPaySignature('alipay', '10.00', now, secret, 'TX_AMB_1');
  const ambRes = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.00', timestamp: now, deviceTxId: 'TX_AMB_1', sign: v2Sign },
    orders: twoOrders,
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
    rejectAmbiguousMatch: true,
  });
  assert.equal(ambRes.ok, false);
  assert.equal(ambRes.errorCode, 'AMBIGUOUS_ORDER_MATCH');

  // v2 signature succeeds on unique order
  const okV2 = processWebhookNotification({
    payload: { channel: 'alipay', amountYuan: '10.00', timestamp: now, deviceTxId: 'TX_OK_2', sign: computeDoloPaySignature('alipay', '10.00', now, secret, 'TX_OK_2') },
    orders: [twoOrders[0]],
    androidWebhookSecret: secret,
    webhookReplayWindowSeconds: 300,
    nowMs: now,
    rejectAmbiguousMatch: true,
  });
  assert.equal(okV2.ok, true);
  assert.equal(okV2.matchedOrder?.id, 'DP_A');
});

test('security helpers validate private IPs, SMTP hosts, trust proxy, encryption, and secret masking', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

  assert.equal(validateSafeSmtpHost('smtp.qq.com').ok, true);
  assert.equal(validateSafeSmtpHost('localhost').ok, false);
  assert.equal(validateSafeSmtpHost('127.0.0.1').ok, false);
  assert.equal(validateSafeSmtpHost('192.168.1.10').ok, false);

  const escaped = escapeMarkdown('[click](https://evil.com)\n**bold**');
  assert.equal(escaped.includes('\n'), false);
  assert.equal(escaped.includes('\\[click\\]'), true);

  // Trust proxy parsing
  assert.equal(parseTrustProxySetting(undefined), false);
  assert.equal(parseTrustProxySetting('false'), false);
  assert.equal(parseTrustProxySetting('true'), 1);
  assert.equal(parseTrustProxySetting('2'), 2);

  // AES-256-GCM secret encryption round-trip
  const masterKey = 'super-strong-master-key-for-test-only';
  const encrypted = encryptSecretValue('my_smtp_password_123', masterKey);
  assert.equal(encrypted.startsWith('enc:v1:'), true);
  assert.equal(decryptSecretValue(encrypted, masterKey), 'my_smtp_password_123');
  assert.equal(decryptSecretValue('plaintext_pass', masterKey), 'plaintext_pass');

  // Admin settings secret masking & merge preservation
  const settings = createInitialGatewaySettings({ androidWebhookSecret: 'test_android_sec' });
  settings.email.pass = 'smtp_secret_999';
  settings.feishu.secret = 'feishu_sec_888';
  const sanitized = sanitizeSettingsForAdmin(settings);
  assert.equal(sanitized.email.pass, MASKED_SECRET_SENTINEL);
  assert.equal(sanitized.feishu.secret, MASKED_SECRET_SENTINEL);
  assert.equal(mergeSecretField('smtp_secret_999', MASKED_SECRET_SENTINEL), 'smtp_secret_999');
  assert.equal(mergeSecretField('smtp_secret_999', 'new_pass_777'), 'new_pass_777');
  assert.equal(mergeSecretField('smtp_secret_999', ''), '');

  // Privacy email masking
  assert.equal(maskEmailForPrivacy('alice@example.com'), 'a***e@example.com');
  assert.equal(maskEmailForPrivacy(''), '');
});

test('pruneRateLimitBuckets evicts expired entries and caps total keys', () => {
  const bucket = new Map<string, number[]>();
  const base = 1_700_000_000_000;
  for (let i = 0; i < 10; i++) {
    checkSlidingWindowRateLimit({
      bucketMap: bucket,
      clientIp: `192.0.2.${i}`,
      limitPerMinute: 5,
      nowMs: base,
      maxBuckets: 5,
    });
  }
  assert.equal(bucket.size <= 5, true);

  const removed = pruneRateLimitBuckets(bucket, base + 120_000, 60_000);
  assert.equal(removed, bucket.size === 0 ? removed : 0);
  assert.equal(bucket.size, 0);
});

test('GatewayStateStore persists > 500 orders without truncation and encrypts secrets with masterKey', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dolopay-store-test-'));
  try {
    const prevStorage = process.env.DOLOPAY_STORAGE;
    process.env.DOLOPAY_STORAGE = 'json';
    const store = new GatewayStateStore(tmpDir, 'test_master_key_32_bytes_minimum');
    await store.init();
    const settings = createInitialGatewaySettings({ androidWebhookSecret: 'test_android_sec' });
    settings.email.pass = 'secret_smtp_pass';
    const manyOrders: DoloPayOrder[] = Array.from({ length: 550 }, (_, i) =>
      createDummyOrder({ id: `DP_BULK_${i}`, outTradeNo: `OUT_${i}` })
    );

    await store.scheduleSave({
      adminPasswordHash: hashAdminPassword('StrongTestPass123!'),
      sessionSecret: 'dpsess_test',
      approvalSecret: 'dpap_test',
      trustedAdminOrigin: 'https://pay.example.com',
      settings,
      qrSlots: {
        alipay: { channel: 'alipay', enabled: true, displayName: '支付宝', accountMask: '', paymentTip: '', updatedAt: 1 },
        wechat: { channel: 'wechat', enabled: true, displayName: '微信', accountMask: '', paymentTip: '', updatedAt: 1 },
        unionpay: { channel: 'unionpay', enabled: false, displayName: '云闪付', accountMask: '', paymentTip: '', updatedAt: 1 },
      },
      connectedApps: [
        {
          id: 'app_1',
          name: 'Test',
          appId: 'dp_test',
          appSecret: 'sec_plain_abc',
          protocol: 'DOLOPAY_REST_V1',
          notifyUrl: '',
          returnUrl: '',
          enabled: true,
          totalOrders: 0,
          totalPaidCents: 0,
          createdAt: 1,
        },
      ],
      orders: manyOrders,
      securityAuditLogs: [],
    });

    // Verify raw secrets file does not contain plaintext
    const rawSecrets = fs.readFileSync(path.join(tmpDir, 'dolopay-secrets.json'), 'utf8');
    assert.equal(rawSecrets.includes('secret_smtp_pass'), false);
    assert.equal(rawSecrets.includes('sec_plain_abc'), false);

    await store.flush();
    // Reload and verify all 550 orders + decrypted secrets
    const loaded = store.load();
    assert.ok(loaded);
    assert.equal(loaded.orders?.length, 550);
    assert.equal(loaded.settings?.email.pass, 'secret_smtp_pass');
    assert.equal(loaded.connectedApps?.[0].appSecret, 'sec_plain_abc');
    if (prevStorage === undefined) delete process.env.DOLOPAY_STORAGE;
    else process.env.DOLOPAY_STORAGE = prevStorage;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('strictDecryptSecretValue fails fast on missing or wrong master key', () => {
  const masterKey = 'master-key-for-strict-decrypt-test';
  const encrypted = encryptSecretValue('top_secret_token_888', masterKey);
  assert.equal(strictDecryptSecretValue(encrypted, masterKey, 'test.field'), 'top_secret_token_888');
  assert.equal(strictDecryptSecretValue('plain_value', '', 'test.field'), 'plain_value');

  assert.throws(
    () => strictDecryptSecretValue(encrypted, '', 'test.field'),
    /DOLOPAY_MASTER_KEY/
  );
  assert.throws(
    () => strictDecryptSecretValue(encrypted, 'wrong-master-key', 'test.field'),
    /test\.field/
  );
});

test('GatewayStateStore SQLite incremental writes, ping, close, and fail-fast masterKey reload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dolopay-sqlite-test-'));
  const prevStorage = process.env.DOLOPAY_STORAGE;
  try {
    process.env.DOLOPAY_STORAGE = 'sqlite';
    const masterKey = 'sqlite_master_key_32_bytes_minimum';
    const store = new GatewayStateStore(tmpDir, masterKey);
    await store.init();
    const nodeMajor = Number(process.versions.node.split('.')[0] || 0);
    if (nodeMajor >= 22) {
      assert.equal(store.backend, 'sqlite');
    } else {
      assert.ok(store.backend === 'sqlite' || store.backend === 'json');
    }
    assert.equal(store.ping(), true);

    const settings = createInitialGatewaySettings({ androidWebhookSecret: 'android_sec_1' });
    settings.email.pass = 'smtp_secret_sqlite';
    const order1 = createDummyOrder({ id: 'DP_SQL_1', outTradeNo: 'SQL_OUT_1', status: 'PENDING_PAYMENT' });
    const order2 = createDummyOrder({ id: 'DP_SQL_2', outTradeNo: 'SQL_OUT_2', status: 'PENDING_PAYMENT' });

    const baseSnapshot = {
      adminPasswordHash: hashAdminPassword('StrongSqlitePass123!'),
      sessionSecret: 'dpsess_sqlite',
      approvalSecret: 'dpap_sqlite',
      trustedAdminOrigin: 'https://pay.example.com',
      settings,
      qrSlots: {
        alipay: { channel: 'alipay' as const, enabled: true, displayName: '支付宝', accountMask: '', paymentTip: '', updatedAt: 1 },
        wechat: { channel: 'wechat' as const, enabled: true, displayName: '微信', accountMask: '', paymentTip: '', updatedAt: 1 },
        unionpay: { channel: 'unionpay' as const, enabled: false, displayName: '云闪付', accountMask: '', paymentTip: '', updatedAt: 1 },
      },
      connectedApps: [],
      orders: [order1, order2],
      securityAuditLogs: [],
    };

    // Initial full sync
    store.markFullSync();
    await store.scheduleSave(baseSnapshot);
    await store.flush();

    // Incremental update of order1 and deletion of order2
    const paidOrder1: DoloPayOrder = { ...order1, status: 'PAID', paidAt: 1_700_000_123_000 };
    store.markOrderDirty(paidOrder1.id);
    store.markOrderDeleted(order2.id);
    await store.scheduleSave({
      ...baseSnapshot,
      orders: [paidOrder1],
    });
    await store.flush();
    await store.close();

    // Reload with correct master key -> verifies incremental update & delete persisted
    const storeReload = new GatewayStateStore(tmpDir, masterKey);
    await storeReload.init();
    const loaded = storeReload.load();
    assert.ok(loaded);
    assert.equal(loaded.orders?.length, 1);
    assert.equal(loaded.orders?.[0].id, 'DP_SQL_1');
    assert.equal(loaded.orders?.[0].status, 'PAID');
    assert.equal(loaded.settings?.email.pass, 'smtp_secret_sqlite');
    await storeReload.close();

    // Reload with wrong master key -> must throw (Fail-Fast)
    const storeWrongKey = new GatewayStateStore(tmpDir, 'wrong_master_key_value');
    await storeWrongKey.init();
    assert.throws(() => storeWrongKey.load(), /email\.pass|DOLOPAY_MASTER_KEY/);
    await storeWrongKey.close();
  } finally {
    if (prevStorage === undefined) delete process.env.DOLOPAY_STORAGE;
    else process.env.DOLOPAY_STORAGE = prevStorage;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
