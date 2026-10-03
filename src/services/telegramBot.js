const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const fs = require('fs');
const { autoRestoreIfEmpty, saveBackupToDisk, isDatabaseEmpty } = require('./backup');
const db = require('../utils/db');
const { generateId } = require('../utils/helpers');

let bot = null;

// In-memory state for multi-step confirmation flows
// { chatId: { type, data, expiresAt } }
const pendingStates = new Map();

function setState(chatId, type, data, ttlMs = 5 * 60 * 1000) {
  pendingStates.set(chatId, { type, data, expiresAt: Date.now() + ttlMs });
}
function getState(chatId) {
  const s = pendingStates.get(chatId);
  if (!s) return null;
  if (s.expiresAt < Date.now()) { pendingStates.delete(chatId); return null; }
  return s;
}
function clearState(chatId) { pendingStates.delete(chatId); }

const fmt = (n) => `₹${Number(n).toFixed(2)}`;

/* ─────────────────────────────────────────────────────────── */
/* HELPERS FOR OTHER MODULES TO TRIGGER NOTIFICATIONS          */
/* ─────────────────────────────────────────────────────────── */

async function notifyAdminNewDeposit(deposit, user) {
  if (!bot) return;
  const adminId = process.env.ADMIN_TELEGRAM_ID;
  if (!adminId) return;

  const text =
    `💰 <b>New Deposit Request</b>\n\n` +
    `👤 ${user.first_name || ''} @${user.username || '—'}\n` +
    `🆔 <code>${user.telegram_id}</code>\n\n` +
    `💵 Claimed: <b>${fmt(deposit.amount)}</b>\n` +
    `🏦 Method: ${deposit.method}\n` +
    `🔖 UTR: <code>${deposit.utr || '—'}</code>\n\n` +
    `Click Approve to enter actual amount received.`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Approve', callback_data: `dep:approve:${deposit.id}` },
        { text: '❌ Reject', callback_data: `dep:reject:${deposit.id}` },
      ],
      [
        { text: '📱 Open Admin Panel', web_app: { url: `${process.env.WEBAPP_URL}/?view=admin` } },
      ],
    ],
  };

  try {
    await bot.sendMessage(adminId, text, { parse_mode: 'HTML', reply_markup: keyboard });
  } catch (e) {
    console.error('[Bot] notifyAdminNewDeposit failed:', e.message);
  }
}

async function notifyAdminNewWithdrawal(withdrawal, user) {
  if (!bot) return;
  const adminId = process.env.ADMIN_TELEGRAM_ID;
  if (!adminId) return;

  const text =
    `💸 <b>New Withdrawal Request</b>\n\n` +
    `👤 ${user.first_name || ''} @${user.username || '—'}\n` +
    `🆔 <code>${user.telegram_id}</code>\n\n` +
    `💵 Amount: <b>${fmt(withdrawal.amount)}</b>\n` +
    `🏦 Method: ${withdrawal.method}\n` +
    `📍 Address: <code>${withdrawal.address}</code>`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Mark Paid', callback_data: `wd:approve:${withdrawal.id}` },
        { text: '❌ Reject & Refund', callback_data: `wd:reject:${withdrawal.id}` },
      ],
    ],
  };

  try {
    await bot.sendMessage(adminId, text, { parse_mode: 'HTML', reply_markup: keyboard });
  } catch (e) {
    console.error('[Bot] notifyAdminNewWithdrawal failed:', e.message);
  }
}

/* ─────────────────────────────────────────────────────────── */
/* MAIN MENU BUILDERS                                          */
/* ─────────────────────────────────────────────────────────── */

function mainMenuKeyboard(webAppUrl) {
  return {
    inline_keyboard: [
      [{ text: '🎮 Open Betting Zone', web_app: { url: webAppUrl } }],
      [
        { text: '👤 Profile', callback_data: 'menu:profile' },
        { text: '💰 Wallet', callback_data: 'menu:wallet' },
      ],
      [
        { text: '📜 History', callback_data: 'menu:history' },
        { text: '🎁 Refer & Earn', callback_data: 'menu:refer' },
      ],
      [{ text: '💬 Support', callback_data: 'menu:support' }],
    ],
  };
}

function backKeyboard() {
  return {
    inline_keyboard: [[{ text: '⬅️ Back to Menu', callback_data: 'menu:home' }]],
  };
}

