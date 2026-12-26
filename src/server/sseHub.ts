/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { Response } from 'express';

const subscribers = new Map<string, Set<Response>>();
const MAX_SUBSCRIBERS_PER_ORDER = 10;

export function subscribeOrderEvents(orderId: string, res: Response): () => void {
  let set = subscribers.get(orderId);
  if (!set) {
    set = new Set<Response>();
    subscribers.set(orderId, set);
  }
  if (set.size >= MAX_SUBSCRIBERS_PER_ORDER) {
    const oldest = set.values().next().value;
    if (oldest) {
      try {
        oldest.end();
      } catch {
        // ignore
      }
      set.delete(oldest);
    }
  }
  set.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 25_000);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  const cleanup = () => {
    clearInterval(heartbeat);
    const current = subscribers.get(orderId);
    if (current) {
      current.delete(res);
      if (current.size === 0) {
        subscribers.delete(orderId);
      }
    }
  };

  res.on('close', cleanup);
  return cleanup;
}

export function broadcastOrderStatus(orderId: string, payload: Record<string, unknown>) {
  const set = subscribers.get(orderId);
  if (!set || set.size === 0) return;
  const serialized = `event: status\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of Array.from(set)) {
    try {
      res.write(serialized);
    } catch {
      set.delete(res);
    }
  }
  if (set.size === 0) {
    subscribers.delete(orderId);
  }
}

export function closeAllSseConnections() {
  for (const set of subscribers.values()) {
    for (const res of Array.from(set)) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    set.clear();
  }
  subscribers.clear();
}
