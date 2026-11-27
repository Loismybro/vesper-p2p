import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { getIceServers } from './iceConfig.js';
import { setupSignaling } from './signaling.js';
import { streamProxyHandler } from './streamProxy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clientDistDir = path.resolve(__dirname, '../../client/dist');
const clientIndexHtml = path.join(clientDistDir, 'index.html');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(
  cors({
    origin: '*',
    methods: ['GET', 'HEAD', 'OPTIONS'],
    exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges', 'Content-Type'],
  }),
);

const server = http.createServer(app);
const signaling = setupSignaling(server);

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'vesper-p2p',
    uptimeSec: Math.floor(process.uptime()),
    activeRooms: signaling.getActiveRoomCount(),
    serverTime: Date.now(),
  });
});

app.get('/api/ice-servers', async (_req, res) => {
  try {
    const iceServers = await getIceServers();
    res.json({ iceServers });
  } catch (error) {
    console.error('[server] Error resolving ICE servers:', error);
    res.status(500).json({ error: 'Failed to retrieve ICE servers' });
  }
});

app.get('/api/proxy-stream', streamProxyHandler);
app.head('/api/proxy-stream', streamProxyHandler);
app.options('/api/proxy-stream', streamProxyHandler);

if (fs.existsSync(clientDistDir)) {
  app.use(
    express.static(clientDistDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
}

app.get('/{*splat}', (req, res) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'API route not found' });
    return;
  }

  if (fs.existsSync(clientIndexHtml)) {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(clientIndexHtml);
    return;
  }

  res.status(404).json({
    error: 'Frontend build not found. Run npm run build first.',
  });
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => {
  console.log(`[vesper-p2p] Server listening on http://0.0.0.0:${port}`);
});

const handleShutdown = (signal: string) => {
  console.log(`[vesper-p2p] Received ${signal}, shutting down...`);
  signaling.close();
  server.close(() => {
    process.exit(0);
  });
  server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 2_000).unref();
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));
