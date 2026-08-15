import { orgMemberRepository } from './repositories/orgMember.js';
import { userRepository } from './repositories/user.js';
import { logger } from './lib/logger.js';
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { verifyBootstrapToken, verifyKeycloakToken, extractKeycloakProfile } from './utils/jwt.js';
import { createTerminalSession } from './services/terminal.js';
import { getAuthMode } from './middleware/auth.js';
import { canAccessService } from './middleware/rbac.js';
import { prisma } from './lib/prisma.js';

import { authRouter } from './routes/auth/index.js';
import { usersRouter } from './routes/users.js';
import { orgsRouter } from './routes/orgs.js';
import { providersRouter } from './routes/providers.js';
import { serversRouter } from './routes/servers.js';
import { servicesRouter } from './routes/services/index.js';
import { catalogRouter } from './routes/catalog.js';
import { jobsRouter } from './routes/jobs.js';
import { settingsRouter } from './routes/settings.js';
import { auditRouter } from './routes/audit.js';
import { eventsRouter } from './routes/events.js';
import { mfaRouter } from './routes/mfa.js';
import { inviteRouter } from './routes/invites.js';
import { ssoRouter } from './routes/sso.js';
import { apiKeysRouter } from './routes/api-keys.js';
import { billingRouter, stripeWebhookRouter } from './routes/billing.js';
import { traefikRouter } from './routes/traefik.js';
import { webhooksRouter } from './routes/webhooks.js';
import { webhookSubscriptionsRouter } from './routes/webhook-subscriptions.js';
import { setupRouter } from './routes/setup.js';
import { backupsRouter } from './routes/backups.js';
import { drRouter } from './routes/dr.js';
import { monitoringRouter } from './routes/monitoring.js';
import { networkRouter } from './routes/network.js';
import { metricsRouter } from './routes/metrics.js';
import { legalRouter } from './routes/legal.js';
import { cloudflareRouter } from './routes/cloudflare.js';
import { dnsRouter } from './routes/dns.js';
import { supportRouter } from './routes/support.js';
import { secretRotationRouter } from './routes/secret-rotation.js';
import { platformSecretsRouter } from './routes/platform-secrets.js';
import { unifiedSecretsRouter } from './routes/unified-secrets.js';
import { docsRouter } from './routes/docs.js';
import { errorHandler } from './middleware/error.js';
import { apiRateLimit, authRateLimit } from './middleware/rateLimit.js';
import { requestLogger, getRequestMetrics } from './middleware/requestLogger.js';
import { setupJobProcessor } from './jobs/processor.js';
import { redis } from './lib/redis.js';
import { getOpenBaoClient } from './services/openbao.js';

const app = express();

// Trust the reverse proxy in production so req.ip reflects the client IP for
// rate limiting and logging. The number of trusted hops is configurable via
// TRUST_PROXY_HOPS; default is 1 (single reverse proxy / Traefik).
const trustProxyHops = process.env.TRUST_PROXY_HOPS;
if (trustProxyHops) {
  app.set('trust proxy', parseInt(trustProxyHops, 10));
} else if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

const server = createServer(app);

// WebSocket server for real-time updates
// Parse cookie string from WebSocket upgrade request
function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  return Object.fromEntries(
    cookieHeader.split(';').map((c) => {
      const [k, ...v] = c.trim().split('=');
      return [k, v.join('=')];
    })
  );
}

interface WsUser {
  userId: string;
  email?: string;
  orgId?: string;
  orgRole?: string;
  isPlatformAdmin: boolean;
  authMode: string;
}

