/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  ConnectedApp,
  DoloPayOrder,
  GatewaySettings,
  PaymentChannel,
  QrChannelSlot,
  SecurityAuditEvent,
} from '../shared/types';
import {
  encryptSecretValue,
  strictDecryptSecretValue,
  type StoredPasswordHash,
} from './security';

export interface PersistedGatewayState {
  adminPasswordHash: StoredPasswordHash | null;
  sessionSecret: string;
  approvalSecret: string;
  trustedAdminOrigin?: string;
  settings: GatewaySettings;
  qrSlots: Record<PaymentChannel, QrChannelSlot>;
  connectedApps: ConnectedApp[];
  orders: DoloPayOrder[];
  securityAuditLogs: SecurityAuditEvent[];
}

interface SqliteDbLike {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  };
  close?(): void;
}

/**
 * 持久化存储引擎：
 * - Node >= 22.5：自动启用内置 `node:sqlite` (WAL 模式)，单文件 `.data/dolopay.db`，
 *   支持增量单行写入（避免大订单量下全表重写阻塞事件循环），首次启动自动从旧版 JSON 无损迁移。
 * - Node 20 / `DOLOPAY_STORAGE=json`：自动降级为「异步串行原子写盘 + 独立密钥文件 + 永不截断历史订单」JSON 引擎。
 * - 当设置 `DOLOPAY_MASTER_KEY` 时，自动使用 AES-256-GCM 加密落盘的敏感密钥字段；
 *   若重启时缺失或配错主密钥，启动阶段直接 Fail-Fast 拒绝运行以防数据静默损坏。
 */
export class GatewayStateStore {
  public readonly dataDir: string;
  public readonly stateFile: string;
  public readonly secretsFile: string;
  public readonly sqliteFile: string;
  public backend: 'sqlite' | 'json' = 'json';

  private readonly masterKey: string;
  private sqliteDb: SqliteDbLike | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private pendingState: PersistedGatewayState | null = null;

  // Incremental SQLite dirty-tracking sets
  private dirtyOrderIds = new Set<string>();
  private deletedOrderIds = new Set<string>();
  private coreMetaDirty = true;
  private auditDirty = true;
  private forceFullSync = true;

  constructor(dataDir: string, masterKey?: string) {
    this.dataDir = path.resolve(dataDir);
    this.stateFile = path.resolve(this.dataDir, 'dolopay-state.json');
    this.secretsFile = path.resolve(this.dataDir, 'dolopay-secrets.json');
    this.sqliteFile = path.resolve(this.dataDir, 'dolopay.db');
    this.masterKey = String(masterKey || '').trim();
  }

  public markOrderDirty(orderId: string) {
    this.dirtyOrderIds.add(orderId);
    this.deletedOrderIds.delete(orderId);
  }

  public markOrderDeleted(orderId: string) {
    this.deletedOrderIds.add(orderId);
    this.dirtyOrderIds.delete(orderId);
  }

  public markCoreDirty() {
    this.coreMetaDirty = true;
  }

  public markAuditDirty() {
    this.auditDirty = true;
  }

  public markFullSync() {
    this.forceFullSync = true;
    this.coreMetaDirty = true;
    this.auditDirty = true;
  }

