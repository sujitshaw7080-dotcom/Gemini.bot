require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

// Init DB early
require('./db');

const authRoutes = require('./Auth1');
const gameRoutes = require('./game');
const walletRoutes = require('./wallet');
const adminRoutes = require('./admin');
const supportRoutes = require('./support');
const { startWorker, setSocketIO } = require('./roundWorker');
const { startBot } = require('./telegramBot');
const { autoRestoreIfEmpty } = require('./backup');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
    credentials: true
  }
});

setSocketIO(io);

app.use(helmet({ contentSecurityPolicy: false }));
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

// Flat layout: index.html, app.js, app.css in same folder as server.js
app.use(express.static(__dirname));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
// Also map /js and /css for old paths
app.use('/js', express.static(__dirname));
app.use('/css', express.static(__dirname));

app.use('/api/auth', authRoutes);
app.use('/api/game', gameRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/support', supportRoutes);

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

io.on('connection', (socket) => {
  console.log('[Socket] Client connected', socket.id);
  socket.on('join', (room) => {
    if (room === 'COLOR' || room === 'NUMBER') socket.join(room);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log('Server running on port ' + PORT);
  try {
    const result = autoRestoreIfEmpty();
    console.log('[Backup]', result.message);
  } catch (e) {
    console.error('[Backup] Auto-restore failed:', e.message);
  }
  startWorker();
  startBot();
});

process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