async function resolveWsUser(req: any): Promise<WsUser | null> {
  // Auth via httpOnly cookie only (no query param — tokens in URLs leak to logs/history)
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies.accessToken;

  if (!token) {
    return null;
  }

  try {
    // Try bootstrap token first (HS256)
    const payload = verifyBootstrapToken(token);
    const user = await userRepository.findUnique({
      where: { id: payload.userId },
      select: { isPlatformAdmin: true, isActive: true },
    });
    if (!user || !user.isActive) return null;
    return { ...payload, isPlatformAdmin: user.isPlatformAdmin, authMode: 'bootstrap' };
  } catch {
    // If bootstrap fails, try Keycloak (RS256 JWKS)
    try {
      const { mode, issuerUrl, clientId } = await getAuthMode();
      if (mode === 'keycloak' && issuerUrl && clientId) {
        const keycloakPayload = await verifyKeycloakToken(token, issuerUrl, clientId);
        const profile = extractKeycloakProfile(keycloakPayload);
        if (!profile.emailVerified) return null;
        const user = await userRepository.findFirst({
          where: { OR: [{ oidcSubject: profile.sub }, { email: profile.email }] },
          select: { id: true, email: true, isPlatformAdmin: true, isActive: true },
        });
        if (!user || !user.isActive) return null;
        const membership = await orgMemberRepository.findFirst({
          where: { userId: user.id },
          select: { orgId: true, role: true },
        });
        return {
          userId: user.id,
          email: user.email,
          orgId: membership?.orgId,
          orgRole: membership?.role,
          isPlatformAdmin: user.isPlatformAdmin,
          authMode: 'keycloak',
        };
      }
    } catch (err) {
      logger.error('WebSocket auth failed:', err instanceof Error ? err.message : err);
    }
    return null;
  }
}

const wss = new WebSocketServer({
  noServer: true,
});

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`);

  if (url.pathname === '/ws/terminal') {
    // Terminal session
    const serviceId = url.searchParams.get('serviceId');
    const command = url.searchParams.get('command') || undefined;

    if (!serviceId) {
      ws.send(JSON.stringify({ type: 'error', message: 'serviceId required' }));
      ws.close();
      return;
    }

    const wsUser = (req as any).user as WsUser;
    canAccessService(
      { userId: wsUser.userId, isPlatformAdmin: wsUser.isPlatformAdmin },
      serviceId,
      'MEMBER'
    )
      .then((allowed) => {
        if (!allowed) {
          ws.send(JSON.stringify({ type: 'error', message: 'Forbidden' }));
          ws.close();
          return;
        }
        createTerminalSession(ws, serviceId, wsUser, command).catch((err) => {
          ws.send(JSON.stringify({ type: 'error', message: err.message }));
          ws.close();
        });
      })
      .catch((err) => {
        logger.error('Terminal access check failed:', err instanceof Error ? err.message : err);
        ws.send(JSON.stringify({ type: 'error', message: 'Internal error' }));
        ws.close();
      });
  } else {
    // Default: broadcast channel
    ws.on('close', () => {
      /* cleanup handled by WeakRef if needed */
    });
  }
});

// Handle WebSocket upgrade manually (single server, multiple paths)
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`);

  if (url.pathname === '/ws' || url.pathname === '/ws/terminal') {
    const user = await resolveWsUser(req);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    (req as any).user = user;

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  } else {
    socket.destroy();
  }
});

export { wss };

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SAMEORIGIN (not DENY) so the orchestrator UI can embed its own
  // bluemap reverse-proxy iframe — still blocks all cross-site framing.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SAMEORIGIN (not DENY) so the orchestrator UI can embed its own
  // bluemap reverse-proxy iframe — still blocks all cross-site framing.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.removeHeader('X-Powered-By');
  next();
});

// CORS
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
const allowedOrigins = corsOrigin
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
app.use(cors({ origin: allowedOrigins, credentials: true }));

// Cookie parser (for httpOnly auth cookies)
app.use(cookieParser());

// Request logger (before routes, after CORS)
app.use(requestLogger);

// Stripe webhook (raw body — must be before express.json())
app.use('/api/webhooks/stripe', stripeWebhookRouter);

app.use(express.json({ limit: '1mb' }));

// Health checks (public)
app.get('/health/live', (_req, res) => {
  // F-P6-001: keep the public liveness endpoint minimal. Detailed request
  // metrics are available via /metrics (authenticated) for operators.
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/health/ready', async (_req, res) => {
  const checks: Record<string, boolean> = {};
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = true;
  } catch (err) {
    checks.database = false;
    logger.error('Readiness check failed (database):', err instanceof Error ? err.message : err);
  }

  try {
    await redis.ping();
    checks.redis = true;
  } catch (err) {
    checks.redis = false;
    logger.error('Readiness check failed (redis):', err instanceof Error ? err.message : err);
  }

  try {
    const openBaoClient = await getOpenBaoClient();
    if (!openBaoClient) {
      // OpenBao is not configured yet; treat as ready so the setup wizard can run.
      checks.openbao = true;
    } else {
      const health = await openBaoClient.healthCheck();
      checks.openbao = health.healthy;
    }
  } catch (err) {
    checks.openbao = false;
    logger.error('Readiness check failed (openbao):', err instanceof Error ? err.message : err);
  }

  const healthy = checks.database && checks.redis && checks.openbao;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    checks,
    timestamp: new Date().toISOString(),
  });
});

