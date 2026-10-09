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

// Ensure optional columns exist (safe on every boot)
try { db.exec(`ALTER TABLE rounds ADD COLUMN total_violet REAL NOT NULL DEFAULT 0`); } catch (_) {}
try { db.exec(`ALTER TABLE rounds ADD COLUMN total_big REAL NOT NULL DEFAULT 0`); } catch (_) {}
try { db.exec(`ALTER TABLE rounds ADD COLUMN total_small REAL NOT NULL DEFAULT 0`); } catch (_) {}
try { db.exec(`ALTER TABLE rounds ADD COLUMN duration_sec INTEGER NOT NULL DEFAULT 60`); } catch (_) {}
function ensureSchema() {
  try { db.exec(`ALTER TABLE rounds ADD COLUMN duration_sec INTEGER NOT NULL DEFAULT 60`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_violet REAL NOT NULL DEFAULT 0`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_big REAL NOT NULL DEFAULT 0`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_small REAL NOT NULL DEFAULT 0`); } catch (_) {}
}
ensureSchema();

// One-time backfill if column just added
try {
  db.exec(`UPDATE rounds SET duration_sec = 60 WHERE duration_sec IS NULL OR duration_sec = 0`);
} catch (_) {}

function getConfig() {
  return db.prepare('SELECT * FROM game_config WHERE id = ?').get('default');
}

function createRound(gameType = 'COLOR', durationSec = null) {
  ensureSchema();
  const cfg = getConfig();
  const now = new Date();
  const durSec = durationSec || cfg.round_duration_sec || 60;
  const betSec = Math.max(10, Math.floor(durSec * 0.85));
  const duration = durSec * 1000;
  const betting = betSec * 1000;

  const opensAt = now;
  const locksAt = new Date(now.getTime() + betting);
  const settlesAt = new Date(now.getTime() + duration);

  const seed = randomSeed();
  const seedHash = sha256(seed);

  let periodId = periodIdFromDate(now) + '-' + gameType.charAt(0);
  let exists = db.prepare('SELECT id FROM rounds WHERE period_id = ?').get(periodId);
  let counter = 0;
  while (exists) {
    counter++;
    periodId = periodIdFromDate(now) + '-' + gameType.charAt(0) + counter;
    exists = db.prepare('SELECT id FROM rounds WHERE period_id = ?').get(periodId);
  }

  const id = generateId();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);
  const totalPerNumber = {};
  numberSet.forEach((n) => { totalPerNumber[n] = 0; });

  try {
    db.prepare(`
      INSERT INTO rounds (
        id, period_id, game_type, status, opens_at, locks_at, settles_at,
        total_red, total_green, total_violet, total_big, total_small, total_per_number, seed_hash, duration_sec
      ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)
    `).run(
      id, periodId, gameType,
      opensAt.toISOString(), locksAt.toISOString(), settlesAt.toISOString(),
      JSON.stringify(totalPerNumber), seedHash, durSec
    );
  } catch (e) {
    if (String(e.message || e).includes('duration_sec')) {
      try { db.exec(`ALTER TABLE rounds ADD COLUMN duration_sec INTEGER NOT NULL DEFAULT 60`); } catch (_) {}
function ensureSchema() {
  try { db.exec(`ALTER TABLE rounds ADD COLUMN duration_sec INTEGER NOT NULL DEFAULT 60`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_violet REAL NOT NULL DEFAULT 0`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_big REAL NOT NULL DEFAULT 0`); } catch (_) {}
  try { db.exec(`ALTER TABLE rounds ADD COLUMN total_small REAL NOT NULL DEFAULT 0`); } catch (_) {}
}
ensureSchema();
      db.prepare(`
        INSERT INTO rounds (
          id, period_id, game_type, status, opens_at, locks_at, settles_at,
          total_red, total_green, total_violet, total_big, total_small, total_per_number, seed_hash, duration_sec
        ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)
      `).run(
        id, periodId, gameType,
        opensAt.toISOString(), locksAt.toISOString(), settlesAt.toISOString(),
        JSON.stringify(totalPerNumber), seedHash, durSec
      );
    } else {
      throw e;
    }
  }

  return { id, periodId, gameType, opensAt, locksAt, settlesAt, seedHash, seed, durationSec: durSec };
}

function getCurrentRound(gameType = 'COLOR', durationSec = null) {
  ensureSchema();
  try {
    if (durationSec) {
      return db.prepare(`
        SELECT * FROM rounds
        WHERE game_type = ? AND status IN ('OPEN', 'LOCKED') AND duration_sec = ?
        ORDER BY opens_at DESC
        LIMIT 1
      `).get(gameType, Number(durationSec));
    }
  } catch (e) {
    console.error('[gameEngine] getCurrentRound duration filter failed:', e.message);
  }
  return db.prepare(`
    SELECT * FROM rounds
    WHERE game_type = ? AND status IN ('OPEN', 'LOCKED')
    ORDER BY opens_at DESC
    LIMIT 1
  `).get(gameType);
}

function getRecentResults(limit = 10) {
  return db.prepare(`
    SELECT period_id, game_type, winning_colour, winning_number, settles_at
    FROM rounds
    WHERE status = 'SETTLED'
    ORDER BY settles_at DESC
    LIMIT ?
  `).all(limit);
}

function placeBet({ userId, roundId, gameType, selection, amount, idempotencyKey }) {
  const cfg = getConfig();
  if (cfg.maintenance_mode) throw new Error('Maintenance mode — betting disabled');

  const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId);
  if (!round) throw new Error('Round not found');
  if (round.status !== 'OPEN') throw new Error('Betting closed');
  if (new Date() >= new Date(round.locks_at)) throw new Error('Betting window closed');
  if (round.game_type !== gameType) throw new Error('Game type mismatch');

  const sel = String(selection).toUpperCase();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);

  if (gameType === 'COLOR') {
    if (!['RED', 'GREEN', 'VIOLET'].includes(sel)) throw new Error('Invalid colour');
  } else if (gameType === 'NUMBER') {
    if (!numberSet.includes(String(selection))) throw new Error('Invalid number');
  } else if (gameType === 'BIGSMALL') {
    if (!['BIG', 'SMALL'].includes(sel)) throw new Error('Invalid selection');
  } else {
    throw new Error('Invalid game type');
  }

  const amountNum = Number(amount);
  if (isNaN(amountNum) || amountNum < cfg.min_bet || amountNum > cfg.max_bet) {
    throw new Error(`Bet must be between ${cfg.min_bet} and ${cfg.max_bet}`);
  }

  let payoutRate = cfg.colour_payout || 1.95;
  if (gameType === 'COLOR' && sel === 'VIOLET') payoutRate = cfg.violet_payout || 4.5;
  else if (gameType === 'NUMBER') payoutRate = cfg.number_payout || 6.45;
  else if (gameType === 'BIGSMALL') payoutRate = cfg.bigsmall_payout || 1.95;

  const potentialPayout = +(amountNum * payoutRate).toFixed(2);

  if (idempotencyKey) {
    const existingTx = db.prepare('SELECT id FROM transactions WHERE idempotency_key = ?').get(idempotencyKey);
    if (existingTx) throw new Error('Duplicate request');
  }

  const result = db.transaction(() => {
    // ONE BET per gameType per round
    const already = db.prepare(`
      SELECT id FROM bets
      WHERE round_id = ? AND user_id = ? AND game_type = ? AND status = 'PENDING'
    `).get(roundId, userId, gameType);
    if (already) throw new Error('You already placed a bet in this game for this round');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user || user.status !== 'ACTIVE') throw new Error('Account not active');
    if (user.balance < amountNum) throw new Error('Insufficient balance');

    const newBalance = +(user.balance - amountNum).toFixed(2);
    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, userId);

    const betId = generateId();
    const displaySel = gameType === 'NUMBER' ? String(selection) : sel;

    db.prepare(`
      INSERT INTO bets (
        id, round_id, user_id, game_type, selection, amount,
        payout_rate, potential_payout, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
    `).run(betId, roundId, userId, gameType, displaySel, amountNum, payoutRate, potentialPayout);

    db.prepare(`
      INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
      VALUES (?, ?, 'BET', ?, ?, ?, ?)
    `).run(generateId(), userId, -amountNum, newBalance, betId, idempotencyKey || null);

    if (gameType === 'COLOR') {
      if (sel === 'RED') {
        db.prepare('UPDATE rounds SET total_red = total_red + ? WHERE id = ?').run(amountNum, roundId);
      } else if (sel === 'GREEN') {
        db.prepare('UPDATE rounds SET total_green = total_green + ? WHERE id = ?').run(amountNum, roundId);
      } else {
        db.prepare('UPDATE rounds SET total_violet = total_violet + ? WHERE id = ?').run(amountNum, roundId);
      }
    } else if (gameType === 'BIGSMALL') {
      if (sel === 'BIG') {
        db.prepare('UPDATE rounds SET total_big = total_big + ? WHERE id = ?').run(amountNum, roundId);
      } else {
        db.prepare('UPDATE rounds SET total_small = total_small + ? WHERE id = ?').run(amountNum, roundId);
      }
    } else {
      const totals = safeJsonParse(round.total_per_number, {});
      totals[String(selection)] = (totals[String(selection)] || 0) + amountNum;
      db.prepare('UPDATE rounds SET total_per_number = ? WHERE id = ?')
        .run(JSON.stringify(totals), roundId);
    }

    return { betId, newBalance, potentialPayout };
  })();

  return result;
}

function settleRound(roundId, seed) {
  const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId);
  if (!round || round.status === 'SETTLED' || round.status === 'CANCELLED') return null;

  const cfg = getConfig();

  return db.transaction(() => {
    const r = db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId);
    if (!r || r.status === 'SETTLED') return null;

    const bets = db.prepare('SELECT * FROM bets WHERE round_id = ? AND status = ?').all(roundId, 'PENDING');

    if (bets.length === 0) {
      db.prepare(`UPDATE rounds SET status = 'CANCELLED', seed_reveal = ? WHERE id = ?`).run(seed || 'none', roundId);
      return { status: 'CANCELLED' };
    }

    let winningColour = null;
    let winningNumber = null;

    if (r.game_type === 'COLOR') {
      const pools = [
        { key: 'RED', total: r.total_red || 0 },
        { key: 'GREEN', total: r.total_green || 0 },
        { key: 'VIOLET', total: r.total_violet || 0 },
      ];
      const withBets = pools.filter((p) => p.total > 0);

      if (withBets.length === 0) {
        db.prepare(`UPDATE rounds SET status = 'CANCELLED', seed_reveal = ? WHERE id = ?`).run(seed, roundId);
        return { status: 'CANCELLED' };
      }

      if (withBets.length === 1) {
        for (const bet of bets) refundBet(bet);
        db.prepare(`
          UPDATE rounds SET status = 'SETTLED', winning_colour = 'REFUND', seed_reveal = ? WHERE id = ?
        `).run(seed, roundId);
        return { status: 'SETTLED', winningColour: 'REFUND' };
      }

      let min = Infinity;
      let candidates = [];
      for (const p of withBets) {
        if (p.total < min) { min = p.total; candidates = [p.key]; }
        else if (p.total === min) candidates.push(p.key);
      }
      if (candidates.length === 1) winningColour = candidates[0];
      else {
        const rng = seededRandom(seed || r.seed_hash);
        winningColour = candidates[Math.floor(rng() * candidates.length)];
      }

      for (const bet of bets) {
        if (bet.selection === winningColour) winBet(bet);
        else loseBet(bet);
      }

      db.prepare(`
        UPDATE rounds SET status = 'SETTLED', winning_colour = ?, seed_reveal = ? WHERE id = ?
      `).run(winningColour, seed, roundId);

    } else if (r.game_type === 'BIGSMALL') {
      const totalBig = r.total_big || 0;
      const totalSmall = r.total_small || 0;

      if (totalBig === 0 && totalSmall === 0) {
        db.prepare(`UPDATE rounds SET status = 'CANCELLED', seed_reveal = ? WHERE id = ?`).run(seed, roundId);
        return { status: 'CANCELLED' };
      }

      if (totalBig === 0 || totalSmall === 0) {
        for (const bet of bets) refundBet(bet);
        db.prepare(`
          UPDATE rounds SET status = 'SETTLED', winning_colour = 'REFUND', seed_reveal = ? WHERE id = ?
        `).run(seed, roundId);
        return { status: 'SETTLED', winningColour: 'REFUND' };
      }

      if (totalBig < totalSmall) winningColour = 'BIG';
      else if (totalSmall < totalBig) winningColour = 'SMALL';
      else {
        const rng = seededRandom(seed || r.seed_hash);
        winningColour = rng() < 0.5 ? 'BIG' : 'SMALL';
      }

      for (const bet of bets) {
        if (bet.selection === winningColour) winBet(bet);
        else loseBet(bet);
      }

      db.prepare(`
        UPDATE rounds SET status = 'SETTLED', winning_colour = ?, seed_reveal = ? WHERE id = ?
      `).run(winningColour, seed, roundId);

    } else {
      // NUMBER
      const totals = safeJsonParse(r.total_per_number, {});
      const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6','7','8','9']);

      let minStake = Infinity;
      let candidates = [];
      for (const n of numberSet) {
        const stake = totals[n] || 0;
        if (stake < minStake) { minStake = stake; candidates = [n]; }
        else if (stake === minStake) candidates.push(n);
      }

      const numbersWithBets = numberSet.filter((n) => (totals[n] || 0) > 0);
      if (numbersWithBets.length <= 1) {
        for (const bet of bets) refundBet(bet);
        db.prepare(`
          UPDATE rounds SET status = 'SETTLED', winning_number = 'REFUND', seed_reveal = ? WHERE id = ?
        `).run(seed, roundId);
        return { status: 'SETTLED', winningNumber: 'REFUND' };
      }

      if (candidates.length === 1) winningNumber = candidates[0];
      else {
        const rng = seededRandom(seed || r.seed_hash);
        winningNumber = candidates[Math.floor(rng() * candidates.length)];
      }

      for (const bet of bets) {
        if (String(bet.selection) === String(winningNumber)) winBet(bet);
        else loseBet(bet);
      }

      db.prepare(`
        UPDATE rounds SET status = 'SETTLED', winning_number = ?, seed_reveal = ? WHERE id = ?
      `).run(winningNumber, seed, roundId);
    }

    return { status: 'SETTLED', winningColour, winningNumber };
  })();
}

function winBet(bet) {
  const payout = bet.potential_payout;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
  const newBalance = +(user.balance + payout).toFixed(2);

  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
  db.prepare(`UPDATE bets SET status = 'WON', payout_amount = ?, settled_at = ? WHERE id = ?`)
    .run(payout, nowISO(), bet.id);

  db.prepare(`
    INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
    VALUES (?, ?, 'PAYOUT', ?, ?, ?, ?)
  `).run(generateId(), bet.user_id, payout, newBalance, bet.id, 'payout-' + bet.id);
}

function loseBet(bet) {
  db.prepare(`UPDATE bets SET status = 'LOST', payout_amount = 0, settled_at = ? WHERE id = ?`)
    .run(nowISO(), bet.id);
}

function refundBet(bet) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
  const newBalance = +(user.balance + bet.amount).toFixed(2);

  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
  db.prepare(`UPDATE bets SET status = 'REFUNDED', payout_amount = ?, settled_at = ? WHERE id = ?`)
    .run(bet.amount, nowISO(), bet.id);

  db.prepare(`
    INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
    VALUES (?, ?, 'REFUND', ?, ?, ?, ?)
  `).run(generateId(), bet.user_id, bet.amount, newBalance, bet.id, 'refund-' + bet.id);
}

function lockRound(roundId) {
  db.prepare(`UPDATE rounds SET status = 'LOCKED' WHERE id = ? AND status = 'OPEN'`).run(roundId);
}

module.exports = {
  getConfig,
  createRound,
  getCurrentRound,
  getRecentResults,
  placeBet,
  settleRound,
  lockRound
};
