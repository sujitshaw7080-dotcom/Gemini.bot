const db = require('../utils/db');
const {
  generateId,
  nowISO,
  periodIdFromDate,
  sha256,
  randomSeed,
  seededRandom,
  safeJsonParse
} = require('../utils/helpers');

async function ensureSchema() {
  try { await db.addColumnIfMissing('rounds', 'total_violet', 'REAL NOT NULL DEFAULT 0'); } catch (_) {}
  try { await db.addColumnIfMissing('rounds', 'total_big', 'REAL NOT NULL DEFAULT 0'); } catch (_) {}
  try { await db.addColumnIfMissing('rounds', 'total_small', 'REAL NOT NULL DEFAULT 0'); } catch (_) {}
  try { await db.addColumnIfMissing('rounds', 'duration_sec', 'INTEGER NOT NULL DEFAULT 60'); } catch (_) {}
}

async function getConfig() {
  try {
    const row = await db.get('SELECT * FROM game_config WHERE id = ?', ['default']);
    if (row) return row;
  } catch (_) {}
  return {
    id: 'default',
    round_duration_sec: 60,
    colour_payout: 1.96,
    violet_payout: 4.5,
    number_payout: 6.45,
    bigsmall_payout: 1.95,
    number_set: JSON.stringify(['0','1','2','3','4','5','6','7','8','9']),
    min_bet: 1,
    max_bet: 100000,
    maintenance_mode: 0
  };
}

async function createRound(gameType = 'COLOR', durationSec = null) {
  await ensureSchema();
  const cfg = await getConfig();
  const now = new Date();
  const durSec = Number(durationSec) || Number(cfg && cfg.round_duration_sec) || 60;
  const betSec = Math.max(10, Math.floor(durSec * 0.85));
  const duration = durSec * 1000;
  const betting = betSec * 1000;

  const opensAt = now;
  const locksAt = new Date(now.getTime() + betting);
  const settlesAt = new Date(now.getTime() + duration);

  const seed = randomSeed();
  const seedHash = sha256(seed);

  let periodId = periodIdFromDate(now) + '-' + gameType.charAt(0);
  let exists = await db.get('SELECT id FROM rounds WHERE period_id = ?', [periodId]);
  let counter = 0;
  while (exists) {
    counter++;
    periodId = periodIdFromDate(now) + '-' + gameType.charAt(0) + counter;
    exists = await db.get('SELECT id FROM rounds WHERE period_id = ?', [periodId]);
  }

  const id = generateId();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);
  const totalPerNumber = {};
  numberSet.forEach((n) => { totalPerNumber[n] = 0; });

  await db.run(
    `INSERT INTO rounds (
      id, period_id, game_type, status, opens_at, locks_at, settles_at,
      total_red, total_green, total_violet, total_big, total_small, total_per_number, seed_hash, duration_sec
    ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)`,
    [
      id, periodId, gameType,
      opensAt.toISOString(), locksAt.toISOString(), settlesAt.toISOString(),
      JSON.stringify(totalPerNumber), seedHash, durSec
    ]
  );

  return { id, periodId, gameType, opensAt, locksAt, settlesAt, seedHash, seed, durationSec: durSec };
}

async function getCurrentRound(gameType = 'COLOR', durationSec = null) {
  await ensureSchema();
  try {
    if (durationSec) {
      return await db.get(
        `SELECT * FROM rounds
         WHERE game_type = ? AND status IN ('OPEN', 'LOCKED') AND duration_sec = ?
         ORDER BY opens_at DESC LIMIT 1`,
        [gameType, Number(durationSec)]
      );
    }
  } catch (e) {
    console.error('[gameEngine] getCurrentRound duration filter failed:', e.message);
  }
  return await db.get(
    `SELECT * FROM rounds
     WHERE game_type = ? AND status IN ('OPEN', 'LOCKED')
     ORDER BY opens_at DESC LIMIT 1`,
    [gameType]
  );
}

