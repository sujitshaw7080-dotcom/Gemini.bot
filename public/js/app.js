/* ═══════════════════════════════════════════════════════════
   Colour Predict — App Logic
   ═══════════════════════════════════════════════════════════ */

const TG = window.Telegram?.WebApp;
const API = '';
const POLL_MS = 2000;

let state = {
  user: null,
  round: null,
  config: null,
  myBet: null,
  mode: 'COLOR',
  duration: 60,
  chipAmount: 10000,
  customAmount: null,
  selected: null,
  currentView: 'landing',
  seenBets: new Set(),
  lastSettledRound: null,
};

/* ─── INIT ─────────────────────────────────────────────────── */
window.addEventListener('load', init);

async function init() {
  if (TG) { try { TG.ready(); TG.expand(); TG.setHeaderColor?.('#0B0E17'); } catch {} }

  if (!localStorage.getItem('age_ok')) {
    document.getElementById('age-gate').classList.remove('hidden');
  }

  try { await login(); } catch (e) { console.error('Login failed:', e); }

  hideLoading();
  wireEvents();
  startPolling();
  loadTicker();
}

function hideLoading() {
  const el = document.getElementById('loading-overlay');
  if (el) { el.style.opacity = '0'; setTimeout(() => el.classList.add('hidden'), 300); }
}

function acceptAge() {
  localStorage.setItem('age_ok', '1');
  document.getElementById('age-gate').classList.add('hidden');
  if (state.user) enterApp();
}
startWinnerTicker();

/* ─── AUTH ─────────────────────────────────────────────────── */
async function login() {
  const initData = TG?.initData || '';
  if (initData) {
    const res = await fetch(`${API}/api/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ initData }),
    });
    if (!res.ok) throw new Error('login failed');
    const json = await res.json();
    state.user = json.user;
  } else {
    const res = await fetch(`${API}/api/auth/me`, { credentials: 'include' });
    const json = await res.json();
    if (json && json.id) state.user = json;
  }
  if (state.user) enterApp();
}

function enterApp() {
  try { window.ColourGames && ColourGames.openGame('colour'); } catch (e) {}
  try {
    if (state.user && state.user.balance != null && window.Wallet) {
      Wallet.applyServerBalance(state.user.balance);
    } else if (window.Wallet) {
      Wallet.refresh();
    }
  } catch (e) { console.warn('[enterApp] wallet', e); }

  document.getElementById('app-header').classList.remove('hidden');
  document.getElementById('bottom-nav').classList.remove('hidden');
  updateBalance(state.user.balance);
  updateProfileUI();

  // Show admin tab if user is admin
  const adminBtn = document.getElementById('admin-tab-btn');
  if (adminBtn && (state.user.isAdmin || String(state.user.telegramId) === String(TG?.initDataUnsafe?.user?.id))) {
    adminBtn.classList.remove('hidden');
    adminBtn.classList.add('flex');
  }

  switchView('game');
}

/* ─── NAVIGATION ───────────────────────────────────────────── */
function switchView(name) {
  if (state.currentView === name) return;
  state.currentView = name;

  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  document.querySelector(`[data-view="${name}"]`)?.classList.remove('hidden');
  document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('active', t.dataset.nav === name));

  const ticker = document.getElementById('live-ticker');
  if (ticker) ticker.classList.toggle('hidden', name !== 'game');

  if (name === 'wallet')  loadWallet();
  if (name === 'history') { loadHistory('bets'); renderResultsAnalytics(); }
  if (name === 'support') loadSupport();
  if (name === 'profile') updateProfileUI();
  if (name === 'admin')   { loadAdmin(); loadAdminExtras(); }

  TG?.HapticFeedback?.impactOccurred('light');
}

/* ─── POLLING ──────────────────────────────────────────────── */
let pollTimer = null;
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(pollRound, POLL_MS);
  pollRound();
}

async function pollRound() {
  if (!state.user) return;
  try {
    const gt = (state.mode || 'COLOR').toUpperCase();
    const dur = state.duration || 60;

    // Lane isolation: each gameType+duration has its own round on server + client
    if (window.Lanes && typeof Lanes.poll === 'function') {
      const lane = await Lanes.poll(gt, dur);
      state.round = lane.round;
      state.config = lane.config || state.config;
      state.myBet = lane.myBet;
    } else {
      const res = await fetch(`${API}/api/game/round/current?gameType=${gt}&duration=${dur}`, { credentials: 'include' });
      if (!res.ok) {
        console.warn('[pollRound]', res.status);
        return;
      }
      const data = await res.json();
      state.round = data.round || null;
      state.config = data.config || state.config;
      state.myBet = data.myBets?.[0] || null;
    }

    if (state.round) {
      renderRound();
      renderMyBet();
      checkSettlement();
    }
  } catch (e) { console.warn('[pollRound]', e.message); }
}

/* ─── TICKER ───────────────────────────────────────────────── */
async function loadTicker() {
  try {
    const res = await fetch(`${API}/api/game/results?limit=12`);
    const results = await res.json();
    if (!Array.isArray(results)) return;
    renderTickerItems(results);
    setInterval(async () => {
      try {
        const r = await fetch(`${API}/api/game/results?limit=12`);
        const data = await r.json();
        if (Array.isArray(data)) renderTickerItems(data);
      } catch {}
    }, 6000);
  } catch {}
}

function renderTickerItems(results) {
  const container = document.getElementById('ticker-items');
  if (container) {
    container.innerHTML = results.map((r) => {
      const colour = (r.winning_colour || r.winningColour || 'RED').toLowerCase();
      const num = r.winning_number ?? r.winningNumber ?? '—';
      return `<div class="ticker-item ${colour}"><span class="num">${num}</span><span class="col">${colour[0].toUpperCase()}</span></div>`;
    }).join('') || '<div class="ticker-item placeholder">No results</div>';
  }

  const strip = document.getElementById('recent-results');
  if (strip) {
    strip.innerHTML = results.slice(0, 10).map((r) => {
      const colour = (r.winning_colour || r.winningColour || 'RED').toLowerCase();
      const num = r.winning_number ?? r.winningNumber ?? '—';
      return `<div class="recent-item ${colour}">${num}</div>`;
    }).join('');
  }
}

/* ─── UI HELPERS ───────────────────────────────────────────── */
function updateBalance(v) {
  if (typeof v !== 'number' || !isFinite(v)) return;
  if (window.Wallet && typeof Wallet.applyServerBalance === 'function') {
    Wallet.applyServerBalance(v);
    return;
  }
  if (state.user) state.user.balance = v;
  const el = document.getElementById('balance-value');
  if (el) el.textContent = `₹${v.toFixed(2)}`;
  const w = document.getElementById('wallet-balance');
  if (w) w.textContent = `₹${v.toFixed(2)}`;
  const p = document.getElementById('profile-balance');
  if (p) p.textContent = `₹${v.toFixed(2)}`;
}

function updateProfileUI() {
  if (!state.user) return;
  const av = document.getElementById('profile-avatar');
  if (av) av.textContent = (state.user.firstName || '?')[0].toUpperCase();
  const nm = document.getElementById('profile-name');
  if (nm) nm.textContent = state.user.firstName || 'Player';
  const un = document.getElementById('profile-username');
  if (un) un.textContent = state.user.username ? `@${state.user.username}` : '—';
  const bal = document.getElementById('profile-balance');
  if (bal) bal.textContent = `₹${(state.user.balance || 0).toFixed(2)}`;
  const tgid = document.getElementById('info-tgid');
  if (tgid) tgid.textContent = state.user.telegramId || '—';
  const uid = document.getElementById('info-uid');
  if (uid) uid.textContent = (state.user.id || '').slice(-8) || '—';
  const st = document.getElementById('info-status');
  if (st) st.textContent = state.user.status || 'ACTIVE';
  const refInput = document.getElementById('refer-code');
  if (refInput) {
    const botUser = TG?.initDataUnsafe?.user?.username || 'bot';
    refInput.value = `https://t.me/${botUser}?start=ref_${state.user.id}`;
  }
}

function toast(msg, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `fixed top-20 left-1/2 z-[110] px-4 py-2.5 rounded-xl text-sm font-medium shadow-2xl transition-all duration-300 toast-${type}`;
  el.style.transform = 'translateX(-50%) translateY(0)';
  el.style.opacity = '1';
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(-50%) translateY(-8px)';
  }, 2500);
}

