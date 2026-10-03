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

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_')}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/image\/(jpeg|png|jpg|webp)/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only images allowed'));
  }
});

// GET active payment methods (for deposit UI)
router.get('/payment-methods', requireAuth, (req, res) => {
  const methods = db.prepare(`
    SELECT id, type, name, account_name, account_id, network, qr_url, instructions, min_amount, max_amount
    FROM payment_methods
    WHERE is_active = 1
    ORDER BY sort_order ASC, name ASC
  `).all();
  const cfg = getConfig();
  res.json({
    methods,
    minDeposit: cfg.min_deposit,
    maxDeposit: cfg.max_deposit,
    currency: cfg.currency,
    currencySymbol: cfg.currency_symbol,
    depositNotice: cfg.deposit_notice,
    withdrawNotice: cfg.withdraw_notice,
    minWithdraw: cfg.min_withdraw,
    maxWithdraw: cfg.max_withdraw
  });
});

// GET balance + recent transactions
router.get('/balance', requireAuth, (req, res) => {
  const user = db.prepare('SELECT balance, bonus_balance FROM users WHERE id = ?').get(req.user.id);
  const txs = db.prepare(`
    SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(req.user.id);
  res.json({ balance: user.balance, bonusBalance: user.bonus_balance, transactions: txs });
});

// POST deposit request
router.post('/deposit', requireAuth, upload.single('proof'), (req, res) => {
  try {
    const { amount, method, methodId, utr } = req.body;
    const amt = Number(amount);
    const cfg = getConfig();

    if (isNaN(amt) || amt <= 0) return res.status(400).json({ error: 'Invalid amount' });
    if (amt < (cfg.min_deposit || 0)) {
      return res.status(400).json({ error: `Minimum deposit is ${cfg.currency_symbol || '₹'}${cfg.min_deposit}` });
    }
    if (cfg.max_deposit && amt > cfg.max_deposit) {
      return res.status(400).json({ error: `Maximum deposit is ${cfg.currency_symbol || '₹'}${cfg.max_deposit}` });
    }

    let methodName = method || 'UPI';
    if (methodId) {
      const pm = db.prepare('SELECT * FROM payment_methods WHERE id = ? AND is_active = 1').get(methodId);
      if (!pm) return res.status(400).json({ error: 'Invalid or inactive payment method' });
      methodName = pm.name;
      if (pm.min_amount && amt < pm.min_amount) {
        return res.status(400).json({ error: `Minimum for ${pm.name} is ${pm.min_amount}` });
      }
      if (pm.max_amount && amt > pm.max_amount) {
        return res.status(400).json({ error: `Maximum for ${pm.name} is ${pm.max_amount}` });
      }
    }

    const id = generateId();
    const proofUrl = req.file ? `/uploads/${req.file.filename}` : null;

    db.prepare(`
  INSERT INTO deposit_requests (id, user_id, amount, method, utr, proof_url, status)
  VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
`).run(id, req.user.id, amt, methodName, utr || null, proofUrl);

// Notify admin via bot
const depositRow = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(id);
notifyAdminNewDeposit(depositRow, req.user).catch((e) => console.error('[wallet] notify failed:', e.message));

res.json({ success: true, requestId: id, message: 'Deposit request submitted. Waiting for approval.' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST withdraw request
router.post('/withdraw', requireAuth, (req, res) => {
  try {
    const { amount, method, address } = req.body;
    const amt = Number(amount);
    const cfg = getConfig();

    if (isNaN(amt) || amt < cfg.min_withdraw) {
      return res.status(400).json({ error: `Minimum withdrawal is ${cfg.min_withdraw}` });
    }
    if (cfg.max_withdraw && amt > cfg.max_withdraw) {
      return res.status(400).json({ error: `Maximum withdrawal is ${cfg.max_withdraw}` });
    }
    if (!address) return res.status(400).json({ error: 'Address required' });

    const result = db.transaction(() => {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
      if (user.balance < amt) throw new Error('Insufficient balance');

      const newBalance = +(user.balance - amt).toFixed(2);
      db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, req.user.id);

      const id = generateId();
      db.prepare(`
        INSERT INTO withdraw_requests (id, user_id, amount, method, address, status)
        VALUES (?, ?, ?, ?, ?, 'PENDING')
      `).run(id, req.user.id, amt, method || 'UPI', address);

      db.prepare(`
        INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
        VALUES (?, ?, 'WITHDRAW', ?, ?, ?, ?)
      `).run(generateId(), req.user.id, -amt, newBalance, id, 'wd-' + id);

 return { id, newBalance };
})();

// Notify admin via bot
const wdRow = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(result.id);
notifyAdminNewWithdrawal(wdRow, req.user).catch((e) => console.error('[wallet] notify failed:', e.message));

res.json({ success: true, requestId: result.id, balance: result.newBalance });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET my deposit/withdraw requests
router.get('/requests', requireAuth, (req, res) => {
  const deposits = db.prepare(`
    SELECT * FROM deposit_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(req.user.id);
  const withdraws = db.prepare(`
    SELECT * FROM withdraw_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(req.user.id);
  res.json({ deposits, withdraws });
});

module.exports = router;
