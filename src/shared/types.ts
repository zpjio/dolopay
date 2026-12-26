/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PluginStates } from '../core/pluginRegistry';

export type PaymentChannel = 'alipay' | 'wechat' | 'unionpay';

export type OrderStatus =
  | 'PENDING_PAYMENT'    // 待买家扫码支付
  | 'AWAITING_APPROVAL'  // 买家已申报付款，等待飞书/邮件/钉钉/企业微信审批
  | 'PAID'               // 已核销入账
  | 'EXPIRED'            // 超时过期
  | 'REJECTED';          // 管理员驳回

export type FloatStrategy =
  | 'EXACT_THEN_INCREMENT'
  | 'ALWAYS_INCREMENT'
  | 'EXACT_THEN_DECREMENT';

export type SettlementMethod =
  | 'APPROVAL_LINK'      // 飞书/邮件/钉钉/企业微信签名确认页一键核销
  | 'MANUAL_ADMIN'       // 管理后台人工核销
  | 'ANDROID_WEBHOOK';   // 安卓通知栏监听自动核销

export type WebhookDeliveryStatus = 'IDLE' | 'DELIVERED' | 'FAILED' | 'SKIPPED';

export type IntegrationProtocol =
  | 'DOLOPAY_REST_V1'
  | 'EPAY_COMPAT'
  | 'STRIPE_WEBHOOK';

export type ApprovalNotifierId = 'email' | 'feishu' | 'dingtalk' | 'wecom' | 'bark' | 'telegram';

export type SecurityAuditEventType =
  | 'SIGNATURE_REJECTED'
  | 'REPLAY_TIMESTAMP_EXPIRED'
  | 'DUPLICATE_TX_BLOCKED'
  | 'IP_RATE_LIMITED'
  | 'ADMIN_LOGIN_SUCCESS'
  | 'ADMIN_LOGIN_FAILED'
  | 'ADMIN_BOOTSTRAPPED'
  | 'ADMIN_PASSWORD_CHANGED'
  | 'WEBHOOK_VERIFIED'
  | 'ORDER_APPROVED'
  | 'ORDER_REJECTED'
  | 'NOTIFIER_DISPATCHED';

export interface SecurityAuditEvent {
  id: string;
  timestamp: number;
  level: 'INFO' | 'WARN' | 'CRITICAL';
  eventType: SecurityAuditEventType;
  clientIp: string;
  summary: string;
}

export interface NotificationDeliveryLog {
  channel: ApprovalNotifierId;
  channelName: string;
  ok: boolean;
  skipped?: boolean;
  message: string;
  sentAt: number;
}

export interface EmailSmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  adminTo: string;
  sendBuyerReceipt: boolean;
}

export interface FeishuNotifierConfig {
  enabled: boolean;
  webhookUrl: string;
  secret: string;
}

export interface DingTalkNotifierConfig {
  enabled: boolean;
  webhookUrl: string;
  secret: string;
}

export interface WeComNotifierConfig {
  enabled: boolean;
  webhookUrl: string;
}

export interface BarkNotifierConfig {
  pushUrl: string;
  group: string;
}

export interface TelegramNotifierConfig {
  botToken: string;
  chatId: string;
}

export interface QrChannelSlot {
  channel: PaymentChannel;
  enabled: boolean;
  displayName: string;
  accountMask: string;
  paymentTip: string;
  uploadedFileName?: string;
  updatedAt: number;
}

export interface ConnectedApp {
  id: string;
  name: string;
  appId: string;
  appSecret: string;
  protocol: IntegrationProtocol;
  notifyUrl: string;
  returnUrl: string;
  enabled: boolean;
  totalOrders: number;
  totalPaidCents: number;
  createdAt: number;
}

export interface GatewaySettings {
  siteTitle: string;
  publicBaseUrl: string;
  orderTtlSeconds: number;
  maxPendingPerIp: number;
  rateLimitPerMinute: number;
  // Optional cent-float settings (active when plugins.centFloat is true)
  floatStrategy: FloatStrategy;
  maxFloatSteps: number;
  // Core Default Approval Channels (simultaneous multi-channel supported)
  email: EmailSmtpConfig;
  feishu: FeishuNotifierConfig;
  dingtalk: DingTalkNotifierConfig;
  wecom: WeComNotifierConfig;
  // Optional Extension Notifier Configs
  bark: BarkNotifierConfig;
  telegram: TelegramNotifierConfig;
  // Optional Android Listener Webhook Config
  androidWebhookSecret: string;
  webhookReplayWindowSeconds: number;
  // Modular Plugin Toggles
  plugins: PluginStates;
}

export interface DoloPayOrder {
  id: string;
  outTradeNo: string;
  appId?: string;
  appName?: string;
  protocol?: IntegrationProtocol;
  attach?: string;
  notifyUrl?: string;
  returnUrl?: string;
  productTitle: string;
  channel: PaymentChannel;
  nominalAmountCents: number;
  actualAmountCents: number;
  remarkCode: string;
  payerNickName: string;
  payerEmail: string;
  payerMessage: string;
  clientIp: string;
  status: OrderStatus;
  createdAt: number;
  expiresAt: number;
  paidAt?: number;
  rejectedAt?: number;
  settlementMethod?: SettlementMethod;
  approvalToken: string;
  notificationLogs: NotificationDeliveryLog[];
  lastNotifiedAt?: number;
  notifyCount?: number;
  webhookStatus: WebhookDeliveryStatus;
  webhookAttempts: number;
  webhookLastResponse?: string;
  nextWebhookRetryAt?: number;
  deviceTransactionId?: string;
  isDemo?: boolean;
}

export interface WebhookNotifyPayload {
  channel: PaymentChannel;
  amountYuan: string;
  timestamp: number;
  deviceTxId: string;
  deviceName?: string;
  sign: string;
}

export interface AllocateAmountResult {
  ok: boolean;
  actualAmountCents?: number;
  floatDeltaCents?: number;
  errorCode?: 'INVALID_AMOUNT' | 'IP_RATE_LIMITED' | 'AMOUNT_POOL_EXHAUSTED';
  errorMessage?: string;
}

export interface DashboardMetrics {
  paidGmvCents: number;
  paidCount: number;
  totalOrdersCount: number;
  pendingPaymentCount: number;
  pendingApprovalCount: number;
  expiredCount: number;
  conversionRatePercent: number;
  channelStats: Record<
    PaymentChannel,
    {
      paidCents: number;
      paidCount: number;
    }
  >;
}

export interface MerchantWebhookEnvelope {
  targetUrl: string;
  protocol: IntegrationProtocol;
  method: 'POST';
  headers: Record<string, string>;
  body: Record<string, string | number>;
  canonicalString: string;
  signature: string;
  signAlgorithm: 'HMAC-SHA256' | 'MD5';
}
