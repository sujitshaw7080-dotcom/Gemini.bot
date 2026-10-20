/**
 * database.js — Turso (libSQL) client + automatic migrations
 *
 * Env:
 *   TURSO_DATABASE_URL=libsql://xxxx.turso.io
 *   TURSO_AUTH_TOKEN=eyJ...
 *
 * Usage in server.js:
 *   const { db, runMigrations, getClient } = require('./utils/database');
 *   await runMigrations();
 *   app.listen(PORT, ...);
 */

'use strict';

const { createClient } = require('@libsql/client');

const TURSO_URL = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN || '';

if (!TURSO_URL || !TURSO_TOKEN) {
  console.warn(
    '[database] TURSO_DATABASE_URL / TURSO_AUTH_TOKEN missing. ' +
      'Set them before production use.'
  );
}

const client = createClient({
  url: TURSO_URL || 'file:local-dev.db',
  authToken: TURSO_TOKEN || undefined,
});

/* ─── low-level helpers ───────────────────────────────────── */

async function execute(sql, args = []) {
  return client.execute({ sql, args });
}

async function executeBatch(statements) {
  // statements: string[] or { sql, args }[]
  const normalized = statements.map((s) =>
    typeof s === 'string' ? { sql: s, args: [] } : { sql: s.sql, args: s.args || [] }
  );
  return client.batch(normalized, 'write');
}

/**
 * List column names for a table (PRAGMA table_info).
 * Returns lowercase Set for easy comparison.
 */
async function getTableColumns(tableName) {
  const rs = await execute(`PRAGMA table_info(${tableName})`);
  const cols = new Set();
  for (const row of rs.rows || []) {
    // libsql may return array or object rows
    const name = row.name != null ? row.name : row[1];
    if (name) cols.add(String(name).toLowerCase());
  }
  return cols;
}

/**
 * Add a column only if it does not already exist.
 * Safe on Turso/SQLite (no ADD COLUMN IF NOT EXISTS support).
 */
async function addColumnIfMissing(tableName, columnName, columnDef) {
  const cols = await getTableColumns(tableName);
  if (cols.has(String(columnName).toLowerCase())) {
    return false;
  }
  const sql = `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`;
  try {
    await execute(sql);
    console.log(`[migrate] + ${tableName}.${columnName}`);
    return true;
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    // Race / already added
    if (/duplicate column|already exists/i.test(msg)) {
      return false;
    }
    console.error(`[migrate] ALTER ${tableName}.${columnName} failed:`, msg);
    throw err;
  }
}

/**
 * Fallback: try ALTER and ignore duplicate-column errors (no PRAGMA).
 */
async function tryAlter(sql) {
  try {
    await execute(sql);
    console.log('[migrate]', sql.slice(0, 72) + (sql.length > 72 ? '…' : ''));
    return true;
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (/duplicate column|already exists/i.test(msg)) return false;
    // Table might not exist yet — caller should CREATE first
    if (/no such table/i.test(msg)) return false;
    throw err;
  }
}

/* ─── CREATE TABLE IF NOT EXISTS (core + related) ─────────── */

