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
  async batch(stmts) {
    const list = stmts.map((s) =>
      typeof s === 'string' ? { sql: s, args: [] } : { sql: s.sql, args: asArgs(s.args) }
    );
    return client.batch(list, 'write');
  },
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
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, telegram_id TEXT UNIQUE NOT NULL, username TEXT, first_name TEXT, last_name TEXT, avatar_url TEXT, balance REAL NOT NULL DEFAULT 0, bonus_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE', kyc_status TEXT NOT NULL DEFAULT 'NONE', referred_by TEXT, phone TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, period_id TEXT UNIQUE NOT NULL, game_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN', opens_at TEXT NOT NULL, locks_at TEXT NOT NULL, settles_at TEXT NOT NULL, total_red REAL NOT NULL DEFAULT 0, total_green REAL NOT NULL DEFAULT 0, total_violet REAL NOT NULL DEFAULT 0, total_big REAL NOT NULL DEFAULT 0, total_small REAL NOT NULL DEFAULT 0, total_per_number TEXT, winning_colour TEXT, winning_number TEXT, seed_hash TEXT NOT NULL DEFAULT '', seed_reveal TEXT, duration_sec INTEGER NOT NULL DEFAULT 60, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS bets (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, user_id TEXT NOT NULL, game_type TEXT NOT NULL, selection TEXT NOT NULL, amount REAL NOT NULL, payout_rate REAL NOT NULL DEFAULT 1, potential_payout REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', payout_amount REAL, created_at TEXT NOT NULL DEFAULT (datetime('now')), settled_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS deposit_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT, method_id TEXT, utr TEXT, proof_url TEXT, status TEXT NOT NULL DEFAULT 'PENDING', reviewed_by TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS withdraw_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT, address TEXT, status TEXT NOT NULL DEFAULT 'PENDING', reviewed_by TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL, amount REAL NOT NULL, balance_after REAL, reference_id TEXT, idempotency_key TEXT, meta TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS game_config (id TEXT PRIMARY KEY, round_duration_sec INTEGER DEFAULT 60, colour_payout REAL DEFAULT 1.96, violet_payout REAL DEFAULT 4.5, number_payout REAL DEFAULT 6.45, bigsmall_payout REAL DEFAULT 1.95, number_set TEXT, min_bet REAL DEFAULT 1, max_bet REAL DEFAULT 100000, min_deposit REAL DEFAULT 100, max_deposit REAL DEFAULT 100000, min_withdraw REAL DEFAULT 100, max_withdraw REAL DEFAULT 50000, currency TEXT DEFAULT 'INR', currency_symbol TEXT DEFAULT '₹', deposit_notice TEXT DEFAULT '', withdraw_notice TEXT DEFAULT '', site_name TEXT DEFAULT 'Colour Predict', maintenance_mode INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS payment_methods (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, account_name TEXT, account_id TEXT, network TEXT, instructions TEXT, is_active INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, min_amount REAL, max_amount REAL)`,
  `CREATE TABLE IF NOT EXISTS support_tickets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, subject TEXT, message TEXT, status TEXT DEFAULT 'OPEN', created_at TEXT NOT NULL DEFAULT (datetime('now')))`
];

async function migrate() {
  console.log('[db] Turso migrate start…');
  for (const sql of SCHEMA) {
    try { await client.execute(sql); } catch (e) { console.warn('[db] schema:', e.message); }
  }
  
  // Add missing columns safely
  await db.addColumnIfMissing('deposit_requests', 'method', 'TEXT');
  await db.addColumnIfMissing('deposit_requests', 'method_id', 'TEXT');
  await db.addColumnIfMissing('deposit_requests', 'utr', 'TEXT');
  await db.addColumnIfMissing('deposit_requests', 'proof_url', 'TEXT');
  await db.addColumnIfMissing('deposit_requests', 'reviewed_by', 'TEXT');
  
  const cfg = await db.get('SELECT id FROM game_config WHERE id = ?', ['default']);
  if (!cfg) {
    await db.run('INSERT INTO game_config (id, number_set) VALUES (?, ?)', ['default', JSON.stringify(['0','1','2','3','4','5','6','7','8','9'])]);
  }
  console.log('[db] migrate done.');
}

db.migrate = migrate;
module.exports = db;
