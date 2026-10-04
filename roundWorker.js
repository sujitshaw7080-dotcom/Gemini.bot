const { createRound, getCurrentRound, lockRound, settleRound, getConfig } = require('./gameEngine');
const { randomSeed } = require('../utils/helpers');
const db = require('../utils/db');

// Keep seeds in memory until settle (for reveal)
const seedStore = new Map(); // roundId -> seed
const pendingNextRound = new Map(); // gameType -> timestamp when to create next

let io = null;
let running = false;

function setSocketIO(socketIo) {
  io = socketIo;
}

function broadcast(event, data) {
  if (io) io.emit(event, data);
}

function startWorker() {
  if (running) return;
  running = true;
  console.log('[Worker] Round worker started');

  // Apply preferred timings if still on old defaults
  try {
    const cfg = getConfig();
    if (cfg && (cfg.betting_window_sec === 45 || cfg.round_duration_sec === 60)) {
      db.prepare(`
        UPDATE game_config
        SET betting_window_sec = 30,
            round_duration_sec = 35,
            updated_at = datetime('now')
        WHERE id = 'default'
      `).run();
      console.log('[Worker] Updated timings → bet 30s, round 35s (5s calc), +5s break');
    }
  } catch (e) {
    console.error('[Worker] config update failed:', e.message);
  }

  ensureRounds();
  // Recover any overdue OPEN/LOCKED rounds immediately
  recoverOverdueRounds();
  // Fix orphan PENDING bets on already-settled rounds
  recoverOrphanBets();

  setInterval(tick, 1000);
}

function ensureRounds() {
  for (const gameType of ['COLOR', 'NUMBER']) {
    if (pendingNextRound.has(gameType)) continue; // waiting for break
    let current = getCurrentRound(gameType);
    if (!current) {
      const seed = randomSeed();
      const round = createRound(gameType);
      seedStore.set(round.id, seed);
      console.log(`[Worker] Created ${gameType} round ${round.periodId}`);
      broadcast('round:new', sanitizeRound(round));
    }
  }
}

/** Settle any OPEN/LOCKED round whose settles_at has passed */
function recoverOverdueRounds() {
  const now = Date.now();
  const overdue = db.prepare(`
    SELECT * FROM rounds
    WHERE status IN ('OPEN', 'LOCKED')
      AND settles_at <= ?
    ORDER BY settles_at ASC
    LIMIT 20
  `).all(new Date(now).toISOString());

  for (const round of overdue) {
    try {
      const seed = seedStore.get(round.id) || randomSeed();
      const result = settleRound(round.id, seed);
      seedStore.delete(round.id);
      console.log(`[Worker] Recovered/settled ${round.period_id}`, result);
      broadcast('round:settled', {
        periodId: round.period_id,
        gameType: round.game_type,
        winningColour: result?.winningColour || null,
        winningNumber: result?.winningNumber || null,
        status: result?.status
      });
    } catch (e) {
      console.error(`[Worker] recover settle failed ${round.period_id}:`, e.message);
    }
  }
}

/** PENDING bets on SETTLED/CANCELLED rounds → force resolve */
function recoverOrphanBets() {
  try {
    const orphans = db.prepare(`
      SELECT b.*, r.winning_colour, r.winning_number, r.game_type, r.status as round_status
      FROM bets b
      JOIN rounds r ON r.id = b.round_id
      WHERE b.status = 'PENDING'
        AND r.status IN ('SETTLED', 'CANCELLED')
      LIMIT 100
    `).all();

    if (!orphans.length) return;

    const { nowISO } = require('../utils/helpers');
    const { generateId } = require('../utils/helpers');

    db.transaction(() => {
      for (const bet of orphans) {
        if (bet.round_status === 'CANCELLED') {
          // refund
          const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
          if (!user) continue;
          const newBalance = +(user.balance + bet.amount).toFixed(2);
          db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
          db.prepare(`UPDATE bets SET status = 'REFUNDED', payout_amount = ?, settled_at = ? WHERE id = ?`)
            .run(bet.amount, nowISO(), bet.id);
          db.prepare(`
            INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
            VALUES (?, ?, 'REFUND', ?, ?, ?, ?)
          `).run(generateId(), bet.user_id, bet.amount, newBalance, bet.id, 'orphan-refund-' + bet.id);
          continue;
        }

        const won =
          (bet.game_type === 'COLOR' && bet.selection === bet.winning_colour) ||
          (bet.game_type === 'NUMBER' && String(bet.selection) === String(bet.winning_number));

        if (bet.winning_colour === 'REFUND' || bet.winning_number === 'REFUND') {
          const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
          if (!user) continue;
          const newBalance = +(user.balance + bet.amount).toFixed(2);
          db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
          db.prepare(`UPDATE bets SET status = 'REFUNDED', payout_amount = ?, settled_at = ? WHERE id = ?`)
            .run(bet.amount, nowISO(), bet.id);
          db.prepare(`
            INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
            VALUES (?, ?, 'REFUND', ?, ?, ?, ?)
          `).run(generateId(), bet.user_id, bet.amount, newBalance, bet.id, 'orphan-refund-' + bet.id);
        } else if (won) {
          const payout = bet.potential_payout;
          const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
          if (!user) continue;
          const newBalance = +(user.balance + payout).toFixed(2);
          db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, bet.user_id);
          db.prepare(`UPDATE bets SET status = 'WON', payout_amount = ?, settled_at = ? WHERE id = ?`)
            .run(payout, nowISO(), bet.id);
          db.prepare(`
            INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
            VALUES (?, ?, 'PAYOUT', ?, ?, ?, ?)
          `).run(generateId(), bet.user_id, payout, newBalance, bet.id, 'orphan-payout-' + bet.id);
        } else {
          db.prepare(`UPDATE bets SET status = 'LOST', payout_amount = 0, settled_at = ? WHERE id = ?`)
            .run(nowISO(), bet.id);
        }
      }
    })();

    console.log(`[Worker] Recovered ${orphans.length} orphan PENDING bets`);
  } catch (e) {
    console.error('[Worker] orphan recovery failed:', e.message);
  }
}