const CREATE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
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
  )`,

  `CREATE TABLE IF NOT EXISTS rounds (
    id               TEXT PRIMARY KEY,
    period_id        TEXT UNIQUE NOT NULL,
    game_type        TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'OPEN',
    opens_at         TEXT NOT NULL,
    locks_at         TEXT NOT NULL,
    settles_at       TEXT NOT NULL,
    total_red        REAL NOT NULL DEFAULT 0,
    total_green      REAL NOT NULL DEFAULT 0,
    total_violet     REAL NOT NULL DEFAULT 0,
    total_big        REAL NOT NULL DEFAULT 0,
    total_small      REAL NOT NULL DEFAULT 0,
    total_per_number TEXT,
    winning_colour   TEXT,
    winning_number   TEXT,
    seed_hash        TEXT NOT NULL DEFAULT '',
    seed_reveal      TEXT,
    duration_sec     INTEGER NOT NULL DEFAULT 60,
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS bets (
    id               TEXT PRIMARY KEY,
    round_id         TEXT NOT NULL,
    user_id          TEXT NOT NULL,
    game_type        TEXT NOT NULL,
    selection        TEXT NOT NULL,
    amount           REAL NOT NULL,
    payout_rate      REAL NOT NULL DEFAULT 1,
    potential_payout REAL NOT NULL DEFAULT 0,
    status           TEXT NOT NULL DEFAULT 'PENDING',
    payout_amount    REAL,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    settled_at       TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS deposit_requests (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    amount      REAL NOT NULL,
    method      TEXT,
    method_id   TEXT,
    utr         TEXT,
    proof_url   TEXT,
    status      TEXT NOT NULL DEFAULT 'PENDING',
    reviewed_by TEXT,
    note        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS withdraw_requests (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    amount      REAL NOT NULL,
    method      TEXT,
    address     TEXT,
    status      TEXT NOT NULL DEFAULT 'PENDING',
    reviewed_by TEXT,
    note        TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS transactions (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    type            TEXT NOT NULL,
    amount          REAL NOT NULL,
    balance_after   REAL,
    reference_id    TEXT,
    idempotency_key TEXT,
    meta            TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS game_config (
    id                 TEXT PRIMARY KEY,
    round_duration_sec INTEGER DEFAULT 60,
    colour_payout      REAL DEFAULT 1.96,
    violet_payout      REAL DEFAULT 4.5,
    number_payout      REAL DEFAULT 6.45,
    bigsmall_payout    REAL DEFAULT 1.95,
    number_set         TEXT,
    min_bet            REAL DEFAULT 1,
    max_bet            REAL DEFAULT 100000,
    min_deposit        REAL DEFAULT 100,
    max_deposit        REAL DEFAULT 100000,
    min_withdraw       REAL DEFAULT 100,
    max_withdraw       REAL DEFAULT 50000,
    currency           TEXT DEFAULT 'INR',
    currency_symbol    TEXT DEFAULT '₹',
    deposit_notice     TEXT DEFAULT '',
    withdraw_notice    TEXT DEFAULT '',
    site_name          TEXT DEFAULT 'Colour Predict',
    maintenance_mode   INTEGER DEFAULT 0
  )`,

  `CREATE TABLE IF NOT EXISTS payment_methods (
    id           TEXT PRIMARY KEY,
    type         TEXT NOT NULL,
    name         TEXT NOT NULL,
    account_name TEXT,
    account_id   TEXT,
    network      TEXT,
    instructions TEXT,
    is_active    INTEGER DEFAULT 1,
    sort_order   INTEGER DEFAULT 0,
    min_amount   REAL,
    max_amount   REAL
  )`,

  `CREATE TABLE IF NOT EXISTS support_tickets (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    subject    TEXT,
    message    TEXT,
    status     TEXT DEFAULT 'OPEN',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

const INDEX_STATEMENTS = [
  `CREATE INDEX IF NOT EXISTS idx_users_telegram ON users(telegram_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rounds_status ON rounds(status)`,
  `CREATE INDEX IF NOT EXISTS idx_rounds_period ON rounds(period_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rounds_type_dur ON rounds(game_type, duration_sec, status)`,
  `CREATE INDEX IF NOT EXISTS idx_bets_round_user ON bets(round_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_bets_user_created ON bets(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_bets_status ON bets(status)`,
  `CREATE INDEX IF NOT EXISTS idx_deposit_user ON deposit_requests(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_deposit_status ON deposit_requests(status)`,
  `CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at)`,
];

/**
 * Columns that older DBs might be missing.
 * Format: [table, column, SQLite type + constraints without NOT NULL if additive]
 */
const COLUMN_MIGRATIONS = [
  // deposit_requests — fixes: "no column named method"
  ['deposit_requests', 'method', 'TEXT'],
  ['deposit_requests', 'method_id', 'TEXT'],
  ['deposit_requests', 'utr', 'TEXT'],
  ['deposit_requests', 'proof_url', 'TEXT'],
  ['deposit_requests', 'reviewed_by', 'TEXT'],
  ['deposit_requests', 'note', 'TEXT'],
  ['deposit_requests', 'reviewed_at', 'TEXT'],
  ['deposit_requests', 'status', "TEXT NOT NULL DEFAULT 'PENDING'"],
  ['deposit_requests', 'created_at', "TEXT NOT NULL DEFAULT (datetime('now'))"],

  // rounds — multi-lane / colour expansion
  ['rounds', 'total_violet', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'total_big', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'total_small', 'REAL NOT NULL DEFAULT 0'],
  ['rounds', 'duration_sec', 'INTEGER NOT NULL DEFAULT 60'],
  ['rounds', 'seed_reveal', 'TEXT'],
  ['rounds', 'winning_colour', 'TEXT'],
  ['rounds', 'winning_number', 'TEXT'],

  // bets
  ['bets', 'payout_rate', 'REAL NOT NULL DEFAULT 1'],
  ['bets', 'potential_payout', 'REAL NOT NULL DEFAULT 0'],
  ['bets', 'payout_amount', 'REAL'],
  ['bets', 'settled_at', 'TEXT'],

  // users
  ['users', 'bonus_balance', 'REAL NOT NULL DEFAULT 0'],
  ['users', 'avatar_url', 'TEXT'],
  ['users', 'phone', 'TEXT'],
  ['users', 'last_login_at', 'TEXT'],
  ['users', 'kyc_status', "TEXT NOT NULL DEFAULT 'NONE'"],

  // withdraw
  ['withdraw_requests', 'method', 'TEXT'],
  ['withdraw_requests', 'address', 'TEXT'],
  ['withdraw_requests', 'reviewed_by', 'TEXT'],
  ['withdraw_requests', 'note', 'TEXT'],
  ['withdraw_requests', 'reviewed_at', 'TEXT'],

  // transactions
  ['transactions', 'balance_after', 'REAL'],
  ['transactions', 'reference_id', 'TEXT'],
  ['transactions', 'idempotency_key', 'TEXT'],
  ['transactions', 'meta', 'TEXT'],

  // game_config extras
  ['game_config', 'violet_payout', 'REAL DEFAULT 4.5'],
  ['game_config', 'bigsmall_payout', 'REAL DEFAULT 1.95'],
  ['game_config', 'min_deposit', 'REAL DEFAULT 100'],
  ['game_config', 'max_deposit', 'REAL DEFAULT 100000'],
  ['game_config', 'min_withdraw', 'REAL DEFAULT 100'],
  ['game_config', 'max_withdraw', 'REAL DEFAULT 50000'],
  ['game_config', 'maintenance_mode', 'INTEGER DEFAULT 0'],
  ['game_config', 'site_name', "TEXT DEFAULT 'Colour Predict'"],
];

/* ─── main migration runner ───────────────────────────────── */

async function runMigrations() {
  console.log('[migrate] Starting database migrations…');

  // 1) Tables
  for (const sql of CREATE_STATEMENTS) {
    try {
      await execute(sql);
    } catch (err) {
      console.error('[migrate] CREATE failed:', err.message);
      throw err;
    }
  }
  console.log('[migrate] Core tables ensured');

  // 2) Indexes
  for (const sql of INDEX_STATEMENTS) {
    try {
      await execute(sql);
    } catch (err) {
      console.warn('[migrate] index:', err.message);
    }
  }

  // 3) Missing columns (PRAGMA-aware, then try/catch fallback)
  for (const [table, column, def] of COLUMN_MIGRATIONS) {
    try {
      await addColumnIfMissing(table, column, def);
    } catch (err) {
      // Last resort try/catch ALTER
      await tryAlter(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
    }
  }

  // 4) Seed default game_config
  try {
    const existing = await execute('SELECT id FROM game_config WHERE id = ?', ['default']);
    if (!existing.rows || existing.rows.length === 0) {
      await execute(
        `INSERT INTO game_config (id, number_set, site_name) VALUES (?, ?, ?)`,
        ['default', JSON.stringify(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']), 'Colour Predict']
      );
      console.log('[migrate] Seeded game_config default');
    }
  } catch (err) {
    console.warn('[migrate] game_config seed:', err.message);
  }

  // 5) Sanity: deposit_requests.method must exist (your live error)
  const depCols = await getTableColumns('deposit_requests');
  if (!depCols.has('method')) {
    await tryAlter('ALTER TABLE deposit_requests ADD COLUMN method TEXT');
  }
  const depCols2 = await getTableColumns('deposit_requests');
  if (!depCols2.has('method')) {
    throw new Error(
      '[migrate] FATAL: deposit_requests.method still missing after migration'
    );
  }

  console.log('[migrate] Done. deposit_requests columns:', [...depCols2].join(', '));
  return true;
}

/* ─── query helpers for the rest of the app ───────────────── */

const db = {
  client,
  execute,
  executeBatch,

  async get(sql, args = []) {
    const rs = await execute(sql, args);
    return rs.rows[0];
  },

  async all(sql, args = []) {
    const rs = await execute(sql, args);
    return rs.rows;
  },

  async run(sql, args = []) {
    const rs = await execute(sql, args);
    return {
      rowsAffected: rs.rowsAffected,
      lastInsertRowid: rs.lastInsertRowid,
    };
  },
};

function getClient() {
  return client;
}

module.exports = {
  client,
  db,
  getClient,
  runMigrations,
  addColumnIfMissing,
  getTableColumns,
  execute,
};
