const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { requireAdmin, requireStaff, hasPermission } = require('../middleware/Auth2');
const db = require('../utils/db');
const { generateId, nowISO } = require('../utils/helpers');
const { exportAll, restoreFromObject, saveBackupToDisk } = require('../services/backup');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// Staff or owner can access panel (permissions checked per-route where needed)
router.use(requireStaff());

// Who am I (role + permissions) — frontend uses this to show Admin tab
router.get('/me', (req, res) => {
  res.json({
    telegramId: req.adminTelegramId,
    role: req.staff?.role || 'SUPPORT',
    permissions: req.staff?.permissions || [],
    isSuperAdmin: !!req.isSuperAdmin,
    name: req.staff?.name || null
  });
});

// Dashboard stats + full ops snapshot
router.get('/dashboard', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);

  const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  const activeUsers = db.prepare(`SELECT COUNT(*) as c FROM users WHERE last_login_at >= datetime('now', '-1 day')`).get().c;
  const totalRounds = db.prepare('SELECT COUNT(*) as c FROM rounds WHERE status = ?').get('SETTLED').c;

  const todayBets = db.prepare(`
    SELECT COALESCE(SUM(amount),0) as staked FROM bets WHERE date(created_at) = ?
  `).get(today).staked;

  const todayPayouts = db.prepare(`
    SELECT COALESCE(SUM(payout_amount),0) as paid FROM bets
    WHERE status = 'WON' AND date(settled_at) = ?
  `).get(today).paid;

  const pendingDeposits = db.prepare(`SELECT COUNT(*) as c FROM deposit_requests WHERE status = 'PENDING'`).get().c;
  const pendingWithdraws = db.prepare(`SELECT COUNT(*) as c FROM withdraw_requests WHERE status = 'PENDING'`).get().c;

  // Win / loss counts today
  const wonToday = db.prepare(`SELECT COUNT(*) as c FROM bets WHERE status='WON' AND date(settled_at)=?`).get(today).c;
  const lostToday = db.prepare(`SELECT COUNT(*) as c FROM bets WHERE status='LOST' AND date(settled_at)=?`).get(today).c;
  const refundToday = db.prepare(`SELECT COUNT(*) as c FROM bets WHERE status='REFUNDED' AND date(settled_at)=?`).get(today).c;

  // All-time GGR
  const allStaked = db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM bets WHERE status IN ('WON','LOST','REFUNDED','PENDING')`).get().s;
  const allPaid = db.prepare(`SELECT COALESCE(SUM(payout_amount),0) as s FROM bets WHERE status='WON'`).get().s;

  res.json({
    totalUsers,
    activeUsers,
    totalRounds,
    todayStaked: todayBets,
    todayPayouts,
    todayGGR: +(todayBets - todayPayouts).toFixed(2),
    pendingDeposits,
    pendingWithdraws,
    wonToday,
    lostToday,
    refundToday,
    allTimeStaked: allStaked,
    allTimePaid: allPaid,
    allTimeGGR: +(allStaked - allPaid).toFixed(2)
  });
});

/** Live ops: open rounds pools + recent staff actions + big bets */
router.get('/ops-live', (req, res) => {
  try {
    const liveRounds = db.prepare(`
      SELECT id, period_id, game_type, status, opens_at, locks_at, settles_at,
             total_red, total_green, total_violet, total_big, total_small, total_per_number
      FROM rounds
      WHERE status IN ('OPEN', 'LOCKED')
      ORDER BY game_type
    `).all();

    const live = liveRounds.map((r) => {
      let pools = {};
      if (r.game_type === 'COLOR') {
        pools = { RED: r.total_red || 0, GREEN: r.total_green || 0, VIOLET: r.total_violet || 0 };
      } else if (r.game_type === 'BIGSMALL') {
        pools = { BIG: r.total_big || 0, SMALL: r.total_small || 0 };
      } else {
        try { pools = JSON.parse(r.total_per_number || '{}'); } catch { pools = {}; }
      }
      const entries = Object.entries(pools).filter(([, v]) => Number(v) > 0);
      let likelyWinner = null;
      if (entries.length >= 2) {
        entries.sort((a, b) => Number(a[1]) - Number(b[1]));
        likelyWinner = entries[0][0]; // lowest total
      } else if (entries.length === 1) {
        likelyWinner = 'REFUND (only one side)';
      }
      const totalPool = entries.reduce((s, [, v]) => s + Number(v), 0);
      const betCount = db.prepare(`SELECT COUNT(*) as c FROM bets WHERE round_id=? AND status='PENDING'`).get(r.id).c;
      return {
        periodId: r.period_id,
        gameType: r.game_type,
        status: r.status,
        locksAt: r.locks_at,
        settlesAt: r.settles_at,
        pools,
        totalPool,
        betCount,
        likelyWinner
      };
    });

    // Biggest pending bets right now
    const bigBets = db.prepare(`
      SELECT b.amount, b.selection, b.game_type, b.created_at,
             u.telegram_id, u.username, u.first_name, r.period_id
      FROM bets b
      JOIN users u ON u.id = b.user_id
      JOIN rounds r ON r.id = b.round_id
      WHERE b.status = 'PENDING'
      ORDER BY b.amount DESC
      LIMIT 15
    `).all();

    // Recent settled rounds
    const recentResults = db.prepare(`
      SELECT period_id, game_type, winning_colour, winning_number, settles_at,
             total_red, total_green, total_violet, total_big, total_small
      FROM rounds WHERE status='SETTLED'
      ORDER BY settles_at DESC LIMIT 12
    `).all();

    // Staff / admin actions (audit)
    const staffActions = db.prepare(`
      SELECT id, actor_id, actor_type, action, target_type, target_id, after_data, created_at
      FROM audit_logs
      ORDER BY created_at DESC
      LIMIT 30
    `).all();

    // Recent deposit approvals with who
    const depositLog = db.prepare(`
      SELECT d.id, d.amount, d.status, d.reviewed_by, d.created_at, d.reviewed_at,
             u.telegram_id, u.username, u.first_name
      FROM deposit_requests d
      JOIN users u ON u.id = d.user_id
      WHERE d.status IN ('APPROVED','REJECTED')
      ORDER BY COALESCE(d.reviewed_at, d.created_at) DESC
      LIMIT 20
    `).all();

    const withdrawLog = db.prepare(`
      SELECT w.id, w.amount, w.status, w.reviewed_by, w.created_at, w.reviewed_at,
             u.telegram_id, u.username
      FROM withdraw_requests w
      JOIN users u ON u.id = w.user_id
      WHERE w.status IN ('PAID','REJECTED')
      ORDER BY COALESCE(w.reviewed_at, w.created_at) DESC
      LIMIT 20
    `).all();

    // Today P&L breakdown by game
    const today = new Date().toISOString().slice(0, 10);
    const byGame = db.prepare(`
      SELECT game_type,
             COUNT(*) as bets,
             COALESCE(SUM(amount),0) as staked,
             COALESCE(SUM(CASE WHEN status='WON' THEN payout_amount ELSE 0 END),0) as paid,
             SUM(CASE WHEN status='WON' THEN 1 ELSE 0 END) as wins,
             SUM(CASE WHEN status='LOST' THEN 1 ELSE 0 END) as losses
      FROM bets
      WHERE date(created_at)=?
      GROUP BY game_type
    `).all(today);

    res.json({
      live,
      bigBets,
      recentResults,
      staffActions,
      depositLog,
      withdrawLog,
      byGame
    });
  } catch (e) {
    console.error('[admin/ops-live]', e);
    res.status(500).json({ error: e.message });
  }
});

// Users list
router.get('/users', (req, res) => {
  const q = req.query.q || '';
  const users = db.prepare(`
    SELECT id, telegram_id, username, first_name, balance, status, created_at, last_login_at
    FROM users
    WHERE telegram_id LIKE ? OR username LIKE ? OR first_name LIKE ?
    ORDER BY created_at DESC
    LIMIT 100
  `).all(`%${q}%`, `%${q}%`, `%${q}%`);
  res.json(users);
});

// Ban / freeze / adjust balance
router.post('/users/:id/action', (req, res) => {
  const { action, amount, reason } = req.body;
  const userId = req.params.id;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (action === 'BAN') {
    db.prepare(`UPDATE users SET status = 'BANNED' WHERE id = ?`).run(userId);
  } else if (action === 'FREEZE') {
    db.prepare(`UPDATE users SET status = 'FROZEN' WHERE id = ?`).run(userId);
  } else if (action === 'UNBAN') {
    db.prepare(`UPDATE users SET status = 'ACTIVE' WHERE id = ?`).run(userId);
  } else if (action === 'ADJUST' && amount != null) {
    const amt = Number(amount);
    const newBalance = +(user.balance + amt).toFixed(2);
    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, userId);
    db.prepare(`
      INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta)
      VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?)
    `).run(generateId(), userId, amt, newBalance, null, 'adj-' + generateId(), JSON.stringify({ reason, by: req.adminTelegramId }));
  } else {
    return res.status(400).json({ error: 'Invalid action' });
  }

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_type, action, target_type, target_id, before_data, after_data)
    VALUES (?, ?, 'ADMIN', ?, 'USER', ?, ?, ?)
  `).run(generateId(), req.adminTelegramId, action, userId, JSON.stringify(user), JSON.stringify({ action, amount, reason }));

  res.json({ success: true });
});

