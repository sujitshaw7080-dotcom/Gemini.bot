const { createRound, getCurrentRound, lockRound, settleRound, getConfig } = require('./gameEngine');
const { randomSeed, nowISO, generateId } = require('../utils/helpers');
const db = require('../utils/db');

const GAME_TYPES = ['COLOR', 'NUMBER', 'BIGSMALL'];
const seedStore = new Map();
const pendingNextRound = new Map();

let io = null;
let running = false;

function setSocketIO(socketIo) { io = socketIo; }
function broadcast(event, data) { if (io) io.emit(event, data); }

function startWorker() {
  if (running) return;
  running = true;
  console.log('[Worker] Round worker started');

  try {
    // Timings + payouts for new modes
    const cfg = getConfig();
    if (cfg && (cfg.betting_window_sec >= 45 || cfg.round_duration_sec >= 60)) {
      db.prepare(`
        UPDATE game_config SET
          betting_window_sec = 30,
          round_duration_sec = 35,
          updated_at = datetime('now')
        WHERE id = 'default'
      `).run();
      console.log('[Worker] Timings → bet 30s, round 35s + 5s break');
    }
    // Ensure violet / bigsmall payout columns if missing
    try { db.exec(`ALTER TABLE game_config ADD COLUMN violet_payout REAL DEFAULT 4.5`); } catch (_) {}
    try { db.exec(`ALTER TABLE game_config ADD COLUMN bigsmall_payout REAL DEFAULT 1.95`); } catch (_) {}
  } catch (e) {
    console.error('[Worker] config init:', e.message);
  }

  ensureRounds();
  recoverOverdueRounds();
  recoverOrphanBets();
  setInterval(tick, 1000);
}

function ensureRounds() {
  for (const gameType of GAME_TYPES) {
    if (pendingNextRound.has(gameType)) continue;
    if (!getCurrentRound(gameType)) {
      const seed = randomSeed();
      const round = createRound(gameType);
      seedStore.set(round.id, seed);
      console.log(`[Worker] Created ${gameType} ${round.periodId}`);
      broadcast('round:new', sanitizeRound(round));
    }
  }
}

function recoverOverdueRounds() {
  const nowIso = new Date().toISOString();
  const overdue = db.prepare(`
    SELECT * FROM rounds
    WHERE status IN ('OPEN', 'LOCKED') AND settles_at <= ?
    ORDER BY settles_at ASC LIMIT 30
  `).all(nowIso);

  for (const round of overdue) {
    try {
      const seed = seedStore.get(round.id) || randomSeed();
      const result = settleRound(round.id, seed);
      seedStore.delete(round.id);
      console.log(`[Worker] Recovered ${round.period_id}`, result);
      broadcast('round:settled', {
        periodId: round.period_id,
        gameType: round.game_type,
        winningColour: result?.winningColour || null,
        winningNumber: result?.winningNumber || null,
        status: result?.status
      });
    } catch (e) {
      console.error(`[Worker] recover ${round.period_id}:`, e.message);
    }
  }
}