/* ─── ROUND RENDERING ──────────────────────────────────────── */
function renderRound() {
  const r = state.round;
  if (!r) return;

  const pid = document.getElementById('period-id');
  if (pid) pid.textContent = r.period_id || r.periodId || '—';
  const pidS = document.getElementById('period-id-sticky');
  if (pidS) pidS.textContent = r.period_id || r.periodId || '—';
  const pool = document.getElementById('pool-total');
  const poolSum = Number(r.total_red||r.totalRed||0) + Number(r.total_green||r.totalGreen||0)
      + Number(r.total_violet||r.totalViolet||0) + Number(r.total_big||r.totalBig||0)
      + Number(r.total_small||r.totalSmall||0) + Number(r.total_stake||r.totalStake||0);
    if (pool) pool.textContent = `₹${poolSum.toFixed(0)}`;
  const players = document.getElementById('players-count');
  if (players) players.textContent = r.bet_count || r.betCount || 0;

  const badge = document.getElementById('status-badge');
  if (badge) {
    badge.textContent = r.status;
    badge.className = `status-badge ${r.status === 'OPEN' ? 'open' : r.status === 'LOCKED' ? 'locked' : 'settled'}`;
  }
  const badgeS = document.getElementById('status-badge-sticky');
  if (badgeS) {
    badgeS.textContent = r.status;
    badgeS.className = `status-badge ${r.status === 'OPEN' ? 'open' : r.status === 'LOCKED' ? 'locked' : 'settled'}`;
  }

  const tr = r.total_red || r.totalRed || 0;
  const tg = r.total_green || r.totalGreen || 0;
  const total = tr + tg || 1;
  setBar('RED', (tr / total) * 100, tr);
  setBar('GREEN', (tg / total) * 100, tg);

  updateCountdown();
}

function setBar(side, pct, amt) {
  const fill = document.querySelector(`[data-fill="${side}"]`);
  const pctEl = document.querySelector(`[data-pct="${side}"]`);
  const totalEl = document.querySelector(`[data-total="${side}"]`);
  if (fill) fill.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
  if (totalEl) totalEl.textContent = `₹${amt.toFixed(0)}`;
}

let countdownTimer = null;
function updateCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  const tick = () => {
    const r = state.round;
    if (!r) return;
    const now = Date.now();
    const locksAt = r.locks_at || r.locksAt;
    const settlesAt = r.settles_at || r.settlesAt;
    const locks = new Date(locksAt).getTime();
    const settles = new Date(settlesAt).getTime();
    const target = now >= locks ? settles : locks;
    const remaining = Math.max(0, Math.ceil((target - now) / 1000));
    const opensAt = new Date(r.opens_at || r.opensAt || locks).getTime();
    const betWindow = Math.max(1, Math.ceil((locks - opensAt) / 1000));
    const settleWindow = Math.max(1, Math.ceil((settles - locks) / 1000));
    const total = now >= locks ? settleWindow : betWindow;

    const txt = document.getElementById('countdown-text');
    if (txt) txt.textContent = String(remaining);
    const txtS = document.getElementById('countdown-text-sticky');
    if (txtS) txtS.textContent = String(remaining);
    const sticky = document.getElementById('sticky-round');
    if (sticky) sticky.classList.toggle('urgent', remaining <= 5 && now < locks);

    const ring = document.getElementById('ring-progress');
    if (ring) {
      const C = 238.76;
      const pct = Math.min(1, remaining / total);
      ring.style.strokeDashoffset = String(C * (1 - pct));
    }

    const ringWrap = document.querySelector('.countdown-ring');
    if (ringWrap) ringWrap.classList.toggle('urgent', remaining <= 5 && now < locks);

    setBetButtonsDisabled(now >= locks || r.status !== 'OPEN');
  };
  tick();
  countdownTimer = setInterval(tick, 250);
}

function setBetButtonsDisabled(disabled) {
  document.querySelectorAll('.bet-btn, .bet-btn-new, .number-btn, .number-ball, .bs-btn').forEach((b) => b.disabled = disabled);
  const btn = document.getElementById('place-bet-btn');
  if (btn) btn.disabled = disabled || state.selected == null || state.selected === "";
  const label = document.getElementById('place-bet-label');
  if (label && (state.selected == null || state.selected === '')) label.textContent = disabled ? 'Round Locked' : 'Select Colour / Number';
}

function buildNumberGrid() {
  const grid = document.getElementById('number-grid');
  if (!grid) return;
  let nums = [0,1,2,3,4,5,6,7,8,9];
  try {
    if (state.config?.number_set) {
      nums = typeof state.config.number_set === 'string'
        ? JSON.parse(state.config.number_set)
        : state.config.number_set;
    }
  } catch {}

  grid.className = 'number-balls'; // ensure class

  grid.innerHTML = nums.map((n) => {
    const palette = ['c-red', 'c-green', 'c-violet', 'c-gold'];
    const colorClass = palette[n % palette.length];
    return `
      <button class="number-ball ${colorClass}" data-selection="${n}">
        <span>${n}</span>
        <span class="ball-pct" data-numpct="${n}">0%</span>
      </button>
    `;
  }).join('');

  grid.querySelectorAll('.number-ball').forEach((b) =>
    b.addEventListener('click', () => selectBet(b.dataset.selection, b))
  );
}

function selectBet(selection, el) {
  state.selected = selection;
  if (el?.dataset?.market) state.mode = el.dataset.market;
  else if (/^[0-9]$/.test(String(selection))) state.mode = 'NUMBER';
  document.querySelectorAll('.bet-btn, .bet-btn-new, .number-btn, .number-ball, .bs-btn, .chip-btn').forEach((x) => x.classList.remove('selected'));
  el?.classList.add('selected');
  const label = document.getElementById('place-bet-label');
  const amount = (state.customAmount ?? state.chipAmount) / 100;
  if (label) label.textContent = `Bet ₹${amount} on ${selection}`;
  const btn = document.getElementById('place-bet-btn');
  if (btn) btn.disabled = false;
  TG?.HapticFeedback?.impactOccurred('light');
}

