/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import 'dotenv/config';
import express from 'express';
import path from 'path';
import { GatewayContext } from './src/server/context';
import { closeCachedEmailTransporter } from './src/server/notifiers';
import { createAdminRoutes } from './src/server/routes/adminRoutes';
import { createMerchantRoutes } from './src/server/routes/merchantRoutes';
import { createPluginRoutes } from './src/server/routes/pluginRoutes';
import { createPublicRoutes } from './src/server/routes/publicRoutes';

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
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
      );
      if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }
    next();
  });

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // Mount modular route groups
  app.use(createPublicRoutes(ctx));
  app.use(createMerchantRoutes(ctx));
  app.use(createPluginRoutes(ctx));
  app.use(createAdminRoutes(ctx));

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
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(ctx.port, ctx.host, () => {
    console.log(
      `[DoloPay] Personal QR Gateway listening on http://${ctx.host}:${ctx.port} (storage=${ctx.store.backend}, trustProxy=${String(ctx.trustProxy)})`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[DoloPay] Received ${signal}, flushing persisted state...`);
    clearInterval(sweepTimer);
    clearInterval(retryTimer);
    clearInterval(gcTimer);
    closeCachedEmailTransporter();
    await ctx.store.flush();
    server.close(() => process.exit(0));
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[DoloPay] Fatal startup error:', err);
  process.exit(1);
});
