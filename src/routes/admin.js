const express = require('express');
const router = express.Router();
const multer = require('multer');
const { requireStaff } = require('../middleware/Auth2');
const db = require('../utils/db');
const { generateId } = require('../utils/helpers');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

router.use(requireStaff());

router.get('/dashboard', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const totalUsers = (await db.get('SELECT COUNT(*) as c FROM users')).c;
    const activeUsers = (await db.get(`SELECT COUNT(*) as c FROM users WHERE last_login_at >= datetime('now', '-1 day')`)).c;
    const totalRounds = (await db.get('SELECT COUNT(*) as c FROM rounds WHERE status = ?', ['SETTLED'])).c;
    const todayBets = (await db.get(`SELECT COALESCE(SUM(amount),0) as staked FROM bets WHERE date(created_at) = ?`, [today])).staked;
    const todayPayouts = (await db.get(`SELECT COALESCE(SUM(payout_amount),0) as paid FROM bets WHERE status = 'WON' AND date(settled_at) = ?`, [today])).paid;
    const pendingDeposits = (await db.get(`SELECT COUNT(*) as c FROM deposit_requests WHERE status = 'PENDING'`)).c;
    const pendingWithdraws = (await db.get(`SELECT COUNT(*) as c FROM withdraw_requests WHERE status = 'PENDING'`)).c;
    const wonToday = (await db.get(`SELECT COUNT(*) as c FROM bets WHERE status='WON' AND date(settled_at)=?`, [today])).c;
    const lostToday = (await db.get(`SELECT COUNT(*) as c FROM bets WHERE status='LOST' AND date(settled_at)=?`, [today])).c;
    const allStaked = (await db.get(`SELECT COALESCE(SUM(amount),0) as s FROM bets`)).s;
    const allPaid = (await db.get(`SELECT COALESCE(SUM(payout_amount),0) as s FROM bets WHERE status='WON'`)).s;

    res.json({
      totalUsers, activeUsers, totalRounds, todayStaked: todayBets, todayPayouts,
      todayGGR: +(todayBets - todayPayouts).toFixed(2), pendingDeposits, pendingWithdraws,
      wonToday, lostToday, allTimeStaked: allStaked, allTimePaid: allPaid, allTimeGGR: +(allStaked - allPaid).toFixed(2)
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/users', async (req, res) => {
  const q = `%${req.query.q || ''}%`;
  const users = await db.all(`SELECT id, telegram_id, username, first_name, balance, status, created_at, last_login_at FROM users WHERE telegram_id LIKE ? OR username LIKE ? OR first_name LIKE ? ORDER BY created_at DESC LIMIT 100`, [q, q, q]);
  res.json(users);
});

router.post('/users/:id/action', async (req, res) => {
  const { action, amount, reason } = req.body;
  const userId = req.params.id;
  const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (action === 'BAN') await db.run(`UPDATE users SET status = 'BANNED' WHERE id = ?`, [userId]);
  else if (action === 'UNBAN') await db.run(`UPDATE users SET status = 'ACTIVE' WHERE id = ?`, [userId]);
  else if (action === 'ADJUST' && amount != null) {
    const amt = Number(amount);
    const newBalance = +(user.balance + amt).toFixed(2);
    await db.run('UPDATE users SET balance = ? WHERE id = ?', [newBalance, userId]);
    await db.run(`INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta) VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?)`, [generateId(), userId, amt, newBalance, null, 'adj-' + generateId(), JSON.stringify({ reason, by: req.adminTelegramId })]);
  } else return res.status(400).json({ error: 'Invalid action' });
  res.json({ success: true });
});

// Deposits
router.get('/deposits', async (req, res) => {
  const status = req.query.status || 'PENDING';
  const rows = await db.all(`SELECT d.*, u.telegram_id, u.username, u.first_name FROM deposit_requests d JOIN users u ON u.id = d.user_id WHERE d.status = ? ORDER BY d.created_at DESC LIMIT 50`, [status]);
  res.json(rows);
});

router.post('/deposits/:id/approve', async (req, res) => {
  try {
    const depId = req.params.id;
    const dep = await db.get('SELECT * FROM deposit_requests WHERE id = ? AND status = ?', [depId, 'PENDING']);
    if (!dep) return res.status(409).json({ error: 'Already processed' });

    let creditAmount = dep.amount;
    if (req.body.actual_amount != null && req.body.actual_amount !== '') {
      creditAmount = Number(req.body.actual_amount);
      if (isNaN(creditAmount) || creditAmount <= 0) return res.status(400).json({ error: 'Invalid amount' });
    }

    const user = await db.get('SELECT * FROM users WHERE id = ?', [dep.user_id]);
    const newBalance = +(user.balance + creditAmount).toFixed(2);

    await db.batch([
      { sql: `UPDATE deposit_requests SET status = 'APPROVED', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`, args: [req.adminTelegramId, depId] },
      { sql: 'UPDATE users SET balance = ? WHERE id = ?', args: [newBalance, dep.user_id] },
      { sql: `INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key) VALUES (?, ?, 'DEPOSIT', ?, ?, ?, ?)`, args: [generateId(), dep.user_id, creditAmount, newBalance, depId, 'dep-' + depId] }
    ]);
    res.json({ success: true, credited: creditAmount });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Withdrawals
router.get('/withdrawals', async (req, res) => {
  const status = req.query.status || 'PENDING';
  const rows = await db.all(`SELECT w.*, u.telegram_id, u.username, u.first_name FROM withdraw_requests w JOIN users u ON u.id = w.user_id WHERE w.status = ? ORDER BY w.created_at DESC LIMIT 50`, [status]);
  res.json(rows);
});

router.post('/withdrawals/:id/approve', async (req, res) => {
  const result = await db.run(`UPDATE withdraw_requests SET status = 'PAID', reviewed_by = ?, reviewed_at = datetime('now'), paid_at = datetime('now') WHERE id = ? AND status = 'PENDING'`, [req.adminTelegramId, req.params.id]);
  if (result.changes === 0) return res.status(409).json({ error: 'Already processed' });
  res.json({ success: true });
});

router.post('/withdrawals/:id/reject', async (req, res) => {
  try {
    const wdId = req.params.id;
    const w = await db.get('SELECT * FROM withdraw_requests WHERE id = ? AND status = ?', [wdId, 'PENDING']);
    if (!w) return res.status(409).json({ error: 'Already processed' });

    const user = await db.get('SELECT * FROM users WHERE id = ?', [w.user_id]);
    const newBalance = +(user.balance + w.amount).toFixed(2);

    await db.batch([
      { sql: `UPDATE withdraw_requests SET status = 'REJECTED', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`, args: [req.adminTelegramId, wdId] },
      { sql: 'UPDATE users SET balance = ? WHERE id = ?', args: [newBalance, w.user_id] },
      { sql: `INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key) VALUES (?, ?, 'REFUND', ?, ?, ?, ?)`, args: [generateId(), w.user_id, w.amount, newBalance, wdId, 'wd-rej-' + wdId] }
    ]);
    res.json({ success: true, refunded: w.amount });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

module.exports = router;