/* ─── BET PLACEMENT ────────────────────────────────────────── */
async function placeBet() {
  // selected can be number 0 — never use bare !state.selected
  if (state.selected == null || state.selected === '') {
    console.log('[colour] placeBet blocked: no selection');
    return toast('Select Colour / Number first', 'error');
  }
  if (!state.round || !state.round.id) {
    console.log('[colour] placeBet blocked: no open round', state.round);
    return toast('No open round — wait for timer', 'error');
  }
  if (String(state.round.status || '').toUpperCase() !== 'OPEN') {
    console.log('[colour] placeBet blocked: status', state.round.status);
    return toast('Round locked', 'error');
  }

  const amount = state.customAmount ?? state.chipAmount;
  if (!amount || amount < 100) return toast('Min bet ₹1', 'error');

  const btn = document.getElementById('place-bet-btn');
  const label = document.getElementById('place-bet-label'); // optional — may be absent
  const prevBtnText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Placing...';
  }
  if (label) label.textContent = 'Placing...';

  const payload = {
    roundId: state.round.id,
    gameType: (state.mode || 'COLOR').toUpperCase(),
    selection: String(state.selected).toUpperCase(),
    amount: amount / 100,
    idempotencyKey: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  console.log('[colour] placeBet →', payload);

  try {
    const res = await fetch(`${API}/api/game/bet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || ('Bet failed (' + res.status + ')'));

    console.log('[colour] placeBet OK', json);
    TG?.HapticFeedback?.notificationOccurred('success');
    toast(`Bet placed ₹${amount / 100} on ${state.selected}`, 'success');
    if (json.balance !== undefined) updateBalance(json.balance);

    // keep selection visible briefly; clear for next bet
    state.selected = null;
    document.querySelectorAll('.bet-btn, .bet-btn-new, .number-btn, .number-ball, .bs-btn').forEach((b) => b.classList.remove('selected'));
    if (label) label.textContent = 'Select Colour / Number';
    if (btn) {
      btn.textContent = prevBtnText || 'Place Bet';
      btn.disabled = true;
    }
    pollRound();
  } catch (e) {
    console.error('[colour] placeBet FAIL', e);
    TG?.HapticFeedback?.notificationOccurred('error');
    toast(e.message || 'Bet failed', 'error');
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevBtnText || 'Place Bet';
    }
  }
}

/* ─── SETTLEMENT DETECTION ─────────────────────────────────── */
function checkSettlement() {
  const r = state.round;
  if (!r || r.status !== 'SETTLED') return;
  if (state.lastSettledRound === r.id) return;
  state.lastSettledRound = r.id;

  if (state.myBet && !state.seenBets.has(state.myBet.id)) {
    const b = state.myBet;
    if (b.status === 'WON' || b.status === 'LOST' || b.status === 'REFUNDED') {
      state.seenBets.add(b.id);
      showResultOverlay(b);
    }
  } else if (!state.myBet) {
    showRoundResult(r);
  }
}

function showResultOverlay(bet) {
  const overlay = document.getElementById('result-overlay');
  const card = document.getElementById('result-card');
  if (!overlay || !card) return;
  const isWin = bet.status === 'WON';
  const isRefund = bet.status === 'REFUNDED';
  card.className = `result-card ${isWin || isRefund ? 'win' : 'lose'}`;
  document.getElementById('result-emoji').textContent = isWin ? '🎉' : isRefund ? '↩️' : '😔';
  document.getElementById('result-title').textContent = isWin ? 'YOU WON' : isRefund ? 'REFUNDED' : 'YOU LOST';
  document.getElementById('result-amount').textContent = `₹${(isWin ? (bet.payout_amount || bet.payoutAmount || 0) : (bet.amount || 0)).toFixed(2)}`;
  document.getElementById('result-sub').textContent = `${bet.selection}`;
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('hidden'), 3500);
    TG?.HapticFeedback?.notificationOccurred(isWin ? 'success' : 'error');
  if (isWin) { fireConfetti(); playSound('win'); }
  else { playSound('lose'); }
}

function showRoundResult(r) {
  const overlay = document.getElementById('result-overlay');
  const card = document.getElementById('result-card');
  if (!overlay || !card) return;
  const colour = r.winning_colour || r.winningColour || null;
  const number = r.winning_number ?? r.winningNumber ?? null;
  const isRefund = colour === 'REFUND' || number === 'REFUND';
  card.className = `result-card ${isRefund ? 'win' : 'win'}`;
  if (number != null && number !== '' && number !== 'REFUND') {
    document.getElementById('result-emoji').textContent = '🎯';
    document.getElementById('result-title').textContent = `NUMBER ${number}`;
    document.getElementById('result-amount').textContent = `#${number}`;
    document.getElementById('result-sub').textContent = 'Round complete';
  } else if (colour && colour !== 'REFUND') {
    document.getElementById('result-emoji').textContent = colour === 'RED' ? '🔴' : '🟢';
    document.getElementById('result-title').textContent = `${colour} WON`;
    document.getElementById('result-amount').textContent = colour;
    document.getElementById('result-sub').textContent = 'Round complete';
  } else {
    document.getElementById('result-emoji').textContent = '↩️';
    document.getElementById('result-title').textContent = 'REFUNDED';
    document.getElementById('result-amount').textContent = '—';
    document.getElementById('result-sub').textContent = 'Round complete';
  }
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('hidden'), 3500);
}

