/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const MASKED_SECRET_SENTINEL = '__DOLOPAY_SECRET_MASKED__';

export function yuanToCents(yuanInput: string | number): number {
  const cleaned = String(yuanInput).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return NaN;
  }
  const [intPart, decPart = ''] = cleaned.split('.');
  const paddedDec = (decPart + '00').slice(0, 2);
  return parseInt(intPart, 10) * 100 + parseInt(paddedDec, 10);
}

export function centsToYuan(cents: number): string {
  if (!Number.isFinite(cents)) return '0.00';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const yuan = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${yuan}.${String(rem).padStart(2, '0')}`;
}

export function maskSensitiveSecret(secret: string): string {
  if (!secret) return '未配置';
  if (secret === MASKED_SECRET_SENTINEL) return '••••••••（已配置）';
  if (secret.length <= 10) return '••••••••';
  return `${secret.slice(0, 6)}••••••••${secret.slice(-4)}`;
}

export function isMaskedSecret(val: string | undefined | null): boolean {
  if (!val) return false;
  const trimmed = String(val).trim();
  return trimmed === MASKED_SECRET_SENTINEL || trimmed.includes('••••••••');
}