// Deposits
router.get('/deposits', (req, res) => {
  const status = req.query.status || 'PENDING';
  const rows = db.prepare(`
    SELECT d.*, u.telegram_id, u.username, u.first_name
    FROM deposit_requests d
    JOIN users u ON u.id = d.user_id
    WHERE d.status = ?
    ORDER BY d.created_at DESC
    LIMIT 50
  `).all(status);
  res.json(rows);
});

// Approve deposit — credit actual amount received (may differ from requested)
router.post('/deposits/:id/approve', (req, res) => {
  try {
    const result = db.transaction(() => {
      // ATOMIC CLAIM — only succeeds if status is still PENDING
      const claim = db.prepare(`
        UPDATE deposit_requests
        SET status = 'APPROVED', reviewed_by = ?, reviewed_at = datetime('now')
        WHERE id = ? AND status = 'PENDING'
      `).run(req.adminTelegramId, req.params.id);

      if (claim.changes === 0) throw new Error('ALREADY_PROCESSED');

      const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(req.params.id);

      let creditAmount = dep.amount;
      if (req.body.actual_amount != null && req.body.actual_amount !== '') {
        creditAmount = Number(req.body.actual_amount);
        if (isNaN(creditAmount) || creditAmount <= 0) throw new Error('INVALID_AMOUNT');
      }

      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(dep.user_id);
      const newBalance = +(user.balance + creditAmount).toFixed(2);
      db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, dep.user_id);
      db.prepare('UPDATE deposit_requests SET amount = ?, note = ? WHERE id = ?')
        .run(creditAmount, req.body.note || dep.note, dep.id);

      db.prepare(`
        INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta)
        VALUES (?, ?, 'DEPOSIT', ?, ?, ?, ?, ?)
      `).run(
        generateId(), dep.user_id, creditAmount, newBalance, dep.id, 'dep-' + dep.id,
        JSON.stringify({ requested: dep.amount, credited: creditAmount, by: req.adminTelegramId })
      );

      return { credited: creditAmount };
    })();

    res.json({ success: true, credited: result.credited });
  } catch (e) {
    if (e.message === 'ALREADY_PROCESSED') return res.status(409).json({ error: 'Already processed' });
    if (e.message === 'INVALID_AMOUNT')    return res.status(400).json({ error: 'Invalid amount' });
    res.status(400).json({ error: e.message });
  }
});