function renderMyBet() {
  const el = document.getElementById('my-current-bet');
  if (!el) return;
  if (!state.myBet) { el.classList.add('hidden'); return; }
  const b = state.myBet;
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="flex justify-between items-center">
      <div>
        <div class="text-[10px] uppercase tracking-widest text-white/40 font-semibold">Your bet this round</div>
        <div class="font-bold mt-1">${b.selection} · ₹${(b.amount || 0).toFixed(2)}</div>
      </div>
      <div class="text-xs font-bold ${b.status === 'WON' ? 'text-green' : b.status === 'LOST' ? 'text-red' : 'text-gold'}">${b.status}</div>
    </div>
  `;
}

/* ─── EVENT WIRING ─────────────────────────────────────────── */
function wireEvents() {
  document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.nav)));

  
  document.querySelectorAll('[data-duration]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.duration = parseInt(btn.dataset.duration, 10) || 60;
      document.querySelectorAll('[data-duration]').forEach((b) => b.classList.toggle('active', b === btn));
      state.lastSettledRound = null;
      pollRound();
    });
  });

  document.querySelectorAll('.mode-tab').forEach((t) => t.addEventListener('click', () => {
    state.mode = t.dataset.mode;
    document.querySelectorAll('.mode-tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== t.dataset.mode));
    state.selected = null;
    state.lastSettledRound = null;
    pollRound();
  }));

  document.querySelectorAll('.bet-btn-new, .bet-btn, .bs-btn').forEach((b) => b.addEventListener('click', () => selectBet(b.dataset.selection, b)));

  buildNumberGrid();
  renderLeaderboard();
  loadHistChips();

  document.querySelectorAll('.chip[data-chip]').forEach((c) => c.addEventListener('click', () => {
    const v = c.dataset.chip;
    if (v === 'custom') {
      document.getElementById('custom-amount-row').classList.toggle('hidden');
      document.querySelectorAll('.chip').forEach((x) => x.classList.remove('active'));
      c.classList.add('active');
      state.customAmount = null;
    } else {
      state.chipAmount = parseInt(v, 10) * 100;
      state.customAmount = null;
      document.getElementById('custom-amount-row')?.classList.add('hidden');
      document.querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
      if (state.selected) {
        const label = document.getElementById('place-bet-label');
        if (label) label.textContent = `Bet ₹${state.chipAmount / 100} on ${state.selected}`;
      }
    }
  }));

  document.getElementById('custom-amount')?.addEventListener('input', (e) => {
    const v = parseInt(e.target.value, 10);
    state.customAmount = v && v >= 1 ? v * 100 : null;
    if (state.selected && state.customAmount) {
      const label = document.getElementById('place-bet-label');
      if (label) label.textContent = `Bet ₹${state.customAmount / 100} on ${state.selected}`;
    }
  });

  document.getElementById('place-bet-btn')?.addEventListener('click', placeBet);

  document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.action;
    if (a === 'show-deposit') showDepositForm();
    else if (a === 'show-withdraw') showWithdrawForm();
    else if (a === 'create-ticket') createTicket();
    else if (a === 'logout') logout();
    else if (a === 'open-admin') switchView('admin');
    else if (a === 'back-to-profile') switchView('profile');
    else if (a === 'download-backup') downloadBackup();
    else if (a === 'restore-backup') restoreBackup();
    else if (a === 'copy-refer') copyRefer();
  }));

  document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    loadHistory(b.dataset.seg);
  }));
      }

/* ─── WALLET ───────────────────────────────────────────────── */
async function loadWallet() {
  try {
    const res = await fetch(`${API}/api/wallet/balance`, { credentials: 'include' });
    const data = await res.json();
    updateBalance(data.balance);
    const list = document.getElementById('tx-list');
    if (!list) return;
    list.innerHTML = (data.transactions || []).slice(0, 20).map((t) => `
      <div class="glass-card p-3 flex items-center justify-between text-sm">
        <div>
          <div class="font-semibold">${t.type}</div>
          <div class="text-[10px] text-white/40 mt-0.5">${new Date(t.created_at).toLocaleString()}</div>
        </div>
        <div class="font-mono font-bold ${t.amount >= 0 ? 'text-green' : 'text-red'}">${t.amount >= 0 ? '+' : ''}₹${Math.abs(t.amount).toFixed(2)}</div>
      </div>
    `).join('') || '<div class="text-center text-white/40 text-xs py-4">No transactions yet</div>';
  } catch {}
}

async function showDepositForm() {
  const area = document.getElementById('wallet-form-area');
  if (!area) return;
  area.classList.remove('hidden');
  area.innerHTML = `<div class="glass-card p-4 text-sm text-white/50">Loading payment options…</div>`;

  let methods = [];
  let minDep = 100;
  try {
    const res = await fetch(`${API}/api/wallet/payment-methods`, { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      methods = data.methods || data || [];
      minDep = data.minDeposit || 100;
    }
  } catch {}

  const upi = methods.find((m) => String(m.type || '').toUpperCase() === 'UPI') || methods[0];
  const vpa = upi?.account_id || upi?.upi || '';
  const payName = upi?.account_name || upi?.name || 'Colour Predict';

  area.innerHTML = `
    <div class="dep-card">
      <div class="dep-title">Deposit via UPI</div>
      <div class="dep-sub">Pay exact amount · then submit UTR for credit</div>

      <div class="dep-chips">
        ${[200,500,1000,2000,5000].map((n) =>
          `<button type="button" class="dep-chip" data-amt="${n}">₹${n}</button>`
        ).join('')}
      </div>

      <label class="dep-label">Amount (₹)</label>
      <input id="dep-amount" type="number" class="form-input" min="${minDep}" placeholder="Min ₹${minDep}" />

      <div id="upi-pay-box" class="upi-pay-box hidden">
        <div class="upi-qr-wrap">
          <img id="upi-qr" alt="UPI QR" width="180" height="180" />
        </div>
        <div class="upi-vpa" id="upi-vpa-text"></div>
        <a id="upi-deep-link" class="btn-primary w-full text-center py-3 text-sm block" href="#">Open UPI App</a>
        <button type="button" id="upi-copy-btn" class="btn-secondary w-full py-2.5 text-sm mt-2">Copy UPI ID</button>
      </div>

      <button type="button" id="btn-gen-upi" class="btn-primary w-full py-3 text-sm mt-3">Generate QR & Pay Link</button>

      <div class="dep-divider"><span>After payment</span></div>

      <label class="dep-label">UTR / Transaction ID</label>
      <input id="dep-utr" class="form-input" placeholder="12-digit UTR from UPI app" />
      <input type="hidden" id="dep-method" value="UPI" />
      <button type="button" onclick="submitDeposit()" class="btn-primary w-full py-3 text-sm mt-2">Submit for verification</button>
      <p class="dep-note">Credit after admin verification · usually within minutes during active hours.</p>
    </div>
  `;

  area.querySelectorAll('.dep-chip').forEach((b) => {
    b.addEventListener('click', () => {
      area.querySelectorAll('.dep-chip').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      document.getElementById('dep-amount').value = b.dataset.amt;
    });
  });

  document.getElementById('btn-gen-upi')?.addEventListener('click', () => {
    const amount = parseFloat(document.getElementById('dep-amount').value);
    if (!amount || amount < minDep) return toast(`Min deposit ₹${minDep}`, 'error');
    if (!vpa) return toast('UPI not configured. Ask admin to add payment method.', 'error');

    const ref = 'CP' + Date.now().toString(36).toUpperCase();
    const uri = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(payName)}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(ref)}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&bgcolor=0b0e17&color=ffffff&data=${encodeURIComponent(uri)}`;

    const box = document.getElementById('upi-pay-box');
    box.classList.remove('hidden');
    document.getElementById('upi-qr').src = qrUrl;
    document.getElementById('upi-vpa-text').textContent = vpa;
    const link = document.getElementById('upi-deep-link');
    link.href = uri;
    link.textContent = `Pay ₹${amount.toFixed(0)} in UPI app`;

    document.getElementById('upi-copy-btn').onclick = async () => {
      try {
        await navigator.clipboard.writeText(vpa);
        toast('UPI ID copied', 'success');
      } catch {
        toast(vpa, 'success');
      }
    };
  });
}