function tick() {
  const now = Date.now();

  // Create rounds after break delay
  for (const [gameType, readyAt] of pendingNextRound.entries()) {
    if (now >= readyAt) {
      pendingNextRound.delete(gameType);
      try {
        const newSeed = randomSeed();
        const next = createRound(gameType);
        seedStore.set(next.id, newSeed);
        console.log(`[Worker] Created ${gameType} round ${next.periodId} (after break)`);
        broadcast('round:new', sanitizeRound({ ...next, seed: undefined }));
      } catch (e) {
        console.error(`[Worker] create after break failed:`, e.message);
      }
    }
  }

  for (const gameType of ['COLOR', 'NUMBER']) {
    try {
      const round = getCurrentRound(gameType);
      if (!round) {
        if (!pendingNextRound.has(gameType)) ensureRounds();
        continue;
      }

      const locksAt = new Date(round.locks_at).getTime();
      const settlesAt = new Date(round.settles_at).getTime();

      if (round.status === 'OPEN' && now >= locksAt) {
        lockRound(round.id);
        console.log(`[Worker] Locked ${round.period_id}`);
        broadcast('round:locked', { periodId: round.period_id, gameType });
      }

      if ((round.status === 'OPEN' || round.status === 'LOCKED') && now >= settlesAt) {
        const seed = seedStore.get(round.id) || randomSeed();
        let result = null;
        try {
          result = settleRound(round.id, seed);
        } catch (e) {
          console.error(`[Worker] settleRound threw ${round.period_id}:`, e.message);
          continue; // retry next tick
        }
        seedStore.delete(round.id);

        console.log(`[Worker] Settled ${round.period_id}`, result);
        broadcast('round:settled', {
          periodId: round.period_id,
          gameType,
          winningColour: result?.winningColour || null,
          winningNumber: result?.winningNumber || null,
          status: result?.status
        });

        // 5 second break before next round
        pendingNextRound.set(gameType, now + 5000);
      }
    } catch (e) {
      console.error(`[Worker] tick error ${gameType}:`, e.message);
    }
  }

  // Periodic recovery every ~30s
  if (Math.floor(now / 1000) % 30 === 0) {
    recoverOverdueRounds();
    recoverOrphanBets();
  }
}

function sanitizeRound(r) {
  return {
    id: r.id,
    periodId: r.periodId || r.period_id,
    gameType: r.gameType || r.game_type,
    status: r.status,
    opensAt: r.opensAt || r.opens_at,
    locksAt: r.locksAt || r.locks_at,
    settlesAt: r.settlesAt || r.settles_at,
    totalRed: r.totalRed ?? r.total_red,
    totalGreen: r.totalGreen ?? r.total_green,
    totalPerNumber: r.totalPerNumber || r.total_per_number,
    seedHash: r.seedHash || r.seed_hash,
    winningColour: r.winningColour || r.winning_colour || null,
    winningNumber: r.winningNumber || r.winning_number || null
  };
}

function getLiveRoundState(gameType) {
  const round = getCurrentRound(gameType);
  if (!round) return null;
  return sanitizeRound(round);
}

module.exports = {
  startWorker,
  setSocketIO,
  getLiveRoundState,
  broadcast
};
