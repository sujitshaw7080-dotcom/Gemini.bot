const { createRound, getCurrentRound, lockRound, settleRound, getConfig } = require('./gameEngine');
const { randomSeed } = require('../utils/helpers');

// Keep seeds in memory until settle (for reveal)
const seedStore = new Map(); // roundId -> seed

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

  // Ensure we always have an open round for both game types
  ensureRounds();

  // Tick every second
  setInterval(tick, 1000);
}

function ensureRounds() {
  for (const gameType of ['COLOR', 'NUMBER']) {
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

function tick() {
  const now = Date.now();

  for (const gameType of ['COLOR', 'NUMBER']) {
    const round = getCurrentRound(gameType);
    if (!round) {
      ensureRounds();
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
      const result = settleRound(round.id, seed);
      seedStore.delete(round.id);

      console.log(`[Worker] Settled ${round.period_id}`, result);
      broadcast('round:settled', {
        periodId: round.period_id,
        gameType,
        winningColour: result?.winningColour || null,
        winningNumber: result?.winningNumber || null,
        status: result?.status
      });

      // Create next round immediately
      const newSeed = randomSeed();
      const next = createRound(gameType);
      seedStore.set(next.id, newSeed);
      broadcast('round:new', sanitizeRound({ ...next, seed: undefined }));
    }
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
    seedHash: r.seedHash || r.seed_hash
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