window.submitDeposit = async function () {
  const amount = parseFloat(document.getElementById('dep-amount')?.value);
  const utr = document.getElementById('dep-utr')?.value.trim();
  const method = document.getElementById('dep-method')?.value.trim() || 'UPI';
  if (!amount || amount < 100) return toast('Min deposit ₹100', 'error');
  if (!utr || utr.length < 6) return toast('Enter valid UTR after payment', 'error');
  try {
    const res = await fetch(`${API}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ amount, method, utr }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Failed');
    toast('Deposit submitted for verification', 'success');
    document.getElementById('wallet-form-area').classList.add('hidden');
  } catch (e) { toast(e.message, 'error'); }
};

window.showDepositForm = showDepositForm;

function showWithdrawForm() {
  const area = document.getElementById('wallet-form-area');
  if (!area) return;
  area.classList.remove('hidden');
  area.innerHTML = `
    <div class="glass-card p-4 space-y-3">
      <div class="font-bold text-sm">Withdraw</div>
      <input id="wd-amount" type="number" placeholder="Amount (₹)" class="form-input" min="100" />
      <input id="wd-address" placeholder="UPI ID / USDT address" class="form-input" />
      <button onclick="submitWithdraw()" class="btn-primary w-full py-3 text-sm">Request Withdrawal</button>
    </div>
  `;
}

window.submitWithdraw = async function () {
  const amount = parseFloat(document.getElementById('wd-amount').value);
  const address = document.getElementById('wd-address').value.trim();
  if (!amount || amount < 100) return toast('Min withdrawal ₹100', 'error');
  if (!address) return toast('Address required', 'error');
  try {
    const res = await fetch(`${API}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ amount, method: 'UPI', address }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    toast('Withdrawal requested', 'success');
    updateBalance(j.balance);
    document.getElementById('wallet-form-area').classList.add('hidden');
  } catch (e) { toast(e.message, 'error'); }
};

/* ─── HISTORY ──────────────────────────────────────────────── */
async function loadHistory(tab = 'bets') {
  const list = document.getElementById('history-list');
  if (!list) return;
  try {
    if (tab === 'bets') {
      const res = await fetch(`${API}/api/game/my-bets?limit=50`, { credentials: 'include' });
      const bets = await res.json();
      list.innerHTML = (bets || []).map((b) => {
        const result = b.winning_number != null && b.winning_number !== ''
          ? `Result: #${b.winning_number}`
          : (b.winning_colour ? `Result: ${b.winning_colour}` : '');
        const statusCls = b.status === 'WON' ? 'text-green' : b.status === 'LOST' ? 'text-red' : 'text-gold';
        return `
        <div class="glass-card p-3 flex items-center justify-between text-sm">
          <div>
            <div class="font-bold">${b.selection} <span class="text-[10px] text-white/40 ml-1">${b.game_type || ''}</span></div>
            <div class="text-[10px] text-white/40 mt-0.5">${new Date(b.created_at).toLocaleString()}</div>
            ${result ? `<div class="text-[10px] text-white/50 mt-0.5">${result}</div>` : ''}
          </div>
          <div class="text-right">
            <div class="font-mono font-bold">₹${(b.amount || 0).toFixed(2)}</div>
            <div class="text-[10px] ${statusCls}">${b.status}</div>
          </div>
        </div>`;
      }).join('') || '<div class="text-center text-white/40 text-xs py-4">No bets yet</div>';
    } else {
      const res = await fetch(`${API}/api/wallet/balance`, { credentials: 'include' });
      const data = await res.json();
      list.innerHTML = (data.transactions || []).map((t) => `
        <div class="glass-card p-3 flex items-center justify-between text-sm">
          <div>
            <div class="font-semibold">${t.type}</div>
            <div class="text-[10px] text-white/40 mt-0.5">${new Date(t.created_at).toLocaleString()}</div>
          </div>
          <div class="font-mono font-bold ${t.amount >= 0 ? 'text-green' : 'text-red'}">${t.amount >= 0 ? '+' : ''}₹${Math.abs(t.amount).toFixed(2)}</div>
        </div>
      `).join('') || '<div class="text-center text-white/40 text-xs py-4">No transactions yet</div>';
    }
  } catch {}
}

/* ─── SUPPORT ──────────────────────────────────────────────── */
async function loadSupport() {
  const list = document.getElementById('support-tickets-list');
  if (!list) return;
  try {
    const res = await fetch(`${API}/api/support/tickets`, { credentials: 'include' });
    const tickets = await res.json();
    list.innerHTML = (tickets || []).map((t) => `
      <div class="glass-card p-3 cursor-pointer" onclick="openTicket('${t.id}')">
        <div class="flex justify-between">
          <div class="font-semibold text-sm">${t.subject}</div>
          <div class="text-[10px] text-white/40">${t.status}</div>
        </div>
        <div class="text-[10px] text-white/40 mt-1">${new Date(t.updated_at).toLocaleString()}</div>
      </div>
    `).join('') || '<div class="text-center text-white/40 text-xs py-4">No tickets yet</div>';
  } catch {}
}

window.createTicket = async function () {
  const subject = document.getElementById('sup-subject').value.trim();
  const message = document.getElementById('sup-message').value.trim();
  if (!subject || !message) return toast('Subject and message required', 'error');
  try {
    const res = await fetch(`${API}/api/support/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ subject, message }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    toast('Ticket created', 'success');
    document.getElementById('sup-subject').value = '';
    document.getElementById('sup-message').value = '';
    loadSupport();
  } catch (e) { toast(e.message, 'error'); }
};

window.openTicket = async function (id) {
  try {
    const res = await fetch(`${API}/api/support/tickets/${id}`, { credentials: 'include' });
    const data = await res.json();
    const thread = document.getElementById('support-thread');
    if (!thread) return;
    thread.classList.remove('hidden');
    thread.innerHTML = `
      <div class="glass-card p-4 space-y-2">
        <div class="font-bold">${data.ticket.subject}</div>
        ${(data.messages || []).map((m) => `
          <div class="p-3 rounded-xl ${m.sender_type === 'USER' ? 'bg-primary/10' : 'bg-white/5'}">
            <div class="text-[10px] text-white/40">${m.sender_type}</div>
            <div class="text-sm mt-1">${m.message}</div>
          </div>
        `).join('')}
      </div>
    `;
    thread.scrollIntoView({ behavior: 'smooth' });
  } catch {}
};

/* ─── ADMIN ────────────────────────────────────────────────── */
async function loadAdmin() {
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/dashboard`, {
      credentials: 'include',
      headers: initData ? { 'x-telegram-init-data': initData } : {},
    });
    if (!res.ok) throw new Error('Admin access required');
    const d = await res.json();
    document.getElementById('adm-users').textContent = d.totalUsers || 0;
    document.getElementById('adm-rounds').textContent = d.totalRounds || 0;
    document.getElementById('adm-pendd').textContent = d.pendingDeposits || 0;
    document.getElementById('adm-pendw').textContent = d.pendingWithdraws || 0;
    document.getElementById('adm-staked').textContent = `₹${(d.todayStaked || 0).toFixed(0)}`;
    document.getElementById('adm-paid').textContent = `₹${(d.todayPayouts || 0).toFixed(0)}`;
    document.getElementById('adm-ggr').textContent = `₹${(d.todayGGR || 0).toFixed(0)}`;
    const won = document.getElementById('adm-won'); if (won) won.textContent = d.wonToday ?? 0;
    const lost = document.getElementById('adm-lost'); if (lost) lost.textContent = d.lostToday ?? 0;
    const ag = document.getElementById('adm-all-ggr'); if (ag) ag.textContent = `₹${(d.allTimeGGR || 0).toFixed(0)}`;
    loadOpsLive();
  } catch (e) { toast('Admin access required', 'error'); }
}

