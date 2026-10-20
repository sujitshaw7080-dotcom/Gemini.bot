const express = require('express');
const router = express.Router();
const db = require('../utils/db'); // FIXED: Use 'db', not 'database'
const { validateInitData, validateLoginWidget } = require('../utils/telegramAuth');
const { signToken, requireAuth } = require('../middleware/Auth2');
const { generateId, nowISO } = require('../utils/helpers');

router.post('/telegram', async (req, res) => { // FIXED: Added async
  try {
    const botToken = process.env.BOT_TOKEN;
    if (!botToken) return res.status(500).json({ error: 'Bot not configured' });

    let userData = null;
    if (req.body.initData) userData = validateInitData(req.body.initData, botToken);
    else if (req.body.id && req.body.hash) userData = validateLoginWidget(req.body, botToken);

    if (!userData) return res.status(401).json({ error: 'Invalid Telegram data' });

    let user = await db.get('SELECT * FROM users WHERE telegram_id = ?', [userData.telegramId]); // FIXED

    if (!user) {
      const id = generateId();
      await db.run(`
        INSERT INTO users (id, telegram_id, username, first_name, last_name, avatar_url, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [id, userData.telegramId, userData.username, userData.firstName, userData.lastName, userData.avatarUrl, nowISO()]);
      user = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    } else {
      await db.run(`
        UPDATE users SET username = ?, first_name = ?, last_name = ?, avatar_url = ?, last_login_at = ?
        WHERE id = ?
      `, [userData.username, userData.firstName, userData.lastName, userData.avatarUrl, nowISO(), user.id]);
      user = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    }

    if (user.status === 'BANNED') return res.status(403).json({ error: 'Account banned' });

    const token = signToken(user.id, user.telegram_id);
    res.cookie('token', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 });

    res.json({
      success: true, token,
      user: { id: user.id, telegramId: user.telegram_id, username: user.username, firstName: user.first_name, balance: user.balance, status: user.status }
    });
  } catch (err) {
    console.error('Auth error:', err);
    res.status(500).json({ error: 'Auth failed' });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({
    id: req.user.id, telegramId: req.user.telegram_id, username: req.user.username, firstName: req.user.first_name, lastName: req.user.last_name, avatarUrl: req.user.avatar_url, balance: req.user.balance, bonusBalance: req.user.bonus_balance, status: req.user.status
  });
});

router.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ success: true });
});

module.exports = router;
