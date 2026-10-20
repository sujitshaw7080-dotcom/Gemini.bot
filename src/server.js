require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

// Init DB early — database.js is now in src/utils/
require('./utils/database');

// Routes — now in src/routes/
const authRoutes    = require('./routes/Auth1');
const gameRoutes    = require('./routes/game');
const walletRoutes  = require('./routes/wallet');
const adminRoutes   = require('./routes/admin');
const supportRoutes = require('./routes/support');

// Services — now in src/services/
const { startWorker, setSocketIO } = require('./services/roundWorker');
const { startBot }                  = require('./services/telegramBot');
const { autoRestoreIfEmpty }        = require('./services/backup');

const app = express();
const server = http.createServer(app);

// Render sits behind a proxy — needed for correct IPs on rate limiting
app.set('trust proxy', 1);

const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
    credentials: true
  }
});

setSocketIO(io);

// frameguard: false → allows the app to be embedded in Telegram's Mini App iframe
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  frameguard: false,
}));

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
  credentials: true
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use('/api/', rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true
}));

// Static files — now served from public/ (one level up from src/)
const PUBLIC_DIR  = path.join(__dirname, '..', 'public');
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOADS_DIR));

// API routes
app.use('/api/auth',    authRoutes);
app.use('/api/game',    gameRoutes);
app.use('/api/wallet',  walletRoutes);
app.use('/api/admin',   adminRoutes);
app.use('/api/support', supportRoutes);

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// 404 for unknown /api routes (before the SPA fallback)
app.use('/api/*', (req, res) => res.status(404).json({ error: 'Not found' }));

// SPA fallback — send index.html for anything else
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

io.on('connection', (socket) => {
  console.log('[Socket] Client connected', socket.id);
  socket.on('join', (room) => {
    if (room === 'COLOR' || room === 'NUMBER') socket.join(room);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log('🚀 Server running on port ' + PORT);

  try {
    const result = autoRestoreIfEmpty();
    console.log('[Backup]', result.message);
  } catch (e) {
    console.error('[Backup] Auto-restore failed:', e.message);
  }

  try { startWorker(); } catch (e) { console.error('[Worker] start failed:', e.message); }
  try { startBot();    } catch (e) { console.error('[Bot] start failed:', e.message); }
});

process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
