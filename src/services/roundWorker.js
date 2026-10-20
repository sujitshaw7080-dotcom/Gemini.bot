const db = require('../utils/db');
const { createRound, getCurrentRound, lockRound, settleRound } = require('./gameEngine');
const { randomSeed } = require('../utils/helpers');

const DURATIONS = [30, 60, 120, 180, 240, 300];
const GAME_TYPES = ['COLOR', 'NUMBER', 'BIGSMALL'];

let io = null;
let timer = null;

function setSocketIO(socketIo) {
  io = socketIo;
}

function broadcast(event, payload) {
  try { if (io) io.emit(event, payload); } catch (_) {}
}

async function tickLane(gameType, durationSec) {
  try {
    let round = await getCurrentRound(gameType, durationSec);
    const now = Date.now();

    if (!round) {
      await createRound(gameType, durationSec);
      return;
    }

    const locksAt = new Date(round.locks_at).getTime();
    const settlesAt = new Date(round.settles_at).getTime();

    if (round.status === 'OPEN' && now >= locksAt) {
      await lockRound(round.id);
      broadcast('round:locked', { id: round.id, gameType, durationSec });
    }

    if (round.status !== 'SETTLED' && now >= settlesAt) {
      const seed = randomSeed();
      const result = await settleRound(round.id, seed);
      broadcast('round:settled', { id: round.id, gameType, durationSec, result });
      await createRound(gameType, durationSec);
    }
  } catch (e) {
    console.error('[worker]', gameType, durationSec, e.message);
  }
}

async function tickAll() {
  for (const gt of GAME_TYPES) {
    for (const d of DURATIONS) {
      await tickLane(gt, d);
    }
  }
}

function startWorker() {
  if (timer) return;
  console.log('[worker] started lanes', GAME_TYPES.join(','), DURATIONS.join('/'));
  tickAll().catch((e) => console.error(e));
  timer = setInterval(() => {
    tickAll().catch((e) => console.error(e));
  }, 1000);
}

function getLiveRoundState() {
  return { durations: DURATIONS, gameTypes: GAME_TYPES };
}

module.exports = { startWorker, setSocketIO, getLiveRoundState, broadcast, DURATIONS };