router.post('/deposits/:id/reject', (req, res) => {
  try {
    const result = db.prepare(`
      UPDATE deposit_requests
      SET status = 'REJECTED', reviewed_by = ?, note = ?, reviewed_at = datetime('now')
      WHERE id = ? AND status = 'PENDING'
    `).run(req.adminTelegramId, req.body.note || '', req.params.id);

    if (result.changes === 0) return res.status(409).json({ error: 'Already processed' });
    res.json({ success: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * Quick credit — user paid outside / WhatsApp / offline and asked to add balance.
 * Search by telegram_id or user id, add any amount with reason (audit logged).
 */
router.post('/credit', (req, res) => {
  const { telegram_id, user_id, amount, reason, utr } = req.body;
  const amt = Number(amount);
  if (isNaN(amt) || amt === 0) return res.status(400).json({ error: 'Amount required (can be negative for debit)' });
  if (!reason || String(reason).trim().length < 3) {
    return res.status(400).json({ error: 'Reason required (min 3 chars) for audit' });
  }

  let user = null;
  if (user_id) user = db.prepare('SELECT * FROM users WHERE id = ?').get(user_id);
  else if (telegram_id) user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegram_id));
  if (!user) return res.status(404).json({ error: 'User not found. They must login once first.' });

  const result = db.transaction(() => {
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    const newBalance = +(fresh.balance + amt).toFixed(2);
    if (newBalance < 0) throw new Error('Balance would go negative');
    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, user.id);
    const txId = generateId();
    db.prepare(`
      INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta)
      VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?)
    `).run(
      txId, user.id, amt, newBalance, null, 'credit-' + txId,
      JSON.stringify({ reason, utr: utr || null, by: req.adminTelegramId, offline: true })
    );
    db.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_type, action, target_type, target_id, before_data, after_data)
      VALUES (?, ?, 'ADMIN', 'CREDIT', 'USER', ?, ?, ?)
    `).run(
      generateId(), req.adminTelegramId, user.id,
      JSON.stringify({ balance: fresh.balance }),
      JSON.stringify({ balance: newBalance, amount: amt, reason, utr })
    );
    return { newBalance, txId };
  })();

  res.json({
    success: true,
    balance: result.newBalance,
    user: { id: user.id, telegramId: user.telegram_id, username: user.username, firstName: user.first_name }
  });
});

// Withdrawals
router.get('/withdrawals', (req, res) => {
  const status = req.query.status || 'PENDING';
  const rows = db.prepare(`
    SELECT w.*, u.telegram_id, u.username, u.first_name
    FROM withdraw_requests w
    JOIN users u ON u.id = w.user_id
    WHERE w.status = ?
    ORDER BY w.created_at DESC
    LIMIT 50
  `).all(status);
  res.json(rows);
});

router.post('/withdrawals/:id/approve', (req, res) => {
  try {
    const result = db.prepare(`
      UPDATE withdraw_requests
      SET status = 'PAID', reviewed_by = ?, reviewed_at = datetime('now'), paid_at = datetime('now')
      WHERE id = ? AND status = 'PENDING'
    `).run(req.adminTelegramId, req.params.id);

    if (result.changes === 0) return res.status(409).json({ error: 'Already processed' });
    res.json({ success: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.post('/withdrawals/:id/reject', (req, res) => {
  try {
    const result = db.transaction(() => {
      // ATOMIC CLAIM
      const claim = db.prepare(`
        UPDATE withdraw_requests
        SET status = 'REJECTED', reviewed_by = ?, note = ?, reviewed_at = datetime('now')
        WHERE id = ? AND status = 'PENDING'
      `).run(req.adminTelegramId, req.body.note || '', req.params.id);

      if (claim.changes === 0) throw new Error('ALREADY_PROCESSED');

      const w = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(req.params.id);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(w.user_id);
      const newBalance = +(user.balance + w.amount).toFixed(2);
      db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, w.user_id);

      db.prepare(`
        INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
        VALUES (?, ?, 'REFUND', ?, ?, ?, ?)
      `).run(generateId(), w.user_id, w.amount, newBalance, w.id, 'wd-rej-' + w.id);

      return { refunded: w.amount };
    })();

    res.json({ success: true, refunded: result.refunded });
  } catch (e) {
    if (e.message === 'ALREADY_PROCESSED') return res.status(409).json({ error: 'Already processed' });
    res.status(400).json({ error: e.message });
  }
});

// Game config
router.get('/config', (req, res) => {
  res.json(db.prepare('SELECT * FROM game_config WHERE id = ?').get('default'));
});

router.post('/config', (req, res) => {
  const allowed = [
    'colour_payout', 'number_payout', 'number_set', 'round_duration_sec',
    'betting_window_sec', 'min_bet', 'max_bet', 'min_deposit', 'max_deposit',
    'min_withdraw', 'max_withdraw', 'currency', 'currency_symbol',
    'deposit_notice', 'withdraw_notice', 'site_name', 'maintenance_mode',
    'tie_break_mode'
  ];
  const updates = [];
  const values = [];
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      updates.push(`${key} = ?`);
      values.push(typeof req.body[key] === 'object' ? JSON.stringify(req.body[key]) : req.body[key]);
    }
  }
  if (updates.length === 0) return res.status(400).json({ error: 'Nothing to update' });
  values.push('default');
  db.prepare(`UPDATE game_config SET ${updates.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...values);
  res.json({ success: true, config: db.prepare('SELECT * FROM game_config WHERE id = ?').get('default') });
});

// ===== PAYMENT METHODS (admin can change anytime) =====
router.get('/payment-methods', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM payment_methods ORDER BY sort_order ASC, name ASC
  `).all();
  res.json(rows);
});

router.post('/payment-methods', (req, res) => {
  const {
    type, name, account_name, account_id, network, qr_url,
    instructions, min_amount, max_amount, is_active, sort_order
  } = req.body;

  if (!type || !name || !account_id) {
    return res.status(400).json({ error: 'type, name and account_id are required' });
  }

  const id = generateId();
  db.prepare(`
    INSERT INTO payment_methods
    (id, type, name, account_name, account_id, network, qr_url, instructions,
     min_amount, max_amount, is_active, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(type).toUpperCase(),
    name,
    account_name || null,
    account_id,
    network || null,
    qr_url || null,
    instructions || null,
    Number(min_amount) || 0,
    Number(max_amount) || 0,
    is_active === false || is_active === 0 ? 0 : 1,
    Number(sort_order) || 0
  );

  res.json({ success: true, id });
});

router.put('/payment-methods/:id', (req, res) => {
  const id = req.params.id;
  const existing = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });

  const fields = [
    'type', 'name', 'account_name', 'account_id', 'network', 'qr_url',
    'instructions', 'min_amount', 'max_amount', 'is_active', 'sort_order'
  ];
  const updates = [];
  const values = [];
  for (const f of fields) {
    if (req.body[f] !== undefined) {
      updates.push(`${f} = ?`);
      let v = req.body[f];
      if (f === 'is_active') v = (v === false || v === 0 || v === '0') ? 0 : 1;
      if (f === 'type') v = String(v).toUpperCase();
      values.push(v);
    }
  }
  if (updates.length === 0) return res.status(400).json({ error: 'Nothing to update' });
  updates.push(`updated_at = datetime('now')`);
  values.push(id);
  db.prepare(`UPDATE payment_methods SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  res.json({ success: true });
});

router.delete('/payment-methods/:id', (req, res) => {
  db.prepare('DELETE FROM payment_methods WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

router.post('/payment-methods/:id/toggle', (req, res) => {
  const row = db.prepare('SELECT is_active FROM payment_methods WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const next = row.is_active ? 0 : 1;
  db.prepare(`UPDATE payment_methods SET is_active = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(next, req.params.id);
  res.json({ success: true, is_active: next });
});

// ===== BACKUP / RESTORE =====
router.get('/export', (req, res) => {
  const data = exportAll();
  // Also save a local copy
  try { saveBackupToDisk(); } catch (_) {}

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="backup-${new Date().toISOString().slice(0,10)}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

router.post('/restore', upload.single('backup'), (req, res) => {
  try {
    let data;
    if (req.file) {
      data = JSON.parse(req.file.buffer.toString('utf8'));
    } else if (req.body && req.body.users) {
      data = req.body;
    } else {
      return res.status(400).json({ error: 'No backup file provided' });
    }

    const counts = restoreFromObject(data);
    res.json({
      success: true,
      message: `Successfully restored ${counts.users || 0} users`,
      counts
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Rounds list
router.get('/rounds', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM rounds ORDER BY opens_at DESC LIMIT 50
  `).all();
  res.json(rows);
});

// ===== STAFF (support agents) — owner only to manage =====
router.get('/staff', (req, res) => {
  if (!req.isSuperAdmin) return res.status(403).json({ error: 'Owner only' });
  res.json(db.prepare('SELECT * FROM staff ORDER BY created_at DESC').all());
});

router.post('/staff', (req, res) => {
  if (!req.isSuperAdmin) return res.status(403).json({ error: 'Owner only' });
  const { telegram_id, name, role, permissions } = req.body;
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const id = generateId();
  const perms = permissions || ['deposits', 'withdrawals', 'tickets', 'credit'];
  try {
    db.prepare(`
      INSERT INTO staff (id, telegram_id, name, role, permissions, is_active)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(
      id,
      String(telegram_id),
      name || null,
      role === 'SUPER' ? 'SUPPORT' : (role || 'SUPPORT'),
      JSON.stringify(perms)
    );
    res.json({ success: true, id });
  } catch (e) {
    res.status(400).json({ error: e.message.includes('UNIQUE') ? 'This Telegram ID is already staff' : e.message });
  }
});

router.put('/staff/:id', (req, res) => {
  if (!req.isSuperAdmin) return res.status(403).json({ error: 'Owner only' });
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const { name, role, permissions, is_active } = req.body;
  db.prepare(`
    UPDATE staff SET
      name = COALESCE(?, name),
      role = COALESCE(?, role),
      permissions = COALESCE(?, permissions),
      is_active = COALESCE(?, is_active),
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    name ?? null,
    role ?? null,
    permissions ? JSON.stringify(permissions) : null,
    is_active === undefined ? null : (is_active ? 1 : 0),
    req.params.id
  );
  res.json({ success: true });
});

router.delete('/staff/:id', (req, res) => {
  if (!req.isSuperAdmin) return res.status(403).json({ error: 'Owner only' });
  db.prepare('DELETE FROM staff WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ===== SUPPORT TICKETS (staff) =====
router.get('/tickets', (req, res) => {
  const status = req.query.status || 'OPEN';
  const rows = db.prepare(`
    SELECT t.*, u.telegram_id, u.username, u.first_name, u.balance
    FROM support_tickets t
    JOIN users u ON u.id = t.user_id
    WHERE t.status = ?
    ORDER BY t.updated_at DESC
    LIMIT 100
  `).all(status);
  res.json(rows);
});

router.get('/tickets/:id', (req, res) => {
  const t = db.prepare(`
    SELECT t.*, u.telegram_id, u.username, u.first_name, u.balance
    FROM support_tickets t
    JOIN users u ON u.id = t.user_id
    WHERE t.id = ?
  `).get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  const messages = db.prepare(`
    SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY created_at ASC
  `).all(req.params.id);
  res.json({ ticket: t, messages });
});

router.post('/tickets/:id/reply', (req, res) => {
  const { message, status } = req.body;
  if (!message) return res.status(400).json({ error: 'Message required' });
  const t = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });

  db.prepare(`
    INSERT INTO support_messages (id, ticket_id, sender_type, sender_id, message)
    VALUES (?, ?, 'STAFF', ?, ?)
  `).run(generateId(), t.id, req.adminTelegramId, message);

  const newStatus = status || 'PENDING_USER';
  db.prepare(`
    UPDATE support_tickets SET status = ?, assigned_to = ?, updated_at = datetime('now') WHERE id = ?
  `).run(newStatus, req.adminTelegramId, t.id);

  res.json({ success: true });
});

router.post('/tickets/:id/close', (req, res) => {
  db.prepare(`
    UPDATE support_tickets SET status = 'CLOSED', updated_at = datetime('now') WHERE id = ?
  `).run(req.params.id);
  res.json({ success: true });
});

module.exports = router;
