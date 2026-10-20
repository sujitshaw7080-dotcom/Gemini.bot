/**
 * src/utils/db.js — Turso (libSQL) ONLY
 * All routes/services keep: const db = require('../utils/db');
 * API is ASYNC — always await:
 *   await db.get(sql, args?)
 *   await db.all(sql, args?)
 *   await db.run(sql, args?)
 *   await db.exec(sql)
 *   await db.batch([{ sql, args }, ...])
 *   await db.migrate()
 */
'use strict';

const { createClient } = require('@libsql/client');

const url = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL;
const authToken = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN;

if (!url || !authToken) {
  console.error('[db] Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN');
}

const client = createClient({
  url: url || 'file:local-fallback.db',
  authToken: authToken || undefined,
});

function asArgs(args) {
  if (args == null) return [];
  if (Array.isArray(args)) return args;
  return [args];
}

async function execute(sql, args) {
  return client.execute({ sql, args: asArgs(args) });
}

const db = {
  client,
  isTurso: true,

  async get(sql, args) {
    const rs = await execute(sql, args);
    return rs.rows[0];
  },

  async all(sql, args) {
    const rs = await execute(sql, args);
    return rs.rows || [];
  },

  async run(sql, args) {
    const rs = await execute(sql, args);
    return { changes: rs.rowsAffected || 0, lastInsertRowid: rs.lastInsertRowid };
  },

  async exec(sql) {
    const parts = String(sql)
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      await client.execute(part);
    }
  },

  async batch(stmts) {
    const list = stmts.map((s) =>
      typeof s === 'string' ? { sql: s, args: [] } : { sql: s.sql, args: asArgs(s.args) }
    );
    return client.batch(list, 'write');
  },

  /** PRAGMA table_info → Set of lowercase column names */
  async columns(table) {
    const rs = await execute(`PRAGMA table_info(${table})`);
    const set = new Set();
    for (const row of rs.rows || []) {
      const n = row.name != null ? row.name : row[1];
      if (n) set.add(String(n).toLowerCase());
    }
    return set;
  },

  async addColumnIfMissing(table, column, def) {
    const cols = await db.columns(table);
    if (cols.has(column.toLowerCase())) return false;
    try {
      await execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
      console.log(`[db] + ${table}.${column}`);
      return true;
    } catch (e) {
      if (/duplicate column|already exists/i.test(e.message)) return false;
      throw e;
    }
  },
};

