import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { SessionManager } from './session/SessionManager.js';
import { Session } from './session/Session.js';

const here = dirname(fileURLToPath(import.meta.url));
// Works from src/ (tsx) and dist/src/ (built).
const webDist = [resolve(here, '../../web/dist'), resolve(here, '../../../web/dist')].find((p) =>
  existsSync(p),
);

const manager = new SessionManager();
const app = express();
app.set('trust proxy', true); // Railway sits behind a proxy; req.ip should be the visitor

app.get('/health', async (_req, res) => {
  const h = await manager.healthy();
  res.status(h.ok ? 200 : 503).json(h);
});

if (webDist) {
  app.use(express.static(webDist, { index: 'index.html', maxAge: '1h' }));
  app.get(/^\/(?!ws|health).*/, (_req, res) => res.sendFile(resolve(webDist, 'index.html')));
} else {
  app.get('/', (_req, res) =>
    res.send('Web app not built. Run `pnpm build` (or `pnpm dev:web` for development).'),
  );
}

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1_000_000 });

wss.on('connection', (ws, req) => {
  const fwd = req.headers['x-forwarded-for'];
  const ip =
    (Array.isArray(fwd) ? fwd[0] : fwd?.split(',')[0])?.trim() || req.socket.remoteAddress || 'unknown';
  new Session(ws, manager, ip);
});

async function main() {
  await manager.init();
  server.listen(config.port, () => {
    console.log(
      `server on http://localhost:${config.port}  (CRM: ${config.espoUrl}, max sessions: ${config.maxSessions})`,
    );
    if (!config.geminiApiKey)
      console.warn(
        'GEMINI_API_KEY not set: voice and text modes will report model_unavailable (AGENT_MODEL=offline works for text).',
      );
  });
}

const shutdown = async (sig: string) => {
  console.log(`${sig}: shutting down`);
  wss.clients.forEach((c) => c.close());
  await manager.shutdown();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
