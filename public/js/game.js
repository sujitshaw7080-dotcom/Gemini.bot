const express = require('express');
const router = express.Router();
const db = require('../utils/db');
const { placeBet, getRecentResults, getConfig, createRound, getCurrentRound } = require('../services/gameEngine');
const { generateId } = require('../utils/helpers');

// Optional auth middleware names may differ in your project
let requireAuth, optionalAuth, betLimiter;
try {
  ({ requireAuth, optionalAuth } = require('../middleware/Auth2'));
} catch (_) {
  requireAuth = (req, _res, next) => next();
  optionalAuth = (req, _res, next) => next();
}
try {
  betLimiter = require('../middleware/rateLimit');
} catch (_) {
  betLimiter = (req, _res, next) => next();
}

router.get('/round/current', optionalAuth, async (req, res) => {
  try {
    const gameType = String(req.query.gameType || 'COLOR').toUpperCase();
    const durationSec = req.query.duration ? Number(req.query.duration) : null;
    let round = await getCurrentRound(gameType, durationSec);
    if (!round) {
      await createRound(gameType, durationSec || 60);
      round = await getCurrentRound(gameType, durationSec);
    }
    const config = await getConfig();
    let myBets = [];
    if (req.user && req.user.id && round) {
      myBets = await db.all(
        `SELECT * FROM bets WHERE round_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 5`,
        [round.id, req.user.id]
      );
    }
    res.json({ round, config, myBets });
  } catch (err) {
    console.error('[game/round]', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/results', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 50);
    const results = await getRecentResults(limit);
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/bet', requireAuth, betLimiter, async (req, res) => {
  try {
    const { roundId, gameType, selection, amount, idempotencyKey } = req.body;
    if (!roundId || !gameType || selection == null || amount == null) {
      return res.status(400).json({ error: 'Missing fields' });
    }
    const result = await placeBet({
      userId: req.user.id,
      roundId,
      gameType: String(gameType).toUpperCase(),
      selection: String(selection).toUpperCase(),
      amount,
      idempotencyKey: idempotencyKey || generateId()
    });
    const user = await db.get('SELECT balance FROM users WHERE id = ?', [req.user.id]);
    res.json({
      success: true,
      betId: result.betId,
      balance: user ? user.balance : result.newBalance,
      potentialPayout: result.potentialPayout
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/my-bets', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
    const bets = await db.all(
      `SELECT b.*, r.period_id, r.winning_colour, r.winning_number
       FROM bets b
       LEFT JOIN rounds r ON r.id = b.round_id
       WHERE b.user_id = ?
       ORDER BY b.created_at DESC
       LIMIT ?`,
      [req.user.id, limit]
    );
    res.json({ bets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
