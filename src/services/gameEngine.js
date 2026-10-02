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

function getConfig() {
  return db.prepare('SELECT * FROM game_config WHERE id = ?').get('default');
}

function createRound(gameType = 'COLOR') {
  const cfg = getConfig();
  const now = new Date();
  const duration = cfg.round_duration_sec * 1000;
  const betting = cfg.betting_window_sec * 1000;

  const opensAt = now;
  const locksAt = new Date(now.getTime() + betting);
  const settlesAt = new Date(now.getTime() + duration);

  const seed = randomSeed();
  const seedHash = sha256(seed);

  // Make unique periodId
  let periodId = periodIdFromDate(now) + '-' + gameType.charAt(0);
  let exists = db.prepare('SELECT id FROM rounds WHERE period_id = ?').get(periodId);
  let counter = 0;
  while (exists) {
    counter++;
    periodId = periodIdFromDate(now) + '-' + gameType.charAt(0) + counter;
    exists = db.prepare('SELECT id FROM rounds WHERE period_id = ?').get(periodId);
  }

  const id = generateId();
  const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6']);
  const totalPerNumber = {};
  numberSet.forEach(n => { totalPerNumber[n] = 0; });

  db.prepare(`
    INSERT INTO rounds (
      id, period_id, game_type, status, opens_at, locks_at, settles_at,
      total_red, total_green, total_per_number, seed_hash
    ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, ?, ?)
  `).run(
    id,
    periodId,
    gameType,
    opensAt.toISOString(),
    locksAt.toISOString(),
    settlesAt.toISOString(),
    JSON.stringify(totalPerNumber),
    seedHash
  );

  // Store seed temporarily in memory for later reveal (also keep in a simple table if needed)
  // For simplicity we store seed_reveal later; keep seed in process memory keyed by round id
  return { id, periodId, gameType, opensAt, locksAt, settlesAt, seedHash, seed };
}