const SCHEMA = [
`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  telegram_id TEXT UNIQUE NOT NULL,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  avatar_url TEXT,
  balance REAL NOT NULL DEFAULT 0,
  bonus_balance REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  kyc_status TEXT NOT NULL DEFAULT 'NONE',
  referred_by TEXT,
  phone TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
)`,
`CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  period_id TEXT UNIQUE NOT NULL,
  game_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  opens_at TEXT NOT NULL,
  locks_at TEXT NOT NULL,
  settles_at TEXT NOT NULL,
  total_red REAL NOT NULL DEFAULT 0,
  total_green REAL NOT NULL DEFAULT 0,
  total_violet REAL NOT NULL DEFAULT 0,
  total_big REAL NOT NULL DEFAULT 0,
  total_small REAL NOT NULL DEFAULT 0,
  total_per_number TEXT,
  winning_colour TEXT,
  winning_number TEXT,
  seed_hash TEXT NOT NULL DEFAULT '',
  seed_reveal TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 60,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE TABLE IF NOT EXISTS bets (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  game_type TEXT NOT NULL,
  selection TEXT NOT NULL,
  amount REAL NOT NULL,
  payout_rate REAL NOT NULL DEFAULT 1,
  potential_payout REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payout_amount REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at TEXT
)`,
`CREATE TABLE IF NOT EXISTS deposit_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount REAL NOT NULL,
  method TEXT,
  method_id TEXT,
  utr TEXT,
  proof_url TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
)`,
`CREATE TABLE IF NOT EXISTS withdraw_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount REAL NOT NULL,
  method TEXT,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
)`,
`CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  balance_after REAL,
  reference_id TEXT,
  idempotency_key TEXT,
  meta TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE TABLE IF NOT EXISTS game_config (
  id TEXT PRIMARY KEY,
  round_duration_sec INTEGER DEFAULT 60,
  colour_payout REAL DEFAULT 1.96,
  violet_payout REAL DEFAULT 4.5,
  number_payout REAL DEFAULT 6.45,
  bigsmall_payout REAL DEFAULT 1.95,
  number_set TEXT,
  min_bet REAL DEFAULT 1,
  max_bet REAL DEFAULT 100000,
  min_deposit REAL DEFAULT 100,
  max_deposit REAL DEFAULT 100000,
  min_withdraw REAL DEFAULT 100,
  max_withdraw REAL DEFAULT 50000,
  currency TEXT DEFAULT 'INR',
  currency_symbol TEXT DEFAULT '₹',
  deposit_notice TEXT DEFAULT '',
  withdraw_notice TEXT DEFAULT '',
  site_name TEXT DEFAULT 'Colour Predict',
  maintenance_mode INTEGER DEFAULT 0
)`,
`CREATE TABLE IF NOT EXISTS payment_methods (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  account_name TEXT,
  account_id TEXT,
  network TEXT,
  instructions TEXT,
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  min_amount REAL,
  max_amount REAL
)`,
`CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  subject TEXT,
  message TEXT,
  status TEXT DEFAULT 'OPEN',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`,
`CREATE INDEX IF NOT EXISTS idx_users_telegram ON users(telegram_id)`,
`CREATE INDEX IF NOT EXISTS idx_rounds_status ON rounds(status)`,
`CREATE INDEX IF NOT EXISTS idx_rounds_type_dur ON rounds(game_type, duration_sec, status)`,
`CREATE INDEX IF NOT EXISTS idx_bets_round_user ON bets(round_id, user_id)`,
`CREATE INDEX IF NOT EXISTS idx_deposit_status ON deposit_requests(status)`,
`CREATE INDEX IF NOT EXISTS idx_tx_user ON transactions(user_id, created_at)`,
];

const EXTRA_COLS = [
  ['deposit_requests', 'method', 'TEXT'],
  ['deposit_requests', 'method_id', 'TEXT'],
  ['deposit_requests', 'utr', 'TEXT'],
  ['deposit_requests', 'proof_url', 'TEXT'],
  ['deposit_requests', 'reviewed_by', 'TEXT'],
  ['deposit_requests', 'note', 'TEXT'],
  ['deposit_requests', 'reviewed_at', 'TEXT'],
  ['rounds', 'total_violet', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'total_big', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'total_small', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'duration_sec', 'INTEGER NOT NULL DEFAULT 60'],
  ['rounds', 'seed_reveal', 'TEXT'],
  ['users', 'bonus_balance', 'REAL NOT NULL DEFAULT 0'],
  ['users', 'avatar_url', 'TEXT'],
  ['bets', 'payout_amount', 'REAL'],
  ['bets', 'settled_at', 'TEXT'],
  ['game_config', 'violet_payout', 'REAL DEFAULT 4.5'],
  ['game_config', 'bigsmall_payout', 'REAL DEFAULT 1.95'],
  ['game_config', 'maintenance_mode', 'INTEGER DEFAULT 0'],
];

async function migrate() {
  console.log('[db] Turso migrate start…');
  for (const sql of SCHEMA) {
    try { await client.execute(sql); }
    catch (e) { console.warn('[db] schema:', e.message); }
  }
  for (const [t, c, d] of EXTRA_COLS) {
    try { await db.addColumnIfMissing(t, c, d); }
    catch (e) { console.warn('[db] col', t, c, e.message); }
  }
  const cfg = await db.get('SELECT id FROM game_config WHERE id = ?', ['default']);
  if (!cfg) {
    await db.run(
      'INSERT INTO game_config (id, number_set) VALUES (?, ?)',
      ['default', JSON.stringify(['0','1','2','3','4','5','6','7','8','9'])]
    );
  }
  const cols = await db.columns('deposit_requests');
  console.log('[db] migrate done. deposit_requests has method?', cols.has('method'));
  if (!cols.has('method')) {
    throw new Error('[db] deposit_requests.method missing after migrate');
  }
}

db.migrate = migrate;
module.exports = db;
