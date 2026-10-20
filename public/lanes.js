/**
 * lanes.js — Isolated round lanes for Colour / Number / BigSmall
 *
 * Key = `${gameType}:${durationSec}` e.g. COLOR:30, BIGSMALL:60, NUMBER:120
 * Each lane holds its own round, selection, and myBet.
 * Betting on COLOR:30 NEVER blocks BIGSMALL:30 (different gameType → different round row).
 */
(function (global) {
  'use strict';

  const lanes = new Map();

  function key(gameType, durationSec) {
    const gt = String(gameType || 'COLOR').toUpperCase();
    const d = Number(durationSec) || 60;
    return gt + ':' + d;
  }

  function ensure(gameType, durationSec) {
    const k = key(gameType, durationSec);
    if (!lanes.has(k)) {
      lanes.set(k, {
        key: k,
        gameType: String(gameType || 'COLOR').toUpperCase(),
        durationSec: Number(durationSec) || 60,
        round: null,
        selected: null,
        myBet: null,
        config: null
      });
    }
    return lanes.get(k);
  }

  const Lanes = {
    key: key,

    get: function (gameType, durationSec) {
      return ensure(gameType, durationSec);
    },

    /** Active lane follows app state.mode + state.duration */
    active: function () {
      const gt = (global.state && state.mode) ? state.mode : 'COLOR';
      const d = (global.state && state.duration) ? state.duration : 60;
      return ensure(gt, d);
    },

    setSelection: function (gameType, durationSec, selection) {
      const lane = ensure(gameType, durationSec);
      lane.selected = selection;
      return lane;
    },

    /**
     * Poll server for THIS lane only.
     * gameType must match backend rounds.game_type (COLOR | NUMBER | BIGSMALL)
     */
    poll: async function (gameType, durationSec) {
      const lane = ensure(gameType, durationSec);
      const gt = lane.gameType;
      const dur = lane.durationSec;
      try {
        const res = await fetch(
          '/api/game/round/current?gameType=' + encodeURIComponent(gt) + '&duration=' + dur,
          { credentials: 'include' }
        );
        if (!res.ok) {
          console.warn('[Lanes] poll HTTP', res.status, lane.key);
          return lane;
        }
        const data = await res.json();
        lane.round = data.round || null;
        lane.config = data.config || lane.config;
        lane.myBet = (data.myBets && data.myBets[0]) || null;
        console.log('[Lanes] poll', lane.key, lane.round && (lane.round.period_id || lane.round.periodId), lane.round && lane.round.status);
        return lane;
      } catch (e) {
        console.warn('[Lanes] poll error', lane.key, e.message);
        return lane;
      }
    },

    /** Debug: list all hydrated lanes */
    debug: function () {
      const out = [];
      lanes.forEach(function (v, k) {
        out.push({
          key: k,
          period: v.round && (v.round.period_id || v.round.periodId),
          status: v.round && v.round.status,
          selected: v.selected
        });
      });
      return out;
    }
  };

  global.Lanes = Lanes;
})(typeof window !== 'undefined' ? window : globalThis);
