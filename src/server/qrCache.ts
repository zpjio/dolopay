/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import type { PaymentChannel, QrChannelSlot } from '../shared/types';
import { resolveConfinedPath } from './security';

export interface ResolvedQrFile {
  exists: boolean;
  source: 'uploaded' | 'static' | 'none';
  filePath?: string;
  mime?: string;
  updatedAtMs: number;
}

const EXTS: Array<{ ext: string; mime: string }> = [
  { ext: 'png', mime: 'image/png' },
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'jpeg', mime: 'image/jpeg' },
  { ext: 'webp', mime: 'image/webp' },
];

const CACHE_TTL_MS = 30_000;

export class QrSlotFileCache {
  private cache = new Map<PaymentChannel, { expiresAt: number; value: ResolvedQrFile }>();

  constructor(
    private readonly uploadedDir: string,
    private readonly staticDir: string
  ) {}

  invalidate(channel?: PaymentChannel) {
    if (channel) {
      this.cache.delete(channel);
    } else {
      this.cache.clear();
    }
  }

  resolve(channel: PaymentChannel, slot?: QrChannelSlot): ResolvedQrFile {
    const now = Date.now();
    const hit = this.cache.get(channel);
    if (hit && hit.expiresAt > now) {
      return hit.value;
    }

    const value = this.scanDisk(channel, slot);
    this.cache.set(channel, { expiresAt: now + CACHE_TTL_MS, value });
    return value;
  }

  private scanDisk(channel: PaymentChannel, slot?: QrChannelSlot): ResolvedQrFile {
    if (slot?.uploadedFileName) {
      const confined = resolveConfinedPath(this.uploadedDir, slot.uploadedFileName);
      if (confined && fs.existsSync(confined)) {
        const ext = path.extname(confined).replace('.', '').toLowerCase();
        const mime = EXTS.find((e) => e.ext === ext)?.mime || 'image/png';
        const stat = fs.statSync(confined);
        return {
          exists: true,
          source: 'uploaded',
          filePath: confined,
          mime,
          updatedAtMs: Math.round(stat.mtimeMs),
        };
      }
    }

    for (const item of EXTS) {
      const candidate = resolveConfinedPath(this.uploadedDir, `${channel}.${item.ext}`);
      if (candidate && fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        return {
          exists: true,
          source: 'uploaded',
          filePath: candidate,
          mime: item.mime,
          updatedAtMs: Math.round(stat.mtimeMs),
        };
      }
    }

    for (const item of EXTS) {
      const candidate = resolveConfinedPath(this.staticDir, `${channel}.${item.ext}`);
      if (candidate && fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        return {
          exists: true,
          source: 'static',
          filePath: candidate,
          mime: item.mime,
          updatedAtMs: Math.round(stat.mtimeMs),
        };
      }
    }

    return {
      exists: false,
      source: 'none',
      updatedAtMs: slot?.updatedAt || 0,
    };
  }
}
