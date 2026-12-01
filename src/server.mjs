import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createApi } from './api.mjs';
import { createBackupManager } from './backups.mjs';
import { config as defaultConfig } from './config.mjs';
import { openDatabase } from './db.mjs';
import { createEventHub } from './events.mjs';
import {
  HttpError,
  applySecurityHeaders,
  requireSameOrigin,
  sendError,
  serveStatic,
} from './http.mjs';
import { generateReport } from './reports.mjs';

export async function createApp(config = defaultConfig) {
  const db = openDatabase(config.databasePath);
  const events = createEventHub();
  const backups = createBackupManager(db, config.backupDirectory);

  if (!db.prepare('SELECT 1 FROM reports LIMIT 1').get()) {
    await generateReport(db, { ...config, openAiApiKey: '' }, {
      periodType: 'daily',
      anchor: new Date().toISOString().slice(0, 10),
      generatedBy: 'usr_founder',
    });
  }

  try {
    await backups.ensureCurrentMonth();
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'backup.initial.failed', message: error.message }));
  }

  const api = createApi({ db, config, events, backups });
  const server = createServer(async (req, res) => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    res.setHeader('x-request-id', requestId);
    applySecurityHeaders(res);
    try {
      requireSameOrigin(req);
      if (await api(req, res)) return;
      if (await serveStatic(req, res, config.publicDirectory)) return;
      throw new HttpError(404, 'NOT_FOUND', 'Page not found.');
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error(JSON.stringify({
          level: 'error', event: 'request.failed', requestId, method: req.method,
          path: String(req.url || '').split('?')[0], durationMs: Date.now() - startedAt,
          message: error.message, stack: config.env === 'development' ? error.stack : undefined,
        }));
      }
      sendError(res, error, requestId);
    }
  });

  const monthlyBackupTimer = setInterval(() => {
    backups.ensureCurrentMonth().catch((error) => {
      console.error(JSON.stringify({ level: 'error', event: 'backup.monthly.failed', message: error.message }));
    });
  }, 24 * 60 * 60 * 1000);
  monthlyBackupTimer.unref();

  async function close() {
    clearInterval(monthlyBackupTimer);
    events.close();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }

  return { server, db, events, backups, close, config };
}

export async function start(config = defaultConfig) {
  const app = await createApp(config);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(config.port, config.host, resolve);
  });
  console.log(`Sapphire OS is running at http://${config.host}:${config.port}`);
  return app;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const app = await start();
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

