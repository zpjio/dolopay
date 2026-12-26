/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import crypto from 'crypto';
import net from 'net';
import dns from 'dns';
import path from 'path';
import {
  isMaskedSecret,
  MASKED_SECRET_SENTINEL,
  maskSensitiveSecret,
} from '../shared/format';
import type { ConnectedApp, GatewaySettings } from '../shared/types';

export interface StoredPasswordHash {
  salt: string;
  hash: string;
}

export function hashAdminPassword(password: string): StoredPasswordHash {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyAdminPasswordHash(password: string, stored: StoredPasswordHash): boolean {
  if (!stored?.salt || !stored?.hash) return false;
  try {
    const derived = crypto.scryptSync(password, stored.salt, 64);
    const expected = Buffer.from(stored.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateSecureSecret(prefix: string, bytes = 20): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

/**
 * 解析 DOLOPAY_TRUST_PROXY 环境变量，支持 false / true / 数字跳数（如 1、2）
 */
export function parseTrustProxySetting(raw: string | undefined): boolean | number {
  const val = String(raw || '').trim().toLowerCase();
  if (!val || val === 'false' || val === '0') return false;
  if (val === 'true') return 1;
  const hops = Number(val);
  if (Number.isInteger(hops) && hops > 0 && hops <= 10) {
    return hops;
  }
  return false;
}

/**
 * 可选 AES-256-GCM 落盘密钥加密（配置 DOLOPAY_MASTER_KEY 时启用）
 */
export const ENC_PREFIX = 'enc:v1:';

function deriveAesKey(masterKey: string): Buffer {
  return crypto.createHash('sha256').update(`dolopay-master-v1:${masterKey}`, 'utf8').digest();
}

export function encryptSecretValue(plain: string, masterKey?: string): string {
  const keyStr = String(masterKey || '').trim();
  if (!plain || !keyStr || plain.startsWith(ENC_PREFIX)) return plain;
  const key = deriveAesKey(keyStr);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecretValue(stored: string, masterKey?: string): string {
  if (!stored || !stored.startsWith(ENC_PREFIX)) return stored;
  const keyStr = String(masterKey || '').trim();
  if (!keyStr) return '';
  try {
    const parts = stored.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveAesKey(keyStr), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * 严格模式解密：当持久化数据存在 enc:v1: 密文但缺失 DOLOPAY_MASTER_KEY 或密钥不匹配时直接抛出致命异常，
 * 避免静默回退为空串/密文导致验签失效或二次覆盖损坏数据。
 */
export function strictDecryptSecretValue(
  stored: string,
  masterKey?: string,
  fieldName = 'secret'
): string {
  if (!stored || !stored.startsWith(ENC_PREFIX)) return stored;
  const keyStr = String(masterKey || '').trim();
  if (!keyStr) {
    throw new Error(
      `Persisted field "${fieldName}" is encrypted (enc:v1:), but DOLOPAY_MASTER_KEY is not set.`
    );
  }
  const parts = stored.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error(`Persisted field "${fieldName}" has malformed encrypted payload.`);
  }
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveAesKey(keyStr), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(
      `Failed to decrypt persisted field "${fieldName}". Verify DOLOPAY_MASTER_KEY matches the key used to encrypt the data.`
    );
  }
}

/**
 * 校验浏览器跳转 URL（如 returnUrl / publicBaseUrl），仅允许 http:// 或 https://，阻止 javascript: / data: 等 XSS 伪协议
 */
export function validateSafeHttpUrl(
  rawUrl: string
): { ok: true; normalizedUrl: string; origin: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'URL 不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL 格式无效，请填写完整的 http:// 或 https:// 地址' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅允许 http:// 或 https:// 协议地址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL 中禁止包含认证凭据信息' };
  }
  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
  };
}

/**
 * 严格校验并清洗 HTTP 请求头中的 protocol 与 host，防御 Host Header Poisoning
 */
export function sanitizeOriginFromHeaders(
  rawProto: string | undefined,
  rawHost: string | undefined
): string | null {
  const proto = String(rawProto || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (proto !== 'http' && proto !== 'https') {
    return null;
  }
  const host = String(rawHost || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!host || !/^[a-z0-9.-]+(?::\d{1,5})?$/.test(host)) {
    return null;
  }
  return `${proto}://${host}`;
}

/**
 * 严格校验对外请求 URL，防止 SSRF 访问本机、IPv6 环回或内网敏感元数据地址
 */
export function validateSafeOutboundUrl(
  rawUrl: string,
  allowedHostSuffixes?: string[]
): { ok: true; url: URL } | { ok: false; error: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, error: 'URL 不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'URL 格式无效' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 协议地址' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: '安全限制：回调 URL 禁止包含内嵌账号密码' };
  }

  const hostname = parsed.hostname.toLowerCase();
  const bareHost = hostname.replace(/^\[|\]$/g, '');

  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.includes(':') ||
    net.isIP(bareHost) === 6
  ) {
    return { ok: false, error: '安全限制：禁止向本机、内网域名或 IPv6 字面量地址发起回调请求' };
  }

  const ipv4Match = bareHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match || net.isIP(bareHost) === 4) {
    const parts = bareHost.split('.').map(Number);
    const [a, b] = [parts[0], parts[1]];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return { ok: false, error: '安全限制：禁止向私网、环回或保留 IPv4 地址发起回调请求' };
    }
  }

  if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
    const matched = allowedHostSuffixes.some(
      (suffix) => bareHost === suffix || bareHost.endsWith(`.${suffix}`)
    );
    if (!matched) {
      return {
        ok: false,
        error: `域名校验未通过，仅允许官方域名 (${allowedHostSuffixes.join(', ')})`,
      };
    }
  }

  return { ok: true, url: parsed };
}