async function loadOpsLive() {
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/ops-live`, {
      credentials: 'include',
      headers: initData ? { 'x-telegram-init-data': initData } : {},
    });
    if (!res.ok) return;
    const d = await res.json();
    const fmt = (n) => `₹${Number(n || 0).toFixed(0)}`;

    const roundsEl = document.getElementById('ops-live-rounds');
    if (roundsEl) {
      if (!d.live?.length) roundsEl.innerHTML = '<div class="text-white/40">No open rounds</div>';
      else roundsEl.innerHTML = d.live.map((r) => {
        const poolStr = Object.entries(r.pools || {})
          .map(([k, v]) => `<span class="mr-2"><b>${k}</b> ${fmt(v)}</span>`)
          .join('');
        return `<div class="bg-white/5 rounded-xl p-2.5">
          <div class="flex justify-between font-bold"><span>${r.gameType} · ${r.periodId}</span><span class="text-gold">${r.status}</span></div>
          <div class="mt-1 text-white/70">${poolStr || 'No bets'}</div>
          <div class="mt-1 flex justify-between text-white/50">
            <span>Pool ${fmt(r.totalPool)} · ${r.betCount} bets</span>
            <span>Likely: <b class="text-green">${r.likelyWinner || '—'}</b></span>
          </div>
        </div>`;
      }).join('');
    }

    const bigEl = document.getElementById('ops-big-bets');
    if (bigEl) {
      bigEl.innerHTML = (d.bigBets || []).length
        ? d.bigBets.map((b) =>
            `<div class="flex justify-between gap-2"><span>@${b.username || b.telegram_id} · ${b.game_type} ${b.selection}</span><b class="text-gold">${fmt(b.amount)}</b></div>`
          ).join('')
        : '<div class="text-white/40">None</div>';
    }

    const gameEl = document.getElementById('ops-by-game');
    if (gameEl) {
      gameEl.innerHTML = (d.byGame || []).length
        ? d.byGame.map((g) => {
            const ggr = Number(g.staked) - Number(g.paid);
            return `<div class="flex justify-between"><span>${g.game_type}: ${g.bets} bets · W${g.wins}/L${g.losses}</span><b class="${ggr>=0?'text-green':'text-red'}">${fmt(ggr)}</b></div>`;
          }).join('')
        : '<div class="text-white/40">No bets today</div>';
    }

    const staffEl = document.getElementById('ops-staff-log');
    if (staffEl) {
      staffEl.innerHTML = (d.staffActions || []).length
        ? d.staffActions.map((a) => {
            let detail = '';
            try { const j = JSON.parse(a.after_data || '{}'); detail = j.amount != null ? ` ₹${j.amount}` : (j.reason || ''); } catch {}
            return `<div><span class="text-white/40">${(a.created_at||'').slice(0,19)}</span> · <b>${a.actor_id}</b> ${a.action}${detail}</div>`;
          }).join('')
        : '<div class="text-white/40">No audit yet</div>';
    }

    const depEl = document.getElementById('ops-deposit-log');
    if (depEl) {
      depEl.innerHTML = (d.depositLog || []).length
        ? d.depositLog.map((x) =>
            `<div class="flex justify-between gap-2"><span>${x.status} @${x.username||x.telegram_id} by ${x.reviewed_by||'—'}</span><b>${fmt(x.amount)}</b></div>`
          ).join('')
        : '<div class="text-white/40">None</div>';
    }
  } catch (e) {
    console.error('ops-live', e);
  }
}
window.loadOpsLive = loadOpsLive;

/* ─── DISPLAY LEADERBOARD (engagement board) ─────────────── */
const LB_NAMES = [
  'Ann***lub','Mem***NON','Mem***CAH','Mem***PJO','Mem***KHO','Mem***DZI',
  'Mem***E8E','Mem***XLI','Mem***Q3X','Shu***123','Mem***VLE','Mem***GBG',
  'Raj***K9','Pri***88','Aar***TX','Dev***99','Isa***W2','Kri***44',
  'Vik***M7','Neha***Q','Ayu***12','Roh***55','Sim***77','Kab***3X'
];

function hashSeed() {
  const d = new Date();
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth()+1) * 100 + d.getUTCDate();
}

function seededPick(seed, mod) {
  let x = Math.sin(seed) * 10000;
  return Math.floor((x - Math.floor(x)) * mod);
}


/* Realistic photo avatars (deterministic per name) — pravatar faces */
const REAL_DP_IDS = [3,5,8,11,12,15,16,20,22,25,28,32,33,36,41,44,47,48,51,53,57,60,62,64,67,68];
function avatarFor(seed) {
  let h = 0;
  const s = String(seed || 'user');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const id = REAL_DP_IDS[h % REAL_DP_IDS.length];
  return 'https://i.pravatar.cc/150?img=' + id;
}

function buildLeaderboard() {
  const seed = hashSeed();
  const used = new Set();
  const rows = [];
  // Top amounts — impressive display figures (engagement)
  const baseTops = [
    196000000, 98724956, 19989334, 10905859, 9342075,
    2108920, 376835, 351068, 328311, 189532,
    156200, 98450, 76200, 54100, 32800
  ];
  for (let i = 0; i < 15; i++) {
    let ni = seededPick(seed + i * 17, LB_NAMES.length);
    while (used.has(ni)) ni = (ni + 1) % LB_NAMES.length;
    used.add(ni);
    const jitter = 1 + (seededPick(seed + i * 31, 200) - 100) / 1000;
    const amount = Math.floor(baseTops[i] * jitter);
    rows.push({
      rank: i + 1,
      name: LB_NAMES[ni],
      amount,
      initial: LB_NAMES[ni].charAt(0)
    });
  }
  return rows;
}

function renderLeaderboard() {
  const rows = buildLeaderboard();
  const top = rows.slice(0, 3);
  const order = [top[1], top[0], top[2]]; // 2nd, 1st, 3rd visual
  const ids = [2, 1, 3];
  order.forEach((r, i) => {
    if (!r) return;
    const id = ids[i];
    const av = document.getElementById('lb-av-' + id);
    const nm = document.getElementById('lb-name-' + id);
    const am = document.getElementById('lb-amt-' + id);
    if (av) {
      av.innerHTML = '<img class="avatar-img" src="' + avatarFor(r.name) + '" alt="" width="40" height="40" />';
    }
    if (nm) nm.textContent = r.name;
    if (am) am.textContent = '₹' + r.amount.toLocaleString('en-IN');
  });
  const list = document.getElementById('lb-list');
  if (list) {
    list.innerHTML = rows.slice(3).map((r) => `
      <div class="lb-row">
        <div class="lb-rank">${r.rank}</div>
        <div class="lb-av-sm"><img class="avatar-img" src="${avatarFor(r.name)}" alt="" width="28" height="28" /></div>
        <div class="lb-row-name">${r.name}</div>
        <div class="lb-row-amt">₹${r.amount.toLocaleString('en-IN')}</div>
      </div>
    `).join('');
  }
}



function downloadBackup() {
  const initData = TG?.initData || '';
  window.open(`${API}/api/admin/export?initData=${encodeURIComponent(initData)}`, '_blank');
}

async function restoreBackup() {
  const file = document.getElementById('backup-file').files[0];
  if (!file) return toast('Choose a file first', 'error');
  const fd = new FormData();
  fd.append('backup', file);
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/restore`, {
      method: 'POST',
      credentials: 'include',
      headers: initData ? { 'x-telegram-init-data': initData } : {},
      body: fd,
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    toast(j.message || 'Restored', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

/* ─── MISC ─────────────────────────────────────────────────── */
function copyRefer() {
  const input = document.getElementById('refer-code');
  if (!input) return;
  input.select();
  document.execCommand('copy');
  toast('Referral link copied', 'success');
}

async function adminCredit(isDebit) {
  const telegramId = document.getElementById('credit-tg')?.value?.trim();
  let amount = Number(document.getElementById('credit-amt')?.value);
  const reason = document.getElementById('credit-reason')?.value?.trim() || '';
  if (!telegramId || !amount) return toast('Enter Telegram ID and amount', 'error');
  if (reason.length < 3) return toast('Reason required (min 3 chars)', 'error');
  if (isDebit) amount = -Math.abs(amount);
  else amount = Math.abs(amount);
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/credit`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify({ telegram_id: telegramId, amount, reason }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    toast(`${isDebit ? 'Debited' : 'Credited'} ₹${Math.abs(amount).toFixed(2)} · Bal ₹${Number(data.balance||0).toFixed(2)}`, 'success');
    const b = document.getElementById('credit-amt'); if (b) b.value = '';
  } catch (e) { toast(e.message, 'error'); }
}

async function adminAddStaff() {
  const telegramId = document.getElementById('staff-tg')?.value?.trim();
  const name = document.getElementById('staff-name')?.value?.trim() || 'Staff';
  const role = document.getElementById('staff-role')?.value || 'SUPPORT';
  if (!telegramId) return toast('Telegram ID required', 'error');
  const permissions = role === 'ADMIN'
    ? ['deposits', 'withdrawals', 'credit', 'tickets', 'users']
    : ['tickets'];
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/staff`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify({ telegram_id: telegramId, name, role, permissions }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    toast('Staff added', 'success');
    loadAdminExtras();
  } catch (e) { toast(e.message, 'error'); }
}

async function adminAddPayment() {
  const name = document.getElementById('pm-label')?.value?.trim();
  const account_id = document.getElementById('pm-value')?.value?.trim();
  if (!name || !account_id) return toast('Name and UPI/Account required', 'error');
  try {
    const initData = TG?.initData || '';
    const res = await fetch(`${API}/api/admin/payment-methods`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(initData ? { 'x-telegram-init-data': initData } : {}),
      },
      body: JSON.stringify({ type: 'UPI', name, account_id, is_active: 1 }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    toast('Payment method added', 'success');
    document.getElementById('pm-label').value = '';
    document.getElementById('pm-value').value = '';
    loadAdminExtras();
  } catch (e) { toast(e.message, 'error'); }
}

async function loadAdminExtras() {
  const initData = TG?.initData || '';
  const headers = initData ? { 'x-telegram-init-data': initData } : {};
  try {
    const res = await fetch(`${API}/api/admin/staff`, { credentials: 'include', headers });
    if (res.ok) {
      const list = await res.json();
      const el = document.getElementById('staff-list');
      if (el) {
        const rows = Array.isArray(list) ? list : (list.staff || list.data || []);
        el.innerHTML = rows.length
          ? rows.map((s) => `<div>👤 ${s.name || s.telegram_id} · ${s.role || ''} · ${s.telegram_id}</div>`).join('')
          : '<div>No staff yet</div>';
      }
    }
  } catch {}
  try {
    const res = await fetch(`${API}/api/admin/payment-methods`, { credentials: 'include', headers });
    if (res.ok) {
      const list = await res.json();
      const el = document.getElementById('pay-methods-list');
      if (el) {
        const rows = Array.isArray(list) ? list : (list.methods || list.data || []);
        el.innerHTML = rows.length
          ? rows.map((m) => `<div class="flex justify-between gap-2"><span>${m.name || m.label}: <code>${m.account_id || m.value || ''}</code></span></div>`).join('')
          : '<div class="text-white/40">No methods yet</div>';
      }
    }
  } catch {}
}

window.adminAddStaff = adminAddStaff;
window.adminAddPayment = adminAddPayment;
window.loadAdminExtras = loadAdminExtras;


async function logout() {
  await fetch(`${API}/api/auth/logout`, { method: 'POST', credentials: 'include' });
  location.reload();
}

window.adminCredit = adminCredit;


/* ─── BACK BUTTON ──────────────────────────────────────────── */
if (TG) TG.BackButton?.onClick(() => {
  if (state.currentView !== 'game') switchView('game');
  else TG.close();
});

/* ═══════════════════════════════════════════════════════════
   LIVE WINNER TICKER (fake but plausible, from real data)
   ═══════════════════════════════════════════════════════════ */

const FAKE_NAMES = ['Mem***X12', 'Shu***88', 'Rah***45', 'Ale***9K', 'Pri***77', 'Vik***3M', 'Sam***Q7', 'Raj***21', 'Ani***5B', 'Kri***8Z'];

function startWinnerTicker() {
  renderWinnerTicker();
  setInterval(renderWinnerTicker, 12000);
}

async function renderWinnerTicker() {
  const el = document.getElementById('winner-scroll');
  if (!el) return;

  try {
    const res = await fetch(`${API}/api/game/my-bets?limit=20`, { credentials: 'include' }).catch(() => null);
    const bets = res && res.ok ? await res.json() : null;

    let items = [];
    if (Array.isArray(bets) && bets.length > 0) {
      items = bets
        .filter((b) => b.status === 'WON')
        .slice(0, 8)
        .map((b) => ({
          name: FAKE_NAMES[Math.floor(Math.random() * FAKE_NAMES.length)],
          amount: b.payout_amount || 0,
        }));
    }

    // Pad with fake entries if empty
    if (items.length < 6) {
      for (let i = items.length; i < 8; i++) {
        items.push({
          name: FAKE_NAMES[i % FAKE_NAMES.length],
          amount: Math.floor(Math.random() * 5000) + 100,
        });
      }
    }

    const html = items
      .map((w) => `<span class="winner-item">🎉 <span class="name">${w.name}</span> won <span class="amt">₹${w.amount.toFixed(0)}</span></span>`)
      .join('');
    // Duplicate for seamless loop
    el.innerHTML = html + html;
  } catch {
    el.innerHTML = '<div class="winner-item">🎉 Live winners loading...</div>';
  }
}

/* ─── CONFETTI EFFECT ─────────────────────────────────────── */
function fireConfetti() {
  const colors = ['#FF4757', '#00D68F', '#FFB800', '#6B5EFF', '#B14EFF'];
  const container = document.createElement('div');
  container.className = 'result-confetti';
  document.body.appendChild(container);

  for (let i = 0; i < 60; i++) {
    const piece = document.createElement('div');
    piece.className = 'confetti-piece';
    piece.style.left = Math.random() * 100 + '%';
    piece.style.background = colors[Math.floor(Math.random() * colors.length)];
    piece.style.animationDelay = Math.random() * 0.5 + 's';
    piece.style.animationDuration = (2 + Math.random() * 2) + 's';
    container.appendChild(piece);
  }
  setTimeout(() => container.remove(), 4000);
}

/* ─── SOUND EFFECTS (optional, safe) ──────────────────────── */
function playSound(type) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.value = 0.05;

    if (type === 'bet') { osc.frequency.value = 800; }
    else if (type === 'win') {
      osc.frequency.setValueAtTime(400, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1600, ctx.currentTime + 0.3);
    } else if (type === 'lose') {
      osc.frequency.setValueAtTime(400, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(150, ctx.currentTime + 0.3);
    }
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch { /* silent */ }
}

/* ─── HOOK INTO EXISTING FLOW ─────────────────────────────── */
// Bet placed → play sound
const _origPlaceBet = window.placeBet;
if (typeof placeBet === 'function') {
  const orig = placeBet;
  window.placeBet = async function () {
    playSound('bet');
    TG?.HapticFeedback?.impactOccurred('medium');
    return orig.apply(this, arguments);
  };
}
async function loadAdminPending() {
  try {
    const initData = TG?.initData || '';
    const headers = initData ? { 'x-telegram-init-data': initData } : {};

    const [dRes, wRes] = await Promise.all([
      fetch(`${API}/api/admin/deposits?status=PENDING`, { credentials: 'include', headers }),
      fetch(`${API}/api/admin/withdrawals?status=PENDING`, { credentials: 'include', headers }),
    ]);

    const deposits = dRes.ok ? await dRes.json() : [];
    const withdrawals = wRes.ok ? await wRes.json() : [];

    const dList = document.getElementById('admin-deposits-list');
    if (dList) {
      dList.innerHTML = Array.isArray(deposits) && deposits.length
        ? deposits.map((d) => `
          <div class="flex items-center justify-between p-2 rounded-lg bg-orange-50 border border-orange-100">
            <div>
              <div class="font-bold">₹${(d.amount || 0).toFixed(2)}</div>
              <div class="text-[10px] text-gray-500">@${d.username || d.telegram_id} · UTR ${d.utr || '—'}</div>
            </div>
            <div class="text-[10px] font-bold text-orange-600">PENDING</div>
          </div>
        `).join('')
        : '<div class="text-gray-400 text-center py-2">No pending deposits</div>';
    }

    const wList = document.getElementById('admin-withdrawals-list');
    if (wList) {
      wList.innerHTML = Array.isArray(withdrawals) && withdrawals.length
        ? withdrawals.map((w) => `
          <div class="flex items-center justify-between p-2 rounded-lg bg-orange-50 border border-orange-100">
            <div>
              <div class="font-bold">₹${(w.amount || 0).toFixed(2)}</div>
              <div class="text-[10px] text-gray-500">@${w.username || w.telegram_id} · ${w.address || '—'}</div>
            </div>
            <div class="text-[10px] font-bold text-orange-600">PENDING</div>
          </div>
        `).join('')
        : '<div class="text-gray-400 text-center py-2">No pending withdrawals</div>';
    }
  } catch (e) { /* silent */ }
}


async function loadHistChips() {
  const el = document.getElementById('hist-chips');
  if (!el) return;
  try {
    const res = await fetch(`${API}/api/game/results?limit=10`, { credentials: 'include' });
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) {
      el.innerHTML = '<span class="text-[11px] text-white/30">No settled rounds yet</span>';
      return;
    }
    el.innerHTML = rows.map((r) => {
      const n = r.winning_number ?? r.winningNumber ?? '?';
      const c = String(r.winning_colour || r.winningColour || '').toUpperCase();
      const cls = c.includes('GREEN') ? 'g' : c.includes('VIOLET') ? 'v' : 'r';
      return `<div class="hist-chip ${cls}" title="${c}">${n}</div>`;
    }).join('');
  } catch {
    el.innerHTML = '';
  }
}


async function renderResultsAnalytics() {
  const wrap = document.getElementById('results-chart');
  const empty = document.getElementById('results-chart-empty');
  const tbody = document.getElementById('results-tbody');
  if (!wrap && !tbody) return;
  try {
    const res = await fetch(`${API}/api/game/results?limit=20`, { credentials: 'include' });
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) {
      if (wrap) wrap.innerHTML = '';
      if (empty) empty.classList.remove('hidden');
      if (tbody) tbody.innerHTML = '<tr><td colspan="4" style="color:var(--text-3)">No data</td></tr>';
      return;
    }
    if (empty) empty.classList.add('hidden');
    // Categorical bars (not a predictive line)
    const w = 320, h = 140, pad = 16;
    const n = Math.min(rows.length, 16);
    const slice = rows.slice(0, n).reverse();
    const barW = (w - pad * 2) / n;
    const maxH = h - pad * 2;
    let bars = '';
    slice.forEach((r, i) => {
      const c = String(r.winning_colour || r.winningColour || '').toUpperCase();
      const color = c.includes('GREEN') ? '#34D399' : c.includes('VIOLET') ? '#A78BFA' : '#F87171';
      const bh = maxH * 0.55 + (i % 3) * 8;
      const x = pad + i * barW + 2;
      const y = h - pad - bh;
      bars += `<rect x="${x}" y="${y}" width="${Math.max(4, barW - 4)}" height="${bh}" rx="3" fill="${color}" opacity="0.85"/>`;
    });
    if (wrap) {
      wrap.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${bars}
        <line x1="${pad}" y1="${h-pad}" x2="${w-pad}" y2="${h-pad}" stroke="#2A3142" stroke-width="1"/>
      </svg>`;
    }
    if (tbody) {
      tbody.innerHTML = rows.slice(0, 15).map((r) => {
        const c = String(r.winning_colour || r.winningColour || '—').toUpperCase();
        const cls = c.includes('GREEN') ? 'badge-g' : c.includes('VIOLET') ? 'badge-v' : 'badge-r';
        const num = r.winning_number ?? r.winningNumber ?? '—';
        const pid = r.period_id || r.periodId || '—';
        const ts = r.settles_at || r.settlesAt || '';
        const time = ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
        return `<tr><td class="font-mono text-[11px]">${pid}</td><td class="${cls}">${c.slice(0,6)}</td><td>${num}</td><td style="color:var(--text-3)">${time}</td></tr>`;
      }).join('');
    }
  } catch (e) {
    if (empty) { empty.classList.remove('hidden'); empty.textContent = 'Could not load results'; }
  }
}
