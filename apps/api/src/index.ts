import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import jwt from 'jsonwebtoken';

import { authRouter } from './routes/auth.js';
import { serversRouter } from './routes/servers.js';
import { servicesRouter } from './routes/services.js';
import { catalogRouter } from './routes/catalog.js';
import { jobsRouter } from './routes/jobs.js';
import { settingsRouter } from './routes/settings.js';
import { errorHandler } from './middleware/error.js';
import { setupJobProcessor } from './jobs/processor.js';

const app = express();
const server = createServer(app);

// WebSocket server for real-time updates (requires JWT auth via ?token= query param)
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: ({ req }, done) => {
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    const secret = process.env.JWT_SECRET;

    if (!token || !secret) {
      done(false, 401, 'Authentication required');
      return;
    }

    try {
      jwt.verify(token, secret);
      done(true);
    } catch {
      done(false, 401, 'Invalid token');
    }
  },
});

wss.on('connection', (ws) => {
  console.log('WebSocket client connected');

  ws.on('close', () => {
    console.log('WebSocket client disconnected');
  });
});

// Export for use in job processor
export { wss };

// Middleware
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',');
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
app.use(express.json());

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
app.use('/api/auth', authRouter);
app.use('/api/servers', serversRouter);
app.use('/api/services', servicesRouter);
app.use('/api/catalog', catalogRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/settings', settingsRouter);

// Error handler
app.use(errorHandler);

// Start server
const PORT = parseInt(process.env.API_PORT || '3001', 10);
const HOST = process.env.API_HOST || '127.0.0.1';

// Setup job processor
setupJobProcessor();

server.listen(PORT, HOST, () => {
  console.log(`Homelab Orchestrator API running at http://${HOST}:${PORT}`);
});