/* ─────────────────────────────────────────────────────────── */
/* BOT START                                                   */
/* ─────────────────────────────────────────────────────────── */

function startBot() {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    console.warn('[Bot] BOT_TOKEN not set – Telegram bot disabled');
    return null;
  }

  bot = new TelegramBot(token, { polling: true });
  const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || '');
  const WEBAPP_URL = process.env.WEBAPP_URL || 'https://t.me';

  const isAdmin = (userId) => String(userId) === ADMIN_ID;

  /* ── Register command menu ─────────────────────────────── */
  bot.setMyCommands([
    { command: 'start',   description: '🏠 Main menu' },
    { command: 'play',    description: '🎮 Open Betting Zone' },
    { command: 'profile', description: '👤 My profile' },
    { command: 'wallet',  description: '💰 Wallet & transactions' },
    { command: 'history', description: '📜 My bets' },
    { command: 'refer',   description: '🎁 Refer & earn' },
    { command: 'support', description: '💬 Support' },
    { command: 'help',    description: '❓ Help' },
  ]).catch((e) => console.error('[Bot] setMyCommands failed:', e.message));

  /* ── /start & /help ────────────────────────────────────── */
  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const name = msg.from.first_name || 'Player';
    await bot.sendMessage(chatId,
      `🎨 <b>Colour Predict</b>\n\n` +
      `Hi <b>${name}</b>! Welcome back.\n\n` +
      `⚡ Rounds every 60s · Payouts up to <b>6.45x</b>\n\n` +
      `Choose an option below 👇`,
      { parse_mode: 'HTML', reply_markup: mainMenuKeyboard(WEBAPP_URL) }
    );
  });

  bot.onText(/\/help/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `❓ <b>Help</b>\n\n` +
      `/play — Open betting zone\n` +
      `/profile — Your account info\n` +
      `/wallet — Balance & transactions\n` +
      `/history — Last 10 bets\n` +
      `/refer — Referral link\n` +
      `/support — Contact support\n\n` +
      `Need help fast? Tap Support button below.`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  });

  /* ── /play ─────────────────────────────────────────────── */
  bot.onText(/\/play/, async (msg) => {
    await bot.sendMessage(msg.chat.id, '🎮 Tap to open the betting zone:', {
      reply_markup: { inline_keyboard: [[{ text: '🚀 Open App', web_app: { url: WEBAPP_URL } }]] },
    });
  });

  /* ── /profile ──────────────────────────────────────────── */
  bot.onText(/\/profile/, async (msg) => sendProfile(msg.chat.id, msg.from.id));

  async function sendProfile(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) {
      return bot.sendMessage(chatId, '⚠️ Please open the app first using /start button.', { reply_markup: backKeyboard() });
    }
    const text =
      `👤 <b>Your Profile</b>\n\n` +
      `Name: <b>${u.first_name || '—'}</b>\n` +
      `Username: @${u.username || '—'}\n` +
      `ID: <code>${u.telegram_id}</code>\n` +
      `Balance: <b>${fmt(u.balance)}</b>\n` +
      `Status: ${u.status}\n` +
      `Joined: ${(u.created_at || '').slice(0, 10)}`;
    await bot.sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup: backKeyboard() });
  }

  /* ── /wallet ───────────────────────────────────────────── */
  bot.onText(/\/wallet/, async (msg) => sendWallet(msg.chat.id, msg.from.id));

  async function sendWallet(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) return bot.sendMessage(chatId, '⚠️ Please open the app first.', { reply_markup: backKeyboard() });

    const txs = db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5').all(u.id);
    const lines = txs.length
      ? txs.map((t) => {
          const sign = t.amount >= 0 ? '+' : '';
          const emoji = t.type === 'DEPOSIT' ? '⬇️' : t.type === 'WITHDRAW' ? '⬆️' : t.type === 'PAYOUT' ? '🎉' : t.type === 'BET' ? '🎯' : '•';
          return `${emoji} ${t.type}: ${sign}${fmt(Math.abs(t.amount))}`;
        }).join('\n')
      : 'No transactions yet';

    await bot.sendMessage(chatId,
      `💰 <b>My Wallet</b>\n\n` +
      `Balance: <b>${fmt(u.balance)}</b>\n\n` +
      `<b>Last 5 Transactions:</b>\n${lines}`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '💵 Open Wallet in App', web_app: { url: WEBAPP_URL } }],
            [{ text: '⬅️ Back to Menu', callback_data: 'menu:home' }],
          ],
        },
      }
    );
  }

  /* ── /history ──────────────────────────────────────────── */
  bot.onText(/\/history/, async (msg) => sendHistory(msg.chat.id, msg.from.id));

  async function sendHistory(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) return bot.sendMessage(chatId, '⚠️ Please open the app first.', { reply_markup: backKeyboard() });

    const bets = db.prepare(`
      SELECT b.*, r.winning_colour, r.winning_number
      FROM bets b LEFT JOIN rounds r ON r.id = b.round_id
      WHERE b.user_id = ? ORDER BY b.created_at DESC LIMIT 10
    `).all(u.id);

    const lines = bets.length
      ? bets.map((b) => {
          const emoji = b.status === 'WON' ? '✅' : b.status === 'LOST' ? '❌' : b.status === 'REFUNDED' ? '↩️' : '⏳';
          const pnl = b.status === 'WON'
            ? `+${fmt(b.payout_amount)}`
            : b.status === 'LOST'
              ? `-${fmt(b.amount)}`
              : fmt(b.amount);
          return `${emoji} ${b.selection} · ${pnl}`;
        }).join('\n')
      : 'No bets yet';

    await bot.sendMessage(chatId, `📜 <b>Last 10 Bets</b>\n\n${lines}`, {
      parse_mode: 'HTML',
      reply_markup: backKeyboard(),
    });
  }

  /* ── /refer ────────────────────────────────────────────── */
  bot.onText(/\/refer/, async (msg) => sendRefer(msg.chat.id, msg.from.id));

  async function sendRefer(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) return bot.sendMessage(chatId, '⚠️ Please open the app first.', { reply_markup: backKeyboard() });

    const me = await bot.getMe();
    const link = `https://t.me/${me.username}?start=ref_${u.id}`;

    const referrals = db.prepare(`SELECT COUNT(*) as c FROM users WHERE referred_by = ?`).get(u.id).c;
    const earned = db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM transactions WHERE user_id = ? AND type = 'BONUS'`).get(u.id).s;

    await bot.sendMessage(chatId,
      `🎁 <b>Refer & Earn</b>\n\n` +
      `Share your link:\n<code>${link}</code>\n\n` +
      `👥 Referrals: <b>${referrals}</b>\n` +
      `💰 Earned: <b>${fmt(earned)}</b>\n\n` +
      `You get bonus when your friend makes their first deposit!`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  }

  /* ── /support ──────────────────────────────────────────── */
  bot.onText(/\/support/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `💬 <b>Support</b>\n\nFor deposit issues, withdrawals, or account help, use the app's Support tab.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '💬 Open Support in App', web_app: { url: WEBAPP_URL } }],
            [{ text: '⬅️ Back to Menu', callback_data: 'menu:home' }],
          ],
        },
      }
    );
  });

  /* ── ADMIN: /stats ─────────────────────────────────────── */
  bot.onText(/\/stats/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;
    const users = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
    const rounds = db.prepare(`SELECT COUNT(*) as c FROM rounds WHERE status = 'SETTLED'`).get().c;
    const pendD = db.prepare(`SELECT COUNT(*) as c FROM deposit_requests WHERE status = 'PENDING'`).get().c;
    const pendW = db.prepare(`SELECT COUNT(*) as c FROM withdraw_requests WHERE status = 'PENDING'`).get().c;
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    const staked = db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM bets WHERE created_at >= ?`).get(dayAgo).s;
    const paid = db.prepare(`SELECT COALESCE(SUM(payout_amount),0) as s FROM bets WHERE status='WON' AND settled_at >= ?`).get(dayAgo).s;

    await bot.sendMessage(msg.chat.id,
      `📊 <b>Admin Stats</b>\n\n` +
      `👥 Total users: <b>${users}</b>\n` +
      `🎯 Settled rounds: <b>${rounds}</b>\n\n` +
      `💰 Staked (24h): <b>${fmt(staked)}</b>\n` +
      `🏆 Paid (24h): <b>${fmt(paid)}</b>\n` +
      `📈 GGR (24h): <b>${fmt(staked - paid)}</b>\n\n` +
      `⏳ Pending deposits: <b>${pendD}</b>\n` +
      `⏳ Pending withdrawals: <b>${pendW}</b>`,
      { parse_mode: 'HTML' }
    );
  });

  /* ── ADMIN: /pending ───────────────────────────────────── */
  bot.onText(/\/pending/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;

    const deps = db.prepare(`SELECT d.*, u.username, u.first_name, u.telegram_id FROM deposit_requests d JOIN users u ON u.id=d.user_id WHERE d.status='PENDING' ORDER BY d.created_at DESC LIMIT 10`).all();
    const wds  = db.prepare(`SELECT w.*, u.username, u.first_name, u.telegram_id FROM withdraw_requests w JOIN users u ON u.id=w.user_id WHERE w.status='PENDING' ORDER BY w.created_at DESC LIMIT 10`).all();

    if (!deps.length && !wds.length) {
      return bot.sendMessage(msg.chat.id, '✅ No pending requests.');
    }

    for (const d of deps) {
      await bot.sendMessage(msg.chat.id,
        `💰 <b>Deposit</b> ${fmt(d.amount)}\n` +
        `👤 @${d.username || d.telegram_id}\n` +
        `🔖 UTR: <code>${d.utr || '—'}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[
            { text: '✅ Approve', callback_data: `dep:approve:${d.id}` },
            { text: '❌ Reject',  callback_data: `dep:reject:${d.id}` },
          ]] },
        }
      );
    }
    for (const w of wds) {
      await bot.sendMessage(msg.chat.id,
        `💸 <b>Withdrawal</b> ${fmt(w.amount)}\n` +
        `👤 @${w.username || w.telegram_id}\n` +
        `📍 <code>${w.address}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[
            { text: '✅ Mark Paid', callback_data: `wd:approve:${w.id}` },
            { text: '❌ Refund',    callback_data: `wd:reject:${w.id}` },
          ]] },
        }
      );
    }
  });

  /* ── ADMIN: /broadcast ─────────────────────────────────── */
  bot.onText(/\/broadcast (.+)/, async (msg, match) => {
    if (!isAdmin(msg.from.id)) return;
    const text = match[1].trim();
    const users = db.prepare('SELECT telegram_id FROM users WHERE status = "ACTIVE"').all();

    await bot.sendMessage(msg.chat.id, `📢 Broadcasting to ${users.length} users...`);
    let sent = 0, failed = 0;
    for (const u of users) {
      try {
        await bot.sendMessage(u.telegram_id, `📢 <b>Announcement</b>\n\n${text}`, { parse_mode: 'HTML' });
        sent++;
      } catch { failed++; }
      await new Promise((r) => setTimeout(r, 50)); // ~20/sec
    }
    await bot.sendMessage(msg.chat.id, `✅ Done. Sent: ${sent}, Failed: ${failed}`);
  });

  /* ── ADMIN: /maint on|off ──────────────────────────────── */
  bot.onText(/\/maint (on|off)/, async (msg, match) => {
    if (!isAdmin(msg.from.id)) return;
    const on = match[1] === 'on';
    db.prepare(`UPDATE game_config SET maintenance_mode = ?, updated_at = datetime('now') WHERE id = 'default'`).run(on ? 1 : 0);
    await bot.sendMessage(msg.chat.id, `🔧 Maintenance ${on ? 'ENABLED ✅' : 'DISABLED ✅'}`);
  });

  /* ── ADMIN: /restart ───────────────────────────────────── */
  bot.onText(/\/restart/, async (msg) => {
    if (!isAdmin(msg.from.id)) return bot.sendMessage(msg.chat.id, '⛔ Admin only');
    await bot.sendMessage(msg.chat.id, '🔄 Checking database...');
    try {
      const result = autoRestoreIfEmpty();
      await bot.sendMessage(msg.chat.id, result.message);
    } catch (err) {
      await bot.sendMessage(msg.chat.id, '❌ Error: ' + err.message);
    }
  });

  /* ── ADMIN: /backup ────────────────────────────────────── */
  bot.onText(/\/backup/, async (msg) => {
    if (!isAdmin(msg.from.id)) return bot.sendMessage(msg.chat.id, '⛔ Admin only');
    try {
      const info = saveBackupToDisk();
      const filePath = path.join(__dirname, '..', '..', 'backup.json');
      if (fs.existsSync(filePath)) {
        await bot.sendDocument(msg.chat.id, filePath, {
          caption: `💾 Backup saved\nUsers: ${info.users}\nFile: backup.json`,
        });
      } else {
        await bot.sendMessage(msg.chat.id, `✅ Backup saved locally. Users: ${info.users}`);
      }
    } catch (err) {
      await bot.sendMessage(msg.chat.id, '❌ ' + err.message);
    }
  });

  /* ── ADMIN: /admin (menu) ──────────────────────────────── */
  bot.onText(/\/admin/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;
    await bot.sendMessage(msg.chat.id,
      `🛠 <b>Admin Panel</b>\n\nChoose an action:`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '📊 Stats', callback_data: 'admin:stats' }, { text: '⏳ Pending', callback_data: 'admin:pending' }],
            [{ text: '💾 Backup', callback_data: 'admin:backup' }, { text: '🔧 Maintenance', callback_data: 'admin:maint' }],
            [{ text: '📱 Open Web Admin', web_app: { url: `${WEBAPP_URL}/?view=admin` } }],
          ],
        },
      }
    );
  });

  /* ────────────────────────────────────────────────────── */
  /* CALLBACK QUERY HANDLER (menu + deposit/withdrawal)     */
  /* ────────────────────────────────────────────────────── */
  bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;
    const messageId = query.message.message_id;
    const data = query.data || '';
    const userId = String(query.from.id);

    try {
      /* ── Menu navigation ───────────────────────────────── */
      if (data === 'menu:home') {
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `🎨 <b>Colour Predict</b>\n\nChoose an option:`,
          { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: mainMenuKeyboard(WEBAPP_URL) }
        );
        return;
      }
      if (data === 'menu:profile') { await bot.answerCallbackQuery(query.id); return sendProfile(chatId, query.from.id); }
      if (data === 'menu:wallet')  { await bot.answerCallbackQuery(query.id); return sendWallet(chatId, query.from.id); }
      if (data === 'menu:history') { await bot.answerCallbackQuery(query.id); return sendHistory(chatId, query.from.id); }
      if (data === 'menu:refer')   { await bot.answerCallbackQuery(query.id); return sendRefer(chatId, query.from.id); }
      if (data === 'menu:support') {
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(chatId, '💬 Opening Support info...', {
          reply_markup: { inline_keyboard: [[{ text: '💬 Open Support', web_app: { url: WEBAPP_URL } }]] },
        });
      }

      /* ── Admin shortcuts ───────────────────────────────── */
      if (data === 'admin:stats')   { await bot.answerCallbackQuery(query.id); return bot.emit('text', { ...query.message, from: query.from, text: '/stats', chat: { id: chatId } }); }
      if (data === 'admin:pending') { await bot.answerCallbackQuery(query.id); return bot.emit('text', { ...query.message, from: query.from, text: '/pending', chat: { id: chatId } }); }
      if (data === 'admin:backup')  { await bot.answerCallbackQuery(query.id); return bot.emit('text', { ...query.message, from: query.from, text: '/backup', chat: { id: chatId } }); }
      if (data === 'admin:maint')   {
        await bot.answerCallbackQuery(query.id);
        const cfg = db.prepare(`SELECT maintenance_mode FROM game_config WHERE id = 'default'`).get();
        const next = cfg?.maintenance_mode ? 0 : 1;
        db.prepare(`UPDATE game_config SET maintenance_mode = ?, updated_at = datetime('now') WHERE id = 'default'`).run(next);
        return bot.sendMessage(chatId, `🔧 Maintenance is now <b>${next ? 'ON' : 'OFF'}</b>`, { parse_mode: 'HTML' });
      }

      /* ── Deposit approve/reject ────────────────────────── */
      if (data.startsWith('dep:approve:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const depId = data.split(':')[2];
        const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
        if (!dep) return bot.answerCallbackQuery(query.id, { text: 'Not found', show_alert: true });
        if (dep.status !== 'PENDING') return bot.answerCallbackQuery(query.id, { text: `Already ${dep.status}`, show_alert: true });

        setState(chatId, 'deposit_amount', { depId, claimed: dep.amount });
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `💵 <b>Enter amount to credit</b>\n\n` +
          `User claimed: ${fmt(dep.amount)}\n\n` +
          `Type the actual amount received (e.g. 500) or send <b>full</b> to credit ${fmt(dep.amount)} exactly.\n\n` +
          `Send /cancel to abort.`,
          { chat_id: chatId, message_id: messageId, parse_mode: 'HTML' }
        );
        return;
      }

      if (data.startsWith('dep:reject:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const depId = data.split(':')[2];
        const result = db.prepare(`
          UPDATE deposit_requests SET status='REJECTED', reviewed_by=?, reviewed_at=datetime('now')
          WHERE id=? AND status='PENDING'
        `).run(userId, depId);
        await bot.answerCallbackQuery(query.id);
        if (result.changes === 0) {
          return bot.editMessageText(`⚠️ Already processed.`, { chat_id: chatId, message_id: messageId });
        }
        await bot.editMessageText(`❌ Deposit rejected.`, { chat_id: chatId, message_id: messageId });
        return;
      }

      /* ── Withdrawal approve/reject ─────────────────────── */
      if (data.startsWith('wd:approve:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const wdId = data.split(':')[2];
        const wd = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(wdId);
        if (!wd) return bot.answerCallbackQuery(query.id, { text: 'Not found', show_alert: true });
        if (wd.status !== 'PENDING') return bot.answerCallbackQuery(query.id, { text: `Already ${wd.status}`, show_alert: true });

        setState(chatId, 'withdraw_confirm', { wdId });
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `⚠️ <b>Confirm Payment</b>\n\n` +
          `Send <b>${fmt(wd.amount)}</b> to:\n<code>${wd.address}</code>\n\n` +
          `Type <b>PAID</b> in caps to confirm the withdrawal. Send /cancel to abort.`,
          { chat_id: chatId, message_id: messageId, parse_mode: 'HTML' }
        );
        return;
      }

      if (data.startsWith('wd:reject:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const wdId = data.split(':')[2];
        try {
          const result = db.transaction(() => {
            const claim = db.prepare(`
              UPDATE withdraw_requests SET status='REJECTED', reviewed_by=?, reviewed_at=datetime('now')
              WHERE id=? AND status='PENDING'
            `).run(userId, wdId);
            if (claim.changes === 0) throw new Error('ALREADY_PROCESSED');
            const w = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(wdId);
            const u = db.prepare('SELECT * FROM users WHERE id = ?').get(w.user_id);
            const newBalance = +(u.balance + w.amount).toFixed(2);
            db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, u.id);
            db.prepare(`
              INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key)
              VALUES (?, ?, 'REFUND', ?, ?, ?, ?)
            `).run(generateId(), u.id, w.amount, newBalance, w.id, 'wd-rej-' + w.id);
            return w;
          })();

          await bot.answerCallbackQuery(query.id);
          await bot.editMessageText(`❌ Withdrawal ${fmt(result.amount)} rejected. Refunded.`, { chat_id: chatId, message_id: messageId });

          const w = db.prepare('SELECT u.telegram_id FROM withdraw_requests w JOIN users u ON u.id=w.user_id WHERE w.id=?').get(wdId);
          if (w) bot.sendMessage(w.telegram_id, `❌ Your withdrawal of ${fmt(result.amount)} was rejected. Amount refunded.`).catch(() => {});
        } catch (e) {
          await bot.answerCallbackQuery(query.id, { text: e.message === 'ALREADY_PROCESSED' ? 'Already processed' : 'Error', show_alert: true });
        }
        return;
      }

      await bot.answerCallbackQuery(query.id);
    } catch (e) {
      console.error('[Bot] callback error:', e.message);
      try { await bot.answerCallbackQuery(query.id, { text: 'Error occurred' }); } catch {}
    }
  });

  /* ────────────────────────────────────────────────────── */
  /* MESSAGE HANDLER FOR MULTI-STEP FLOWS                   */
  /* ────────────────────────────────────────────────────── */
  bot.on('message', async (msg) => {
    if (msg.text && msg.text.startsWith('/')) return;

    const chatId = msg.chat.id;
    const state = getState(chatId);
    if (!state) return;
    if (!isAdmin(msg.from.id)) { clearState(chatId); return; }

    const text = (msg.text || '').trim();

    if (text === '/cancel') {
      clearState(chatId);
      return bot.sendMessage(chatId, '❌ Cancelled.');
    }

    if (state.type === 'deposit_amount') {
      const { depId, claimed } = state.data;
      let creditAmount = claimed;
      if (text.toLowerCase() !== 'full') {
        const parsed = Number(text);
        if (isNaN(parsed) || parsed <= 0) {
          return bot.sendMessage(chatId, '⚠️ Invalid amount. Send a number or "full". Send /cancel to abort.');
        }
        creditAmount = parsed;
      }

      setState(chatId, 'deposit_confirm', { depId, creditAmount });

      const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dep.user_id);

      return bot.sendMessage(chatId,
        `✅ <b>Confirm Deposit</b>\n\n` +
        `Credit <b>${fmt(creditAmount)}</b> to @${u.username || u.telegram_id}?\n\n` +
        `(Claimed was ${fmt(claimed)})`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              { text: `✅ Yes, credit ${fmt(creditAmount)}`, callback_data: `dep:do:${depId}` },
              { text: '❌ Cancel', callback_data: 'dep:cancel' },
            ]],
          },
        }
      );
    }

    if (state.type === 'withdraw_confirm') {
      if (text.toUpperCase() !== 'PAID') {
        return bot.sendMessage(chatId, '⚠️ Type PAID in caps to confirm. Send /cancel to abort.');
      }
      const { wdId } = state.data;
      clearState(chatId);

      try {
        const result = db.prepare(`
          UPDATE withdraw_requests SET status='PAID', reviewed_by=?, reviewed_at=datetime('now'), paid_at=datetime('now')
          WHERE id=? AND status='PENDING'
        `).run(userId, wdId);

        if (result.changes === 0) {
          return bot.sendMessage(chatId, '⚠️ Already processed.');
        }

        const w = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(wdId);
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(w.user_id);
        await bot.sendMessage(chatId, `✅ Withdrawal ${fmt(w.amount)} marked paid.`);
        bot.sendMessage(u.telegram_id, `✅ Your withdrawal of ${fmt(w.amount)} has been paid to ${w.address}.`).catch(() => {});
      } catch (e) {
        await bot.sendMessage(chatId, '❌ Error: ' + e.message);
      }
    }
  });

  /* ────────────────────────────────────────────────────── */
  /* EXTRA CALLBACK: dep:do / dep:cancel                     */
  /* ────────────────────────────────────────────────────── */
  bot.on('callback_query', async (query) => {
    if (query.data?.startsWith('dep:do:')) {
      if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
      const depId = query.data.split(':')[2];
      const state = getState(query.message.chat.id);
      if (!state || state.type !== 'deposit_confirm' || state.data.depId !== depId) {
        return bot.answerCallbackQuery(query.id, { text: 'Session expired. Re-approve.', show_alert: true });
      }
      const { creditAmount } = state.data;
      clearState(query.message.chat.id);

      try {
        const result = db.transaction(() => {
          const claim = db.prepare(`
            UPDATE deposit_requests SET status='APPROVED', reviewed_by=?, reviewed_at=datetime('now')
            WHERE id=? AND status='PENDING'
          `).run(String(query.from.id), depId);
          if (claim.changes === 0) throw new Error('ALREADY_PROCESSED');

          const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
          const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dep.user_id);
          const newBalance = +(u.balance + creditAmount).toFixed(2);
          db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, u.id);
          db.prepare('UPDATE deposit_requests SET amount = ? WHERE id = ?').run(creditAmount, depId);

          db.prepare(`
            INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta)
            VALUES (?, ?, 'DEPOSIT', ?, ?, ?, ?, ?)
          `).run(
            generateId(), u.id, creditAmount, newBalance, depId, 'dep-' + depId,
            JSON.stringify({ by: String(query.from.id), source: 'bot' })
          );
          return { u, creditAmount };
        })();

        await bot.answerCallbackQuery(query.id, { text: 'Approved ✅' });
        await bot.editMessageText(`✅ Credited ${fmt(creditAmount)} to @${result.u.username || result.u.telegram_id}.`, {
          chat_id: query.message.chat.id, message_id: query.message.message_id,
        });
        bot.sendMessage(result.u.telegram_id, `✅ Deposit of ${fmt(creditAmount)} approved. Balance updated.`).catch(() => {});
      } catch (e) {
        await bot.answerCallbackQuery(query.id, { text: e.message === 'ALREADY_PROCESSED' ? 'Already processed' : 'Error', show_alert: true });
      }
      return;
    }

    if (query.data === 'dep:cancel') {
      clearState(query.message.chat.id);
      await bot.answerCallbackQuery(query.id);
      await bot.editMessageText('❌ Cancelled.', { chat_id: query.message.chat.id, message_id: query.message.message_id });
      return;
    }
  });

  /* ────────────────────────────────────────────────────── */
  bot.on('polling_error', (err) => console.error('[Bot] Polling error:', err.message));

  console.log('[Bot] Telegram bot started');
  return bot;
}

function getBot() { return bot; }

module.exports = { startBot, getBot, notifyAdminNewDeposit, notifyAdminNewWithdrawal };
