/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  centsToYuan,
  computeCanonicalOpenApiSign,
  constantTimeEqual,
  pruneRateLimitBuckets,
  signOrderApprovalToken,
  sweepExpiredOrders,
  verifyAdminSessionToken,
  type ConnectedApp,
  type DoloPayOrder,
  type GatewaySettings,
  type PaymentChannel,
  type QrChannelSlot,
  type SecurityAuditEvent,
  type SettlementMethod,
} from '../core/dolopayEngine';
import { resolvePluginStates } from '../core/pluginRegistry';
import {
  createInitialAuditLogs,
  createInitialConnectedApps,
  createInitialGatewaySettings,
  createInitialOrders,
  createInitialQrSlots,
} from '../core/seedData';
import { dispatchMerchantWebhook, sendBuyerReceiptEmailIfConfigured } from './notifiers';
import { QrSlotFileCache } from './qrCache';
import {
  generateSecureSecret,
  hashAdminPassword,
  parseTrustProxySetting,
  sanitizeOriginFromHeaders,
  validateSafeHttpUrl,
  verifyAdminPasswordHash,
  type StoredPasswordHash,
} from './security';
import { broadcastOrderStatus } from './sseHub';
import { GatewayStateStore } from './stateStore';

export const WEBHOOK_RETRY_DELAYS_MS = [15_000, 60_000, 300_000];

export class GatewayContext {
  public readonly port: number;
  public readonly host: string;
  public readonly dataDir: string;
  public readonly uploadedQrDir: string;
  public readonly staticQrDir: string;
  public readonly trustProxy: boolean | number;
  public readonly publicCashierEnabled: boolean;
  public readonly envForceOverride: boolean;
  public readonly store: GatewayStateStore;
  public readonly qrCache: QrSlotFileCache;

  public adminPasswordHash: StoredPasswordHash | null = null;
  public sessionSecret: string;
  public approvalSecret: string;
  public trustedAdminOrigin: string;
  public settings: GatewaySettings;
  public qrSlots: Record<PaymentChannel, QrChannelSlot>;
  public connectedApps: ConnectedApp[];
  public orders: DoloPayOrder[];
  public securityAuditLogs: SecurityAuditEvent[];

  // O(1) order lookup indexes
  private ordersById = new Map<string, DoloPayOrder>();
  private ordersByAppAndOutTradeNo = new Map<string, DoloPayOrder>();

  // Rate limit buckets (periodically pruned to prevent memory leaks)
  public readonly ipOrderRateLimitBuckets = new Map<string, number[]>();
  public readonly ipLoginRateLimitBuckets = new Map<string, number[]>();
  public readonly ipWebhookRateLimitBuckets = new Map<string, number[]>();
  public readonly ipMarkPaidRateLimitBuckets = new Map<string, number[]>();
  public readonly ipApprovalRateLimitBuckets = new Map<string, number[]>();
  public readonly ipStatusRateLimitBuckets = new Map<string, number[]>();
  public readonly ipEpayRateLimitBuckets = new Map<string, number[]>();
  public readonly appOrderRateLimitBuckets = new Map<string, number[]>();

  // In-flight concurrency guards
  public readonly notifyingOrderIds = new Set<string>();
  private readonly settlingOrderIds = new Set<string>();
  private readonly retryingWebhookOrderIds = new Set<string>();
  private readonly defaultAndroidSecret: string;

