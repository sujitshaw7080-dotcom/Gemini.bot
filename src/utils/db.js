/**
 * utils/db.js — Database layer
 *
 * Mode A (default): local better-sqlite3 → data/app.db
 * Mode B (Turso): set env TURSO_DATABASE_URL + TURSO_AUTH_TOKEN
 *
 * Turso uses @libsql/client (ASYNC).
 * Local better-sqlite3 stays SYNC for zero-change engines.
 *
 * Usage:
 *   const db = require('./db');
 *   // Local (sync):  db.prepare(...).get(...)
 *   // Turso:         await db.async.get(sql, args)  OR use db.isTurso
 *
 * When TURSO_* is set, this module exports an async-friendly API and
 * also throws a clear error if sync .prepare() is used — forcing safe migration.
 */

const path = require('path');
const fs = require('fs');

const TURSO_URL = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN || '';
const USE_TURSO = Boolean(TURSO_URL && TURSO_TOKEN);

let db;

/* ═══════════════════════════════════════════════════════════
   SCHEMA (shared)
   ═══════════════════════════════════════════════════════════ */
const SCHEMA_SQL = `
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
      total_violet     REAL NOT NULL DEFAULT 0,
      total_big        REAL NOT NULL DEFAULT 0,
      total_small      REAL NOT NULL DEFAULT 0,
      total_per_number TEXT,
      winning_colour   TEXT,
      winning_number   TEXT,
      seed_hash        TEXT NOT NULL,
      seed_reveal      TEXT,
      duration_sec     INTEGER NOT NULL DEFAULT 60,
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
      settled_at       TEXT
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id               TEXT PRIMARY KEY,
      user_id          TEXT NOT NULL,
      type             TEXT NOT NULL,
      amount           REAL NOT NULL,
      balance_after    REAL,
      reference_id     TEXT,
      idempotency_key  TEXT,
      meta             TEXT,
      created_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS game_config (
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
      max_withdraw       REAL DEFAULT 50000,
      currency           TEXT DEFAULT 'INR',
      currency_symbol    TEXT DEFAULT '₹',
      deposit_notice     TEXT DEFAULT '',
      withdraw_notice    TEXT DEFAULT '',
      site_name          TEXT DEFAULT 'Colour Predict',
      maintenance_mode   INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payment_methods (
      id            TEXT PRIMARY KEY,
      type          TEXT NOT NULL,
      name          TEXT NOT NULL,
      account_name  TEXT,
      account_id    TEXT,
      network       TEXT,
      instructions  TEXT,
      is_active     INTEGER DEFAULT 1,
      sort_order    INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS deposit_requests (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      amount      REAL NOT NULL,
      method_id   TEXT,
      utr         TEXT,
      status      TEXT DEFAULT 'PENDING',
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS withdraw_requests (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      amount      REAL NOT NULL,
      details     TEXT,
      status      TEXT DEFAULT 'PENDING',
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      subject     TEXT,
      message     TEXT,
      status      TEXT DEFAULT 'OPEN',
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_bets_round_user ON bets(round_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_bets_user_created ON bets(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_bets_status ON bets(status);
    CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_rounds_status ON rounds(status);
    CREATE INDEX IF NOT EXISTS idx_rounds_period ON rounds(period_id);
    CREATE INDEX IF NOT EXISTS idx_rounds_type_dur ON rounds(game_type, duration_sec, status);
    CREATE INDEX IF NOT EXISTS idx_users_telegram ON users(telegram_id);
`;

