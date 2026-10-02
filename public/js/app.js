/* global Telegram, io */

const state = {
  user: null,
  token: localStorage.getItem('token') || null,
  mode: 'COLOR',
  selected: null,
  chip: 100,
  round: null,
  config: null,
  socket: null,
  isAdmin: false
};

const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor('#0b0f19');
  tg.setBackgroundColor('#0b0f19');
}

// ---------- Helpers ----------
function toast(msg, ms = 2500) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.opacity = '1';
  setTimeout(() => { el.style.opacity = '0'; }, ms);
}

function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  if (tg?.initData) headers['X-Telegram-Init-Data'] = tg.initData;

  return fetch('/api' + path, {
    ...opts,
    headers,
    credentials: 'include',
    body: opts.body ? JSON.stringify(opts.body) : undefined
  }).then(async r => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
  });
}

// ---------- Age gate ----------
function acceptAge() {
  localStorage.setItem('age_ok', '1');
  document.getElementById('age-gate').classList.add('hidden');
}
if (!localStorage.getItem('age_ok')) {
  document.getElementById('age-gate').classList.remove('hidden');
}

// ---------- Auth ----------
async function loginWithTelegram() {
  try {
    if (tg?.initData) {
      const data = await api('/auth/telegram', {
        method: 'POST',
        body: { initData: tg.initData }
      });
      onLogin(data);
    } else {
      // Fallback: open Telegram Login Widget flow or ask user to open inside Telegram
      toast('Please open this app inside Telegram');
      // For browser testing you can paste a mock – in production always use Mini App
    }
  } catch (e) {
    toast(e.message);
  }
}

function onLogin(data) {
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem('token', data.token);
  document.getElementById('balance-value').textContent = '₹' + Number(data.user.balance).toFixed(2);
  document.getElementById('bottom-nav').classList.remove('hidden');
  showView('game');
  connectSocket();
  loadRound();
  checkStaffAccess();
}

async function tryRestoreSession() {
  if (!state.token) return;
  try {
    const user = await api('/auth/me');
    state.user = user;
    document.getElementById('balance-value').textContent = '₹' + Number(user.balance).toFixed(2);
    document.getElementById('bottom-nav').classList.remove('hidden');
    showView('game');
    connectSocket();
    loadRound();
    checkStaffAccess();
  } catch {
    localStorage.removeItem('token');
    state.token = null;
  }
}

async function checkStaffAccess() {
  try {
    const me = await api('/admin/me');
    state.isAdmin = true;
    state.staff = me;
    document.getElementById('nav-admin').classList.remove('hidden');
  } catch {
    state.isAdmin = false;
    document.getElementById('nav-admin').classList.add('hidden');
  }
}

// ---------- Views ----------
function showView(name) {
  ['landing', 'game', 'wallet', 'history', 'support', 'admin'].forEach(v => {
    const el = document.getElementById('view-' + v);
    if (el) el.classList.toggle('hidden', v !== name);
  });
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.view === name);
  });
  if (name === 'wallet') loadWallet();
  if (name === 'history') loadHistory();
  if (name === 'support') loadSupport();
  if (name === 'admin') loadAdmin();
}

// ---------- Game ----------
function setMode(mode) {
  state.mode = mode;
  state.selected = null;
  document.getElementById('tab-color').className = mode === 'COLOR'
    ? 'flex-1 py-2 rounded-xl font-semibold bg-accent text-white'
    : 'flex-1 py-2 rounded-xl font-semibold bg-white/5 text-gray-400';
  document.getElementById('tab-number').className = mode === 'NUMBER'
    ? 'flex-1 py-2 rounded-xl font-semibold bg-accent text-white'
    : 'flex-1 py-2 rounded-xl font-semibold bg-white/5 text-gray-400';
  document.getElementById('panel-color').classList.toggle('hidden', mode !== 'COLOR');
  document.getElementById('panel-number').classList.toggle('hidden', mode !== 'NUMBER');
  updateBetButton();
  loadRound();
}

function selectOutcome(sel) {
  state.selected = sel;
  if (state.mode === 'COLOR') {
    document.getElementById('btn-red').classList.toggle('selected', sel === 'RED');
    document.getElementById('btn-green').classList.toggle('selected', sel === 'GREEN');
  } else {
    document.querySelectorAll('.number-btn').forEach(b => {
      b.classList.toggle('selected', b.dataset.n === String(sel));
    });
  }
  updateBetButton();
}

function setChip(v) {
  state.chip = v;
  document.querySelectorAll('.chip').forEach(c => {
    c.classList.toggle('active', Number(c.dataset.v) === v);
  });
  updateBetButton();
}

