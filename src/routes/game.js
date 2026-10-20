const express = require('express');
const router = express.Router();
const { requireAuth, optionalAuth } = require('../middleware/Auth2');
const { placeBet, getRecentResults, getConfig, createRound, getCurrentRound } = require('../services/gameEngine');
const db = require('../utils/db'); // FIXED
const { generateId } = require('../utils/helpers');
const rateLimit = require('express-rate-limit');

const betLimiter = rateLimit({ windowMs: 10 * 1000, max: 10, message: { error: 'Too many bets, slow down' } });

router.get('/round/current', optionalAuth, async (req, res) => {
  try {
    const gameType = (req.query.gameType || 'COLOR').toUpperCase();
    const durationSec = req.query.duration ? parseInt(req.query.duration, 10) : 60;
    
    // FIXED: Use getCurrentRound from gameEngine, not roundWorker
    let round = await getCurrentRound(gameType, durationSec);

    if (!round) {
      await createRound(gameType, durationSec);
      round = await getCurrentRound(gameType, durationSec);
    }

    if (!round) return res.status(404).json({ error: 'No active round' });

    let myBets = [];
    if (req.user) {
      // FIXED: await db.all instead of db.prepare
      myBets = await db.all(`SELECT id, selection, amount, status, potential_payout FROM bets WHERE round_id = ? AND user_id = ?`, [round.id, req.user.id]);
    }

    res.json({ round, myBets, config: await getConfig() });
  } catch (err) {
    console.error('[game/round]', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/results', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 50);
    const results = await getRecentResults(limit);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/bet', requireAuth, betLimiter, async (req, res) => {
  try {
    const { roundId, gameType, selection, amount, idempotencyKey } = req.body;
    if (!roundId || !gameType || !selection || amount == null) return res.status(400).json({ error: 'Missing fields' });

    const result = await placeBet({
      userId: req.user.id, roundId, gameType: gameType.toUpperCase(),
      selection: String(selection).toUpperCase(), amount,
      idempotencyKey: idempotencyKey || generateId()
    });

    const user = await db.get('SELECT balance FROM users WHERE id = ?', [req.user.id]);
    res.json({ success: true, betId: result.betId, balance: user.balance, potentialPayout: result.potentialPayout });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/my-bets', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
    // FIXED: Line 89 crash was here. Changed to await db.all
    const bets = await db.all(`
      SELECT b.*, r.period_id, r.winning_colour, r.winning_number
      FROM bets b JOIN rounds r ON r.id = b.round_id
      WHERE b.user_id = ? ORDER BY b.created_at DESC LIMIT ?
    `, [req.user.id, limit]);
    res.json(bets);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
