/**
 * CoLour Trading — Mini Games (frontend mock + SHA-256 PF)
 * Games: aviator, mines, dice, wheel, dragontiger, andarbahar, plinko, limbo
 * Shared wallet: window.state.user.balance + updateBalance()
 */
(function () {
  'use strict';

  function randHex(n) {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function sha256Hex(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function getBal() {
    return (window.state && state.user && typeof state.user.balance === 'number') ? state.user.balance : 0;
  }
  function setBal(v) {
    if (typeof window.updateBalance === 'function') window.updateBalance(v);
    else if (window.state && state.user) state.user.balance = v;
  }
  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
    else console.log('[games]', msg);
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
  function debit(amount) {
    const bal = getBal();
    if (bal < amount) { toast('Insufficient balance'); return false; }
    setBal(+(bal - amount).toFixed(2));
    return true;
  }
  function credit(amount) {
    setBal(+(getBal() + amount).toFixed(2));
  }
  async function pf(serverSeed, clientSeed, nonce) {
    const hash = await sha256Hex(`${serverSeed}:${clientSeed}:${nonce}`);
    return hash;
  }
  function unit(hex, start) {
    const s = hex.slice(start, start + 8);
    return parseInt(s, 16) / 0xffffffff;
  }

  const PANELS = ['colour', 'aviator', 'mines', 'dice', 'wheel', 'dragontiger', 'andarbahar', 'plinko', 'limbo'];

  function openGame(name) {
    if (!PANELS.includes(name)) return;
    PANELS.forEach((p) => {
      const el = document.getElementById(p === 'colour' ? 'colour-predict-panel' : p + '-panel');
      if (el) el.classList.toggle('hidden', p !== name);
    });
    document.querySelectorAll('.game-card[data-open-game]').forEach((b) => {
      b.classList.toggle('active', b.dataset.openGame === name);
    });
  }

  /* ═══════ AVIATOR ═══════ */
  const av = { amount: 100, running: false, mult: 1, crashAt: 0, raf: null, betActive: false, cashed: false, nonce: 0 };
  function crashFromHash(hex) {
    const h = parseInt(hex.slice(0, 8), 16);
    if (h % 33 === 0) return 1.0;
    const x = h / Math.pow(2, 32);
    return Math.max(1, Math.min(Math.floor((97) / (1 - x)) / 100, 1000));
  }
  async function avStart() {
    if (av.running || !debit(av.amount)) return;
    av.running = true; av.cashed = false; av.betActive = true; av.mult = 1; av.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, av.nonce);
    av.crashAt = crashFromHash(hash);
    document.getElementById('aviator-bet-btn')?.classList.add('hidden');
    const cash = document.getElementById('aviator-cashout-btn');
    if (cash) { cash.classList.remove('hidden'); cash.disabled = false; }
    document.getElementById('aviator-status').textContent = 'Flying…';
    ['av-server-seed','av-client-seed','av-nonce','av-hash','av-crash'].forEach((id, i) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = [ss, cs, String(av.nonce), hash.slice(0, 18) + '…', 'hidden'][i];
    });
    const start = performance.now();
    const tick = (now) => {
      if (!av.running) return;
      const t = (now - start) / 1000;
      av.mult = Math.min(av.crashAt, 1 + Math.pow(t, 1.45) * 0.35);
      const mel = document.getElementById('aviator-mult');
      if (mel) mel.textContent = av.mult.toFixed(2) + 'x';
      const bar = document.getElementById('aviator-bar');
      if (bar) bar.style.width = Math.min(100, (av.mult / Math.max(av.crashAt, 2)) * 100) + '%';
      if (cash && av.betActive && !av.cashed) cash.textContent = `Cash Out ${av.mult.toFixed(2)}x`;
      if (av.mult >= av.crashAt) { avCrash(hash); return; }
      av.raf = requestAnimationFrame(tick);
    };
    av.raf = requestAnimationFrame(tick);
  }
  function avCashout() {
    if (!av.running || !av.betActive || av.cashed) return;
    av.cashed = true; av.betActive = false;
    const win = +(av.amount * av.mult).toFixed(2);
    credit(win);
    document.getElementById('aviator-status').textContent = `Cashed @ ${av.mult.toFixed(2)}x · +₹${win}`;
    document.getElementById('aviator-cashout-btn').disabled = true;
    pushHist('aviator-history', `+₹${win.toFixed(0)} @ ${av.mult.toFixed(2)}x`, true);
  }
  function avCrash(hash) {
    av.running = false;
    if (av.raf) cancelAnimationFrame(av.raf);
    document.getElementById('aviator-mult').textContent = av.crashAt.toFixed(2) + 'x';
    document.getElementById('av-crash').textContent = av.crashAt.toFixed(2) + 'x';
    if (av.betActive && !av.cashed) {
      document.getElementById('aviator-status').textContent = `Crashed @ ${av.crashAt.toFixed(2)}x`;
      pushHist('aviator-history', `−₹${av.amount} crash ${av.crashAt.toFixed(2)}x`, false);
    }
    document.getElementById('aviator-bet-btn')?.classList.remove('hidden');
    document.getElementById('aviator-cashout-btn')?.classList.add('hidden');
    document.getElementById('aviator-bet-btn').textContent = `Bet ₹${av.amount}`;
  }

  /* ═══════ MINES ═══════ */
  const GRID = 25;
  const mn = { amount: 100, mines: 5, active: false, positions: [], revealed: new Set(), nonce: 0 };
  function minesFromHash(hex, count) {
    const set = new Set();
    let i = 0;
    while (set.size < count && i < 80) {
      set.add(parseInt(hex.slice((i * 2) % 56, (i * 2) % 56 + 4) || '0', 16) % GRID);
      i++;
    }
    let j = 0;
    while (set.size < count) { set.add(j++ % GRID); }
    return Array.from(set).slice(0, count);
  }
  function minesMult(mines, revealed) {
    let mult = 1;
    for (let r = 0; r < revealed; r++) mult *= (GRID - r) / (GRID - mines - r);
    return Math.max(1.01, Math.floor(mult * 0.97 * 100) / 100);
  }
  function mnBuildGrid() {
    const grid = document.getElementById('mines-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (let i = 0; i < GRID; i++) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'mines-cell'; b.dataset.idx = String(i);
      b.addEventListener('click', () => mnReveal(i));
      grid.appendChild(b);
    }
  }
  function mnUpdateNext() {
    const el = document.getElementById('mines-next-mult');
    if (el) el.textContent = minesMult(mn.mines, mn.revealed.size + (mn.active ? 1 : 0)).toFixed(2) + 'x';
    const cash = document.getElementById('mines-cashout-btn');
    if (cash && mn.active && mn.revealed.size > 0) {
      cash.textContent = `Cash Out ${minesMult(mn.mines, mn.revealed.size).toFixed(2)}x`;
      cash.disabled = false;
    }
  }
  async function mnStart() {
    if (mn.active || !debit(mn.amount)) return;
    mn.mines = parseInt(document.getElementById('mines-count')?.value || '5', 10);
    mn.nonce++; mn.revealed = new Set(); mn.active = true;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, mn.nonce);
    mn.positions = minesFromHash(hash, mn.mines);
    mnBuildGrid();
    document.getElementById('mines-start-btn')?.classList.add('hidden');
    const cash = document.getElementById('mines-cashout-btn');
    if (cash) { cash.classList.remove('hidden'); cash.disabled = true; cash.textContent = 'Cash Out 1.00x'; }
    document.getElementById('mn-server-seed').textContent = ss;
    document.getElementById('mn-client-seed').textContent = cs;
    document.getElementById('mn-nonce').textContent = String(mn.nonce);
    document.getElementById('mn-hash').textContent = hash.slice(0, 18) + '…';
    document.getElementById('mn-positions').textContent = 'hidden until end';
    mnUpdateNext();
  }
  function mnReveal(idx) {
    if (!mn.active || mn.revealed.has(idx)) return;
    const cell = document.querySelector(`.mines-cell[data-idx="${idx}"]`);
    if (mn.positions.includes(idx)) {
      mn.active = false;
      cell.classList.add('mine'); cell.textContent = '💣';
      mn.positions.forEach((p) => {
        const c = document.querySelector(`.mines-cell[data-idx="${p}"]`);
        if (c) { c.classList.add('mine'); c.textContent = '💣'; }
      });
      document.getElementById('mn-positions').textContent = mn.positions.join(', ');
      document.getElementById('mines-start-btn')?.classList.remove('hidden');
      document.getElementById('mines-cashout-btn')?.classList.add('hidden');
      document.getElementById('mines-start-btn').textContent = `Start ₹${mn.amount}`;
      pushHist('mines-history', `−₹${mn.amount} mine`, false);
      return;
    }
    mn.revealed.add(idx);
    cell.classList.add('safe'); cell.textContent = '💎';
    mnUpdateNext();
    if (GRID - mn.mines - mn.revealed.size <= 0) mnCashout();
  }
  function mnCashout() {
    if (!mn.active || mn.revealed.size === 0) return;
    const mult = minesMult(mn.mines, mn.revealed.size);
    const win = +(mn.amount * mult).toFixed(2);
    credit(win); mn.active = false;
    document.getElementById('mn-positions').textContent = mn.positions.join(', ');
    mn.positions.forEach((p) => {
      const c = document.querySelector(`.mines-cell[data-idx="${p}"]`);
      if (c && !mn.revealed.has(p)) { c.classList.add('mine-dim'); c.textContent = '💣'; }
    });
    document.getElementById('mines-start-btn')?.classList.remove('hidden');
    document.getElementById('mines-cashout-btn')?.classList.add('hidden');
    document.getElementById('mines-start-btn').textContent = `Start ₹${mn.amount}`;
    pushHist('mines-history', `+₹${win.toFixed(0)} · ${mult.toFixed(2)}x`, true);
  }

  /* ═══════ DICE (Over/Under 1-100) ═══════ */
  const dice = { amount: 100, target: 50, mode: 'under', nonce: 0 };
  async function dicePlay() {
    if (!debit(dice.amount)) return;
    dice.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, dice.nonce);
    const roll = Math.floor(unit(hash, 0) * 100) + 1; // 1-100
    const win = dice.mode === 'under' ? roll < dice.target : roll > dice.target;
    // payout ~ 95 / probability
    const p = dice.mode === 'under' ? (dice.target - 1) / 100 : (100 - dice.target) / 100;
    const mult = p > 0.01 ? Math.floor((0.95 / p) * 100) / 100 : 1;
    document.getElementById('dice-result').textContent = String(roll);
    document.getElementById('dice-ss').textContent = ss.slice(0, 12) + '…';
    document.getElementById('dice-hash').textContent = hash.slice(0, 16) + '…';
    if (win) {
      const w = +(dice.amount * mult).toFixed(2);
      credit(w);
      document.getElementById('dice-status').textContent = `WIN · ${mult.toFixed(2)}x · +₹${w}`;
      pushHist('dice-history', `+₹${w.toFixed(0)} roll ${roll}`, true);
    } else {
      document.getElementById('dice-status').textContent = `LOSE · roll ${roll}`;
      pushHist('dice-history', `−₹${dice.amount} roll ${roll}`, false);
    }
  }

  /* ═══════ WHEEL ═══════ */
  const WHEEL_SEG = [
    { m: 0, c: '#EF4444' }, { m: 1.2, c: '#3B82F6' }, { m: 1.5, c: '#10B981' },
    { m: 2, c: '#F59E0B' }, { m: 3, c: '#8B5CF6' }, { m: 5, c: '#EC4899' },
    { m: 10, c: '#FBBF24' }, { m: 0, c: '#64748B' }
  ];
  const wheel = { amount: 100, nonce: 0, spinning: false };
  async function wheelPlay() {
    if (wheel.spinning || !debit(wheel.amount)) return;
    wheel.spinning = true; wheel.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, wheel.nonce);
    const idx = Math.floor(unit(hash, 0) * WHEEL_SEG.length) % WHEEL_SEG.length;
    const seg = WHEEL_SEG[idx];
    const el = document.getElementById('wheel-disk');
    if (el) {
      const rot = 360 * 5 + (idx * (360 / WHEEL_SEG.length));
      el.style.transition = 'transform 3s cubic-bezier(0.15,0.8,0.2,1)';
      el.style.transform = `rotate(${rot}deg)`;
    }
    setTimeout(() => {
      wheel.spinning = false;
      document.getElementById('wheel-result').textContent = seg.m === 0 ? 'BUST 0x' : seg.m + 'x';
      if (seg.m > 0) {
        const w = +(wheel.amount * seg.m).toFixed(2);
        credit(w);
        pushHist('wheel-history', `+₹${w.toFixed(0)} · ${seg.m}x`, true);
      } else {
        pushHist('wheel-history', `−₹${wheel.amount} bust`, false);
      }
      document.getElementById('wheel-ss').textContent = ss.slice(0, 12) + '…';
    }, 3100);
  }

  /* ═══════ DRAGON TIGER ═══════ */
  const dt = { amount: 100, side: 'dragon', nonce: 0 };
  const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
  async function dtPlay() {
    if (!debit(dt.amount)) return;
    dt.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, dt.nonce);
    const d = Math.floor(unit(hash, 0) * 13);
    const t = Math.floor(unit(hash, 8) * 13);
    document.getElementById('dt-dragon').textContent = RANKS[d];
    document.getElementById('dt-tiger').textContent = RANKS[t];
    let win = false, mult = 1.95;
    if (d === t) {
      // tie — refund half or lose depending; treat as push refund
      credit(dt.amount);
      document.getElementById('dt-status').textContent = 'TIE · bet returned';
      pushHist('dt-history', `TIE refund ₹${dt.amount}`, true);
    } else {
      win = (dt.side === 'dragon' && d > t) || (dt.side === 'tiger' && t > d);
      if (win) {
        const w = +(dt.amount * mult).toFixed(2);
        credit(w);
        document.getElementById('dt-status').textContent = `WIN ${dt.side} · +₹${w}`;
        pushHist('dt-history', `+₹${w.toFixed(0)} ${dt.side}`, true);
      } else {
        document.getElementById('dt-status').textContent = `LOSE · ${RANKS[d]} vs ${RANKS[t]}`;
        pushHist('dt-history', `−₹${dt.amount}`, false);
      }
    }
  }

  /* ═══════ ANDAR BAHAR ═══════ */
  const ab = { amount: 100, side: 'andar', nonce: 0 };
  async function abPlay() {
    if (!debit(ab.amount)) return;
    ab.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, ab.nonce);
    // middle card
    const mid = Math.floor(unit(hash, 0) * 13);
    // which side hits first (simulate depth)
    const depth = 1 + Math.floor(unit(hash, 8) * 12);
    const winner = unit(hash, 16) < 0.5 ? 'andar' : 'bahar';
    document.getElementById('ab-mid').textContent = RANKS[mid];
    document.getElementById('ab-depth').textContent = depth + ' cards';
    const mult = depth <= 3 ? 1.5 : depth <= 7 ? 1.9 : 2.2;
    if (winner === ab.side) {
      const w = +(ab.amount * mult).toFixed(2);
      credit(w);
      document.getElementById('ab-status').textContent = `WIN ${winner} · ${mult}x · +₹${w}`;
      pushHist('ab-history', `+₹${w.toFixed(0)} ${winner}`, true);
    } else {
      document.getElementById('ab-status').textContent = `LOSE · ${winner} won`;
      pushHist('ab-history', `−₹${ab.amount}`, false);
    }
  }

  /* ═══════ PLINKO ═══════ */
  const PLINKO_SLOTS = [11, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 11];
  const pl = { amount: 100, nonce: 0 };
  async function plinkoPlay() {
    if (!debit(pl.amount)) return;
    pl.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, pl.nonce);
    const slot = Math.floor(unit(hash, 0) * PLINKO_SLOTS.length) % PLINKO_SLOTS.length;
    const mult = PLINKO_SLOTS[slot];
    document.getElementById('plinko-slot').textContent = `Slot ${slot + 1} · ${mult}x`;
    document.querySelectorAll('.plinko-bucket').forEach((b, i) => {
      b.classList.toggle('hit', i === slot);
    });
    if (mult > 0) {
      const w = +(pl.amount * mult).toFixed(2);
      credit(w);
      pushHist('plinko-history', `+₹${w.toFixed(0)} · ${mult}x`, mult >= 1);
    }
  }

  /* ═══════ LIMBO ═══════ */
  const limbo = { amount: 100, target: 2, nonce: 0 };
  async function limboPlay() {
    if (!debit(limbo.amount)) return;
    limbo.nonce++;
    const ss = randHex(16), cs = randHex(8);
    const hash = await pf(ss, cs, limbo.nonce);
    // result mult
    const h = parseInt(hash.slice(0, 8), 16);
    const result = Math.max(1.0, Math.floor((99 / (1 - (h / Math.pow(2, 32) || 0.5))) ) / 100);
    const capped = Math.min(result, 100000);
    document.getElementById('limbo-result').textContent = capped.toFixed(2) + 'x';
    document.getElementById('limbo-target-label').textContent = limbo.target.toFixed(2) + 'x';
    if (capped >= limbo.target) {
      const w = +(limbo.amount * limbo.target).toFixed(2);
      credit(w);
      document.getElementById('limbo-status').textContent = `WIN · +₹${w}`;
      pushHist('limbo-history', `+₹${w.toFixed(0)} ≥ ${limbo.target}x`, true);
    } else {
      document.getElementById('limbo-status').textContent = `LOSE · ${capped.toFixed(2)}x`;
      pushHist('limbo-history', `−₹${limbo.amount}`, false);
    }
  }

  /* ═══════ WIRE ═══════ */
  function chipWire(sel, obj, key, labelIds) {
    document.querySelectorAll(sel).forEach((c) => {
      c.addEventListener('click', () => {
        obj[key] = parseInt(c.dataset.chip || c.getAttribute('data-av-chip') || c.getAttribute('data-mn-chip') || c.getAttribute('data-d-chip') || c.getAttribute('data-w-chip') || c.getAttribute('data-dt-chip') || c.getAttribute('data-ab-chip') || c.getAttribute('data-pl-chip') || c.getAttribute('data-lb-chip'), 10);
        document.querySelectorAll(sel).forEach((x) => x.classList.toggle('active', x === c));
        (labelIds || []).forEach((id) => {
          const el = document.getElementById(id);
          if (el && el.tagName === 'BUTTON') {
            const prefix = el.textContent.split('₹')[0];
            if (el.id.includes('bet') || el.id.includes('start') || el.id.includes('play')) {
              el.textContent = el.textContent.replace(/₹\d+[K]?/, '₹' + obj[key]);
            }
          }
        });
      });
    });
  }

  function wire() {
    document.querySelectorAll('[data-open-game]').forEach((btn) => {
      btn.addEventListener('click', () => openGame(btn.dataset.openGame));
    });

    // Aviator
    document.querySelectorAll('[data-av-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        if (av.running) return;
        av.amount = parseInt(c.dataset.avChip, 10);
        document.querySelectorAll('[data-av-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('aviator-bet-btn');
        if (b) b.textContent = `Bet ₹${av.amount}`;
      });
    });
    document.getElementById('aviator-bet-btn')?.addEventListener('click', avStart);
    document.getElementById('aviator-cashout-btn')?.addEventListener('click', avCashout);
    document.getElementById('aviator-fair-btn')?.addEventListener('click', () => document.getElementById('aviator-fair-box')?.classList.toggle('hidden'));

    // Mines
    document.querySelectorAll('[data-mn-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        if (mn.active) return;
        mn.amount = parseInt(c.dataset.mnChip, 10);
        document.querySelectorAll('[data-mn-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const s = document.getElementById('mines-start-btn');
        if (s) s.textContent = `Start ₹${mn.amount}`;
      });
    });
    document.getElementById('mines-start-btn')?.addEventListener('click', mnStart);
    document.getElementById('mines-cashout-btn')?.addEventListener('click', mnCashout);
    document.getElementById('mines-fair-btn')?.addEventListener('click', () => document.getElementById('mines-fair-box')?.classList.toggle('hidden'));
    mnBuildGrid();

    // Dice
    document.querySelectorAll('[data-d-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        dice.amount = parseInt(c.dataset.dChip, 10);
        document.querySelectorAll('[data-d-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('dice-play-btn');
        if (b) b.textContent = `Roll ₹${dice.amount}`;
      });
    });
    document.querySelectorAll('[data-dice-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        dice.mode = b.dataset.diceMode;
        document.querySelectorAll('[data-dice-mode]').forEach((x) => x.classList.toggle('active', x === b));
      });
    });
    document.getElementById('dice-target')?.addEventListener('input', (e) => {
      dice.target = parseInt(e.target.value, 10);
      document.getElementById('dice-target-val').textContent = String(dice.target);
    });
    document.getElementById('dice-play-btn')?.addEventListener('click', dicePlay);

    // Wheel
    document.querySelectorAll('[data-w-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        wheel.amount = parseInt(c.dataset.wChip, 10);
        document.querySelectorAll('[data-w-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('wheel-play-btn');
        if (b) b.textContent = `Spin ₹${wheel.amount}`;
      });
    });
    document.getElementById('wheel-play-btn')?.addEventListener('click', wheelPlay);

    // Dragon Tiger
    document.querySelectorAll('[data-dt-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        dt.amount = parseInt(c.dataset.dtChip, 10);
        document.querySelectorAll('[data-dt-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('dt-play-btn');
        if (b) b.textContent = `Deal ₹${dt.amount}`;
      });
    });
    document.querySelectorAll('[data-dt-side]').forEach((b) => {
      b.addEventListener('click', () => {
        dt.side = b.dataset.dtSide;
        document.querySelectorAll('[data-dt-side]').forEach((x) => x.classList.toggle('active', x === b));
      });
    });
    document.getElementById('dt-play-btn')?.addEventListener('click', dtPlay);

    // Andar Bahar
    document.querySelectorAll('[data-ab-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        ab.amount = parseInt(c.dataset.abChip, 10);
        document.querySelectorAll('[data-ab-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('ab-play-btn');
        if (b) b.textContent = `Play ₹${ab.amount}`;
      });
    });
    document.querySelectorAll('[data-ab-side]').forEach((b) => {
      b.addEventListener('click', () => {
        ab.side = b.dataset.abSide;
        document.querySelectorAll('[data-ab-side]').forEach((x) => x.classList.toggle('active', x === b));
      });
    });
    document.getElementById('ab-play-btn')?.addEventListener('click', abPlay);

    // Plinko
    document.querySelectorAll('[data-pl-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        pl.amount = parseInt(c.dataset.plChip, 10);
        document.querySelectorAll('[data-pl-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('plinko-play-btn');
        if (b) b.textContent = `Drop ₹${pl.amount}`;
      });
    });
    document.getElementById('plinko-play-btn')?.addEventListener('click', plinkoPlay);

    // Limbo
    document.querySelectorAll('[data-lb-chip]').forEach((c) => {
      c.addEventListener('click', () => {
        limbo.amount = parseInt(c.dataset.lbChip, 10);
        document.querySelectorAll('[data-lb-chip]').forEach((x) => x.classList.toggle('active', x === c));
        const b = document.getElementById('limbo-play-btn');
        if (b) b.textContent = `Play ₹${limbo.amount}`;
      });
    });
    document.getElementById('limbo-target')?.addEventListener('input', (e) => {
      limbo.target = parseFloat(e.target.value) || 2;
      document.getElementById('limbo-target-val').textContent = limbo.target.toFixed(2) + 'x';
    });
    document.getElementById('limbo-play-btn')?.addEventListener('click', limboPlay);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  window.ColourGames = { openGame };
})();
