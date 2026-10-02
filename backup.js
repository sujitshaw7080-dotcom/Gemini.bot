const fs = require('fs');
const path = require('path');
const db = require('../utils/db');

const BACKUP_PATH = path.join(__dirname, '../../backup.json');
const DATA_DIR = path.join(__dirname, '../../data');

const TABLES = [
  'users',
  'rounds',
  'bets',
  'transactions',
  'deposit_requests',
  'withdraw_requests',
  'audit_logs',
  'game_config',
  'payment_methods',
  'staff',
  'support_tickets',
  'support_messages',
  'sessions'
];

function exportAll() {
  const data = {};
  for (const table of TABLES) {
    try {
      data[table] = db.prepare(`SELECT * FROM ${table}`).all();
    } catch (e) {
      data[table] = [];
    }
  }
  data._meta = {
    exportedAt: new Date().toISOString(),
    version: 1
  };
  return data;
}

function saveBackupToDisk() {
  const data = exportAll();
  fs.writeFileSync(BACKUP_PATH, JSON.stringify(data, null, 2));
  return { path: BACKUP_PATH, users: data.users?.length || 0 };
}

function restoreFromObject(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid backup data');
  }

  const counts = {};

  db.transaction(() => {
    // Clear in reverse dependency order
    const clearOrder = [
      'sessions', 'support_messages', 'support_tickets', 'audit_logs',
      'bets', 'transactions', 'deposit_requests', 'withdraw_requests',
      'rounds', 'users', 'staff', 'payment_methods', 'game_config'
    ];
    for (const table of clearOrder) {
      try {
        db.prepare(`DELETE FROM ${table}`).run();
      } catch (_) {}
    }

    // Insert
    for (const table of TABLES) {
      const rows = data[table] || [];
      if (rows.length === 0) {
        counts[table] = 0;
        continue;
      }

      const columns = Object.keys(rows[0]);
      const placeholders = columns.map(() => '?').join(',');
      const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders})`;
      const stmt = db.prepare(sql);

      for (const row of rows) {
        stmt.run(...columns.map(c => row[c]));
      }
      counts[table] = rows.length;
    }
  })();

  return counts;
}

function restoreFromFile(filePath = BACKUP_PATH) {
  if (!fs.existsSync(filePath)) {
    throw new Error('Backup file not found: ' + filePath);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const data = JSON.parse(raw);
  return restoreFromObject(data);
}

function isDatabaseEmpty() {
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get();
  return row.c === 0;
}

function autoRestoreIfEmpty() {
  if (!isDatabaseEmpty()) {
    return { restored: false, message: 'Database has data, no restore needed' };
  }

  if (!fs.existsSync(BACKUP_PATH)) {
    return { restored: false, message: 'Database empty and no backup.json found' };
  }

  const counts = restoreFromFile(BACKUP_PATH);
  return {
    restored: true,
    message: `Database was empty, restored ${counts.users || 0} users from backup.json`,
    counts
  };
}

module.exports = {
  exportAll,
  saveBackupToDisk,
  restoreFromObject,
  restoreFromFile,
  isDatabaseEmpty,
  autoRestoreIfEmpty,
  BACKUP_PATH
};
