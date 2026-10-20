const express = require('express');
const router = express.Router();
const database = require('../utils/database');
const { validateInitData, validateLoginWidget } = require('../utils/telegramAuth');
const { signToken, requireAuth } = require('../middleware/Auth2');
const { generateId, nowISO } = require('../utils/helpers');

// POST /api/auth/telegram
// Body: { initData }  OR  Login Widget payload
router.post('/telegram', (req, res) => {
  try {
    const botToken = process.env.BOT_TOKEN;
    if (!botToken) return res.status(500).json({ error: 'Bot not configured' });

    let userData = null;

    if (req.body.initData) {
      userData = validateInitData(req.body.initData, botToken);
    } else if (req.body.id && req.body.hash) {
      userData = validateLoginWidget(req.body, botToken);
    }

    if (!userData) {
      return res.status(401).json({ error: 'Invalid Telegram data' });
    }

    // Upsert user
    let user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(userData.telegramId);

    if (!user) {
      const id = generateId();
      db.prepare(`
        INSERT INTO users (id, telegram_id, username, first_name, last_name, avatar_url, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        userData.telegramId,
        userData.username,
        userData.firstName,
        userData.lastName,
        userData.avatarUrl,
        nowISO()
      );
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    } else {
      db.prepare(`
        UPDATE users SET
          username = ?, first_name = ?, last_name = ?, avatar_url = ?, last_login_at = ?
        WHERE id = ?
      `).run(
        userData.username,
        userData.firstName,
        userData.lastName,
        userData.avatarUrl,
        nowISO(),
        user.id
      );
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }

    if (user.status === 'BANNED') {
      return res.status(403).json({ error: 'Account banned' });
    }

    const token = signToken(user.id, user.telegram_id);

    res.cookie('token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        telegramId: user.telegram_id,
        username: user.username,
        firstName: user.first_name,
        balance: user.balance,
        status: user.status
      }
    });
  } catch (err) {
    console.error('Auth error:', err);
    res.status(500).json({ error: 'Auth failed' });
  }
});

router.get('/me', requireAuth, (req, res) => {
  res.json({
    id: req.user.id,
    telegramId: req.user.telegram_id,
    username: req.user.username,
    firstName: req.user.first_name,
    lastName: req.user.last_name,
    avatarUrl: req.user.avatar_url,
    balance: req.user.balance,
    bonusBalance: req.user.bonus_balance,
    status: req.user.status
  });
});

router.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ success: true });
});

module.exports = router;