  constructor() {
    const parsedPort = Number(process.env.PORT);
    this.port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
    this.host = process.env.HOST?.trim() || '0.0.0.0';
    this.dataDir = process.env.DOLOPAY_DATA_DIR?.trim()
      ? path.resolve(process.env.DOLOPAY_DATA_DIR.trim())
      : path.resolve(process.cwd(), '.data');
    this.uploadedQrDir = path.resolve(this.dataDir, 'qrcodes');
    this.staticQrDir = path.resolve(process.cwd(), 'public', 'qrcodes');

    this.trustProxy = parseTrustProxySetting(process.env.DOLOPAY_TRUST_PROXY);
    this.publicCashierEnabled = process.env.DOLOPAY_PUBLIC_CASHIER_ENABLED !== 'false';
    this.envForceOverride = process.env.DOLOPAY_ENV_FORCE_OVERRIDE === 'true';

    this.store = new GatewayStateStore(this.dataDir, process.env.DOLOPAY_MASTER_KEY);
    this.qrCache = new QrSlotFileCache(this.uploadedQrDir, this.staticQrDir);

    this.sessionSecret =
      process.env.DOLOPAY_SESSION_SECRET?.trim() || generateSecureSecret('dpsess', 24);
    this.approvalSecret =
      process.env.DOLOPAY_APPROVAL_SECRET?.trim() || generateSecureSecret('dpappr', 24);
    this.defaultAndroidSecret =
      process.env.DOLOPAY_ANDROID_SECRET?.trim() || generateSecureSecret('dpand', 16);
    const defaultAppSecret =
      process.env.DOLOPAY_API_SECRET?.trim() || generateSecureSecret('sec', 16);

    const initialEnvOriginCheck = validateSafeHttpUrl(
      process.env.PUBLIC_BASE_URL || process.env.APP_URL || ''
    );
    this.trustedAdminOrigin = initialEnvOriginCheck.ok
      ? initialEnvOriginCheck.origin
      : `http://localhost:${this.port}`;

    const shouldSeedDemo =
      process.env.DOLOPAY_SEED_DEMO === 'true' ||
      (process.env.NODE_ENV !== 'production' && process.env.DOLOPAY_SEED_DEMO !== 'false');

    const bootNowMs = Date.now();
    this.settings = createInitialGatewaySettings({
      androidWebhookSecret: this.defaultAndroidSecret,
      publicBaseUrl: initialEnvOriginCheck.ok ? initialEnvOriginCheck.origin : '',
    });
    this.qrSlots = createInitialQrSlots(bootNowMs);
    this.connectedApps = createInitialConnectedApps(bootNowMs, defaultAppSecret, shouldSeedDemo);
    this.orders = shouldSeedDemo ? createInitialOrders(bootNowMs, this.approvalSecret) : [];
    this.securityAuditLogs = createInitialAuditLogs(bootNowMs, shouldSeedDemo);
    this.rebuildOrderIndexes();
  }

  ensureDirectories() {
    for (const dir of [this.dataDir, this.uploadedQrDir, this.staticQrDir]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
    }
  }

  async init(): Promise<void> {
    this.ensureDirectories();
    await this.store.init();
    this.loadPersistedState();
    await this.saveState();

    if (process.env.NODE_ENV === 'production' && !this.adminPasswordHash) {
      console.warn(
        '[DoloPay] WARNING: Running in production without DOLOPAY_ADMIN_PASSWORD or initialized admin password! Set DOLOPAY_ADMIN_PASSWORD in .env immediately.'
      );
    }
  }

  private rebuildOrderIndexes() {
    this.ordersById.clear();
    this.ordersByAppAndOutTradeNo.clear();
    for (const o of this.orders) {
      this.ordersById.set(o.id, o);
      if (o.appId && o.outTradeNo) {
        const key = `${o.appId}::${o.outTradeNo}`;
        if (!this.ordersByAppAndOutTradeNo.has(key)) {
          this.ordersByAppAndOutTradeNo.set(key, o);
        }
      }
    }
  }

  public getOrderById(id: string): DoloPayOrder | undefined {
    return this.ordersById.get(id);
  }

  public findOrderByAppAndOutTradeNo(appId: string, outTradeNo: string): DoloPayOrder | undefined {
    return this.ordersByAppAndOutTradeNo.get(`${appId}::${outTradeNo}`);
  }

  public addOrder(order: DoloPayOrder) {
    this.orders = [order, ...this.orders];
    this.ordersById.set(order.id, order);
    if (order.appId && order.outTradeNo) {
      this.ordersByAppAndOutTradeNo.set(`${order.appId}::${order.outTradeNo}`, order);
    }
    this.store.markOrderDirty(order.id);
  }