function recoverOrphanBets() {
  try {
    const orphans = db.prepare(`
      SELECT b.*, r.winning_colour, r.winning_number, r.game_type, r.status as round_status
      FROM bets b JOIN rounds r ON r.id = b.round_id
      WHERE b.status = 'PENDING' AND r.status IN ('SETTLED', 'CANCELLED')
      LIMIT 100
    `).all();
    if (!orphans.length) return;

    db.transaction(() => {
      for (const bet of orphans) {
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(bet.user_id);
        if (!user) {
          db.prepare(`UPDATE bets SET status='LOST', payout_amount=0, settled_at=? WHERE id=?`).run(nowISO(), bet.id);
          continue;
        }
        if (bet.round_status === 'CANCELLED' || bet.winning_colour === 'REFUND' || bet.winning_number === 'REFUND') {
          const nb = +(user.balance + bet.amount).toFixed(2);
          db.prepare('UPDATE users SET balance=? WHERE id=?').run(nb, user.id);
          db.prepare(`UPDATE bets SET status='REFUNDED', payout_amount=?, settled_at=? WHERE id=?`).run(bet.amount, nowISO(), bet.id);
          db.prepare(`INSERT INTO transactions (id,user_id,type,amount,balance_after,ref_id,idempotency_key) VALUES (?,?,?,?,?,?,?)`)
            .run(generateId(), user.id, 'REFUND', bet.amount, nb, bet.id, 'orphan-rf-' + bet.id);
        } else {
          const won =
            (bet.game_type === 'COLOR' && bet.selection === bet.winning_colour) ||
            (bet.game_type === 'BIGSMALL' && bet.selection === bet.winning_colour) ||
            (bet.game_type === 'NUMBER' && String(bet.selection) === String(bet.winning_number));
          if (won) {
            const payout = bet.potential_payout;
            const nb = +(user.balance + payout).toFixed(2);
            db.prepare('UPDATE users SET balance=? WHERE id=?').run(nb, user.id);
            db.prepare(`UPDATE bets SET status='WON', payout_amount=?, settled_at=? WHERE id=?`).run(payout, nowISO(), bet.id);
            db.prepare(`INSERT INTO transactions (id,user_id,type,amount,balance_after,ref_id,idempotency_key) VALUES (?,?,?,?,?,?,?)`)
              .run(generateId(), user.id, 'PAYOUT', payout, nb, bet.id, 'orphan-po-' + bet.id);
          } else {
            db.prepare(`UPDATE bets SET status='LOST', payout_amount=0, settled_at=? WHERE id=?`).run(nowISO(), bet.id);
          }
        }
      }
    })();
    console.log(`[Worker] Recovered ${orphans.length} orphan bets`);
  } catch (e) {
    console.error('[Worker] orphan recovery:', e.message);
  }
}

function tick() {
  const now = Date.now();

  for (const [gameType, readyAt] of pendingNextRound.entries()) {
    if (now >= readyAt) {
      pendingNextRound.delete(gameType);
      try {
        const newSeed = randomSeed();
        const next = createRound(gameType);
        seedStore.set(next.id, newSeed);
        broadcast('round:new', sanitizeRound(next));
        console.log(`[Worker] Next ${gameType} ${next.periodId}`);
      } catch (e) {
        console.error('[Worker] create after break:', e.message);
      }
    }
  }

  for (const gameType of GAME_TYPES) {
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
        broadcast('round:locked', { periodId: round.period_id, gameType });
      }

      if ((round.status === 'OPEN' || round.status === 'LOCKED') && now >= settlesAt) {
        const seed = seedStore.get(round.id) || randomSeed();
        let result;
        try {
          result = settleRound(round.id, seed);
        } catch (e) {
          console.error(`[Worker] settle ${round.period_id}:`, e.message);
          continue;
        }
        seedStore.delete(round.id);
        broadcast('round:settled', {
          periodId: round.period_id,
          gameType,
          winningColour: result?.winningColour || null,
          winningNumber: result?.winningNumber || null,
          status: result?.status
        });
        pendingNextRound.set(gameType, now + 5000);
      }
    } catch (e) {
      console.error(`[Worker] tick ${gameType}:`, e.message);
    }
  }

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
    totalViolet: r.totalViolet ?? r.total_violet,
    totalBig: r.totalBig ?? r.total_big,
    totalSmall: r.totalSmall ?? r.total_small,
    totalPerNumber: r.totalPerNumber || r.total_per_number,
    seedHash: r.seedHash || r.seed_hash,
    winningColour: r.winningColour || r.winning_colour || null,
    winningNumber: r.winningNumber || r.winning_number || null
  };
}

function getLiveRoundState(gameType) {
  const round = getCurrentRound(gameType);
  return round ? sanitizeRound(round) : null;
}

module.exports = { startWorker, setSocketIO, getLiveRoundState, broadcast };