/**
 * 严格限定文件访问路径在指定目录内，防御路径穿越
 */
export function resolveConfinedPath(baseDir: string, fileName: string): string | null {
  const safeBase = path.resolve(baseDir);
  const candidate = path.resolve(safeBase, fileName);
  if (!candidate.startsWith(safeBase + path.sep)) {
    return null;
  }
  return candidate;
}

/**
 * 解析并校验上传的二维码图片 Data URL（检查真实魔数，仅允许 PNG / JPEG / WebP，<= 2MB）
 */
export function parseAndValidateQrImageDataUrl(dataUrl: string): {
  ok: true;
  buffer: Buffer;
  ext: 'png' | 'jpg' | 'webp';
  mime: string;
} | { ok: false; error: string } {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl.trim()
  );
  if (!match) {
    return { ok: false, error: '仅支持上传 PNG、JPG 或 WebP 格式的收款码原图' };
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length < 32) {
    return { ok: false, error: '图片文件内容不完整' };
  }
  if (buffer.length > 2 * 1024 * 1024) {
    return { ok: false, error: '收款码图片不能超过 2MB，请直接上传支付宝/微信导出的原图' };
  }

  const isPng =
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (isPng) return { ok: true, buffer, ext: 'png', mime: 'image/png' };
  if (isJpg) return { ok: true, buffer, ext: 'jpg', mime: 'image/jpeg' };
  if (isWebp) return { ok: true, buffer, ext: 'webp', mime: 'image/webp' };

  return { ok: false, error: '图片文件头校验失败，请确认上传的是有效 PNG / JPG / WebP 图片' };
}

