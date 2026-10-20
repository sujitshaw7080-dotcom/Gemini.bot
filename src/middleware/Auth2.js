const jwt = require('jsonwebtoken');
const db = require('../utils/db'); // FIXED: Point to async db
const { validateInitData } = require('../utils/telegramAuth');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || '');

function signToken(userId, telegramId) {
  return jwt.sign({ userId, telegramId }, JWT_SECRET, { expiresIn: '7d' });
}

function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}

function getTelegramIdFromRequest(req) {
  const initData = req.headers['x-telegram-init-data'] || req.body?.initData;
  if (initData) {
    const data = validateInitData(initData, process.env.BOT_TOKEN);
    if (data?.telegramId) return data.telegramId;
  }
  const token = req.cookies?.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (token) {
    const payload = verifyToken(token);
    if (payload?.telegramId) return String(payload.telegramId);
  }
  return null;
}

// FIXED: Made async to support Turso
async function getStaffByTelegramId(telegramId) {
  if (!telegramId) return null;
  if (String(telegramId) === ADMIN_ID) {
    return { telegram_id: ADMIN_ID, role: 'SUPER', permissions: ['*'], is_active: 1, name: 'Owner' };
  }
  return await db.get('SELECT * FROM staff WHERE telegram_id = ? AND is_active = 1', [String(telegramId)]);
}

function hasPermission(staff, perm) {
  if (!staff) return false;
  if (staff.role === 'SUPER' || (staff.permissions && staff.permissions.includes('*'))) return true;
  let perms = staff.permissions;
  if (typeof perms === 'string') { try { perms = JSON.parse(perms); } catch { perms = []; } }
  return Array.isArray(perms) && perms.includes(perm);
}

// FIXED: Made async
async function requireAuth(req, res, next) {
  const token = req.cookies?.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Invalid token' });

  const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.userId]);
  if (!user || user.status === 'BANNED') return res.status(401).json({ error: 'User not found or banned' });

  req.user = user;
  req.telegramId = payload.telegramId;
  next();
}

// FIXED: Made async
async function requireAdmin(req, res, next) {
  const telegramId = getTelegramIdFromRequest(req);
  if (telegramId && String(telegramId) === ADMIN_ID) {
    req.adminTelegramId = telegramId;
    req.staff = await getStaffByTelegramId(telegramId);
    req.isSuperAdmin = true;
    return next();
  }
  return res.status(403).json({ error: 'Admin access required' });
}

// FIXED: Made async
function requireStaff(requiredPerm) {
  return async (req, res, next) => {
    const telegramId = getTelegramIdFromRequest(req);
    if (!telegramId) return res.status(403).json({ error: 'Staff access required' });

    const staff = await getStaffByTelegramId(telegramId);
    if (!staff || !staff.is_active) return res.status(403).json({ error: 'Staff access required' });

    if (requiredPerm && !hasPermission(staff, requiredPerm)) {
      return res.status(403).json({ error: 'Missing permission: ' + requiredPerm });
    }

    req.adminTelegramId = telegramId;
    req.staff = staff;
    req.isSuperAdmin = staff.role === 'SUPER';
    next();
  };
}

// FIXED: Made async
async function optionalAuth(req, res, next) {
  const token = req.cookies?.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.userId]);
      if (user && user.status !== 'BANNED') {
        req.user = user;
        req.telegramId = payload.telegramId;
      }
    }
  }
  next();
}

module.exports = {
  signToken, verifyToken, requireAuth, requireAdmin, requireStaff, optionalAuth, getStaffByTelegramId, hasPermission, ADMIN_ID
};