  public replaceOrder(updated: DoloPayOrder) {
    this.orders = this.orders.map((o) => (o.id === updated.id ? updated : o));
    this.ordersById.set(updated.id, updated);
    if (updated.appId && updated.outTradeNo) {
      this.ordersByAppAndOutTradeNo.set(`${updated.appId}::${updated.outTradeNo}`, updated);
    }
    this.store.markOrderDirty(updated.id);
  }

  public setOrders(nextOrders: DoloPayOrder[]) {
    const prevIds = new Set(this.orders.map((o) => o.id));
    const nextIds = new Set(nextOrders.map((o) => o.id));
    for (const id of prevIds) {
      if (!nextIds.has(id)) {
        this.store.markOrderDeleted(id);
      }
    }
    for (const o of nextOrders) {
      const prev = this.ordersById.get(o.id);
      if (prev !== o) {
        this.store.markOrderDirty(o.id);
      }
    }
    this.orders = nextOrders;
    this.rebuildOrderIndexes();
  }

  public markCoreDirty() {
    this.store.markCoreDirty();
  }

  public getPendingWebhookRetryCount(): number {
    return this.orders.filter(
      (o) =>
        o.status === 'PAID' &&
        o.webhookStatus === 'FAILED' &&
        typeof o.nextWebhookRetryAt === 'number'
    ).length;
  }

  private applyEnvOverridesToSettings(
    base: GatewaySettings,
    hasPersistedSettings = false,
    forceOverride = this.envForceOverride
  ): GatewaySettings {
    const next: GatewaySettings = structuredClone(base);
    const shouldApply = (current: string) => forceOverride || !current.trim();

    if (process.env.PUBLIC_BASE_URL?.trim() && shouldApply(next.publicBaseUrl)) {
      const check = validateSafeHttpUrl(process.env.PUBLIC_BASE_URL.trim());
      if (check.ok) next.publicBaseUrl = check.origin;
    } else if (!next.publicBaseUrl && process.env.APP_URL?.trim()) {
      const check = validateSafeHttpUrl(process.env.APP_URL.trim());
      if (check.ok) next.publicBaseUrl = check.origin;
    }

    if (process.env.SMTP_HOST?.trim() && shouldApply(next.email.host)) {
      next.email.host = process.env.SMTP_HOST.trim();
      next.email.enabled = true;
    }
    if (
      process.env.SMTP_PORT?.trim() &&
      (forceOverride || !hasPersistedSettings || !next.email.port)
    ) {
      const p = Number(process.env.SMTP_PORT.trim());
      if (Number.isFinite(p) && p > 0) {
        next.email.port = p;
        next.email.secure = p === 465;
      }
    }
    if (process.env.SMTP_USER?.trim() && shouldApply(next.email.user)) {
      next.email.user = process.env.SMTP_USER.trim();
    }
    if (process.env.SMTP_PASS?.trim() && shouldApply(next.email.pass)) {
      next.email.pass = process.env.SMTP_PASS.trim();
    }
    if (process.env.SMTP_FROM?.trim() && shouldApply(next.email.from)) {
      next.email.from = process.env.SMTP_FROM.trim();
    }
    if (process.env.ADMIN_EMAIL?.trim() && shouldApply(next.email.adminTo)) {
      next.email.adminTo = process.env.ADMIN_EMAIL.trim();
    }

    if (process.env.FEISHU_WEBHOOK_URL?.trim() && shouldApply(next.feishu.webhookUrl)) {
      next.feishu.webhookUrl = process.env.FEISHU_WEBHOOK_URL.trim();
      next.feishu.enabled = true;
    }
    const feishuSecret = (process.env.FEISHU_WEBHOOK_SECRET || process.env.FEISHU_SECRET || '').trim();
    if (feishuSecret && shouldApply(next.feishu.secret)) {
      next.feishu.secret = feishuSecret;
    }

    if (process.env.DINGTALK_WEBHOOK_URL?.trim() && shouldApply(next.dingtalk.webhookUrl)) {
      next.dingtalk.webhookUrl = process.env.DINGTALK_WEBHOOK_URL.trim();
      next.dingtalk.enabled = true;
    }
    const dingtalkSecret = (
      process.env.DINGTALK_WEBHOOK_SECRET ||
      process.env.DINGTALK_SECRET ||
      ''
    ).trim();
    if (dingtalkSecret && shouldApply(next.dingtalk.secret)) {
      next.dingtalk.secret = dingtalkSecret;
    }

    if (process.env.WECOM_WEBHOOK_URL?.trim() && shouldApply(next.wecom.webhookUrl)) {
      next.wecom.webhookUrl = process.env.WECOM_WEBHOOK_URL.trim();
      next.wecom.enabled = true;
    }

    if (
      process.env.DOLOPAY_SITE_TITLE?.trim() &&
      (forceOverride || !hasPersistedSettings || !next.siteTitle.trim())
    ) {
      next.siteTitle = process.env.DOLOPAY_SITE_TITLE.trim().slice(0, 50);
    }

    if (process.env.BARK_PUSH_URL?.trim() && shouldApply(next.bark.pushUrl)) {
      next.bark.pushUrl = process.env.BARK_PUSH_URL.trim();
    }
    if (process.env.TELEGRAM_BOT_TOKEN?.trim() && shouldApply(next.telegram.botToken)) {
      next.telegram.botToken = process.env.TELEGRAM_BOT_TOKEN.trim();
    }
    if (process.env.TELEGRAM_CHAT_ID?.trim() && shouldApply(next.telegram.chatId)) {
      next.telegram.chatId = process.env.TELEGRAM_CHAT_ID.trim();
    }
    if (
      process.env.DOLOPAY_ANDROID_SECRET?.trim() &&
      (forceOverride || !hasPersistedSettings || !next.androidWebhookSecret.trim())
    ) {
      next.androidWebhookSecret = process.env.DOLOPAY_ANDROID_SECRET.trim();
    }

    const resolvedPlugins = resolvePluginStates(
      next.plugins,
      process.env.DOLOPAY_ENABLED_PLUGINS,
      process.env.DOLOPAY_DISABLED_PLUGINS
    );
    next.plugins = resolvedPlugins.states;
    return next;
  }