// Backwards-compatible alias
app.get('/health', (_req, res) => {
  res.redirect(307, '/health/live');
});

// OpenAPI spec and Swagger UI (public)
app.use('/api', docsRouter);

// Setup routes (public — needed before auth)
app.use('/api/setup', setupRouter);

// Traefik HTTP provider (public — secured by shared secret)
app.use('/api/traefik', traefikRouter);

// Git webhooks (public — secured by per-app webhook tokens)
app.use('/api/webhooks', webhooksRouter);
app.use('/api/webhook-subscriptions', apiRateLimit, webhookSubscriptionsRouter);

// Legal pages (public)
app.use('/api/legal', legalRouter);

// API routes
app.use('/api/auth', authRateLimit, authRouter);
app.use('/api/users', apiRateLimit, usersRouter);
app.use('/api/orgs', apiRateLimit, orgsRouter);
app.use('/api/providers', apiRateLimit, providersRouter);
app.use('/api/servers', apiRateLimit, serversRouter);
app.use('/api/services', apiRateLimit, servicesRouter);
app.use('/api/catalog', apiRateLimit, catalogRouter);
app.use('/api/jobs', apiRateLimit, jobsRouter);
app.use('/api/settings', apiRateLimit, settingsRouter);
app.use('/api/audit', apiRateLimit, auditRouter);
app.use('/api/events', eventsRouter); // SSE — no rate limit (long-lived connections)
app.use('/api/mfa', apiRateLimit, mfaRouter);
app.use('/api/invites', apiRateLimit, inviteRouter);
app.use('/api/sso', authRateLimit, ssoRouter);
app.use('/api/api-keys', apiRateLimit, apiKeysRouter);
app.use('/api/billing', apiRateLimit, billingRouter);
app.use('/api/backups', apiRateLimit, backupsRouter);
app.use('/api/monitoring', apiRateLimit, monitoringRouter);
app.use('/api/dr', apiRateLimit, drRouter);
app.use('/api/network', apiRateLimit, networkRouter);
app.use('/api/cloudflare', apiRateLimit, cloudflareRouter);
app.use('/api/dns', apiRateLimit, dnsRouter);
app.use('/api/support', apiRateLimit, supportRouter);
app.use('/api', apiRateLimit, secretRotationRouter);
app.use('/api/settings/platform-secrets', apiRateLimit, platformSecretsRouter);
app.use('/api/settings/unified-secrets', apiRateLimit, unifiedSecretsRouter);

// Prometheus metrics (requires METRICS_TOKEN or authenticated session/API key)
app.use('/metrics', metricsRouter);

// Error handler
app.use(errorHandler);

// Start server
const PORT = parseInt(process.env.API_PORT || '3001', 10);
const HOST = process.env.API_HOST || '127.0.0.1';

const jobWorker = setupJobProcessor();

// Graceful shutdown. Node runs as PID 1 in the container, and the kernel
// only delivers signals to PID 1 when a handler is installed — without
// these, `podman stop` always falls back to SIGKILL after the timeout.
const SHUTDOWN_TIMEOUT_MS = 8000;
let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.log(`${signal} received — shutting down gracefully`);

  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out — forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  // Stop accepting new HTTP/WS connections
  server.close(() => wss.close());

  void (async () => {
    try {
      await jobWorker.close(); // waits for in-flight BullMQ jobs
      const { prisma } = await import('./lib/prisma.js');
      await prisma.$disconnect();
    } catch (err) {
      logger.error('Shutdown error:', err);
    } finally {
      clearTimeout(forceExit);
      process.exit(0);
    }
  })();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, HOST, () => {
  logger.log(`Homelab Orchestrator API running at http://${HOST}:${PORT}`);
});
