const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '../../data');
const DB_PATH = path.join(DATA_DIR, 'app.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);

// Performance & safety
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      telegram_id   TEXT UNIQUE NOT NULL,
      username      TEXT,
      first_name    TEXT,
      last_name     TEXT,
      avatar_url    TEXT,
      balance       REAL NOT NULL DEFAULT 0,
      bonus_balance REAL NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'ACTIVE',
      kyc_status    TEXT NOT NULL DEFAULT 'NONE',
      referred_by   TEXT,
      phone         TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS rounds (
      id               TEXT PRIMARY KEY,
      period_id        TEXT UNIQUE NOT NULL,
      game_type        TEXT NOT NULL,
      status           TEXT NOT NULL DEFAULT 'OPEN',
      opens_at         TEXT NOT NULL,
      locks_at         TEXT NOT NULL,
      settles_at       TEXT NOT NULL,
      total_red        REAL NOT NULL DEFAULT 0,
      total_green      REAL NOT NULL DEFAULT 0,
      total_per_number TEXT,
      winning_colour   TEXT,
      winning_number   TEXT,
      seed_hash        TEXT NOT NULL,
      seed_reveal      TEXT,
      created_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bets (
      id               TEXT PRIMARY KEY,
      round_id         TEXT NOT NULL,
      user_id          TEXT NOT NULL,
      game_type        TEXT NOT NULL,
      selection        TEXT NOT NULL,
      amount           REAL NOT NULL,
      payout_rate      REAL NOT NULL,
      potential_payout REAL NOT NULL,
      status           TEXT NOT NULL DEFAULT 'PENDING',
      payout_amount    REAL,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      settled_at       TEXT,
      FOREIGN KEY (round_id) REFERENCES rounds(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id               TEXT PRIMARY KEY,
      user_id          TEXT NOT NULL,
      type             TEXT NOT NULL,
      amount           REAL NOT NULL,
      balance_after    REAL NOT NULL,
      ref_id           TEXT,
      idempotency_key  TEXT UNIQUE NOT NULL,
      meta             TEXT,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS deposit_requests (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      amount      REAL NOT NULL,
      method      TEXT NOT NULL,
      utr         TEXT,
      proof_url   TEXT,
      status      TEXT NOT NULL DEFAULT 'PENDING',
      reviewed_by TEXT,
      note        TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS withdraw_requests (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      amount      REAL NOT NULL,
      method      TEXT NOT NULL,
      address     TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'PENDING',
      reviewed_by TEXT,
      note        TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id          TEXT PRIMARY KEY,
      actor_id    TEXT,
      actor_type  TEXT NOT NULL,
      action      TEXT NOT NULL,
      target_type TEXT,
      target_id   TEXT,
      before_data TEXT,
      after_data  TEXT,
      ip          TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS game_config (
      id                 TEXT PRIMARY KEY DEFAULT 'default',
      colour_payout      REAL NOT NULL DEFAULT 1.96,
      number_payout      REAL NOT NULL DEFAULT 6.45,
      number_set         TEXT NOT NULL DEFAULT '["0","1","2","3","4","5","6"]',
      round_duration_sec INTEGER NOT NULL DEFAULT 60,
      betting_window_sec INTEGER NOT NULL DEFAULT 45,
      min_bet            REAL NOT NULL DEFAULT 10,
      max_bet            REAL NOT NULL DEFAULT 10000,
      min_deposit        REAL NOT NULL DEFAULT 100,
      max_deposit        REAL NOT NULL DEFAULT 100000,
      min_withdraw       REAL NOT NULL DEFAULT 100,
      max_withdraw       REAL NOT NULL DEFAULT 50000,
      currency           TEXT NOT NULL DEFAULT 'INR',
      currency_symbol    TEXT NOT NULL DEFAULT '₹',
      deposit_notice     TEXT DEFAULT 'Pay to the details below, then submit UTR + screenshot. Admin will credit after verification.',
      withdraw_notice    TEXT DEFAULT 'Withdrawals are processed manually. Keep your UPI/USDT address correct.',
      site_name          TEXT NOT NULL DEFAULT 'Colour Predict',
      maintenance_mode   INTEGER NOT NULL DEFAULT 0,
      tie_break_mode     TEXT NOT NULL DEFAULT 'SEED',
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_methods (
      id           TEXT PRIMARY KEY,
      type         TEXT NOT NULL,
      name         TEXT NOT NULL,
      account_name TEXT,
      account_id   TEXT NOT NULL,
      network      TEXT,
      qr_url       TEXT,
      instructions TEXT,
      min_amount   REAL DEFAULT 0,
      max_amount   REAL DEFAULT 0,
      is_active    INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS staff (
      id           TEXT PRIMARY KEY,
      telegram_id  TEXT UNIQUE NOT NULL,
      name         TEXT,
      role         TEXT NOT NULL DEFAULT 'SUPPORT',
      permissions  TEXT DEFAULT '["deposits","withdrawals","tickets","credit"]',
      is_active    INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL,
      subject      TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'OPEN',
      priority     TEXT NOT NULL DEFAULT 'NORMAL',
      assigned_to  TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id           TEXT PRIMARY KEY,
      ticket_id    TEXT NOT NULL,
      sender_type  TEXT NOT NULL,
      sender_id    TEXT,
      message      TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (ticket_id) REFERENCES support_tickets(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      token      TEXT UNIQUE NOT NULL,
      ip         TEXT,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_bets_round_user ON bets(round_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_bets_user_created ON bets(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_bets_status ON bets(status);
    CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_rounds_status ON rounds(status);
    CREATE INDEX IF NOT EXISTS idx_rounds_period ON rounds(period_id);
    CREATE INDEX IF NOT EXISTS idx_users_telegram ON users(telegram_id);
    CREATE INDEX IF NOT EXISTS idx_payment_active ON payment_methods(is_active, sort_order);
  `);

  // Ensure default config exists
  const cfg = db.prepare('SELECT id FROM game_config WHERE id = ?').get('default');
  if (!cfg) {
    db.prepare(`INSERT INTO game_config (id) VALUES ('default')`).run();
  }

  // Migrate extra columns on older DBs
  const cols = db.prepare('PRAGMA table_info(game_config)').all().map(c => c.name);
  const extra = {
    min_deposit: 'REAL NOT NULL DEFAULT 100',
    max_deposit: 'REAL NOT NULL DEFAULT 100000',
    max_withdraw: 'REAL NOT NULL DEFAULT 50000',
    currency: "TEXT NOT NULL DEFAULT 'INR'",
    currency_symbol: "TEXT NOT NULL DEFAULT '₹'",
    deposit_notice: "TEXT DEFAULT ''",
    withdraw_notice: "TEXT DEFAULT ''",
    site_name: "TEXT NOT NULL DEFAULT 'Colour Predict'",
    maintenance_mode: 'INTEGER NOT NULL DEFAULT 0'
  };
  for (const [name, def] of Object.entries(extra)) {
    if (!cols.includes(name)) {
      try { db.exec(`ALTER TABLE game_config ADD COLUMN ${name} ${def}`); } catch (_) {}
    }
  }

  // Seed default payment methods if empty
  const pmCount = db.prepare('SELECT COUNT(*) as c FROM payment_methods').get().c;
  if (pmCount === 0) {
    const { randomUUID } = require('crypto');
    const ins = db.prepare(`
      INSERT INTO payment_methods
      (id, type, name, account_name, account_id, network, instructions, is_active, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    ins.run(
      randomUUID(), 'UPI', 'UPI', 'Admin', 'yourname@upi', null,
      'Pay via any UPI app. Enter the UTR/Ref number after payment.', 1
    );
    ins.run(
      randomUUID(), 'USDT', 'USDT TRC20', null, 'YOUR_TRC20_WALLET_ADDRESS', 'TRC20',
      'Send only USDT on TRON (TRC20). Wrong network = lost funds.', 2
    );
    ins.run(
      randomUUID(), 'BANK', 'Bank Transfer', 'Account Holder Name', 'XXXXXX1234', null,
      'Use IMPS/NEFT. Put your Telegram username in the transfer note.', 3
    );
  }
}

initSchema();

module.exports = db;