  private loadPersistedState() {
    let hasPersistedSettings = false;
    const parsed = this.store.load();
    if (parsed) {
      if (parsed.adminPasswordHash?.salt && parsed.adminPasswordHash?.hash) {
        this.adminPasswordHash = parsed.adminPasswordHash;
      }
      if (parsed.sessionSecret && !process.env.DOLOPAY_SESSION_SECRET?.trim()) {
        this.sessionSecret = parsed.sessionSecret;
      }
      if (parsed.approvalSecret && !process.env.DOLOPAY_APPROVAL_SECRET?.trim()) {
        this.approvalSecret = parsed.approvalSecret;
      }
      if (parsed.trustedAdminOrigin) {
        const originCheck = validateSafeHttpUrl(parsed.trustedAdminOrigin);
        if (originCheck.ok) {
          this.trustedAdminOrigin = originCheck.origin;
        }
      }
      if (parsed.settings) {
        hasPersistedSettings = true;
        const defaults = createInitialGatewaySettings({
          androidWebhookSecret: this.defaultAndroidSecret,
        });
        this.settings = {
          ...defaults,
          ...parsed.settings,
          email: { ...defaults.email, ...(parsed.settings.email || {}) },
          feishu: { ...defaults.feishu, ...(parsed.settings.feishu || {}) },
          dingtalk: { ...defaults.dingtalk, ...(parsed.settings.dingtalk || {}) },
          wecom: { ...defaults.wecom, ...(parsed.settings.wecom || {}) },
          bark: { ...defaults.bark, ...(parsed.settings.bark || {}) },
          telegram: { ...defaults.telegram, ...(parsed.settings.telegram || {}) },
          plugins: { ...defaults.plugins, ...(parsed.settings.plugins || {}) },
        };
      }
      if (parsed.qrSlots) {
        const defaultSlots = createInitialQrSlots(Date.now());
        this.qrSlots = {
          alipay: { ...defaultSlots.alipay, ...(parsed.qrSlots.alipay || {}) },
          wechat: { ...defaultSlots.wechat, ...(parsed.qrSlots.wechat || {}) },
          unionpay: { ...defaultSlots.unionpay, ...(parsed.qrSlots.unionpay || {}) },
        };
      }
      if (Array.isArray(parsed.connectedApps) && parsed.connectedApps.length > 0) {
        this.connectedApps = parsed.connectedApps;
      }
      if (Array.isArray(parsed.orders)) {
        this.orders = parsed.orders;
      }
      if (Array.isArray(parsed.securityAuditLogs)) {
        this.securityAuditLogs = parsed.securityAuditLogs.slice(0, 200);
      }
    }

    // When DOLOPAY_ADMIN_PASSWORD is set in .env, always enforce it on startup so rotating it in .env works reliably
    const envAdminPwd = process.env.DOLOPAY_ADMIN_PASSWORD?.trim();
    if (envAdminPwd) {
      if (!this.adminPasswordHash || !verifyAdminPasswordHash(envAdminPwd, this.adminPasswordHash)) {
        this.adminPasswordHash = hashAdminPassword(envAdminPwd);
        this.store.markCoreDirty();
      }
    }

    const beforeSettingsJson = JSON.stringify(this.settings);
    this.settings = this.applyEnvOverridesToSettings(this.settings, hasPersistedSettings);
    if (JSON.stringify(this.settings) !== beforeSettingsJson) {
      this.store.markCoreDirty();
    }

    const now = Date.now();
    this.orders = this.orders.map((o) => {
      if (!o.approvalToken || !o.approvalToken.startsWith('dpap_')) {
        const upgraded = {
          ...o,
          approvalToken: signOrderApprovalToken(
            o.id,
            o.createdAt || now,
            now + 7 * 86400_000,
            this.approvalSecret
          ),
          notificationLogs: Array.isArray(o.notificationLogs) ? o.notificationLogs : [],
        };
        this.store.markOrderDirty(o.id);
        return upgraded;
      }
      return {
        ...o,
        notificationLogs: Array.isArray(o.notificationLogs) ? o.notificationLogs : [],
      };
    });
    this.rebuildOrderIndexes();
  }