function splitStatements(sql) {
  return sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/* ═══════════════════════════════════════════════════════════
   TURSO (async libSQL)
   ═══════════════════════════════════════════════════════════ */
async function initTurso() {
  const { createClient } = require('@libsql/client');
  const client = createClient({
    url: TURSO_URL,
    authToken: TURSO_TOKEN,
  });

  // Run schema
  for (const stmt of splitStatements(SCHEMA_SQL)) {
    try {
      await client.execute(stmt);
    } catch (e) {
      // ignore "already exists" style errors
      if (!/already exists|duplicate/i.test(String(e.message))) {
        console.warn('[db/turso] schema stmt:', e.message);
      }
    }
  }

  // default config row
  try {
    const cfg = await client.execute({
      sql: 'SELECT id FROM game_config WHERE id = ?',
      args: ['default'],
    });
    if (!cfg.rows || cfg.rows.length === 0) {
      await client.execute({
        sql: `INSERT INTO game_config (id, number_set) VALUES (?, ?)`,
        args: ['default', JSON.stringify(['0','1','2','3','4','5','6','7','8','9'])],
      });
    }
  } catch (e) {
    console.warn('[db/turso] config seed:', e.message);
  }

  const api = {
    isTurso: true,
    client,

    /** await db.async.get(sql, [args]) → row | undefined */
    async: {
      get: async (sql, args = []) => {
        const rs = await client.execute({ sql, args });
        return rs.rows[0];
      },
      all: async (sql, args = []) => {
        const rs = await client.execute({ sql, args });
        return rs.rows;
      },
      run: async (sql, args = []) => {
        const rs = await client.execute({ sql, args });
        return { rowsAffected: rs.rowsAffected, lastInsertRowid: rs.lastInsertRowid };
      },
      exec: async (sql) => {
        for (const stmt of splitStatements(sql)) {
          await client.execute(stmt);
        }
      },
      batch: async (stmts) => {
        // stmts: [{ sql, args }]
        return client.batch(
          stmts.map((s) => ({ sql: s.sql, args: s.args || [] })),
          'write'
        );
      },
    },

    // Guard: old sync API must not be used silently with Turso
    prepare() {
      throw new Error(
        '[db] TURSO mode is active: sync db.prepare() is not supported. ' +
          'Use await db.async.get/run/all or migrate this call site to async.'
      );
    },
    exec() {
      throw new Error('[db] TURSO mode: use await db.async.exec(sql)');
    },
    pragma() {
      return undefined;
    },
    transaction() {
      throw new Error('[db] TURSO mode: use db.async.batch([...]) instead of db.transaction()');
    },
  };

  console.log('[db] Connected to TURSO', TURSO_URL.replace(/\/\/.*@/, '//***@').slice(0, 60));
  return api;
}

/* ═══════════════════════════════════════════════════════════
   LOCAL better-sqlite3 (sync) — current production path
   ═══════════════════════════════════════════════════════════ */
function initLocal() {
  const Database = require('better-sqlite3');
  const DATA_DIR = path.join(__dirname, '../../data');
  const DB_PATH = path.join(DATA_DIR, 'app.db');
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const local = new Database(DB_PATH);
  local.pragma('journal_mode = WAL');
  local.pragma('foreign_keys = ON');
  local.pragma('busy_timeout = 5000');

  local.exec(SCHEMA_SQL);

  // migrations / seeds (same spirit as original)
  try {
    const cfg = local.prepare('SELECT id FROM game_config WHERE id = ?').get('default');
    if (!cfg) {
      local
        .prepare(
          `INSERT INTO game_config (id, number_set) VALUES (?, ?)`
        )
        .run('default', JSON.stringify(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']));
    }
  } catch (e) {
    console.warn('[db/local] config seed', e.message);
  }

  // expose async aliases so new code can be written once
  local.isTurso = false;
  local.async = {
    get: async (sql, args = []) => local.prepare(sql).get(...args),
    all: async (sql, args = []) => local.prepare(sql).all(...args),
    run: async (sql, args = []) => {
      const info = local.prepare(sql).run(...args);
      return { rowsAffected: info.changes, lastInsertRowid: info.lastInsertRowid };
    },
    exec: async (sql) => local.exec(sql),
    batch: async (stmts) => {
      const tx = local.transaction((items) => {
        for (const s of items) local.prepare(s.sql).run(...(s.args || []));
      });
      tx(stmts);
    },
  };

  console.log('[db] Connected to LOCAL SQLite', DB_PATH);
  return local;
}

/* ═══════════════════════════════════════════════════════════
   EXPORT — note: Turso init is async; we bootstrap carefully
   ═══════════════════════════════════════════════════════════ */

if (USE_TURSO) {
  // Lazy async singleton
  let ready = null;
  const holder = {
    isTurso: true,
    _ensure: function () {
      if (!ready) ready = initTurso();
      return ready;
    },
    async: {
      get: async (sql, args) => (await holder._ensure()).async.get(sql, args),
      all: async (sql, args) => (await holder._ensure()).async.all(sql, args),
      run: async (sql, args) => (await holder._ensure()).async.run(sql, args),
      exec: async (sql) => (await holder._ensure()).async.exec(sql),
      batch: async (stmts) => (await holder._ensure()).async.batch(stmts),
    },
    prepare() {
      throw new Error(
        '[db] TURSO_DATABASE_URL is set. Sync prepare() disabled. Use await db.async.*'
      );
    },
    exec() {
      throw new Error('[db] TURSO mode: use await db.async.exec(sql)');
    },
    transaction() {
      throw new Error('[db] TURSO mode: use await db.async.batch([...])');
    },
  };
  // Kick off connection early
  holder._ensure().catch((e) => console.error('[db] Turso init failed', e));
  module.exports = holder;
} else {
  module.exports = initLocal();
}
