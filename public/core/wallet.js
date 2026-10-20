/**
 * wallet.js — Single Source of Truth for user balance (Vanilla JS)
 * All games MUST use Wallet.get() / Wallet.refresh() / Wallet.applyServerBalance()
 * Never keep a parallel balance variable in games.js
 */
(function (global) {
  'use strict';

  const listeners = new Set();
  let balance = 0;
  let ready = false;

  function notify() {
    listeners.forEach(function (fn) {
      try { fn(balance); } catch (e) { console.warn('[Wallet] listener', e); }
    });
    // Mirror into legacy app state if present
    try {
      if (global.state && global.state.user) global.state.user.balance = balance;
    } catch (_) {}
    // DOM header / wallet / profile
    const ids = ['balance-value', 'wallet-balance', 'profile-balance'];
    ids.forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.textContent = '₹' + balance.toFixed(2);
    });
  }

  const Wallet = {
    /** Current balance (rupees, number) */
    get: function () { return balance; },

    isReady: function () { return ready; },

    /**
     * Apply balance returned by server (auth, bet, deposit, withdraw).
     * This is the ONLY way mini-games and Colour should update money.
     */
    applyServerBalance: function (n) {
      const v = Number(n);
      if (!isFinite(v) || v < 0) {
        console.warn('[Wallet] ignore invalid balance', n);
        return balance;
      }
      balance = Math.round(v * 100) / 100;
      ready = true;
      notify();
      console.log('[Wallet] set', balance);
      return balance;
    },

    /** Subscribe to balance changes. Returns unsubscribe fn. */
    subscribe: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.add(fn);
      try { fn(balance); } catch (_) {}
      return function () { listeners.delete(fn); };
    },

    /** Fetch latest balance from backend SSOT */
    refresh: async function () {
      try {
        const res = await fetch('/api/wallet/balance', { credentials: 'include' });
        if (!res.ok) throw new Error('balance HTTP ' + res.status);
        const data = await res.json();
        if (data && data.balance != null) return Wallet.applyServerBalance(data.balance);
      } catch (e) {
        console.warn('[Wallet] refresh failed', e.message);
      }
      return balance;
    },

    /**
     * Can we afford `amount` rupees?
     * If Wallet never hydrated, force refresh once.
     */
    canAfford: async function (amount) {
      const need = Number(amount) || 0;
      if (!ready) await Wallet.refresh();
      return balance >= need;
    }
  };

  // Legacy alias used across older app.js
  global.updateBalance = function (v) {
    return Wallet.applyServerBalance(v);
  };

  global.Wallet = Wallet;
})(typeof window !== 'undefined' ? window : globalThis);
