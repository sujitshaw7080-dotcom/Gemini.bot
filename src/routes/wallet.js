const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { requireAuth } = require('../middleware/Auth2');
const db = require('../utils/db');
const { generateId, nowISO } = require('../utils/helpers');
const { getConfig } = require('../services/gameEngine');
const { notifyAdminNewDeposit, notifyAdminNewWithdrawal } = require('../services/telegramBot');

const uploadDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({ dest: uploadDir });

router.get('/payment-methods', requireAuth, async (req, res) => {
  const methods = await db.all(`SELECT id, type, name, account_name, account_id, network, qr_url, instructions, min_amount, max_amount FROM payment_methods WHERE is_active = 1 ORDER BY sort_order ASC, name ASC`);
  const cfg = await getConfig();
  res.json({ methods, minDeposit: cfg.min_deposit, maxDeposit: cfg.max_deposit, currency: cfg.currency, currencySymbol: cfg.currency_symbol, minWithdraw: cfg.min_withdraw, maxWithdraw: cfg.max_withdraw });
});

router.get('/balance', requireAuth, async (req, res) => {
  const user = await db.get('SELECT balance, bonus_balance FROM users WHERE id = ?', [req.user.id]);
  const txs = await db.all('SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', [req.user.id]);
  res.json({ balance: user.balance, bonusBalance: user.bonus_balance, transactions: txs });
});

router.post('/deposit', requireAuth, upload.single('proof'), async (req, res) => {
  try {
    const { amount, method, utr } = req.body;
    const amt = Number(amount);
    const cfg = await getConfig();

    if (isNaN(amt) || amt <= 0) return res.status(400).json({ error: 'Invalid amount' });
    if (amt < (cfg.min_deposit || 0)) return res.status(400).json({ error: `Minimum deposit is ${cfg.currency_symbol || '₹'}${cfg.min_deposit}` });

    const id = generateId();
    const proofUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const methodName = method || 'UPI';

    await db.run(`INSERT INTO deposit_requests (id, user_id, amount, method, utr, proof_url, status) VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`, [id, req.user.id, amt, methodName, utr || null, proofUrl]);

    const depositRow = await db.get('SELECT * FROM deposit_requests WHERE id = ?', [id]);
    notifyAdminNewDeposit(depositRow, req.user).catch(console.error);

    res.json({ success: true, requestId: id, message: 'Deposit request submitted.' });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

router.post('/withdraw', requireAuth, async (req, res) => {
  try {
    const { amount, method, address } = req.body;
    const amt = Number(amount);
    const cfg = await getConfig();

    if (isNaN(amt) || amt < cfg.min_withdraw) return res.status(400).json({ error: `Minimum withdrawal is ${cfg.min_withdraw}` });
    if (!address) return res.status(400).json({ error: 'Address required' });

    const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (user.balance < amt) throw new Error('Insufficient balance');

    const newBalance = +(user.balance - amt).toFixed(2);
    const id = generateId();

    await db.batch([
      { sql: 'UPDATE users SET balance = ? WHERE id = ?', args: [newBalance, req.user.id] },
      { sql: `INSERT INTO withdraw_requests (id, user_id, amount, method, address, status) VALUES (?, ?, ?, ?, ?, 'PENDING')`, args: [id, req.user.id, amt, method || 'UPI', address] },
      { sql: `INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key) VALUES (?, ?, 'WITHDRAW', ?, ?, ?, ?)`, args: [generateId(), req.user.id, -amt, newBalance, id, 'wd-' + id] }
    ]);

    const wdRow = await db.get('SELECT * FROM withdraw_requests WHERE id = ?', [id]);
    notifyAdminNewWithdrawal(wdRow, req.user).catch(console.error);

    res.json({ success: true, requestId: id, balance: newBalance });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

module.exports = router;
