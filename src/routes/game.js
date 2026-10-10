const express = require('express');
const router = express.Router();
const { requireAuth, optionalAuth } = require('../middleware/Auth2');
const { placeBet, getRecentResults, getConfig } = require('../services/gameEngine');
const { getLiveRoundState } = require('../services/roundWorker');
const db = require('../utils/db');
const { generateId } = require('../utils/helpers');
const rateLimit = require('express-rate-limit');

const betLimiter = rateLimit({
  windowMs: 10 * 1000,
  max: 5,
  message: { error: 'Too many bets, slow down' }
});

// GET current round state
router.get('/round/current', optionalAuth, (req, res) => {
  const gameType = (req.query.gameType || 'COLOR').toUpperCase();
  const durationSec = req.query.duration ? parseInt(req.query.duration, 10) : 60;
  let round = getLiveRoundState(gameType, durationSec);

  // Auto-bootstrap a live round if worker has not created one yet
  if (!round) {
    try {
      const { createRound } = require('../services/gameEngine');
      createRound(gameType, durationSec);
      round = getLiveRoundState(gameType, durationSec);
    } catch (e) {
      console.error('[game] auto-create round failed:', e.message);
    }
  }

  if (!round) return res.status(404).json({ error: 'No active round' });

  let myBets = [];
  if (req.user) {
    try {
      myBets = db.prepare(`
        SELECT id, selection, amount, status, potential_payout
        FROM bets WHERE round_id = ? AND user_id = ?
      `).all(round.id, req.user.id);
    } catch (_) {}
  }

  res.json({ round, myBets, config: getConfig() });
});

// GET recent results
router.get('/results', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '20', 10), 50);
  res.json(getRecentResults(limit));
});

// POST place bet
router.post('/bet', requireAuth, betLimiter, (req, res) => {
  try {
    const { roundId, gameType, selection, amount, idempotencyKey } = req.body;

    if (!roundId || !gameType || !selection || amount == null) {
      return res.status(400).json({ error: 'Missing fields' });
    }

    const result = placeBet({
      userId: req.user.id,
      roundId,
      gameType: gameType.toUpperCase(),
      selection: String(selection).toUpperCase(),
      amount,
      idempotencyKey: idempotencyKey || generateId()
    });

    // Refresh user balance
    const user = db.prepare('SELECT balance FROM users WHERE id = ?').get(req.user.id);

    res.json({
      success: true,
      betId: result.betId,
      balance: user.balance,
      potentialPayout: result.potentialPayout
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET my bets history
router.get('/my-bets', requireAuth, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
  const bets = db.prepare(`
    SELECT b.*, r.period_id, r.winning_colour, r.winning_number
    FROM bets b
    JOIN rounds r ON r.id = b.round_id
    WHERE b.user_id = ?
    ORDER BY b.created_at DESC
    LIMIT ?
  `).all(req.user.id, limit);
  res.json(bets);
});

module.exports = router;