function updateBetButton() {
  const btn = document.getElementById('btn-place-bet');
  if (!state.selected || !state.round || state.round.status !== 'OPEN') {
    btn.disabled = true;
    btn.textContent = state.round?.status === 'LOCKED' ? 'Betting closed' : 'Select colour / number';
  } else {
    btn.disabled = false;
    btn.textContent = `Bet ₹${state.chip} on ${state.selected}`;
  }
}

async function loadRound() {
  try {
    const data = await api('/game/round/current?gameType=' + state.mode);
    state.round = data.round;
    state.config = data.config;
    renderRound(data.round, data.myBets || []);
    if (state.mode === 'NUMBER') renderNumberGrid();
  } catch (e) {
    console.error(e);
  }
}

function renderRound(round, myBets) {
  document.getElementById('period-id').textContent = round.periodId || round.period_id;
  const status = round.status;
  const badge = document.getElementById('status-badge');
  badge.textContent = status;
  badge.className = 'px-3 py-1 rounded-full text-xs font-bold ' +
    (status === 'OPEN' ? 'bg-green-500/20 text-green-400' :
     status === 'LOCKED' ? 'bg-yellow-500/20 text-yellow-400' :
     'bg-gray-500/20 text-gray-400');

  // Pool %
  if (state.mode === 'COLOR') {
    const total = (round.totalRed || 0) + (round.totalGreen || 0) || 1;
    document.getElementById('pool-red').textContent = Math.round(((round.totalRed || 0) / total) * 100) + '% pool';
    document.getElementById('pool-green').textContent = Math.round(((round.totalGreen || 0) / total) * 100) + '% pool';
  }

  // My bets
  const myEl = document.getElementById('my-bets-current');
  if (myBets.length) {
    myEl.innerHTML = myBets.map(b =>
      `<div class="bg-white/5 rounded-lg px-3 py-2">You bet ₹${b.amount} on <b>${b.selection}</b> (${b.status})</div>`
    ).join('');
  } else {
    myEl.innerHTML = '';
  }

  updateBetButton();
  startCountdown(round);
}

function renderNumberGrid() {
  const set = state.config ? JSON.parse(state.config.number_set || '["0","1","2","3","4","5","6"]') : ['0','1','2','3','4','5','6'];
  const grid = document.getElementById('number-grid');
  const totals = typeof state.round.totalPerNumber === 'string'
    ? JSON.parse(state.round.totalPerNumber || '{}')
    : (state.round.totalPerNumber || {});
  const totalStake = Object.values(totals).reduce((a, b) => a + Number(b), 0) || 1;

  grid.innerHTML = set.map(n => {
    const pct = Math.round(((totals[n] || 0) / totalStake) * 100);
    return `<button onclick="selectOutcome('${n}')" data-n="${n}"
      class="number-btn h-16 rounded-xl bg-white/5 border border-white/10 flex flex-col items-center justify-center active:scale-95">
      <span class="font-bold text-lg">${n}</span>
      <span class="text-[10px] text-amber-400/80">6.45x</span>
      <span class="text-[9px] text-gray-500">${pct}%</span>
    </button>`;
  }).join('');
}

let countdownTimer = null;
function startCountdown(round) {
  if (countdownTimer) clearInterval(countdownTimer);
  const locksAt = new Date(round.locksAt || round.locks_at).getTime();
  const settlesAt = new Date(round.settlesAt || round.settles_at).getTime();
  const opensAt = new Date(round.opensAt || round.opens_at).getTime();
  const duration = settlesAt - opensAt;

  function tick() {
    const now = Date.now();
    const target = round.status === 'OPEN' ? locksAt : settlesAt;
    const left = Math.max(0, Math.ceil((target - now) / 1000));
    const m = String(Math.floor(left / 60)).padStart(2, '0');
    const s = String(left % 60).padStart(2, '0');
    document.getElementById('countdown').textContent = `${m}:${s}`;

    const progress = Math.max(0, Math.min(100, ((settlesAt - now) / duration) * 100));
    document.getElementById('progress-bar').style.width = progress + '%';
    document.getElementById('progress-bar').className =
      'h-full transition-all duration-1000 ' + (left <= 15 ? 'bg-red-500' : 'bg-accent');

    if (left <= 0) loadRound();
  }
  tick();
  countdownTimer = setInterval(tick, 1000);
}