  async init(): Promise<void> {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
    const forceJson = process.env.DOLOPAY_STORAGE?.trim().toLowerCase() === 'json';
    if (!forceJson) {
      try {
        const modName = 'node:sqlite';
        const sqliteMod = (await import(modName)) as {
          DatabaseSync?: new (filePath: string) => SqliteDbLike;
        };
        if (sqliteMod?.DatabaseSync) {
          const db = new sqliteMod.DatabaseSync(this.sqliteFile);
          db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS kv_meta (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS orders (
              id TEXT PRIMARY KEY,
              app_id TEXT,
              out_trade_no TEXT,
              status TEXT NOT NULL,
              created_at INTEGER NOT NULL,
              next_webhook_retry_at INTEGER,
              payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_orders_app_out_trade_no ON orders(app_id, out_trade_no);
            CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
            CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
            CREATE TABLE IF NOT EXISTS audit_logs (
              id TEXT PRIMARY KEY,
              timestamp INTEGER NOT NULL,
              payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
          `);
          try {
            fs.chmodSync(this.sqliteFile, 0o600);
          } catch {
            // ignore on filesystems that do not support chmod
          }
          this.sqliteDb = db;
          this.backend = 'sqlite';
          return;
        }
      } catch {
        // Fallback transparently to atomic serialized JSON backend on Node < 22.5
      }
    }
    this.backend = 'json';
  }

  public ping(): boolean {
    try {
      if (this.backend === 'sqlite' && this.sqliteDb) {
        const row = this.sqliteDb.prepare('SELECT 1 AS ok').get();
        return Boolean(row && row.ok === 1);
      }
      fs.accessSync(this.dataDir, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  private protectStateForDisk(state: PersistedGatewayState): PersistedGatewayState {
    if (!this.masterKey) return state;
    const cloned = structuredClone(state);
    cloned.sessionSecret = encryptSecretValue(cloned.sessionSecret, this.masterKey);
    cloned.approvalSecret = encryptSecretValue(cloned.approvalSecret, this.masterKey);
    cloned.settings.email.pass = encryptSecretValue(cloned.settings.email.pass, this.masterKey);
    cloned.settings.feishu.secret = encryptSecretValue(cloned.settings.feishu.secret, this.masterKey);
    cloned.settings.dingtalk.secret = encryptSecretValue(cloned.settings.dingtalk.secret, this.masterKey);
    cloned.settings.telegram.botToken = encryptSecretValue(cloned.settings.telegram.botToken, this.masterKey);
    cloned.settings.androidWebhookSecret = encryptSecretValue(
      cloned.settings.androidWebhookSecret,
      this.masterKey
    );
    cloned.connectedApps = cloned.connectedApps.map((app) => ({
      ...app,
      appSecret: encryptSecretValue(app.appSecret, this.masterKey),
    }));
    return cloned;
  }

  private unprotectStateFromDisk(parsed: Partial<PersistedGatewayState>): Partial<PersistedGatewayState> {
    const cloned = structuredClone(parsed);
    if (cloned.sessionSecret) {
      cloned.sessionSecret = strictDecryptSecretValue(
        cloned.sessionSecret,
        this.masterKey,
        'sessionSecret'
      );
    }
    if (cloned.approvalSecret) {
      cloned.approvalSecret = strictDecryptSecretValue(
        cloned.approvalSecret,
        this.masterKey,
        'approvalSecret'
      );
    }
    if (cloned.settings) {
      if (cloned.settings.email?.pass) {
        cloned.settings.email.pass = strictDecryptSecretValue(
          cloned.settings.email.pass,
          this.masterKey,
          'settings.email.pass'
        );
      }
      if (cloned.settings.feishu?.secret) {
        cloned.settings.feishu.secret = strictDecryptSecretValue(
          cloned.settings.feishu.secret,
          this.masterKey,
          'settings.feishu.secret'
        );
      }
      if (cloned.settings.dingtalk?.secret) {
        cloned.settings.dingtalk.secret = strictDecryptSecretValue(
          cloned.settings.dingtalk.secret,
          this.masterKey,
          'settings.dingtalk.secret'
        );
      }
      if (cloned.settings.telegram?.botToken) {
        cloned.settings.telegram.botToken = strictDecryptSecretValue(
          cloned.settings.telegram.botToken,
          this.masterKey,
          'settings.telegram.botToken'
        );
      }
      if (cloned.settings.androidWebhookSecret) {
        cloned.settings.androidWebhookSecret = strictDecryptSecretValue(
          cloned.settings.androidWebhookSecret,
          this.masterKey,
          'settings.androidWebhookSecret'
        );
      }
    }
    if (Array.isArray(cloned.connectedApps)) {
      cloned.connectedApps = cloned.connectedApps.map((app) => ({
        ...app,
        appSecret: strictDecryptSecretValue(
          app.appSecret,
          this.masterKey,
          `connectedApps[${app.appId}].appSecret`
        ),
      }));
    }
    return cloned;
  }

  load(): Partial<PersistedGatewayState> | null {
    if (this.backend === 'sqlite' && this.sqliteDb) {
      const metaRow = this.sqliteDb.prepare('SELECT value FROM kv_meta WHERE key = ?').get('core');
      if (metaRow && typeof metaRow.value === 'string') {
        const core = JSON.parse(metaRow.value) as Partial<PersistedGatewayState>;
        const orderRows = this.sqliteDb
          .prepare('SELECT payload FROM orders ORDER BY created_at DESC')
          .all();
        const orders = orderRows
          .map((r) => {
            try {
              return JSON.parse(String(r.payload)) as DoloPayOrder;
            } catch {
              return null;
            }
          })
          .filter((o): o is DoloPayOrder => o !== null);

        const auditRows = this.sqliteDb
          .prepare('SELECT payload FROM audit_logs ORDER BY timestamp DESC LIMIT 200')
          .all();
        const securityAuditLogs = auditRows
          .map((r) => {
            try {
              return JSON.parse(String(r.payload)) as SecurityAuditEvent;
            } catch {
              return null;
            }
          })
          .filter((a): a is SecurityAuditEvent => a !== null);

        // Loaded from SQLite cleanly; future writes can be incremental
        this.forceFullSync = false;
        this.coreMetaDirty = false;
        this.auditDirty = false;

        return this.unprotectStateFromDisk({
          ...core,
          orders,
          securityAuditLogs,
        });
      }

      // One-time transparent migration from legacy dolopay-state.json into SQLite
      const legacy = this.loadFromJsonFiles();
      if (legacy) {
        console.log('[DoloPay] Migrating legacy dolopay-state.json into SQLite WAL database...');
        this.markFullSync();
        return legacy;
      }
      this.markFullSync();
      return null;
    }

    return this.loadFromJsonFiles();
  }

  private loadFromJsonFiles(): Partial<PersistedGatewayState> | null {
    if (!fs.existsSync(this.stateFile)) return null;
    const raw = fs.readFileSync(this.stateFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedGatewayState>;

    // Merge separated secrets file if present
    if (fs.existsSync(this.secretsFile)) {
      const secRaw = fs.readFileSync(this.secretsFile, 'utf8');
      const sec = JSON.parse(secRaw) as Record<string, unknown>;
      if (typeof sec.sessionSecret === 'string') parsed.sessionSecret = sec.sessionSecret;
      if (typeof sec.approvalSecret === 'string') parsed.approvalSecret = sec.approvalSecret;
      if (sec.adminPasswordHash && typeof sec.adminPasswordHash === 'object') {
        parsed.adminPasswordHash = sec.adminPasswordHash as StoredPasswordHash;
      }
      if (parsed.settings && sec.channelSecrets && typeof sec.channelSecrets === 'object') {
        const cs = sec.channelSecrets as Record<string, string>;
        if (parsed.settings.email && cs.emailPass !== undefined) parsed.settings.email.pass = cs.emailPass;
        if (parsed.settings.feishu && cs.feishuSecret !== undefined) parsed.settings.feishu.secret = cs.feishuSecret;
        if (parsed.settings.dingtalk && cs.dingtalkSecret !== undefined) parsed.settings.dingtalk.secret = cs.dingtalkSecret;
        if (parsed.settings.telegram && cs.telegramBotToken !== undefined) parsed.settings.telegram.botToken = cs.telegramBotToken;
        if (cs.androidWebhookSecret !== undefined) parsed.settings.androidWebhookSecret = cs.androidWebhookSecret;
      }
      if (Array.isArray(parsed.connectedApps) && sec.appSecrets && typeof sec.appSecrets === 'object') {
        const as = sec.appSecrets as Record<string, string>;
        parsed.connectedApps = parsed.connectedApps.map((app) =>
          as[app.id] !== undefined ? { ...app, appSecret: as[app.id] } : app
        );
      }
    }

    return this.unprotectStateFromDisk(parsed);
  }

  /**
   * 异步串行安全写盘（自动合并突发写请求，SQLite 模式下按脏集增量落盘，避免大订单量全表阻塞）
   */
  scheduleSave(state: PersistedGatewayState): Promise<void> {
    this.pendingState = structuredClone(state);
    this.writeQueue = this.writeQueue.then(async () => {
      const next = this.pendingState;
      if (!next) return;
      this.pendingState = null;
      await this.persistNow(next);
    });
    return this.writeQueue;
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  async close(): Promise<void> {
    await this.flush();
    if (this.sqliteDb) {
      try {
        this.sqliteDb.close?.();
      } catch {
        // ignore close error
      }
      this.sqliteDb = null;
    }
  }

  private async persistNow(state: PersistedGatewayState): Promise<void> {
    try {
      if (!fs.existsSync(this.dataDir)) {
        await fs.promises.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      }
      const protectedState = this.protectStateForDisk(state);

      if (this.backend === 'sqlite' && this.sqliteDb) {
        const db = this.sqliteDb;
        const { orders, securityAuditLogs, ...coreMeta } = protectedState;

        const doFullSync = this.forceFullSync;
        const doCore = doFullSync || this.coreMetaDirty;
        const doAudit = doFullSync || this.auditDirty;
        const dirtyOrdersSnapshot = new Set(this.dirtyOrderIds);
        const deletedOrdersSnapshot = new Set(this.deletedOrderIds);

        this.forceFullSync = false;
        this.coreMetaDirty = false;
        this.auditDirty = false;
        this.dirtyOrderIds.clear();
        this.deletedOrderIds.clear();

        if (!doFullSync && !doCore && !doAudit && dirtyOrdersSnapshot.size === 0 && deletedOrdersSnapshot.size === 0) {
          return;
        }

        db.exec('BEGIN IMMEDIATE');
        try {
          if (doCore) {
            db.prepare('INSERT OR REPLACE INTO kv_meta(key, value) VALUES(?, ?)').run(
              'core',
              JSON.stringify(coreMeta)
            );
          }

          const upsertOrder = db.prepare(
            `INSERT OR REPLACE INTO orders(id, app_id, out_trade_no, status, created_at, next_webhook_retry_at, payload)
             VALUES(?, ?, ?, ?, ?, ?, ?)`
          );

          if (doFullSync) {
            const currentIds = new Set<string>();
            for (const o of orders) {
              currentIds.add(o.id);
              upsertOrder.run(
                o.id,
                o.appId || '',
                o.outTradeNo || '',
                o.status,
                o.createdAt,
                o.nextWebhookRetryAt ?? null,
                JSON.stringify(o)
              );
            }
            const existingRows = db.prepare('SELECT id FROM orders').all();
            const delOrder = db.prepare('DELETE FROM orders WHERE id = ?');
            for (const row of existingRows) {
              const id = String(row.id);
              if (!currentIds.has(id)) {
                delOrder.run(id);
              }
            }
          } else {
            if (dirtyOrdersSnapshot.size > 0) {
              const orderMap = new Map(orders.map((o) => [o.id, o]));
              for (const id of dirtyOrdersSnapshot) {
                const o = orderMap.get(id);
                if (!o) continue;
                upsertOrder.run(
                  o.id,
                  o.appId || '',
                  o.outTradeNo || '',
                  o.status,
                  o.createdAt,
                  o.nextWebhookRetryAt ?? null,
                  JSON.stringify(o)
                );
              }
            }
            if (deletedOrdersSnapshot.size > 0) {
              const delOrder = db.prepare('DELETE FROM orders WHERE id = ?');
              for (const id of deletedOrdersSnapshot) {
                delOrder.run(id);
              }
            }
          }

          if (doAudit) {
            const insAudit = db.prepare(
              'INSERT OR REPLACE INTO audit_logs(id, timestamp, payload) VALUES(?, ?, ?)'
            );
            for (const log of securityAuditLogs.slice(0, 200)) {
              insAudit.run(log.id, log.timestamp, JSON.stringify(log));
            }
            db.prepare(
              'DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT 200)'
            ).run();
          }

          db.exec('COMMIT');
        } catch (txErr) {
          db.exec('ROLLBACK');
          // Restore dirty markers so next save retries cleanly
          if (doFullSync) this.forceFullSync = true;
          if (doCore) this.coreMetaDirty = true;
          if (doAudit) this.auditDirty = true;
          for (const id of dirtyOrdersSnapshot) this.dirtyOrderIds.add(id);
          for (const id of deletedOrdersSnapshot) this.deletedOrderIds.add(id);
          throw txErr;
        }
        return;
      }

      // Atomic serialized JSON fallback: split secrets from operational state, never truncate orders
      const secretsPayload = {
        adminPasswordHash: protectedState.adminPasswordHash,
        sessionSecret: protectedState.sessionSecret,
        approvalSecret: protectedState.approvalSecret,
        channelSecrets: {
          emailPass: protectedState.settings.email.pass,
          feishuSecret: protectedState.settings.feishu.secret,
          dingtalkSecret: protectedState.settings.dingtalk.secret,
          telegramBotToken: protectedState.settings.telegram.botToken,
          androidWebhookSecret: protectedState.settings.androidWebhookSecret,
        },
        appSecrets: Object.fromEntries(
          protectedState.connectedApps.map((a) => [a.id, a.appSecret])
        ),
      };

      const sanitizedState = structuredClone(protectedState);
      sanitizedState.adminPasswordHash = null;
      sanitizedState.sessionSecret = '';
      sanitizedState.approvalSecret = '';
      sanitizedState.settings.email.pass = '';
      sanitizedState.settings.feishu.secret = '';
      sanitizedState.settings.dingtalk.secret = '';
      sanitizedState.settings.telegram.botToken = '';
      sanitizedState.settings.androidWebhookSecret = '';
      sanitizedState.connectedApps = sanitizedState.connectedApps.map((a) => ({
        ...a,
        appSecret: '',
      }));
      sanitizedState.securityAuditLogs = sanitizedState.securityAuditLogs.slice(0, 200);

      const suffix = `${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      const tmpSecrets = `${this.secretsFile}.${suffix}`;
      const tmpState = `${this.stateFile}.${suffix}`;

      await fs.promises.writeFile(tmpSecrets, JSON.stringify(secretsPayload, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fs.promises.rename(tmpSecrets, this.secretsFile);

      await fs.promises.writeFile(tmpState, JSON.stringify(sanitizedState, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fs.promises.rename(tmpState, this.stateFile);
    } catch (err) {
      console.warn('[DoloPay] Failed to persist state:', err);
    }
  }
}
