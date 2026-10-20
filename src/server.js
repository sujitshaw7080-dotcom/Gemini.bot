/**
 * src/server.js — boot with Turso migrate BEFORE listen
 * Merge this pattern into your existing server.js
 */
'use strict';

require('dotenv').config();

const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const db = require('./utils/db');

const PORT = process.env.PORT || 3000;

async function boot() {
  // 1) Turso schema + deposit_requests.method etc.
  await db.migrate();

  const app = express();
  const server = http.createServer(app);
  app.set('trust proxy', 1);

  const io = new Server(server, {
    cors: {
      origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
      credentials: true
    }
  });

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '../public')));

  // Routes — paths match your tree under src/
  app.use('/api/auth', require('./routes/Auth1'));
  app.use('/api/game', require('./routes/game'));
  app.use('/api/wallet', require('./routes/wallet'));
  app.use('/api/admin', require('./routes/admin'));
  app.use('/api/support', require('./routes/support'));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true, db: 'turso' });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  try {
    const { startWorker, setSocketIO } = require('./services/roundWorker');
    setSocketIO(io);
    startWorker();
  } catch (e) {
    console.warn('[server] worker', e.message);
  }

  try {
    const { startBot } = require('./services/telegramBot');
    startBot();
  } catch (e) {
    console.warn('[server] bot', e.message);
  }

  server.listen(PORT, () => {
    console.log('[server] listening', PORT, 'turso=', Boolean(process.env.TURSO_DATABASE_URL));
  });
}

boot().catch((err) => {
  console.error('[server] boot failed', err);
  process.exit(1);
});
