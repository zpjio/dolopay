/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { GatewayContext } from './src/server/context';
import { closeCachedEmailTransporter } from './src/server/notifiers';
import { createAdminRoutes } from './src/server/routes/adminRoutes';
import { createMerchantRoutes } from './src/server/routes/merchantRoutes';
import { createPluginRoutes } from './src/server/routes/pluginRoutes';
import { createPublicRoutes } from './src/server/routes/publicRoutes';
import { closeAllSseConnections } from './src/server/sseHub';

process.on('unhandledRejection', (reason) => {
  console.error('[DoloPay] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[DoloPay] Uncaught exception:', err);
});

async function startServer() {
  const ctx = new GatewayContext();
  await ctx.init();

  const app = express();
  app.disable('x-powered-by');
  if (ctx.trustProxy) {
    app.set('trust proxy', ctx.trustProxy);
  }

  const isProd = process.env.NODE_ENV === 'production';

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (isProd) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
      );
      if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }
    next();
  });

  // Lightweight structured API access logging (omits query strings to avoid leaking signed tokens)
  app.use('/api', (req, res, next) => {
    const startMs = Date.now();
    const cleanPath = (req.originalUrl || req.url).split('?')[0];
    res.on('finish', () => {
      if (cleanPath === '/api/health' && res.statusCode < 400) return;
      const durationMs = Date.now() - startMs;
      const clientIp = ctx.extractClientIp(req);
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
          event: 'http_api',
          method: req.method,
          path: cleanPath,
          status: res.statusCode,
          ms: durationMs,
          ip: clientIp,
        })
      );
    });
    next();
  });

  // Scoped 4MB JSON body limit only for QR code image uploads; 64KB default everywhere else
  app.use('/api/v1/admin/qrcodes', express.json({ limit: '4mb' }));
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: true, limit: '64kb' }));

  // Mount modular route groups
  app.use(createPublicRoutes(ctx));
  app.use(createMerchantRoutes(ctx));
  app.use(createPluginRoutes(ctx));
  app.use(createAdminRoutes(ctx));

  // Return clean JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 404, msg: 'API endpoint not found' });
  });

  // Background maintenance timers (order expiration, persistent webhook retries, rate-limit GC)
  const sweepTimer = setInterval(() => {
    ctx.runMaintenanceSweep(Date.now());
  }, 5_000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  const retryTimer = setInterval(() => {
    void ctx.processDueWebhookRetries(Date.now());
  }, 10_000);
  if (typeof retryTimer.unref === 'function') retryTimer.unref();

  const gcTimer = setInterval(() => {
    ctx.pruneAllRateLimits(Date.now());
  }, 60_000);
  if (typeof gcTimer.unref === 'function') gcTimer.unref();

  // Vite Dev Middleware (dynamically imported only in dev) / Production Static Assets
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, { maxAge: '7d', index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Global Express JSON error handler (malformed JSON, payload too large, unhandled sync errors)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const errObj = err as { status?: number; statusCode?: number; type?: string; message?: string } | null;
    const status = errObj?.status || errObj?.statusCode || 500;
    if (res.headersSent) return;

    if (errObj?.type === 'entity.too.large' || status === 413) {
      res.status(413).json({ code: 413, msg: '请求体过大，超出接口允许的大小限制' });
      return;
    }
    if (errObj?.type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
      res.status(400).json({ code: 400, msg: 'JSON 请求体格式无效' });
      return;
    }

    console.error(`[DoloPay] Unhandled error on ${req.method} ${req.path}:`, err);
    res.status(status >= 400 && status < 600 ? status : 500).json({
      code: status >= 400 && status < 600 ? status : 500,
      msg: isProd ? '服务器内部错误，请稍后重试' : errObj?.message || 'Internal Server Error',
    });
  });

  const server = app.listen(ctx.port, ctx.host, () => {
    console.log(
      `[DoloPay] Personal QR Gateway listening on http://${ctx.host}:${ctx.port} (storage=${ctx.store.backend}, trustProxy=${String(ctx.trustProxy)})`
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[DoloPay] Received ${signal}, flushing persisted state...`);
    clearInterval(sweepTimer);
    clearInterval(retryTimer);
    clearInterval(gcTimer);
    closeAllSseConnections();
    closeCachedEmailTransporter();
    await ctx.store.flush();
    await ctx.store.close();
    const forceExit = setTimeout(() => process.exit(0), 5_000);
    if (typeof forceExit.unref === 'function') forceExit.unref();
    server.close(() => process.exit(0));
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[DoloPay] Fatal startup error:', err);
  process.exit(1);
});
