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
require('./utils/db');

const authRoutes = require('./routes/Auth1');
const gameRoutes = require('./routes/game');
const walletRoutes = require('./routes/wallet');
const adminRoutes = require('./routes/admin');
const supportRoutes = require('./routes/support');
const { startWorker, setSocketIO } = require('./services/roundWorker');
const { startBot } = require('./services/telegramBot');
const { autoRestoreIfEmpty } = require('./services/backup');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
    credentials: true
  }
});

setSocketIO(io);

// Middleware
app.use(helmet({
  contentSecurityPolicy: false // needed for inline scripts in simple frontend
}));
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || true,
  credentials: true
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Rate limit general API
app.use('/api/', rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true
}));

// Static
app.use(express.static(path.join(__dirname, '../public')));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/game', gameRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/support', supportRoutes);

// Health
app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// SPA fallback – serve index for all non-api routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Socket.IO
io.on('connection', (socket) => {
  console.log('[Socket] Client connected', socket.id);

  socket.on('join', (room) => {
    if (room === 'COLOR' || room === 'NUMBER') {
      socket.join(room);
    }
  });

  socket.on('disconnect', () => {
    // silent
  });
});

// Start everything
const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);

  // Auto-restore if DB empty (after Render redeploy)
  try {
    const result = autoRestoreIfEmpty();
    console.log('[Backup]', result.message);
  } catch (e) {
    console.error('[Backup] Auto-restore failed:', e.message);
  }

  startWorker();
  startBot();
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err);
});
