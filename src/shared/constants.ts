/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PaymentChannel } from './types';

export const CHANNEL_META: Record<
  PaymentChannel,
  {
    name: string;
    shortName: string;
    appHint: string;
    accentText: string;
    accentBg: string;
    softBg: string;
    border: string;
    staticFileHint: string;
  }
> = {
  alipay: {
    name: '支付宝个人收款码',
    shortName: '支付宝',
    appHint: '打开支付宝 [扫一扫] 付款',
    accentText: 'text-blue-600',
    accentBg: 'bg-blue-600',
    softBg: 'bg-blue-50',
    border: 'border-blue-200',
    staticFileHint: 'public/qrcodes/alipay.png',
  },
  wechat: {
    name: '微信个人收款码',
    shortName: '微信支付',
    appHint: '打开微信 [扫一扫] 付款',
    accentText: 'text-emerald-600',
    accentBg: 'bg-emerald-600',
    softBg: 'bg-emerald-50',
    border: 'border-emerald-200',
    staticFileHint: 'public/qrcodes/wechat.png',
  },
  unionpay: {
    name: '云闪付个人收款码',
    shortName: '云闪付',
    appHint: '打开云闪付或银行 App [扫一扫]',
    accentText: 'text-rose-600',
    accentBg: 'bg-rose-600',
    softBg: 'bg-rose-50',
    border: 'border-rose-200',
    staticFileHint: 'public/qrcodes/unionpay.png',
  },
};

export const PROTOCOL_META = {
  DOLOPAY_REST_V1: {
    name: 'DoloPay REST API v1',
    shortName: 'REST v1 (HMAC-SHA256)',
    desc: '标准 JSON + ASCII 字典序 HMAC-SHA256 签名，适合个人网站与自研 SaaS 接入',
  },
  EPAY_COMPAT: {
    name: '易支付兼容协议 (EPay · MD5)',
    shortName: '易支付兼容 (MD5)',
    desc: '标准 RFC 1321 MD5 签名，零代码对接独角数卡、鲸发卡、V2Board、WHMCS 等现成插件',
  },
  STRIPE_WEBHOOK: {
    name: 'Stripe 风格签名事件流',
    shortName: 'Stripe Webhook',
    desc: '采用 X-DoloPay-Signature: t=...,v1=... 时间戳防重放签名头',
  },
} as const;

export const SMTP_PRESETS = [
  {
    id: 'qq',
    label: 'QQ 邮箱',
    host: 'smtp.qq.com',
    port: 465,
    secure: true,
    tip: '账号填 QQ 邮箱，密码填在 QQ 邮箱「设置 → 账号 → POP3/SMTP」获取的 16 位授权码',
  },
  {
    id: '163',
    label: '163 邮箱',
    host: 'smtp.163.com',
    port: 465,
    secure: true,
    tip: '账号填 163 邮箱，密码填在网页版「设置 → POP3/SMTP」开启后生成的授权密码',
  },
  {
    id: 'gmail',
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    tip: '开启 Google 两步验证后，在「应用专用密码」生成 16 位密码填入',
  },
  {
    id: 'resend',
    label: 'Resend SMTP',
    host: 'smtp.resend.com',
    port: 465,
    secure: true,
    tip: '用户名固定为 resend，密码填写 Resend API Key（免费额度每月 3,000 封）',
  },
] as const;