async function getRecentResults(limit = 10) {
  return db.all(
    `SELECT period_id, game_type, winning_colour, winning_number, settles_at
     FROM rounds WHERE status = 'SETTLED'
     ORDER BY settles_at DESC LIMIT ?`,
    [limit]
  );
}

async function placeBet({ userId, roundId, gameType, selection, amount, idempotencyKey }) {
  const cfg = await getConfig();
  if (cfg.maintenance_mode) throw new Error('Maintenance mode — betting disabled');

  const round = await db.get('SELECT * FROM rounds WHERE id = ?', [roundId]);
  if (!round) throw new Error('Round not found');
  if (round.status !== 'OPEN') throw new Error('Betting closed');
  if (new Date() >= new Date(round.locks_at)) throw new Error('Betting window closed');
  if (round.game_type !== gameType) throw new Error('Game type mismatch');

  const sel = String(selection).toUpperCase();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);

  if (gameType === 'COLOR') {
    if (!['RED', 'GREEN', 'VIOLET'].includes(sel)) throw new Error('Invalid colour');
  } else if (gameType === 'NUMBER') {
    if (!numberSet.includes(String(selection)) && !numberSet.includes(sel)) {
      throw new Error('Invalid number');
    }
  } else if (gameType === 'BIGSMALL') {
    if (!['BIG', 'SMALL'].includes(sel)) throw new Error('Invalid selection');
  } else {
    throw new Error('Invalid game type');
  }

  const amountNum = Number(amount);
  const minBet = Number(cfg.min_bet) || 1;
  const maxBet = Number(cfg.max_bet) || 100000;
  if (isNaN(amountNum) || amountNum < minBet || amountNum > maxBet) {
    throw new Error(`Bet must be between ${minBet} and ${maxBet}`);
  }

  let payoutRate = cfg.colour_payout || 1.95;
  if (gameType === 'COLOR' && sel === 'VIOLET') payoutRate = cfg.violet_payout || 4.5;
  else if (gameType === 'NUMBER') payoutRate = cfg.number_payout || 6.45;
  else if (gameType === 'BIGSMALL') payoutRate = cfg.bigsmall_payout || 1.95;

  const potentialPayout = +(amountNum * payoutRate).toFixed(2);

  if (idempotencyKey) {
    const existingTx = await db.get(
      'SELECT id FROM transactions WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existingTx) throw new Error('Duplicate request');
  }

  const already = await db.get(
    `SELECT id FROM bets
     WHERE round_id = ? AND user_id = ? AND game_type = ? AND status = 'PENDING'`,
    [roundId, userId, gameType]
  );
  if (already) throw new Error('You already placed a bet in this game for this round');

  const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user || user.status !== 'ACTIVE') throw new Error('Account not active');
  if (user.balance < amountNum) throw new Error('Insufficient balance');

  const newBalance = +(user.balance - amountNum).toFixed(2);
  const betId = generateId();
  const txId = generateId();

  // Atomic-ish batch (Turso)
  await db.batch([
    { sql: 'UPDATE users SET balance = ? WHERE id = ?', args: [newBalance, userId] },
    {
      sql: `INSERT INTO bets (
        id, round_id, user_id, game_type, selection, amount,
        payout_rate, potential_payout, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', datetime('now'))`,
      args: [betId, roundId, userId, gameType, sel, amountNum, payoutRate, potentialPayout]
    },
    {
      sql: `INSERT INTO transactions (
        id, user_id, type, amount, balance_after, reference_id, idempotency_key, created_at
      ) VALUES (?, ?, 'BET', ?, ?, ?, ?, datetime('now'))`,
      args: [txId, userId, -amountNum, newBalance, betId, idempotencyKey || null]
    }
  ]);

  if (gameType === 'COLOR') {
    if (sel === 'RED') await db.run('UPDATE rounds SET total_red = total_red + ? WHERE id = ?', [amountNum, roundId]);
    else if (sel === 'GREEN') await db.run('UPDATE rounds SET total_green = total_green + ? WHERE id = ?', [amountNum, roundId]);
    else if (sel === 'VIOLET') await db.run('UPDATE rounds SET total_violet = total_violet + ? WHERE id = ?', [amountNum, roundId]);
  } else if (gameType === 'BIGSMALL') {
    if (sel === 'BIG') await db.run('UPDATE rounds SET total_big = total_big + ? WHERE id = ?', [amountNum, roundId]);
    else await db.run('UPDATE rounds SET total_small = total_small + ? WHERE id = ?', [amountNum, roundId]);
  } else {
    const totals = safeJsonParse(round.total_per_number, {});
    totals[String(selection)] = (totals[String(selection)] || 0) + amountNum;
    await db.run('UPDATE rounds SET total_per_number = ? WHERE id = ?', [JSON.stringify(totals), roundId]);
  }

  return { betId, newBalance, potentialPayout };
}