async function placeBet() {
  if (!state.selected || !state.round) return;
  try {
    const data = await api('/game/bet', {
      method: 'POST',
      body: {
        roundId: state.round.id,
        gameType: state.mode,
        selection: state.selected,
        amount: state.chip,
        idempotencyKey: crypto.randomUUID()
      }
    });
    document.getElementById('balance-value').textContent = '₹' + Number(data.balance).toFixed(2);
    toast(`Bet placed! Potential ₹${data.potentialPayout}`);
    loadRound();
    if (tg?.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
  } catch (e) {
    toast(e.message);
    if (tg?.HapticFeedback) tg.HapticFeedback.notificationOccurred('error');
  }
}

// ---------- Socket ----------
function connectSocket() {
  if (state.socket) return;
  state.socket = io({ transports: ['websocket', 'polling'] });
  state.socket.on('connect', () => {
    state.socket.emit('join', state.mode);
  });
  state.socket.on('round:new', () => loadRound());
  state.socket.on('round:locked', () => loadRound());
  state.socket.on('round:settled', (data) => {
    toast(data.winningColour || data.winningNumber
      ? `Result: ${data.winningColour || data.winningNumber}`
      : 'Round settled');
    loadRound();
    // refresh balance
    api('/auth/me').then(u => {
      document.getElementById('balance-value').textContent = '₹' + Number(u.balance).toFixed(2);
    }).catch(() => {});
  });
}

// ---------- Wallet ----------
async function loadWallet() {
  try {
    const data = await api('/wallet/balance');
    document.getElementById('wallet-balance').textContent = '₹' + Number(data.balance).toFixed(2);
    document.getElementById('balance-value').textContent = '₹' + Number(data.balance).toFixed(2);
    const list = document.getElementById('tx-list');
    list.innerHTML = (data.transactions || []).map(t => `
      <div class="flex justify-between bg-card rounded-lg px-3 py-2 border border-white/5">
        <span>${t.type}</span>
        <span class="${t.amount >= 0 ? 'text-green-400' : 'text-red-400'}">${t.amount >= 0 ? '+' : ''}${Number(t.amount).toFixed(2)}</span>
      </div>
    `).join('') || '<div class="text-gray-500 text-sm">No transactions yet</div>';
  } catch (e) { toast(e.message); }
}

async function showDeposit() {
  const el = document.getElementById('wallet-form');
  el.classList.remove('hidden');
  el.innerHTML = '<div class="text-sm text-gray-400">Loading payment methods…</div>';

  try {
    const data = await api('/wallet/payment-methods');
    state.payInfo = data;
    const methods = data.methods || [];
    if (!methods.length) {
      el.innerHTML = '<div class="text-sm text-red-400">No payment methods configured. Ask admin to add UPI / USDT / Bank in Admin panel.</div>';
      return;
    }

    const opts = methods.map((m, i) =>
      `<option value="${m.id}" ${i === 0 ? 'selected' : ''}>${m.name} (${m.type})</option>`
    ).join('');

    el.innerHTML = `
      <div class="font-semibold">Add Money</div>
      <p class="text-xs text-gray-400">${data.depositNotice || ''}</p>
      <p class="text-xs text-gray-500">Min ${data.currencySymbol || '₹'}${data.minDeposit || 0} · Max ${data.currencySymbol || '₹'}${data.maxDeposit || '—'}</p>
      <label class="text-xs text-gray-400">Payment method</label>
      <select id="dep-method-id" onchange="onDepositMethodChange()" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm">${opts}</select>
      <div id="dep-method-details" class="bg-white/5 rounded-lg p-3 text-xs space-y-1 border border-white/10"></div>
      <input id="dep-amount" type="number" placeholder="Amount" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm" />
      <input id="dep-utr" type="text" placeholder="UTR / Txn ID / TxHash" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm" />
      <label class="text-xs text-gray-400">Payment screenshot (optional)</label>
      <input id="dep-proof" type="file" accept="image/*" class="text-xs" />
      <button onclick="submitDeposit()" class="w-full py-2 rounded-lg bg-green-600 font-semibold text-sm">Submit Deposit Request</button>
    `;
    onDepositMethodChange();
  } catch (e) {
    el.innerHTML = `<div class="text-sm text-red-400">${e.message}</div>`;
  }
}

function onDepositMethodChange() {
  const id = document.getElementById('dep-method-id')?.value;
  const m = (state.payInfo?.methods || []).find(x => x.id === id);
  const box = document.getElementById('dep-method-details');
  if (!m || !box) return;
  box.innerHTML = `
    <div><span class="text-gray-400">Pay to:</span> <b class="text-white break-all">${m.account_id}</b>
      <button type="button" class="ml-2 text-accent underline" onclick="navigator.clipboard.writeText('${String(m.account_id).replace(/'/g, "\\'")}')">Copy</button>
    </div>
    ${m.account_name ? `<div><span class="text-gray-400">Name:</span> ${m.account_name}</div>` : ''}
    ${m.network ? `<div><span class="text-gray-400">Network:</span> ${m.network}</div>` : ''}
    ${m.instructions ? `<div class="text-gray-300 mt-1">${m.instructions}</div>` : ''}
  `;
}

async function submitDeposit() {
  const amount = document.getElementById('dep-amount').value;
  const utr = document.getElementById('dep-utr').value;
  const methodId = document.getElementById('dep-method-id')?.value;
  const m = (state.payInfo?.methods || []).find(x => x.id === methodId);
  const fileInput = document.getElementById('dep-proof');
  const fd = new FormData();
  fd.append('amount', amount);
  fd.append('utr', utr);
  if (methodId) fd.append('methodId', methodId);
  if (m) fd.append('method', m.name);
  if (fileInput?.files?.[0]) fd.append('proof', fileInput.files[0]);

  try {
    const headers = {};
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (tg?.initData) headers['X-Telegram-Init-Data'] = tg.initData;
    const r = await fetch('/api/wallet/deposit', { method: 'POST', headers, body: fd, credentials: 'include' });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    toast(data.message || 'Submitted');
    document.getElementById('wallet-form').classList.add('hidden');
  } catch (e) { toast(e.message); }
}

async function showWithdraw() {
  const el = document.getElementById('wallet-form');
  el.classList.remove('hidden');
  let notice = '';
  let minW = 100;
  try {
    const data = await api('/wallet/payment-methods');
    notice = data.withdrawNotice || '';
    minW = data.minWithdraw || 100;
    state.payInfo = data;
  } catch (_) {}

  el.innerHTML = `
    <div class="font-semibold">Withdraw Request</div>
    <p class="text-xs text-gray-400">${notice}</p>
    <p class="text-xs text-gray-500">Minimum: ₹${minW}</p>
    <input id="wd-amount" type="number" placeholder="Amount" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm" />
    <input id="wd-address" type="text" placeholder="Your UPI ID / USDT Address / Bank details" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm" />
    <select id="wd-method" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm">
      <option value="UPI">UPI</option>
      <option value="USDT-TRC20">USDT-TRC20</option>
      <option value="BANK">Bank Transfer</option>
    </select>
    <button onclick="submitWithdraw()" class="w-full py-2 rounded-lg bg-red-600 font-semibold text-sm">Request Withdraw</button>
  `;
}

async function submitWithdraw() {
  try {
    await api('/wallet/withdraw', {
      method: 'POST',
      body: {
        amount: document.getElementById('wd-amount').value,
        address: document.getElementById('wd-address').value,
        method: document.getElementById('wd-method').value
      }
    });
    toast('Withdraw requested');
    document.getElementById('wallet-form').classList.add('hidden');
    loadWallet();
  } catch (e) { toast(e.message); }
}

// ---------- History ----------
async function loadHistory() {
  try {
    const bets = await api('/game/my-bets');
    const list = document.getElementById('history-list');
    list.innerHTML = bets.map(b => `
      <div class="bg-card rounded-xl p-3 border border-white/5 flex justify-between items-center text-sm">
        <div>
          <div class="font-medium">${b.selection} · ₹${b.amount}</div>
          <div class="text-xs text-gray-500">${b.period_id} · ${b.game_type}</div>
        </div>
        <div class="text-right">
          <div class="${b.status === 'WON' ? 'text-green-400' : b.status === 'LOST' ? 'text-red-400' : 'text-gray-400'} font-semibold">${b.status}</div>
          ${b.payout_amount ? `<div class="text-xs">+₹${Number(b.payout_amount).toFixed(2)}</div>` : ''}
        </div>
      </div>
    `).join('') || '<div class="text-gray-500">No bets yet</div>';
  } catch (e) { toast(e.message); }
}

// ---------- Admin ----------
async function loadAdmin() {
  try {
    const dash = await api('/admin/dashboard');
    document.getElementById('admin-dashboard').innerHTML = `
      <div class="bg-card rounded-xl p-3 border border-white/5"><div class="text-xs text-gray-400">Users</div><div class="text-lg font-bold">${dash.totalUsers}</div></div>
      <div class="bg-card rounded-xl p-3 border border-white/5"><div class="text-xs text-gray-400">Today GGR</div><div class="text-lg font-bold">₹${dash.todayGGR}</div></div>
      <div class="bg-card rounded-xl p-3 border border-white/5"><div class="text-xs text-gray-400">Pending Dep</div><div class="text-lg font-bold">${dash.pendingDeposits}</div></div>
      <div class="bg-card rounded-xl p-3 border border-white/5"><div class="text-xs text-gray-400">Pending WD</div><div class="text-lg font-bold">${dash.pendingWithdraws}</div></div>
    `;

    const deps = await api('/admin/deposits?status=PENDING');
    const wds = await api('/admin/withdrawals?status=PENDING');
    let html = `
      <div class="font-semibold text-sm mt-2">Quick credit (offline / outside payment)</div>
      <div class="bg-card rounded-xl p-3 border border-white/5 space-y-2 text-xs">
        <input id="credit-tg" placeholder="User Telegram ID (numbers only)" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
        <input id="credit-amt" type="number" placeholder="Amount (+ credit / − debit)" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
        <input id="credit-utr" placeholder="UTR / note (optional)" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
        <input id="credit-reason" placeholder="Reason (required)" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
        <button onclick="doQuickCredit()" class="w-full py-2 rounded-lg bg-green-600 font-semibold">Add / Adjust balance</button>
      </div>
      <div class="font-semibold text-sm mt-3">Pending deposits</div>`;
    deps.forEach(d => {
      html += `<div class="bg-card rounded-lg p-3 border border-white/5">
        <div class="text-xs">Requested ₹${d.amount} · ${d.method} · ${d.username || d.telegram_id}</div>
        <div class="text-[10px] text-gray-500">UTR: ${d.utr || '—'} · TG: ${d.telegram_id}</div>
        <input id="dep-actual-${d.id}" type="number" placeholder="Actual received (if different)" value="${d.amount}" class="w-full mt-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs" />
        <input id="dep-note-${d.id}" placeholder="Note (optional)" class="w-full mt-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs" />
        <div class="flex gap-2 mt-2">
          <button onclick="approveDep('${d.id}')" class="flex-1 py-1 rounded bg-green-600 text-xs">Approve</button>
          <button onclick="rejectDep('${d.id}')" class="flex-1 py-1 rounded bg-red-600 text-xs">Reject</button>
        </div>
      </div>`;
    });
    wds.forEach(w => {
      html += `<div class="bg-card rounded-lg p-3 border border-white/5">
        <div class="text-xs">Withdraw ₹${w.amount} · ${w.address}</div>
        <div class="flex gap-2 mt-2">
          <button onclick="approveWd('${w.id}')" class="flex-1 py-1 rounded bg-green-600 text-xs">Mark Paid</button>
          <button onclick="rejectWd('${w.id}')" class="flex-1 py-1 rounded bg-red-600 text-xs">Reject</button>
        </div>
      </div>`;
    });
    if (!deps.length && !wds.length) html += '<div class="text-gray-500 text-sm">No pending deposit/withdraw</div>';

    // Support tickets (staff inbox)
    try {
      const tickets = await api('/admin/tickets?status=OPEN');
      html += `<div class="font-semibold text-sm mt-4">Open support tickets</div>`;
      if (!tickets.length) html += '<div class="text-gray-500 text-xs">No open tickets</div>';
      tickets.forEach(t => {
        html += `<div class="bg-card rounded-lg p-3 border border-white/5 text-xs">
          <div class="font-medium">${t.subject}</div>
          <div class="text-gray-500">${t.username || t.telegram_id} · bal ₹${t.balance}</div>
          <input id="tkt-reply-${t.id}" placeholder="Reply to user…" class="w-full mt-1 bg-white/5 border border-white/10 rounded px-2 py-1" />
          <div class="flex gap-2 mt-1">
            <button onclick="staffReplyTicket('${t.id}')" class="flex-1 py-1 rounded bg-accent text-xs">Reply</button>
            <button onclick="staffCloseTicket('${t.id}')" class="flex-1 py-1 rounded bg-white/10 text-xs">Close</button>
          </div>
        </div>`;
      });
    } catch (_) {}

    // Staff management (owner)
    if (state.staff?.isSuperAdmin) {
      try {
        const staffList = await api('/admin/staff');
        html += `<div class="font-semibold text-sm mt-4">Support staff</div>`;
        staffList.forEach(s => {
          html += `<div class="bg-card rounded-lg p-2 border border-white/5 text-xs flex justify-between items-center">
            <span>${s.name || '—'} · ${s.telegram_id} · ${s.is_active ? 'ON' : 'OFF'}</span>
            <button onclick="removeStaff('${s.id}')" class="px-2 py-1 rounded bg-red-600/80 text-[10px]">Remove</button>
          </div>`;
        });
        html += `<div class="bg-card rounded-xl p-3 border border-white/5 space-y-2 text-xs mt-2">
          <div class="font-semibold">Add support person</div>
          <input id="staff-tg" placeholder="Their Telegram ID" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
          <input id="staff-name" placeholder="Display name" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
          <button onclick="addStaff()" class="w-full py-2 rounded-lg bg-accent font-semibold">Add staff</button>
        </div>`;
      } catch (_) {}
    }

    // Payment methods manager
    const methods = await api('/admin/payment-methods');
    html += `<div class="font-semibold text-sm mt-4">Payment methods (shown on Deposit)</div>`;
    methods.forEach(m => {
      const on = m.is_active ? 'ON' : 'OFF';
      const onCls = m.is_active ? 'bg-green-600' : 'bg-gray-600';
      html += `<div class="bg-card rounded-lg p-3 border border-white/5 text-xs space-y-1">
        <div class="flex justify-between items-center">
          <b>${m.name}</b> <span class="text-gray-400">${m.type}</span>
        </div>
        <div class="break-all text-gray-300">${m.account_id}</div>
        ${m.account_name ? `<div>Name: ${m.account_name}</div>` : ''}
        ${m.network ? `<div>Network: ${m.network}</div>` : ''}
        <div class="flex gap-2 mt-2">
          <button onclick="togglePayMethod('${m.id}')" class="flex-1 py-1 rounded ${onCls} text-xs">${on}</button>
          <button onclick="editPayMethod('${m.id}')" class="flex-1 py-1 rounded bg-white/10 text-xs">Edit</button>
          <button onclick="deletePayMethod('${m.id}')" class="flex-1 py-1 rounded bg-red-600/80 text-xs">Delete</button>
        </div>
      </div>`;
    });
    html += `<button onclick="showAddPayMethod()" class="w-full py-2 rounded-xl bg-accent font-semibold text-sm mt-2">+ Add payment method</button>`;
    html += `<div id="admin-pm-form" class="hidden mt-2"></div>`;

    // Game settings
    const cfg = await api('/admin/config');
    html += `<div class="font-semibold text-sm mt-4">Game & limits (change anytime)</div>
    <div class="bg-card rounded-xl p-3 border border-white/5 space-y-2 text-xs" id="admin-cfg-form">
      <div class="grid grid-cols-2 gap-2">
        <label>Colour payout<input id="cfg-colour_payout" type="number" step="0.01" value="${cfg.colour_payout}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Number payout<input id="cfg-number_payout" type="number" step="0.01" value="${cfg.number_payout}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Min bet<input id="cfg-min_bet" type="number" value="${cfg.min_bet}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Max bet<input id="cfg-max_bet" type="number" value="${cfg.max_bet}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Min deposit<input id="cfg-min_deposit" type="number" value="${cfg.min_deposit || 100}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Max deposit<input id="cfg-max_deposit" type="number" value="${cfg.max_deposit || 100000}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Min withdraw<input id="cfg-min_withdraw" type="number" value="${cfg.min_withdraw}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Max withdraw<input id="cfg-max_withdraw" type="number" value="${cfg.max_withdraw || 50000}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Round sec<input id="cfg-round_duration_sec" type="number" value="${cfg.round_duration_sec}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Betting sec<input id="cfg-betting_window_sec" type="number" value="${cfg.betting_window_sec}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Currency<input id="cfg-currency" value="${cfg.currency || 'INR'}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
        <label>Symbol<input id="cfg-currency_symbol" value="${cfg.currency_symbol || '₹'}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
      </div>
      <label class="block">Site name<input id="cfg-site_name" value="${cfg.site_name || ''}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5" /></label>
      <label class="block">Deposit notice<textarea id="cfg-deposit_notice" rows="2" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5">${cfg.deposit_notice || ''}</textarea></label>
      <label class="block">Withdraw notice<textarea id="cfg-withdraw_notice" rows="2" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1 mt-0.5">${cfg.withdraw_notice || ''}</textarea></label>
      <label class="flex items-center gap-2"><input id="cfg-maintenance_mode" type="checkbox" ${cfg.maintenance_mode ? 'checked' : ''}/> Maintenance mode</label>
      <button onclick="saveConfig()" class="w-full py-2 rounded-lg bg-accent font-semibold">Save settings</button>
    </div>`;

    document.getElementById('admin-pending').innerHTML = html;
  } catch (e) {
    document.getElementById('admin-dashboard').innerHTML = `<div class="text-red-400 text-sm col-span-2">${e.message}</div>`;
  }
}

async function saveConfig() {
  const body = {
    colour_payout: Number(document.getElementById('cfg-colour_payout').value),
    number_payout: Number(document.getElementById('cfg-number_payout').value),
    min_bet: Number(document.getElementById('cfg-min_bet').value),
    max_bet: Number(document.getElementById('cfg-max_bet').value),
    min_deposit: Number(document.getElementById('cfg-min_deposit').value),
    max_deposit: Number(document.getElementById('cfg-max_deposit').value),
    min_withdraw: Number(document.getElementById('cfg-min_withdraw').value),
    max_withdraw: Number(document.getElementById('cfg-max_withdraw').value),
    round_duration_sec: Number(document.getElementById('cfg-round_duration_sec').value),
    betting_window_sec: Number(document.getElementById('cfg-betting_window_sec').value),
    currency: document.getElementById('cfg-currency').value,
    currency_symbol: document.getElementById('cfg-currency_symbol').value,
    site_name: document.getElementById('cfg-site_name').value,
    deposit_notice: document.getElementById('cfg-deposit_notice').value,
    withdraw_notice: document.getElementById('cfg-withdraw_notice').value,
    maintenance_mode: document.getElementById('cfg-maintenance_mode').checked ? 1 : 0
  };
  try {
    await api('/admin/config', { method: 'POST', body });
    toast('Settings saved');
  } catch (e) { toast(e.message); }
}

function showAddPayMethod(edit) {
  const el = document.getElementById('admin-pm-form');
  el.classList.remove('hidden');
  const m = edit || {};
  el.innerHTML = `
    <div class="bg-card rounded-xl p-3 border border-white/5 space-y-2 text-xs">
      <div class="font-semibold">${m.id ? 'Edit' : 'Add'} payment method</div>
      <select id="pm-type" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1">
        <option value="UPI" ${m.type==='UPI'?'selected':''}>UPI</option>
        <option value="USDT" ${m.type==='USDT'?'selected':''}>USDT</option>
        <option value="BANK" ${m.type==='BANK'?'selected':''}>Bank</option>
        <option value="OTHER" ${m.type==='OTHER'?'selected':''}>Other</option>
      </select>
      <input id="pm-name" placeholder="Display name (e.g. PhonePe UPI)" value="${m.name||''}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
      <input id="pm-account_name" placeholder="Account holder name" value="${m.account_name||''}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
      <input id="pm-account_id" placeholder="UPI ID / Wallet / Account no" value="${m.account_id||''}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
      <input id="pm-network" placeholder="Network (e.g. TRC20) optional" value="${m.network||''}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
      <textarea id="pm-instructions" placeholder="Instructions for users" rows="2" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1">${m.instructions||''}</textarea>
      <input id="pm-sort" type="number" placeholder="Sort order" value="${m.sort_order||0}" class="w-full bg-white/5 border border-white/10 rounded px-2 py-1" />
      <button onclick="savePayMethod('${m.id||''}')" class="w-full py-2 rounded-lg bg-green-600 font-semibold">Save method</button>
    </div>`;
}

async function savePayMethod(id) {
  const body = {
    type: document.getElementById('pm-type').value,
    name: document.getElementById('pm-name').value,
    account_name: document.getElementById('pm-account_name').value,
    account_id: document.getElementById('pm-account_id').value,
    network: document.getElementById('pm-network').value,
    instructions: document.getElementById('pm-instructions').value,
    sort_order: Number(document.getElementById('pm-sort').value) || 0,
    is_active: 1
  };
  try {
    if (id) await api('/admin/payment-methods/' + id, { method: 'PUT', body });
    else await api('/admin/payment-methods', { method: 'POST', body });
    toast('Payment method saved');
    loadAdmin();
  } catch (e) { toast(e.message); }
}

async function togglePayMethod(id) {
  try { await api('/admin/payment-methods/' + id + '/toggle', { method: 'POST' }); loadAdmin(); }
  catch (e) { toast(e.message); }
}

async function deletePayMethod(id) {
  if (!confirm('Delete this payment method?')) return;
  try { await api('/admin/payment-methods/' + id, { method: 'DELETE' }); loadAdmin(); }
  catch (e) { toast(e.message); }
}

async function editPayMethod(id) {
  try {
    const all = await api('/admin/payment-methods');
    const m = all.find(x => x.id === id);
    if (m) showAddPayMethod(m);
  } catch (e) { toast(e.message); }
}

async function approveDep(id) {
  const actual = document.getElementById('dep-actual-' + id)?.value;
  const note = document.getElementById('dep-note-' + id)?.value;
  try {
    const r = await api('/admin/deposits/' + id + '/approve', {
      method: 'POST',
      body: { actual_amount: actual, note }
    });
    toast('Credited ₹' + (r.credited ?? actual));
    loadAdmin();
  } catch (e) { toast(e.message); }
}
async function rejectDep(id) {
  const note = document.getElementById('dep-note-' + id)?.value || '';
  await api('/admin/deposits/' + id + '/reject', { method: 'POST', body: { note } });
  toast('Rejected');
  loadAdmin();
}
async function approveWd(id) { await api('/admin/withdrawals/' + id + '/approve', { method: 'POST' }); toast('Marked paid'); loadAdmin(); }
async function rejectWd(id) { await api('/admin/withdrawals/' + id + '/reject', { method: 'POST', body: {} }); toast('Rejected + refunded'); loadAdmin(); }

async function doQuickCredit() {
  try {
    const r = await api('/admin/credit', {
      method: 'POST',
      body: {
        telegram_id: document.getElementById('credit-tg').value.trim(),
        amount: document.getElementById('credit-amt').value,
        utr: document.getElementById('credit-utr').value,
        reason: document.getElementById('credit-reason').value
      }
    });
    toast(`Done. New balance ₹${r.balance} (${r.user?.username || r.user?.telegramId})`);
    loadAdmin();
  } catch (e) { toast(e.message); }
}

// ---------- User Support ----------
async function loadSupport() {
  try {
    const tickets = await api('/support/tickets');
    const list = document.getElementById('support-list');
    list.innerHTML = tickets.map(t => `
      <button onclick="openTicket('${t.id}')" class="w-full text-left bg-card rounded-lg p-3 border border-white/5">
        <div class="font-medium text-sm">${t.subject}</div>
        <div class="text-[10px] text-gray-500">${t.status} · ${t.updated_at}</div>
      </button>
    `).join('') || '<div class="text-gray-500 text-sm">No tickets yet</div>';
  } catch (e) { toast(e.message); }
}

async function createTicket() {
  try {
    await api('/support/tickets', {
      method: 'POST',
      body: {
        subject: document.getElementById('sup-subject').value,
        message: document.getElementById('sup-message').value
      }
    });
    toast('Ticket sent');
    document.getElementById('sup-subject').value = '';
    document.getElementById('sup-message').value = '';
    loadSupport();
  } catch (e) { toast(e.message); }
}

async function openTicket(id) {
  try {
    const data = await api('/support/tickets/' + id);
    const el = document.getElementById('support-thread');
    el.classList.remove('hidden');
    el.innerHTML = `
      <div class="font-semibold text-sm">${data.ticket.subject} · ${data.ticket.status}</div>
      <div class="space-y-2 max-h-60 overflow-y-auto">
        ${data.messages.map(m => `
          <div class="text-xs p-2 rounded-lg ${m.sender_type === 'USER' ? 'bg-white/5' : 'bg-accent/20'}">
            <div class="text-[10px] text-gray-500">${m.sender_type} · ${m.created_at}</div>
            <div>${m.message}</div>
          </div>
        `).join('')}
      </div>
      ${data.ticket.status !== 'CLOSED' ? `
        <textarea id="sup-reply" rows="2" placeholder="Reply…" class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm"></textarea>
        <button onclick="replyTicket('${id}')" class="w-full py-2 rounded-lg bg-accent text-sm font-semibold">Reply</button>
      ` : ''}
    `;
  } catch (e) { toast(e.message); }
}

async function replyTicket(id) {
  try {
    await api('/support/tickets/' + id + '/reply', {
      method: 'POST',
      body: { message: document.getElementById('sup-reply').value }
    });
    openTicket(id);
    loadSupport();
  } catch (e) { toast(e.message); }
}

async function staffReplyTicket(id) {
  try {
    await api('/admin/tickets/' + id + '/reply', {
      method: 'POST',
      body: { message: document.getElementById('tkt-reply-' + id).value, status: 'PENDING_USER' }
    });
    toast('Replied');
    loadAdmin();
  } catch (e) { toast(e.message); }
}

async function staffCloseTicket(id) {
  try {
    await api('/admin/tickets/' + id + '/close', { method: 'POST' });
    toast('Closed');
    loadAdmin();
  } catch (e) { toast(e.message); }
}

async function addStaff() {
  try {
    await api('/admin/staff', {
      method: 'POST',
      body: {
        telegram_id: document.getElementById('staff-tg').value.trim(),
        name: document.getElementById('staff-name').value.trim()
      }
    });
    toast('Staff added');
    loadAdmin();
  } catch (e) { toast(e.message); }
}

async function removeStaff(id) {
  if (!confirm('Remove this support person?')) return;
  try {
    await api('/admin/staff/' + id, { method: 'DELETE' });
    toast('Removed');
    loadAdmin();
  } catch (e) { toast(e.message); }
}

async function downloadBackup() {
  try {
    const r = await fetch('/api/admin/export', {
      headers: {
        Authorization: 'Bearer ' + state.token,
        'X-Telegram-Init-Data': tg?.initData || ''
      },
      credentials: 'include'
    });
    if (!r.ok) throw new Error('Export failed');
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'backup.json';
    a.click();
    toast('Backup downloaded');
  } catch (e) { toast(e.message); }
}

async function restoreBackup() {
  const file = document.getElementById('backup-file').files[0];
  if (!file) return toast('Select a file');
  const fd = new FormData();
  fd.append('backup', file);
  try {
    const headers = {};
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (tg?.initData) headers['X-Telegram-Init-Data'] = tg.initData;
    const r = await fetch('/api/admin/restore', { method: 'POST', headers, body: fd, credentials: 'include' });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    toast(data.message);
  } catch (e) { toast(e.message); }
}

// ---------- Results ticker ----------
async function loadTicker() {
  try {
    const results = await api('/game/results?limit=10');
    const el = document.getElementById('ticker');
    el.innerHTML = results.map(r => {
      const res = r.winning_colour || r.winning_number || '—';
      const color = res === 'RED' ? 'text-red-400' : res === 'GREEN' ? 'text-green-400' : 'text-amber-400';
      return `<span class="px-2 py-1 rounded-lg bg-white/5 ${color} font-mono text-xs whitespace-nowrap">${res}</span>`;
    }).join('');
  } catch (_) {}
}

// ---------- Boot ----------
loadTicker();
setInterval(loadTicker, 15000);
tryRestoreSession();

// For testing outside Telegram you can set a mock admin id
window.__ADMIN_ID = ''; // set from env if needed via a small config endpoint later