export function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }

  const ipVer = net.isIP(ip);
  if (ipVer === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = [parts[0], parts[1]];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }

  if (ipVer === 6) {
    if (ip === '::' || ip === '::1') return true;
    const firstHextet = ip.split(':')[0];
    const val = parseInt(firstHextet || '0', 16);
    if (Number.isNaN(val)) return true;
    if ((val & 0xfe00) === 0xfc00) return true;
    if ((val & 0xffc0) === 0xfe80) return true;
    if ((val & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

/**
 * 在发起外联 HTTP/SMTP 请求前执行 DNS 解析校验，防御 DNS Rebinding / 内网域名指向私网地址的 SSRF
 */
export async function assertSafeOutboundDns(
  urlOrHost: URL | string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const rawHost = typeof urlOrHost === 'string' ? urlOrHost : urlOrHost.hostname;
  const bareHost = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost)) {
    if (isPrivateOrReservedIp(bareHost)) {
      return { ok: false, error: '安全限制：禁止向私网、环回或保留 IP 地址发起外联请求' };
    }
    return { ok: true };
  }

  try {
    const records = await dns.promises.lookup(bareHost, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      return { ok: false, error: '目标域名 DNS 解析无结果' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          error: '安全限制：目标域名解析到私网、环回或保留 IP 地址，已拦截请求',
        };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: '目标域名 DNS 解析失败' };
  }
}

/**
 * 校验 SMTP 主机名，阻止配置本机或私网地址进行内网探测
 */
export function validateSafeSmtpHost(
  rawHost: string
): { ok: true; host: string } | { ok: false; error: string } {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, error: 'SMTP 主机不能为空' };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.includes('/') ||
    host.includes(' ')
  ) {
    return { ok: false, error: '安全限制：禁止将本机或内网域名配置为 SMTP 服务器' };
  }
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    return { ok: false, error: '安全限制：禁止将私网或环回 IP 配置为 SMTP 服务器' };
  }
  return { ok: true, host };
}

/**
 * 校验 SMTP 主机名并执行 DNS 解析检查（防御域名指向私网地址的 SMTP SSRF）
 */
export async function assertSafeSmtpDns(
  rawHost: string
): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const hostCheck = validateSafeSmtpHost(rawHost);
  if (!hostCheck.ok) return hostCheck;
  const dnsCheck = await assertSafeOutboundDns(hostCheck.host);
  if (!dnsCheck.ok) return dnsCheck;
  return hostCheck;
}

export function escapeMarkdown(raw: string): string {
  return String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/([\\`*_\[\]()~#><])/g, '\\$1');
}

/**
 * 对返回给管理后台前端的设置进行密钥脱敏，避免全量明文凭据下发到浏览器内存
 */
export function sanitizeSettingsForAdmin(settings: GatewaySettings): GatewaySettings {
  const cloned = structuredClone(settings);
  if (cloned.email.pass) cloned.email.pass = MASKED_SECRET_SENTINEL;
  if (cloned.feishu.secret) cloned.feishu.secret = MASKED_SECRET_SENTINEL;
  if (cloned.dingtalk.secret) cloned.dingtalk.secret = MASKED_SECRET_SENTINEL;
  if (cloned.telegram.botToken) cloned.telegram.botToken = MASKED_SECRET_SENTINEL;
  if (cloned.androidWebhookSecret) cloned.androidWebhookSecret = MASKED_SECRET_SENTINEL;
  return cloned;
}

/**
 * 合并前端提交的设置更新：若敏感字段仍为脱敏占位符则保留服务端原值，支持留空清除或写入新值
 */
export function mergeSecretField(existing: string, incoming: string | undefined): string {
  if (incoming === undefined) return existing;
  if (isMaskedSecret(incoming)) return existing;
  return String(incoming).trim();
}

export function sanitizeConnectedAppsForAdmin(apps: ConnectedApp[]): ConnectedApp[] {
  return apps.map((app) => ({
    ...app,
    appSecret: maskSensitiveSecret(app.appSecret),
  }));
}

export function maskEmailForPrivacy(email: string): string {
  const trimmed = String(email || '').trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return trimmed ? '***' : '';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  return `${local[0]}***${local.slice(-1)}@${domain}`;
}