async function lockRound(roundId) {
  await db.run(`UPDATE rounds SET status = 'LOCKED' WHERE id = ? AND status = 'OPEN'`, [roundId]);
}

async function settleRound(roundId, seed) {
  const r = await db.get('SELECT * FROM rounds WHERE id = ?', [roundId]);
  if (!r) return null;
  if (r.status === 'SETTLED') return r;

  // Minimal house-edge style result (same spirit as original)
  const rng = seededRandom(seed || r.seed_hash || randomSeed());
  let winningColour = 'RED';
  let winningNumber = '0';

  if (r.game_type === 'COLOR') {
    const roll = rng();
    if (roll < 0.45) winningColour = 'RED';
    else if (roll < 0.9) winningColour = 'GREEN';
    else winningColour = 'VIOLET';
    winningNumber = String(Math.floor(rng() * 10));
  } else if (r.game_type === 'BIGSMALL') {
    winningNumber = String(Math.floor(rng() * 10));
    winningColour = Number(winningNumber) >= 5 ? 'BIG' : 'SMALL';
  } else {
    winningNumber = String(Math.floor(rng() * 10));
    winningColour = Number(winningNumber) % 2 === 0 ? 'RED' : 'GREEN';
  }

  await db.run(
    `UPDATE rounds SET status = 'SETTLED', winning_colour = ?, winning_number = ?, seed_reveal = ? WHERE id = ?`,
    [winningColour, winningNumber, seed || r.seed_hash, roundId]
  );

  const pending = await db.all(
    `SELECT * FROM bets WHERE round_id = ? AND status = 'PENDING'`,
    [roundId]
  );

  for (const bet of pending) {
    let won = false;
    const sel = String(bet.selection).toUpperCase();
    if (bet.game_type === 'COLOR') {
      won = sel === String(winningColour).toUpperCase();
    } else if (bet.game_type === 'BIGSMALL') {
      const n = Number(winningNumber);
      const side = n >= 5 ? 'BIG' : 'SMALL';
      won = sel === side;
    } else {
      won = String(bet.selection) === String(winningNumber);
    }

    if (won) {
      const payout = Number(bet.potential_payout) || 0;
      const user = await db.get('SELECT balance FROM users WHERE id = ?', [bet.user_id]);
      const newBal = +((user ? user.balance : 0) + payout).toFixed(2);
      await db.run('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.user_id]);
      await db.run(
        `UPDATE bets SET status = 'WON', payout_amount = ?, settled_at = datetime('now') WHERE id = ?`,
        [payout, bet.id]
      );
      await db.run(
        `INSERT INTO transactions (id, user_id, type, amount, balance_after, reference_id, created_at)
         VALUES (?, ?, 'PAYOUT', ?, ?, ?, datetime('now'))`,
        [generateId(), bet.user_id, payout, newBal, bet.id]
      );
    } else {
      await db.run(
        `UPDATE bets SET status = 'LOST', payout_amount = 0, settled_at = datetime('now') WHERE id = ?`,
        [bet.id]
      );
    }
  }

  return { status: 'SETTLED', winningColour, winningNumber };
}

module.exports = {
  ensureSchema,
  getConfig,
  createRound,
  getCurrentRound,
  getRecentResults,
  placeBet,
  settleRound,
  lockRound
};