  public saveState(): Promise<void> {
    return this.store.scheduleSave({
      adminPasswordHash: this.adminPasswordHash,
      sessionSecret: this.sessionSecret,
      approvalSecret: this.approvalSecret,
      trustedAdminOrigin: this.trustedAdminOrigin,
      settings: this.settings,
      qrSlots: this.qrSlots,
      connectedApps: this.connectedApps,
      orders: this.orders,
      securityAuditLogs: this.securityAuditLogs.slice(0, 200),
    });
  }

  public appendAuditLog(
    level: SecurityAuditEvent['level'],
    eventType: SecurityAuditEvent['eventType'],
    clientIp: string,
    summary: string
  ) {
    const now = Date.now();
    this.securityAuditLogs = [
      {
        id: `sec_${now}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: now,
        level,
        eventType,
        clientIp,
        summary,
      },
      ...this.securityAuditLogs,
    ].slice(0, 200);
    this.store.markAuditDirty();
  }

  public extractClientIp(req: Request): string {
    if (this.trustProxy) {
      if (req.ip && req.ip.trim()) {
        return req.ip.trim();
      }
    }
    return req.socket.remoteAddress || '127.0.0.1';
  }

  public generateOrderId(nowMs: number): string {
    return `DP${nowMs.toString().slice(-8)}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  public generate6DigitRemarkCode(nowMs: number): string {
    const activeCodes = new Set(
      this.orders
        .filter((o) => o.status === 'PENDING_PAYMENT' || o.status === 'AWAITING_APPROVAL')
        .map((o) => o.remarkCode)
    );
    for (let i = 0; i < 20; i++) {
      const code = String(crypto.randomInt(100000, 999999));
      if (!activeCodes.has(code)) return code;
    }
    return String(nowMs).slice(-6);
  }

  public recordTrustedAdminOriginFromRequest(req: Request) {
    const protoHeader = this.trustProxy
      ? (typeof req.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto']) ||
        req.protocol ||
        'http'
      : req.protocol || 'http';
    const hostHeader = this.trustProxy
      ? (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
        req.headers.host
      : req.headers.host;

    const sanitized = sanitizeOriginFromHeaders(protoHeader, hostHeader);
    if (sanitized && sanitized !== this.trustedAdminOrigin) {
      this.trustedAdminOrigin = sanitized;
      this.store.markCoreDirty();
    }
  }

  public resolveTrustedPublicBaseUrl(): string {
    if (this.settings.publicBaseUrl?.trim()) {
      const check = validateSafeHttpUrl(this.settings.publicBaseUrl.trim());
      if (check.ok) return check.origin;
    }
    const envUrl = (process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').trim();
    if (envUrl) {
      const check = validateSafeHttpUrl(envUrl);
      if (check.ok) return check.origin;
    }
    return this.trustedAdminOrigin || `http://localhost:${this.port}`;
  }

  public buildOrderApprovalUrl(baseUrl: string, order: DoloPayOrder): string {
    return `${baseUrl}/approve?orderId=${encodeURIComponent(order.id)}&token=${encodeURIComponent(
      order.approvalToken
    )}`;
  }

  public buildQrSlotsStatusForClient(): Record<
    PaymentChannel,
    QrChannelSlot & {
      hasImage: boolean;
      imageSource: 'uploaded' | 'static' | 'none';
      imageUrl: string | null;
    }
  > {
    const channels: PaymentChannel[] = ['alipay', 'wechat', 'unionpay'];
    const result = {} as Record<
      PaymentChannel,
      QrChannelSlot & {
        hasImage: boolean;
        imageSource: 'uploaded' | 'static' | 'none';
        imageUrl: string | null;
      }
    >;

    for (const ch of channels) {
      const slot = this.qrSlots[ch];
      const resolved = this.qrCache.resolve(ch, slot);
      result[ch] = {
        ...slot,
        hasImage: resolved.exists,
        imageSource: resolved.source,
        imageUrl: resolved.exists ? `/api/v1/public/qrcode/${ch}?v=${resolved.updatedAtMs}` : null,
      };
    }
    return result;
  }

  public getEnabledChannels(): PaymentChannel[] {
    const base: PaymentChannel[] = ['alipay', 'wechat'];
    if (this.settings.plugins.unionpay) {
      base.push('unionpay');
    }
    return base.filter((ch) => this.qrSlots[ch]?.enabled !== false);
  }

  public extractAdminToken(req: Request): string | null {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    const tokenHeader = req.headers['x-dolopay-admin-token'];
    if (typeof tokenHeader === 'string' && tokenHeader.trim() !== '') {
      return tokenHeader.trim();
    }
    return null;
  }

  public requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!this.adminPasswordHash) {
      return res.status(403).json({
        code: 403,
        errorCode: 'ADMIN_NOT_INITIALIZED',
        msg: '请先设置管理后台初始访问密码',
      });
    }
    const token = this.extractAdminToken(req);
    if (!verifyAdminSessionToken(token, 'dolopay_admin', this.sessionSecret, Date.now())) {
      return res.status(401).json({
        code: 401,
        errorCode: 'ADMIN_UNAUTHORIZED',
        msg: '管理员会话未登录或已过期，请验证密码',
      });
    }
    this.recordTrustedAdminOriginFromRequest(req);
    next();
  };

  public verifyMerchantHeaderAuth(
    req: Request,
    signedFields: Record<string, string | number | undefined>,
    nowMs: number
  ): { ok: true; app: ConnectedApp } | { ok: false; present: boolean; error: string } {
    const appIdHeader = req.headers['x-dolopay-app-id'];
    const tsHeader = req.headers['x-dolopay-timestamp'];
    const sigHeader = req.headers['x-dolopay-signature'];
    const appId = typeof appIdHeader === 'string' ? appIdHeader.trim() : '';
    const tsRaw = typeof tsHeader === 'string' ? tsHeader.trim() : '';
    const sig = typeof sigHeader === 'string' ? sigHeader.trim() : '';

    if (!appId && !tsRaw && !sig) {
      return { ok: false, present: false, error: '未提供商户签名请求头' };
    }
    if (!appId || !tsRaw || !sig) {
      return { ok: false, present: true, error: '商户签名请求头不完整' };
    }
    const ts = Number(tsRaw);
    if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > 300_000) {
      return { ok: false, present: true, error: '商户请求时间戳无效或已过期' };
    }
    const app = this.connectedApps.find((a) => a.appId === appId && a.enabled);
    if (!app) {
      return { ok: false, present: true, error: '无效或已禁用的商户 appId' };
    }
    const { sign: expectedSign } = computeCanonicalOpenApiSign(
      { ...signedFields, appId: app.appId, timestamp: ts },
      app.appSecret,
      'HMAC-SHA256'
    );
    if (!constantTimeEqual(sig, expectedSign)) {
      return { ok: false, present: true, error: '商户请求 HMAC-SHA256 签名校验未通过' };
    }
    return { ok: true, app };
  }

  public buildPublicOrderPayload(order: DoloPayOrder) {
    const qrInfo = this.buildQrSlotsStatusForClient()[order.channel];
    const safeReturnUrl =
      order.returnUrl && validateSafeHttpUrl(order.returnUrl).ok ? order.returnUrl : undefined;
    return {
      orderId: order.id,
      outTradeNo: order.outTradeNo,
      productTitle: order.productTitle,
      channel: order.channel,
      nominalAmountCents: order.nominalAmountCents,
      actualAmountCents: order.actualAmountCents,
      nominalAmountYuan: centsToYuan(order.nominalAmountCents),
      actualAmountYuan: centsToYuan(order.actualAmountCents),
      remarkCode: order.remarkCode,
      status: order.status,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
      paidAt: order.paidAt ?? null,
      returnUrl: safeReturnUrl,
      qrCode: {
        hasImage: qrInfo.hasImage,
        imageUrl: qrInfo.imageUrl,
        displayName: qrInfo.displayName,
        accountMask: qrInfo.accountMask,
        paymentTip: qrInfo.paymentTip,
      },
    };
  }

  public async settleAndApproveOrder(params: {
    order: DoloPayOrder;
    settlementMethod: SettlementMethod;
    clientIp: string;
  }): Promise<DoloPayOrder> {
    const nowMs = Date.now();
    const { order, settlementMethod, clientIp } = params;

    const latest = this.getOrderById(order.id) || order;
    if (latest.status === 'PAID' || this.settlingOrderIds.has(order.id)) {
      return latest;
    }

    this.settlingOrderIds.add(order.id);
    try {
      const committedOrder: DoloPayOrder = {
        ...latest,
        status: 'PAID',
        paidAt: nowMs,
        settlementMethod,
        nextWebhookRetryAt: undefined,
      };

      const connectedApp = this.connectedApps.find((a) => a.appId === committedOrder.appId);
      this.replaceOrder(committedOrder);

      if (connectedApp) {
        this.connectedApps = this.connectedApps.map((a) =>
          a.id === connectedApp.id
            ? {
                ...a,
                totalOrders: a.totalOrders + 1,
                totalPaidCents: a.totalPaidCents + committedOrder.actualAmountCents,
              }
            : a
        );
        this.store.markCoreDirty();
      }

      this.appendAuditLog(
        'INFO',
        'ORDER_APPROVED',
        clientIp,
        `订单 ${committedOrder.id} (¥${centsToYuan(committedOrder.actualAmountCents)} · 口令 ${committedOrder.remarkCode}) 已核销放行 [${settlementMethod}]`
      );
      broadcastOrderStatus(committedOrder.id, this.buildPublicOrderPayload(committedOrder));
      void this.saveState();

      const webhookResult = await dispatchMerchantWebhook({
        order: committedOrder,
        connectedApp,
        fallbackSecretKey: connectedApp?.appSecret || this.sessionSecret,
        nowMs: Date.now(),
      });

      const nextAttempts = (committedOrder.webhookAttempts || 0) + 1;
      const nextRetryAt =
        webhookResult.status === 'FAILED' && nextAttempts <= WEBHOOK_RETRY_DELAYS_MS.length
          ? Date.now() + WEBHOOK_RETRY_DELAYS_MS[nextAttempts - 1]
          : undefined;

      const finalOrder: DoloPayOrder = {
        ...committedOrder,
        webhookStatus: webhookResult.status,
        webhookAttempts: nextAttempts,
        webhookLastResponse: webhookResult.responseText,
        nextWebhookRetryAt: nextRetryAt,
      };

      this.replaceOrder(finalOrder);
      void this.saveState();

      void sendBuyerReceiptEmailIfConfigured(this.settings, finalOrder);
      return finalOrder;
    } finally {
      this.settlingOrderIds.delete(order.id);
    }
  }

  /**
   * 持久化 Webhook 重试扫描（支持进程重启后自动恢复重试）
   */
  public async processDueWebhookRetries(nowMs: number): Promise<void> {
    const dueOrders = this.orders.filter(
      (o) =>
        o.status === 'PAID' &&
        o.webhookStatus === 'FAILED' &&
        typeof o.nextWebhookRetryAt === 'number' &&
        o.nextWebhookRetryAt <= nowMs &&
        !this.retryingWebhookOrderIds.has(o.id)
    );

    for (const current of dueOrders) {
      this.retryingWebhookOrderIds.add(current.id);
      try {
        const connectedApp = this.connectedApps.find((a) => a.appId === current.appId);
        const result = await dispatchMerchantWebhook({
          order: current,
          connectedApp,
          fallbackSecretKey: connectedApp?.appSecret || this.sessionSecret,
          nowMs: Date.now(),
        });
        const nextAttempts = (current.webhookAttempts || 0) + 1;
        const retryIdx = nextAttempts - 1;
        const nextRetryAt =
          result.status === 'FAILED' && retryIdx < WEBHOOK_RETRY_DELAYS_MS.length
            ? Date.now() + WEBHOOK_RETRY_DELAYS_MS[retryIdx]
            : undefined;

        const updated: DoloPayOrder = {
          ...current,
          webhookStatus: result.status,
          webhookAttempts: nextAttempts,
          webhookLastResponse: result.responseText,
          nextWebhookRetryAt: nextRetryAt,
        };
        this.replaceOrder(updated);
        void this.saveState();
      } finally {
        this.retryingWebhookOrderIds.delete(current.id);
      }
    }
  }

  public runMaintenanceSweep(nowMs: number) {
    const { updatedOrders, expiredOrderIds } = sweepExpiredOrders(this.orders, nowMs);
    if (expiredOrderIds.length > 0) {
      this.setOrders(updatedOrders);
      for (const id of expiredOrderIds) {
        const expired = this.getOrderById(id);
        if (expired) {
          broadcastOrderStatus(id, this.buildPublicOrderPayload(expired));
        }
      }
      void this.saveState();
    }
  }

  public pruneAllRateLimits(nowMs: number) {
    pruneRateLimitBuckets(this.ipOrderRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipLoginRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipWebhookRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipMarkPaidRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipApprovalRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipStatusRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.ipEpayRateLimitBuckets, nowMs);
    pruneRateLimitBuckets(this.appOrderRateLimitBuckets, nowMs);
  }
}
