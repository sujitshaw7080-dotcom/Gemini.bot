/**
 * Mini-games — isolated state per game. Shared only: wallet via updateBalance.
 * Colour Trading stays in app.js (do not break).
 */
(function () {
  'use strict';

  function randHex(n) {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  }
  async function sha256Hex(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
  }
  function getBal() {
    // SSOT: Wallet singleton first, then legacy state.user.balance
    try {
      if (window.Wallet && typeof Wallet.get === 'function') return Wallet.get();
    } catch (_) {}
    try {
      if (window.state && state.user && typeof state.user.balance === 'number') return state.user.balance;
    } catch (_) {}
    return 0;
  }
  function setBal(v) {
    if (window.Wallet && typeof Wallet.applyServerBalance === 'function') {
      Wallet.applyServerBalance(v);
      return;
    }
    if (typeof window.updateBalance === 'function') window.updateBalance(v);
    else if (window.state && state.user) state.user.balance = v;
  }
  function toast(msg) {
    if (typeof window.toast === 'function') window.toast(msg);
    else if (typeof window.showToast === 'function') window.showToast(msg);
    else console.log('[games]', msg);
  }
  /**
   * Optimistic debit for mock instant games.
   * Always hydrate Wallet first so we never read stale 0 after Colour shows ₹20k.
   */
  async function ensureBal() {
    if (window.Wallet && !Wallet.isReady()) {
      await Wallet.refresh();
    } else if (window.Wallet && Wallet.get() === 0 && window.state?.user?.balance > 0) {
      Wallet.applyServerBalance(state.user.balance);
    }
  }
  function debit(amt) {
    // Sync hydrate from header state if Wallet is 0 but UI shows money
    try {
      if (window.Wallet && Wallet.get() === 0 && state?.user?.balance > 0) {
        Wallet.applyServerBalance(state.user.balance);
      }
    } catch (_) {}
    const bal = getBal();
    if (bal < amt) {
      toast('Insufficient balance — deposit first (₹' + bal.toFixed(0) + ' available)');
      console.log('[bet] blocked insufficient', { bal, amt, walletReady: window.Wallet && Wallet.isReady() });
      // Try one refresh then retry message
      if (window.Wallet) Wallet.refresh();
      return false;
    }
    setBal(+(bal - amt).toFixed(2));
    return true;
  }
  function credit(amt) { setBal(+(getBal() + amt).toFixed(2)); }
  async function pf(ss, cs, n) { return sha256Hex(ss + ':' + cs + ':' + n); }
  function unit(hex, s) {
    const slice = hex.slice(s, s + 8);
    const v = parseInt(slice, 16);
    if (!isFinite(v)) return Math.random();
    return v / 0xffffffff;
  }
  function pushChip(stripId, text, cls) {
    const strip = document.getElementById(stripId);
    if (!strip) return;
    const s = document.createElement('span');
    s.className = 'last-chip ' + (cls || '');
    s.textContent = text;
    strip.insertBefore(s, strip.firstChild);
    while (strip.children.length > 24) strip.removeChild(strip.lastChild);
  }
  function pushHist(id, text, win) {
    const el = document.getElementById(id);
    if (!el) return;
    const row = document.createElement('div');
    row.className = 'mg-hist-row' + (win ? ' win' : ' lose');
    row.textContent = text;
    el.insertBefore(row, el.firstChild);
    while (el.children.length > 8) el.removeChild(el.lastChild);
  }

  const MINI = ['aviator', 'mines', 'dice', 'wheel', 'dragontiger', 'andarbahar', 'plinko', 'limbo'];
  const CLASSIC = ['colour', 'numbers', 'bigsmall'];
  const TITLES = { colour: 'Colour Trading', numbers: 'Number Betting', bigsmall: 'Big / Small' };

  function openGame(name) {
    const isClassic = CLASSIC.includes(name);
    const isMini = MINI.includes(name);
    if (!isClassic && !isMini) return;

    const classicPanel = document.getElementById('colour-predict-panel');
    if (classicPanel) classicPanel.classList.toggle('hidden', !isClassic);

    MINI.forEach(p => {
      const el = document.getElementById(p + '-panel');
      if (el) el.classList.toggle('hidden', p !== name);
    });

    if (isClassic) {
      document.querySelectorAll('.classic-market').forEach(sec => {
        sec.classList.toggle('hidden', sec.dataset.classic !== name);
      });
      const title = document.getElementById('classic-mode-title');
      if (title) title.textContent = TITLES[name] || 'Colour Trading';
      try {
        if (window.state) {
          // Map lobby card → backend gameType (isolated lanes)
          const modeMap = { colour: 'COLOR', numbers: 'NUMBER', bigsmall: 'BIGSMALL' };
          state.mode = modeMap[name] || 'COLOR';
          state.selected = null;
          document.querySelectorAll('.bet-btn-new, .bs-btn, .number-ball').forEach(b => b.classList.remove('selected'));
          const place = document.getElementById('place-bet-btn');
          if (place) place.disabled = true;
          // Poll THIS lane only — Colour:30 does not share round with BigSmall:30
          if (typeof pollRound === 'function') pollRound();
          console.log('[openGame] classic lane', state.mode, state.duration);
        }
      } catch (_) {}
    }

    document.querySelectorAll('.game-card[data-open-game]').forEach(b => {
      b.classList.toggle('active', b.dataset.openGame === name);
    });
    console.log('[openGame]', name);
  }

  /* ───── AVIATOR ───── */
  const av = { amount: 100, running: false, mult: 1, crashAt: 0, raf: null, betActive: false, cashed: false, nonce: 0, autoCash: 0 };
  function crashFromHash(hex) {
    const h = parseInt(hex.slice(0, 8), 16) || 1;
    if (h % 33 === 0) return 1.0;
    const x = Math.min(0.99, h / Math.pow(2, 32));
    return Math.max(1, Math.min(Math.floor(97 / (1 - x)) / 100, 1000));
  }
  function avResetGraph() {
    const path = document.getElementById('av-curve');
    if (path) path.setAttribute('d', 'M 20 140');
    const plane = document.getElementById('av-plane');
    if (plane) { plane.setAttribute('transform', 'translate(8,130)'); plane.style.opacity = '1'; }
    document.getElementById('av-crashed-label')?.classList.add('hidden');
  }
  function avDrawPlane(mult) {
    const path = document.getElementById('av-curve');
    const plane = document.getElementById('av-plane');
    if (!path) return;
    const W = 320, H = 160;
    const maxM = Math.max(2, mult * 1.15, av.crashAt || 2);
    const x = Math.min(W - 20, 20 + (Math.log(Math.max(mult, 1.01)) / Math.log(maxM)) * (W - 40));
    const y = H - 20 - ((mult - 1) / (maxM - 1 || 1)) * (H - 40);
    const d = path.getAttribute('d') || 'M 20 140';
    path.setAttribute('d', d + ' L ' + x.toFixed(1) + ' ' + y.toFixed(1));
    if (plane) plane.setAttribute('transform', 'translate(' + (x - 12) + ',' + (y - 10) + ')');
  }
  async function avStart() {
    if (av.running) return;
    if (!debit(av.amount)) return;
    av.running = true; av.cashed = false; av.betActive = true; av.mult = 1; av.nonce++;
    avResetGraph();
    const hash = await pf(randHex(16), randHex(8), av.nonce);
    av.crashAt = crashFromHash(hash);
    console.log('[aviator] start', { amount: av.amount, crashAt: av.crashAt });
    document.getElementById('aviator-bet-btn')?.classList.add('hidden');
    const cash = document.getElementById('aviator-cashout-btn');
    if (cash) { cash.classList.remove('hidden'); cash.disabled = false; cash.textContent = 'Cash Out 1.00x'; }
    const st = document.getElementById('aviator-status');
    if (st) { st.textContent = 'In flight'; st.classList.remove('crashed'); }
    const start = performance.now();
    const tick = (now) => {
      if (!av.running) return;
      const t = (now - start) / 1000;
      av.mult = Math.min(av.crashAt, 1 + Math.pow(t, 1.5) * 0.4);
      const mel = document.getElementById('aviator-mult');
      if (mel) {
        mel.textContent = av.mult.toFixed(2) + 'x';
        mel.className = 'av-mult-display' + (av.mult >= 10 ? ' blaze' : av.mult >= 2 ? ' hot' : '');
      }
      avDrawPlane(av.mult);
      if (cash && av.betActive && !av.cashed) cash.textContent = 'Cash Out ' + av.mult.toFixed(2) + 'x';
      if (av.autoCash > 1 && av.mult >= av.autoCash && av.betActive && !av.cashed) avCashout();
      if (av.mult >= av.crashAt - 0.0001) { avCrash(); return; }
      av.raf = requestAnimationFrame(tick);
    };
    av.raf = requestAnimationFrame(tick);
  }
  function avCashout() {
    if (!av.running || !av.betActive || av.cashed) return;
    av.cashed = true; av.betActive = false;
    const win = +(av.amount * av.mult).toFixed(2);
    credit(win);
    console.log('[aviator] cashout', { mult: av.mult, win });
    document.getElementById('aviator-status').textContent = 'Cashed ' + av.mult.toFixed(2) + 'x · +₹' + win.toFixed(2);
    document.getElementById('aviator-cashout-btn').disabled = true;
    pushHist('aviator-history', '+₹' + win.toFixed(0) + ' @ ' + av.mult.toFixed(2) + 'x', true);
  }
  function avCrash() {
    av.running = false;
    if (av.raf) cancelAnimationFrame(av.raf);
    const mel = document.getElementById('aviator-mult');
    if (mel) { mel.textContent = av.crashAt.toFixed(2) + 'x'; mel.className = 'av-mult-display crashed'; }
    document.getElementById('aviator-status').textContent = 'Flew away @ ' + av.crashAt.toFixed(2) + 'x';
    document.getElementById('aviator-status')?.classList.add('crashed');
    document.getElementById('av-crashed-label')?.classList.remove('hidden');
    const plane = document.getElementById('av-plane');
    if (plane) plane.style.opacity = '0.35';
    pushChip('av-last-strip', av.crashAt.toFixed(2) + 'x', av.crashAt >= 10 ? 'pink' : av.crashAt >= 2 ? 'purple' : 'muted');
    if (av.betActive && !av.cashed) {
      console.log('[aviator] lost', av.amount);
      pushHist('aviator-history', '−₹' + av.amount + ' @ ' + av.crashAt.toFixed(2) + 'x', false);
    }
    document.getElementById('aviator-bet-btn')?.classList.remove('hidden');
    document.getElementById('aviator-cashout-btn')?.classList.add('hidden');
    const b = document.getElementById('aviator-bet-btn');
    if (b) b.textContent = 'Bet ₹' + av.amount;
  }

  /* ───── MINES ───── */
  const GRID = 25;
  const mn = { amount: 100, mines: 5, active: false, positions: [], revealed: new Set(), nonce: 0 };
  function minesFromHash(hex, count) {
    const set = new Set();
    let i = 0;
    while (set.size < count && i < 100) {
      set.add(parseInt(hex.slice((i * 2) % 56, (i * 2) % 56 + 4) || '0', 16) % GRID);
      i++;
    }
    let j = 0;
    while (set.size < count) set.add(j++ % GRID);
    return Array.from(set).slice(0, count);
  }
  function minesMult(mines, revealed) {
    let mult = 1;
    for (let r = 0; r < revealed; r++) mult *= (GRID - r) / Math.max(1, GRID - mines - r);
    return Math.max(1.01, Math.floor(mult * 0.97 * 100) / 100);
  }
  function gemSVG() {
    return '<svg viewBox="0 0 32 32" width="22" height="22"><defs><linearGradient id="g' + Math.random().toString(36).slice(2,6) + '" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#C4B5FD"/><stop offset="1" stop-color="#7C3AED"/></linearGradient></defs><path fill="#A78BFA" d="M16 2 L28 12 L16 30 L4 12 Z"/><path fill="rgba(255,255,255,0.35)" d="M16 2 L20 12 L16 14 L12 12 Z"/></svg>';
  }
  function bombSVG() {
    return '<svg viewBox="0 0 32 32" width="22" height="22"><circle cx="16" cy="18" r="10" fill="#EF4444"/><rect x="14" y="4" width="4" height="6" rx="1" fill="#94A3B8"/><path d="M18 6 Q24 2 26 8" stroke="#FBBF24" stroke-width="2" fill="none"/></svg>';
  }
  function mnBuildGrid() {
    const grid = document.getElementById('mines-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (let i = 0; i < GRID; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mines-tile';
      b.dataset.idx = String(i);
      b.addEventListener('click', () => mnReveal(i));
      grid.appendChild(b);
    }
  }
  function mnUpdateNext() {
    const el = document.getElementById('mines-next-mult');
    if (el) el.textContent = minesMult(mn.mines, mn.revealed.size + (mn.active ? 1 : 0)).toFixed(2) + 'x';
    const cash = document.getElementById('mines-cashout-btn');
    if (cash && mn.active && mn.revealed.size > 0) {
      cash.textContent = 'Cash Out ' + minesMult(mn.mines, mn.revealed.size).toFixed(2) + 'x';
      cash.disabled = false;
    }
  }
  async function mnStart() {
    if (mn.active) return;
    if (!debit(mn.amount)) return;
    mn.mines = parseInt(document.getElementById('mines-count')?.value || '5', 10);
    mn.nonce++; mn.revealed = new Set(); mn.active = true;
    const hash = await pf(randHex(16), randHex(8), mn.nonce);
    mn.positions = minesFromHash(hash, mn.mines);
    console.log('[mines] start', { mines: mn.mines, positions: mn.positions });
    mnBuildGrid();
    document.getElementById('mines-start-btn')?.classList.add('hidden');
    const cash = document.getElementById('mines-cashout-btn');
    if (cash) { cash.classList.remove('hidden'); cash.disabled = true; cash.textContent = 'Cash Out'; }
    mnUpdateNext();
  }
  function mnReveal(idx) {
    if (!mn.active || mn.revealed.has(idx)) return;
    const cell = document.querySelector('.mines-tile[data-idx="' + idx + '"]');
    if (!cell) return;
    cell.classList.add('flip');
    if (mn.positions.includes(idx)) {
      mn.active = false;
      setTimeout(() => {
        cell.classList.add('is-mine');
        cell.innerHTML = '<span class="mines-ico">' + bombSVG() + '</span>';
        mn.positions.forEach(p => {
          const c = document.querySelector('.mines-tile[data-idx="' + p + '"]');
          if (c && p !== idx) {
            c.classList.add('is-mine', 'dim');
            c.innerHTML = '<span class="mines-ico">' + bombSVG() + '</span>';
          }
        });
      }, 120);
      console.log('[mines] boom', idx);
      document.getElementById('mines-start-btn')?.classList.remove('hidden');
      document.getElementById('mines-cashout-btn')?.classList.add('hidden');
      const sb = document.getElementById('mines-start-btn');
      if (sb) sb.textContent = 'Bet ₹' + mn.amount;
      pushHist('mines-history', '−₹' + mn.amount, false);
      pushChip('mn-last-strip', 'BOOM', 'muted');
      return;
    }
    mn.revealed.add(idx);
    setTimeout(() => {
      cell.classList.add('is-safe');
      cell.innerHTML = '<span class="mines-ico">' + gemSVG() + '</span>';
    }, 120);
    mnUpdateNext();
    if (GRID - mn.mines - mn.revealed.size <= 0) mnCashout();
  }
  function mnCashout() {
    if (!mn.active || mn.revealed.size === 0) return;
    const mult = minesMult(mn.mines, mn.revealed.size);
    const win = +(mn.amount * mult).toFixed(2);
    credit(win); mn.active = false;
    console.log('[mines] cashout', { mult, win });
    mn.positions.forEach(p => {
      const c = document.querySelector('.mines-tile[data-idx="' + p + '"]');
      if (c) { c.classList.add('is-mine', 'dim'); c.innerHTML = '<span class="mines-ico">' + bombSVG() + '</span>'; }
    });
    document.getElementById('mines-start-btn')?.classList.remove('hidden');
    document.getElementById('mines-cashout-btn')?.classList.add('hidden');
    const sb = document.getElementById('mines-start-btn');
    if (sb) sb.textContent = 'Bet ₹' + mn.amount;
    pushHist('mines-history', '+₹' + win.toFixed(0) + ' · ' + mult.toFixed(2) + 'x', true);
    pushChip('mn-last-strip', mult.toFixed(2) + 'x', 'purple');
  }

  /* ───── DICE ───── */
  const dice = { amount: 100, target: 50, mode: 'under', nonce: 0, rolling: false };
  function updateDiceTrack() {
    const fill = document.getElementById('dice-win-fill');
    if (!fill) return;
    if (dice.mode === 'under') {
      fill.style.left = '0%';
      fill.style.width = dice.target + '%';
    } else {
      fill.style.left = dice.target + '%';
      fill.style.width = (100 - dice.target) + '%';
    }
  }
  async function dicePlay() {
    if (dice.rolling) return;
    if (!debit(dice.amount)) return;
    dice.rolling = true; dice.nonce++;
    const hash = await pf(randHex(16), randHex(8), dice.nonce);
    const roll = Math.floor(unit(hash, 0) * 100) + 1;
    const win = dice.mode === 'under' ? roll < dice.target : roll > dice.target;
    const p = dice.mode === 'under' ? (dice.target - 1) / 100 : (100 - dice.target) / 100;
    const mult = p > 0.02 ? Math.floor((0.95 / p) * 100) / 100 : 1.01;
    console.log('[dice]', { roll, mode: dice.mode, target: dice.target, win, mult });

    // count-up animation
    const el = document.getElementById('dice-result');
    let frame = 0;
    const frames = 18;
    const anim = setInterval(() => {
      frame++;
      if (el) el.textContent = String(1 + Math.floor(Math.random() * 100));
      if (frame >= frames) {
        clearInterval(anim);
        if (el) {
          el.textContent = String(roll);
          el.classList.toggle('win', win);
          el.classList.toggle('lose', !win);
        }
        const ball = document.getElementById('dice-ball');
        if (ball) {
          ball.style.left = (((roll - 1) / 99) * 100) + '%';
          ball.classList.remove('pulse-hit');
          void ball.offsetWidth;
          ball.classList.add('pulse-hit');
        }
        if (win) {
          const w = +(dice.amount * mult).toFixed(2);
          credit(w);
          document.getElementById('dice-status').textContent = 'WIN ' + mult.toFixed(2) + 'x · +₹' + w;
          pushHist('dice-history', '+₹' + w.toFixed(0) + ' · ' + roll, true);
          pushChip('dice-last-strip', String(roll), 'purple');
        } else {
          document.getElementById('dice-status').textContent = 'LOSE · ' + roll;
          pushHist('dice-history', '−₹' + dice.amount + ' · ' + roll, false);
          pushChip('dice-last-strip', String(roll), 'muted');
        }
        dice.rolling = false;
      }
    }, 40);
  }

  /* ───── WHEEL ───── */
  const WHEEL = [
    { m: 0, c: '#3F3F5A' }, { m: 1.2, c: '#3B82F6' }, { m: 1.5, c: '#10B981' },
    { m: 2, c: '#8B5CF6' }, { m: 3, c: '#EC4899' }, { m: 5, c: '#F59E0B' },
    { m: 10, c: '#EF4444' }, { m: 1.5, c: '#06B6D4' }, { m: 2, c: '#A855F7' }, { m: 0, c: '#1E1B2E' }
  ];
  const wheel = { amount: 100, nonce: 0, spinning: false, rot: 0 };
  function paintWheel() {
    const disk = document.getElementById('wheel-disk');
    if (!disk) return;
    const n = WHEEL.length;
    const stops = WHEEL.map((s, i) => s.c + ' ' + ((i / n) * 360) + 'deg ' + (((i + 1) / n) * 360) + 'deg').join(', ');
    disk.style.background = 'conic-gradient(from -90deg, ' + stops + ')';
    let labels = document.getElementById('wheel-labels');
    if (!labels) {
      labels = document.createElement('div');
      labels.id = 'wheel-labels';
      labels.className = 'wheel-labels';
      disk.appendChild(labels);
    }
    labels.innerHTML = WHEEL.map((s, i) => {
      const ang = (i + 0.5) * (360 / n) - 90;
      return '<span style="--a:' + ang + 'deg">' + s.m + 'x</span>';
    }).join('');
  }
  async function wheelPlay() {
    if (wheel.spinning) return;
    if (!debit(wheel.amount)) return;
    wheel.spinning = true; wheel.nonce++;
    const hash = await pf(randHex(16), randHex(8), wheel.nonce);
    const idx = Math.floor(unit(hash, 0) * WHEEL.length) % WHEEL.length;
    const seg = WHEEL[idx];
    const n = WHEEL.length;
    const segAngle = 360 / n;
    // accumulate rotation so CSS transition always spins forward
    const extra = 360 * 5 + (360 - (idx * segAngle + segAngle / 2));
    wheel.rot = (wheel.rot || 0) + extra;
    const disk = document.getElementById('wheel-disk');
    if (disk) {
      disk.style.transition = 'transform 4s cubic-bezier(0.12, 0.75, 0.15, 1)';
      disk.style.transform = 'rotate(' + wheel.rot + 'deg)';
    }
    document.getElementById('wheel-result').textContent = '…';
    console.log('[wheel] spin', { idx, mult: seg.m, rot: wheel.rot });
    setTimeout(() => {
      wheel.spinning = false;
      document.getElementById('wheel-result').textContent = seg.m === 0 ? '0x' : seg.m + 'x';
      document.getElementById('wheel-result')?.classList.toggle('win', seg.m > 0);
      if (seg.m > 0) {
        const w = +(wheel.amount * seg.m).toFixed(2);
        credit(w);
        pushHist('wheel-history', '+₹' + w.toFixed(0) + ' · ' + seg.m + 'x', true);
        pushChip('wheel-last-strip', seg.m + 'x', seg.m >= 5 ? 'pink' : 'purple');
        console.log('[wheel] win', w);
      } else {
        pushHist('wheel-history', '−₹' + wheel.amount, false);
        pushChip('wheel-last-strip', '0x', 'muted');
        console.log('[wheel] bust');
      }
    }, 4100);
  }

  /* ───── DRAGON TIGER ───── */
  const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
  const SUITS = ['♠','♥','♦','♣'];
  const dt = { amount: 100, side: 'dragon', nonce: 0, busy: false };
  function cardHTML(rank, suit) {
    const red = suit === '♥' || suit === '♦';
    return '<div class="pcard ' + (red ? 'red' : 'black') + '"><span class="pc-r">' + rank + '</span><span class="pc-s">' + suit + '</span></div>';
  }
  function flipCard(slotId, rank, suit, delay) {
    const slot = document.getElementById(slotId);
    if (!slot) return;
    slot.classList.add('flipping');
    setTimeout(() => {
      slot.innerHTML = cardHTML(rank, suit);
      slot.classList.remove('flipping');
      slot.classList.add('revealed');
    }, delay);
  }
  async function dtPlay() {
    if (dt.busy) return;
    if (!debit(dt.amount)) return;
    dt.busy = true; dt.nonce++;
    const hash = await pf(randHex(16), randHex(8), dt.nonce);
    const d = Math.floor(unit(hash, 0) * 13);
    const t = Math.floor(unit(hash, 8) * 13);
    const ds = SUITS[Math.floor(unit(hash, 4) * 4)];
    const ts = SUITS[Math.floor(unit(hash, 12) * 4)];
    // reset backs first
    ['dt-dragon-card', 'dt-tiger-card'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '<div class="pcard back"></div>';
    });
    flipCard('dt-dragon-card', RANKS[d], ds, 250);
    flipCard('dt-tiger-card', RANKS[t], ts, 400);
    console.log('[dt]', { d: RANKS[d], t: RANKS[t], side: dt.side });
    setTimeout(() => {
      if (d === t) {
        credit(dt.amount);
        document.getElementById('dt-status').textContent = 'TIE · refund';
        pushHist('dt-history', 'TIE refund', true);
      } else {
        const win = (dt.side === 'dragon' && d > t) || (dt.side === 'tiger' && t > d);
        if (win) {
          const w = +(dt.amount * 1.95).toFixed(2);
          credit(w);
          document.getElementById('dt-status').textContent = 'WIN · +₹' + w;
          pushHist('dt-history', '+₹' + w.toFixed(0), true);
          pushChip('dt-last-strip', dt.side === 'dragon' ? 'D' : 'T', 'purple');
        } else {
          document.getElementById('dt-status').textContent = 'LOSE';
          pushHist('dt-history', '−₹' + dt.amount, false);
          pushChip('dt-last-strip', 'L', 'muted');
        }
      }
      dt.busy = false;
    }, 500);
  }

  /* ───── ANDAR BAHAR ───── */
  const ab = { amount: 100, side: 'andar', nonce: 0, busy: false };
  async function abPlay() {
    if (ab.busy) return;
    if (!debit(ab.amount)) return;
    ab.busy = true; ab.nonce++;
    const hash = await pf(randHex(16), randHex(8), ab.nonce);
    const mid = Math.floor(unit(hash, 0) * 13);
    const suit = SUITS[Math.floor(unit(hash, 4) * 4)];
    const depth = 1 + Math.floor(unit(hash, 8) * 12);
    const winner = unit(hash, 16) < 0.5 ? 'andar' : 'bahar';
    const midEl = document.getElementById('ab-mid-card');
    if (midEl) midEl.innerHTML = '<div class="pcard back"></div>';
    flipCard('ab-mid-card', RANKS[mid], suit, 250);
    const mult = depth <= 3 ? 1.5 : depth <= 7 ? 1.9 : 2.2;
    document.getElementById('ab-depth').textContent = depth + ' cards';
    console.log('[ab]', { mid: RANKS[mid], winner, depth, mult });
    setTimeout(() => {
      if (winner === ab.side) {
        const w = +(ab.amount * mult).toFixed(2);
        credit(w);
        document.getElementById('ab-status').textContent = 'WIN ' + winner + ' ' + mult + 'x · +₹' + w;
        pushHist('ab-history', '+₹' + w.toFixed(0), true);
      } else {
        document.getElementById('ab-status').textContent = 'LOSE · ' + winner;
        pushHist('ab-history', '−₹' + ab.amount, false);
      }
      ab.busy = false;
    }, 400);
  }

  /* ───── PLINKO ───── */
  const PL_SLOTS = [11, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 11];
  const pl = { amount: 100, nonce: 0, dropping: false };
  function buildPlinkoBoard() {
    const board = document.getElementById('plinko-board');
    if (!board) return;
    board.innerHTML = '';
    board.dataset.ready = '1';
    for (let r = 0; r < 8; r++) {
      const row = document.createElement('div');
      row.className = 'pl-row';
      for (let c = 0; c <= r + 2; c++) {
        const peg = document.createElement('span');
        peg.className = 'pl-peg';
        row.appendChild(peg);
      }
      board.appendChild(row);
    }
  }
  async function plinkoPlay() {
    if (pl.dropping) return;
    if (!debit(pl.amount)) return;
    pl.dropping = true; pl.nonce++;
    const hash = await pf(randHex(16), randHex(8), pl.nonce);
    const slot = Math.floor(unit(hash, 0) * PL_SLOTS.length) % PL_SLOTS.length;
    const mult = PL_SLOTS[slot];
    const ball = document.getElementById('plinko-ball');
    const landPct = ((slot + 0.5) / PL_SLOTS.length) * 100;
    console.log('[plinko]', { slot, mult, landPct });
    if (ball) {
      ball.style.transition = 'none';
      ball.style.top = '4px';
      ball.style.left = '50%';
      ball.style.opacity = '1';
      void ball.offsetWidth;
      // stepwise path via rAF
      const start = performance.now();
      const dur = 900;
      const path = [];
      let x = 50;
      for (let i = 0; i < 8; i++) {
        x += (unit(hash, (i * 4) % 40) < 0.5 ? -4 : 4);
        path.push(x);
      }
      path.push(landPct);
      const step = (now) => {
        const t = Math.min(1, (now - start) / dur);
        const idx = Math.min(path.length - 1, Math.floor(t * path.length));
        const y = 4 + t * 85;
        ball.style.top = y + '%';
        ball.style.left = path[idx] + '%';
        if (t < 1) requestAnimationFrame(step);
        else {
          ball.style.left = landPct + '%';
          document.querySelectorAll('.plinko-bucket').forEach((b, i) => b.classList.toggle('hit', i === slot));
          const w = +(pl.amount * mult).toFixed(2);
          credit(w);
          document.getElementById('plinko-slot').textContent = mult + 'x · ₹' + w.toFixed(0);
          pushHist('plinko-history', mult + 'x · ₹' + w.toFixed(0), mult >= 1);
          pushChip('plinko-last-strip', mult + 'x', mult >= 3 ? 'pink' : mult >= 1 ? 'purple' : 'muted');
          pl.dropping = false;
        }
      };
      requestAnimationFrame(step);
    } else {
      pl.dropping = false;
    }
  }

  /* ───── LIMBO ───── */
  const limbo = { amount: 100, target: 2, nonce: 0, busy: false };
  async function limboPlay() {
    if (limbo.busy) return;
    if (!debit(limbo.amount)) return;
    limbo.busy = true; limbo.nonce++;
    const hash = await pf(randHex(16), randHex(8), limbo.nonce);
    const u = Math.max(0.0001, unit(hash, 0));
    // house edge ~1%: result = 0.99 / u
    let result = 0.99 / u;
    if (result < 1) result = 1;
    if (result > 100000) result = 100000;
    const win = result >= limbo.target;
    console.log('[limbo]', { result, target: limbo.target, win });
    const el = document.getElementById('limbo-result');
    if (el) {
      el.textContent = result.toFixed(2) + 'x';
      el.classList.toggle('win', win);
      el.classList.toggle('lose', !win);
    }
    const chart = document.getElementById('limbo-chart');
    if (chart) {
      const bar = document.createElement('div');
      bar.className = 'limbo-bar' + (win ? ' win' : '');
      bar.style.height = Math.min(100, Math.log10(result + 1) * 40) + '%';
      chart.appendChild(bar);
      while (chart.children.length > 20) chart.removeChild(chart.firstChild);
    }
    if (win) {
      const w = +(limbo.amount * limbo.target).toFixed(2);
      credit(w);
      document.getElementById('limbo-status').textContent = 'WIN · +₹' + w;
      pushHist('limbo-history', '+₹' + w.toFixed(0), true);
      pushChip('limbo-last-strip', result.toFixed(2) + 'x', 'purple');
    } else {
      document.getElementById('limbo-status').textContent = 'LOSE · ' + result.toFixed(2) + 'x';
      pushHist('limbo-history', '−₹' + limbo.amount, false);
      pushChip('limbo-last-strip', result.toFixed(2) + 'x', 'muted');
    }
    limbo.busy = false;
  }

  /* ───── WIRE ───── */
  function bindAmount(sel, obj, key, btnId, prefix) {
    document.querySelectorAll(sel).forEach(c => {
      c.addEventListener('click', () => {
        const raw = c.getAttribute(sel.replace(/[\[\]=]/g, match => ({'[':'',']':'','=':''}[match])) || c.dataset.avChip || c.dataset.mnChip || c.dataset.dChip || c.dataset.wChip || c.dataset.dtChip || c.dataset.abChip || c.dataset.plChip || c.dataset.lbChip);
        // simpler:
      });
    });
  }

  function wire() {
    document.querySelectorAll('[data-open-game]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        openGame(btn.dataset.openGame);
      });
    });

    // chips helper
    function chips(attr, obj, key, btnId, labelFn) {
      document.querySelectorAll('[' + attr + ']').forEach(c => {
        c.addEventListener('click', () => {
          obj[key] = parseInt(c.getAttribute(attr), 10);
          document.querySelectorAll('[' + attr + ']').forEach(x => x.classList.toggle('active', x === c));
          const b = document.getElementById(btnId);
          if (b && labelFn) b.textContent = labelFn(obj[key]);
        });
      });
    }

    chips('data-av-chip', av, 'amount', 'aviator-bet-btn', a => 'Bet ₹' + a);
    document.getElementById('aviator-bet-btn')?.addEventListener('click', (e) => { e.preventDefault(); avStart(); });
    document.getElementById('aviator-cashout-btn')?.addEventListener('click', (e) => { e.preventDefault(); avCashout(); });
    document.getElementById('av-auto-input')?.addEventListener('change', e => { av.autoCash = parseFloat(e.target.value) || 0; });

    chips('data-mn-chip', mn, 'amount', 'mines-start-btn', a => 'Bet ₹' + a);
    document.getElementById('mines-start-btn')?.addEventListener('click', (e) => { e.preventDefault(); mnStart(); });
    document.getElementById('mines-cashout-btn')?.addEventListener('click', (e) => { e.preventDefault(); mnCashout(); });
    mnBuildGrid();

    chips('data-d-chip', dice, 'amount', 'dice-play-btn', a => 'Roll ₹' + a);
    document.querySelectorAll('[data-dice-mode]').forEach(b => {
      b.addEventListener('click', () => {
        dice.mode = b.dataset.diceMode;
        document.querySelectorAll('[data-dice-mode]').forEach(x => x.classList.toggle('active', x === b));
        updateDiceTrack();
      });
    });
    document.getElementById('dice-target')?.addEventListener('input', e => {
      dice.target = parseInt(e.target.value, 10);
      const v = document.getElementById('dice-target-val');
      if (v) v.textContent = String(dice.target);
      updateDiceTrack();
    });
    document.getElementById('dice-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); dicePlay(); });
    updateDiceTrack();

    chips('data-w-chip', wheel, 'amount', 'wheel-play-btn', a => 'Spin ₹' + a);
    document.getElementById('wheel-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); wheelPlay(); });
    paintWheel();

    chips('data-dt-chip', dt, 'amount', 'dt-play-btn', a => 'Deal ₹' + a);
    document.querySelectorAll('[data-dt-side]').forEach(b => {
      b.addEventListener('click', () => {
        dt.side = b.dataset.dtSide;
        document.querySelectorAll('[data-dt-side]').forEach(x => x.classList.toggle('active', x === b));
      });
    });
    document.getElementById('dt-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); dtPlay(); });

    chips('data-ab-chip', ab, 'amount', 'ab-play-btn', a => 'Play ₹' + a);
    document.querySelectorAll('[data-ab-side]').forEach(b => {
      b.addEventListener('click', () => {
        ab.side = b.dataset.abSide;
        document.querySelectorAll('[data-ab-side]').forEach(x => x.classList.toggle('active', x === b));
      });
    });
    document.getElementById('ab-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); abPlay(); });

    chips('data-pl-chip', pl, 'amount', 'plinko-play-btn', a => 'Drop ₹' + a);
    document.getElementById('plinko-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); plinkoPlay(); });
    buildPlinkoBoard();

    chips('data-lb-chip', limbo, 'amount', 'limbo-play-btn', a => 'Play ₹' + a);
    document.getElementById('limbo-target')?.addEventListener('input', e => {
      limbo.target = parseFloat(e.target.value) || 2;
      const a = document.getElementById('limbo-target-val');
      const b = document.getElementById('limbo-target-label');
      if (a) a.textContent = limbo.target.toFixed(2) + 'x';
      if (b) b.textContent = limbo.target.toFixed(2) + 'x';
    });
    document.getElementById('limbo-play-btn')?.addEventListener('click', (e) => { e.preventDefault(); limboPlay(); });

    // default classic view
    openGame('colour');
    console.log('[games] wired OK');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  window.ColourGames = { openGame };
})();