function getCurrentRound(gameType = 'COLOR') {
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
  const amountNum = Number(amount);

  if (isNaN(amountNum) || amountNum < cfg.min_bet || amountNum > cfg.max_bet) {
    throw new Error(`Bet must be between ${cfg.min_bet} and ${cfg.max_bet}`);
  }

  const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId);
  if (!round) throw new Error('Round not found');
  if (round.status !== 'OPEN') throw new Error('Betting is closed for this round');
  if (new Date() >= new Date(round.locks_at)) throw new Error('Betting window closed');

  // Validate selection
  if (gameType === 'COLOR') {
    if (!['RED', 'GREEN'].includes(selection)) throw new Error('Invalid colour');
  } else {
    const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6']);
    if (!numberSet.includes(String(selection))) throw new Error('Invalid number');
  }

  const payoutRate = gameType === 'COLOR' ? cfg.colour_payout : cfg.number_payout;
  const potentialPayout = +(amountNum * payoutRate).toFixed(2);

  const betId = generateId();

  const result = db.transaction(() => {
    // Lock user row
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw new Error('User not found');
    if (user.status !== 'ACTIVE') throw new Error('Account not active');
    if (user.balance < amountNum) throw new Error('Insufficient balance');

    // Idempotency
    if (idempotencyKey) {
      const existing = db.prepare('SELECT id FROM transactions WHERE idempotency_key = ?').get(idempotencyKey);
      if (existing) throw new Error('Duplicate request');
    }

    const newBalance = +(user.balance - amountNum).toFixed(2);

    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, userId);

    db.prepare(`
      INSERT INTO bets (
        id, round_id, user_id, game_type, selection, amount,
        payout_rate, potential_payout, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
    `).run(betId, roundId, userId, gameType, selection, amountNum, payoutRate, potentialPayout);

    db.prepare(`
      INSERT INTO transactions (
        id, user_id, type, amount, balance_after, ref_id, idempotency_key
      ) VALUES (?, ?, 'BET', ?, ?, ?, ?)
    `).run(generateId(), userId, -amountNum, newBalance, betId, idempotencyKey || generateId());

    // Update round totals
    if (gameType === 'COLOR') {
      if (selection === 'RED') {
        db.prepare('UPDATE rounds SET total_red = total_red + ? WHERE id = ?').run(amountNum, roundId);
      } else {
        db.prepare('UPDATE rounds SET total_green = total_green + ? WHERE id = ?').run(amountNum, roundId);
      }
    } else {
      const totals = safeJsonParse(round.total_per_number, {});
      totals[selection] = +( (totals[selection] || 0) + amountNum ).toFixed(2);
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
    // Re-fetch inside transaction
    const r = db.prepare('SELECT * FROM rounds WHERE id = ?').get(roundId);
    if (!r || r.status === 'SETTLED') return null;

    const bets = db.prepare('SELECT * FROM bets WHERE round_id = ? AND status = ?').all(roundId, 'PENDING');

    if (bets.length === 0) {
      db.prepare(`
        UPDATE rounds SET status = 'CANCELLED', seed_reveal = ? WHERE id = ?
      `).run(seed || 'none', roundId);
      return { status: 'CANCELLED' };
    }

    let winningColour = null;
    let winningNumber = null;

    if (r.game_type === 'COLOR') {
      const totalRed = r.total_red;
      const totalGreen = r.total_green;

      if (totalRed === 0 && totalGreen === 0) {
        // should not happen
        db.prepare(`UPDATE rounds SET status = 'CANCELLED', seed_reveal = ? WHERE id = ?`).run(seed, roundId);
        return { status: 'CANCELLED' };
      }

      // Only one side has bets → refund all
      if (totalRed === 0 || totalGreen === 0) {
        for (const bet of bets) {
          refundBet(bet);
        }
        db.prepare(`
          UPDATE rounds SET status = 'SETTLED', winning_colour = 'REFUND', seed_reveal = ? WHERE id = ?
        `).run(seed, roundId);
        return { status: 'SETTLED', winningColour: 'REFUND' };
      }

      // Lowest total wins
      if (totalRed < totalGreen) {
        winningColour = 'RED';
      } else if (totalGreen < totalRed) {
        winningColour = 'GREEN';
      } else {
        // Tie-break
        const rng = seededRandom(seed || r.seed_hash);
        winningColour = rng() < 0.5 ? 'RED' : 'GREEN';
      }

      for (const bet of bets) {
        if (bet.selection === winningColour) {
          winBet(bet);
        } else {
          loseBet(bet);
        }
      }

      db.prepare(`
        UPDATE rounds SET status = 'SETTLED', winning_colour = ?, seed_reveal = ? WHERE id = ?
      `).run(winningColour, seed, roundId);

    } else {
      // NUMBER mode
      const totals = safeJsonParse(r.total_per_number, {});
      const numberSet = safeJsonParse(cfg.number_set, ['0','1','2','3','4','5','6']);

      let minStake = Infinity;
      let candidates = [];

      for (const n of numberSet) {
        const stake = totals[n] || 0;
        if (stake < minStake) {
          minStake = stake;
          candidates = [n];
        } else if (stake === minStake) {
          candidates.push(n);
        }
      }

      // If only one number has all the bets or zero bets handled earlier
      const numbersWithBets = numberSet.filter(n => (totals[n] || 0) > 0);
      if (numbersWithBets.length <= 1) {
        for (const bet of bets) refundBet(bet);
        db.prepare(`
          UPDATE rounds SET status = 'SETTLED', winning_number = 'REFUND', seed_reveal = ? WHERE id = ?
        `).run(seed, roundId);
        return { status: 'SETTLED', winningNumber: 'REFUND' };
      }

      if (candidates.length === 1) {
        winningNumber = candidates[0];
      } else {
        const rng = seededRandom(seed || r.seed_hash);
        winningNumber = candidates[Math.floor(rng() * candidates.length)];
      }

      for (const bet of bets) {
        if (String(bet.selection) === String(winningNumber)) {
          winBet(bet);
        } else {
          loseBet(bet);
        }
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
  db.prepare(`
    UPDATE bets SET status = 'WON', payout_amount = ?, settled_at = ? WHERE id = ?
  `).run(payout, nowISO(), bet.id);

  db.prepare(`
    INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
    VALUES (?, ?, 'PAYOUT', ?, ?, ?, ?)
  `).run(generateId(), bet.user_id, payout, newBalance, bet.id, 'payout-' + bet.id);
}

function loseBet(bet) {
  db.prepare(`
    UPDATE bets SET status = 'LOST', payout_amount = 0, settled_at = ? WHERE id = ?
  `).run(nowISO(), bet.id);
}

function refundBet(bet) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
  const newBalance = +(user.balance + bet.amount).toFixed(2);

  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
  db.prepare(`
    UPDATE bets SET status = 'REFUNDED', payout_amount = ?, settled_at = ? WHERE id = ?
  `).run(bet.amount, nowISO(), bet.id);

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
