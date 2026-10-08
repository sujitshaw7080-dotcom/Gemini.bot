const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const fs = require('fs');
const { autoRestoreIfEmpty, saveBackupToDisk } = require('./backup');
const db = require('../utils/db');
const { generateId } = require('../utils/helpers');

let bot = null;
const pendingStates = new Map();

function setState(chatId, type, data, ttlMs = 30 * 60 * 1000) {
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
const line = '────────────────────';

function menuKeyboard(webAppUrl) {
  return {
    inline_keyboard: [
      [{ text: '⚡  PLAY NOW', web_app: { url: webAppUrl }, style: 'success' }],
      [
        { text: '👤  Profile', callback_data: 'menu:profile', style: 'primary' },
        { text: '💳  Wallet', callback_data: 'menu:wallet', style: 'primary' },
      ],
      [
        { text: '📊  My Bets', callback_data: 'menu:history', style: 'primary' },
        { text: '🎁  Invite & Earn', callback_data: 'menu:refer', style: 'success' },
      ],
      [{ text: '🛡  24/7 Support', callback_data: 'menu:support', style: 'primary' }],
    ],
  };
}

function backKeyboard() {
  return {
    inline_keyboard: [[{ text: '«  Main Menu', callback_data: 'menu:home', style: 'primary' }]],
  };
}

function adminKeyboard(webAppUrl) {
  return {
    inline_keyboard: [
      [
        { text: '📈  Live Stats', callback_data: 'admin:stats', style: 'primary' },
        { text: '⏳  Pending', callback_data: 'admin:pending', style: 'primary' },
      ],
      [
        { text: '💾  Backup', callback_data: 'admin:backup', style: 'success' },
        { text: '🔧  Maintenance', callback_data: 'admin:maint', style: 'danger' },
      ],
      [{ text: '🖥  Open Web Admin', web_app: { url: `${webAppUrl}/?view=admin` }, style: 'primary' }],
    ],
  };
}

async function notifyAdminNewDeposit(deposit, user) {
  if (!bot) return;
  const adminId = process.env.ADMIN_TELEGRAM_ID;
  if (!adminId) return;

  const text =
    `╔ <b>DEPOSIT REQUEST</b>\n` +
    `╚ ${line}\n\n` +
    `👤  <b>${user.first_name || 'Player'}</b>  @${user.username || '—'}\n` +
    `🆔  <code>${user.telegram_id}</code>\n\n` +
    `💰  Amount   <b>${fmt(deposit.amount)}</b>\n` +
    `🏦  Method   ${deposit.method || '—'}\n` +
    `🔖  UTR      <code>${deposit.utr || '—'}</code>\n\n` +
    `<i>Review and take action</i>`;

  try {
    await bot.sendMessage(adminId, text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅  Approve', callback_data: `dep:approve:${deposit.id}`, style: 'success' },
          { text: '❌  Reject', callback_data: `dep:reject:${deposit.id}`, style: 'danger' },
        ]],
      },
    });
  } catch (e) {
    console.error('[Bot] notifyAdminNewDeposit failed:', e.message);
  }
}

async function notifyAdminNewWithdrawal(withdrawal, user) {
  if (!bot) return;
  const adminId = process.env.ADMIN_TELEGRAM_ID;
  if (!adminId) return;

  const text =
    `╔ <b>WITHDRAWAL REQUEST</b>\n` +
    `╚ ${line}\n\n` +
    `👤  <b>${user.first_name || 'Player'}</b>  @${user.username || '—'}\n` +
    `🆔  <code>${user.telegram_id}</code>\n\n` +
    `💸  Amount    <b>${fmt(withdrawal.amount)}</b>\n` +
    `🏦  Method    ${withdrawal.method || '—'}\n` +
    `📍  Address   <code>${withdrawal.address}</code>\n\n` +
    `<i>Pay user, then confirm</i>`;

  try {
    await bot.sendMessage(adminId, text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅  Mark Paid', callback_data: `wd:approve:${withdrawal.id}`, style: 'success' },
          { text: '❌  Reject & Refund', callback_data: `wd:reject:${withdrawal.id}`, style: 'danger' },
        ]],
      },
    });
  } catch (e) {
    console.error('[Bot] notifyAdminNewWithdrawal failed:', e.message);
  }
}

function startBot() {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    console.warn('[Bot] BOT_TOKEN not set – bot disabled');
    return null;
  }

  bot = new TelegramBot(token, { polling: true });
  const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || '');
  const WEBAPP_URL = process.env.WEBAPP_URL || 'https://t.me';
  const isAdmin = (userId) => String(userId) === ADMIN_ID;

  async function doStats(chatId) {
    const users = db.prepare('SELECT COUNT(*) as c FROM users').get()?.c ?? 0;
    const rounds = db.prepare(`SELECT COUNT(*) as c FROM rounds WHERE status = 'SETTLED'`).get()?.c ?? 0;
    const pendD = db.prepare(`SELECT COUNT(*) as c FROM deposit_requests WHERE status = 'PENDING'`).get()?.c ?? 0;
    const pendW = db.prepare(`SELECT COUNT(*) as c FROM withdraw_requests WHERE status = 'PENDING'`).get()?.c ?? 0;
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    let staked = 0, paid = 0;
    try {
      staked = db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM bets WHERE created_at >= ?`).get(dayAgo)?.s ?? 0;
      paid = db.prepare(`SELECT COALESCE(SUM(payout_amount),0) as s FROM bets WHERE status='WON' AND settled_at >= ?`).get(dayAgo)?.s ?? 0;
    } catch (_) {}

    await bot.sendMessage(chatId,
      `╔ <b>LIVE STATS</b>\n` +
      `╚ ${line}\n\n` +
      `👥  Users              <b>${users}</b>\n` +
      `🎯  Settled rounds     <b>${rounds}</b>\n\n` +
      `📉  <b>Last 24 hours</b>\n` +
      `   Staked     <b>${fmt(staked)}</b>\n` +
      `   Paid       <b>${fmt(paid)}</b>\n` +
      `   Net (GGR)  <b>${fmt(staked - paid)}</b>\n\n` +
      `⏳  Pending deposits     <b>${pendD}</b>\n` +
      `⏳  Pending withdrawals  <b>${pendW}</b>`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '⏳  View Pending Queue', callback_data: 'admin:pending', style: 'primary' }],
            [{ text: '«  Admin Panel', callback_data: 'admin:home', style: 'primary' }],
          ],
        },
      }
    );
  }

  async function doPending(chatId) {
    const deps = db.prepare(`
      SELECT d.*, u.username, u.first_name, u.telegram_id
      FROM deposit_requests d JOIN users u ON u.id=d.user_id
      WHERE d.status='PENDING' ORDER BY d.created_at DESC LIMIT 10
    `).all();
    const wds = db.prepare(`
      SELECT w.*, u.username, u.first_name, u.telegram_id
      FROM withdraw_requests w JOIN users u ON u.id=w.user_id
      WHERE w.status='PENDING' ORDER BY w.created_at DESC LIMIT 10
    `).all();

    if (!deps.length && !wds.length) {
      return bot.sendMessage(chatId,
        `✅ <b>Queue clear</b>\n\nNo pending deposits or withdrawals.`,
        { parse_mode: 'HTML', reply_markup: backKeyboard() }
      );
    }

    for (const d of deps) {
      await bot.sendMessage(chatId,
        `╔ <b>DEPOSIT</b>  ·  ${fmt(d.amount)}\n` +
        `╚ ${line}\n` +
        `👤  @${d.username || d.telegram_id}\n` +
        `🔖  UTR  <code>${d.utr || '—'}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              { text: '✅  Approve', callback_data: `dep:approve:${d.id}`, style: 'success' },
              { text: '❌  Reject', callback_data: `dep:reject:${d.id}`, style: 'danger' },
            ]],
          },
        }
      );
    }
    for (const w of wds) {
      await bot.sendMessage(chatId,
        `╔ <b>WITHDRAWAL</b>  ·  ${fmt(w.amount)}\n` +
        `╚ ${line}\n` +
        `👤  @${w.username || w.telegram_id}\n` +
        `📍  <code>${w.address}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              { text: '✅  Mark Paid', callback_data: `wd:approve:${w.id}`, style: 'success' },
              { text: '❌  Refund', callback_data: `wd:reject:${w.id}`, style: 'danger' },
            ]],
          },
        }
      );
    }
  }

  async function doBackup(chatId) {
    try {
      const info = saveBackupToDisk();
      const filePath = path.join(__dirname, '..', '..', 'backup.json');
      if (fs.existsSync(filePath)) {
        await bot.sendDocument(chatId, filePath, { caption: `💾 Backup ready\nUsers: ${info.users}` });
      } else {
        await bot.sendMessage(chatId, `✅ Backup saved.\nUsers: <b>${info.users}</b>`, { parse_mode: 'HTML' });
      }
    } catch (err) {
      await bot.sendMessage(chatId, '❌ ' + err.message);
    }
  }

  bot.setMyCommands([
    { command: 'start', description: '🏠 Main menu' },
    { command: 'play', description: '⚡ Open game' },
    { command: 'wallet', description: '💳 Balance & history' },
    { command: 'profile', description: '👤 Profile' },
    { command: 'refer', description: '🎁 Invite & earn' },
    { command: 'support', description: '🛡 Support' },
    { command: 'help', description: '❓ Help' },
  ]).catch((e) => console.error('[Bot] setMyCommands failed:', e.message));

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const name = msg.from.first_name || 'Player';
    await bot.sendMessage(chatId,
      `✨ <b>COLOUR TRADING</b>\n` +
      `${line}\n\n` +
      `Welcome back, <b>${name}</b>\n\n` +
      `🎯  Colour · Number · Big / Small\n` +
      `⚡  Fast rounds · Instant results\n` +
      `🔒  Fair settlement · Secure wallet\n\n` +
      `<i>Tap below to enter the arena</i>`,
      { parse_mode: 'HTML', reply_markup: menuKeyboard(WEBAPP_URL) }
    );
  });

  bot.onText(/\/help/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `╔ <b>HELP</b>\n` +
      `╚ ${line}\n\n` +
      `/play — Open betting zone\n` +
      `/wallet — Balance & transactions\n` +
      `/profile — Account details\n` +
      `/refer — Invite link & earnings\n` +
      `/support — Contact support\n\n` +
      `<i>Tickets accepted 24/7 · Resolution typically 12–24h</i>`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  });

  bot.onText(/\/play/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `⚡ <b>Ready when you are</b>\n\nOpen the mini app to place bets.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '⚡  ENTER GAME', web_app: { url: WEBAPP_URL }, style: 'success' }]],
        },
      }
    );
  });

  bot.onText(/\/profile/, async (msg) => sendProfile(msg.chat.id, msg.from.id));

  async function sendProfile(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) {
      return bot.sendMessage(chatId,
        `Open the app once to activate your account.`,
        { reply_markup: { inline_keyboard: [[{ text: '⚡  Open App', web_app: { url: WEBAPP_URL }, style: 'success' }]] } }
      );
    }
    await bot.sendMessage(chatId,
      `╔ <b>PROFILE</b>\n` +
      `╚ ${line}\n\n` +
      `👋  ${u.first_name || '—'}  @${u.username || '—'}\n` +
      `🆔  <code>${u.telegram_id}</code>\n` +
      `💰  Balance   <b>${fmt(u.balance)}</b>\n` +
      `📌  Status    ${u.status}\n` +
      `📅  Joined    ${(u.created_at || '').slice(0, 10)}`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  }

  bot.onText(/\/wallet/, async (msg) => sendWallet(msg.chat.id, msg.from.id));

  async function sendWallet(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) {
      return bot.sendMessage(chatId, `Open the app once to activate your account.`, {
        reply_markup: { inline_keyboard: [[{ text: '⚡  Open App', web_app: { url: WEBAPP_URL }, style: 'success' }]] },
      });
    }

    const txs = db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5').all(u.id);
    const lines = txs.length
      ? txs.map((t) => {
          const sign = t.amount >= 0 ? '+' : '−';
          const emoji = t.type === 'DEPOSIT' ? '⬇️' : t.type === 'WITHDRAW' ? '⬆️' : t.type === 'PAYOUT' ? '🏆' : t.type === 'BET' ? '🎯' : '•';
          return `${emoji}  ${t.type}   ${sign}${fmt(Math.abs(t.amount))}`;
        }).join('\n')
      : '<i>No transactions yet</i>';

    await bot.sendMessage(chatId,
      `╔ <b>WALLET</b>\n` +
      `╚ ${line}\n\n` +
      `💰  <b>${fmt(u.balance)}</b>\n\n` +
      `<b>Recent activity</b>\n${lines}`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '💳  Open Wallet', web_app: { url: WEBAPP_URL }, style: 'success' }],
            [{ text: '«  Main Menu', callback_data: 'menu:home', style: 'primary' }],
          ],
        },
      }
    );
  }

  bot.onText(/\/history/, async (msg) => sendHistory(msg.chat.id, msg.from.id));

  async function sendHistory(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) {
      return bot.sendMessage(chatId, `Open the app once to activate your account.`, {
        reply_markup: { inline_keyboard: [[{ text: '⚡  Open App', web_app: { url: WEBAPP_URL }, style: 'success' }]] },
      });
    }

    const bets = db.prepare(`
      SELECT b.*, r.winning_colour, r.winning_number
      FROM bets b LEFT JOIN rounds r ON r.id = b.round_id
      WHERE b.user_id = ? ORDER BY b.created_at DESC LIMIT 10
    `).all(u.id);

    const lines = bets.length
      ? bets.map((b) => {
          const emoji = b.status === 'WON' ? '✅' : b.status === 'LOST' ? '❌' : b.status === 'REFUNDED' ? '↩️' : '⏳';
          const pnl = b.status === 'WON' ? `+${fmt(b.payout_amount)}`
                    : b.status === 'LOST' ? `−${fmt(b.amount)}`
                    : fmt(b.amount);
          return `${emoji}  <b>${b.selection}</b>  ${pnl}  <i>${b.status}</i>`;
        }).join('\n')
      : '<i>No bets yet — open the game to start</i>';

    await bot.sendMessage(chatId,
      `╔ <b>MY BETS</b>\n` +
      `╚ ${line}\n\n${lines}`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  }

  bot.onText(/\/refer/, async (msg) => sendRefer(msg.chat.id, msg.from.id));

  async function sendRefer(chatId, telegramId) {
    const u = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
    if (!u) {
      return bot.sendMessage(chatId, `Open the app once to activate your account.`, {
        reply_markup: { inline_keyboard: [[{ text: '⚡  Open App', web_app: { url: WEBAPP_URL }, style: 'success' }]] },
      });
    }

    const me = await bot.getMe();
    const link = `https://t.me/${me.username}?start=ref_${u.id}`;
    let referrals = 0, earned = 0;
    try {
      referrals = db.prepare(`SELECT COUNT(*) as c FROM users WHERE referred_by = ?`).get(u.id).c;
      earned = db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM transactions WHERE user_id = ? AND type = 'BONUS'`).get(u.id).s;
    } catch {}

    await bot.sendMessage(chatId,
      `╔ <b>INVITE & EARN</b>\n` +
      `╚ ${line}\n\n` +
      `Share your link and earn when friends join.\n\n` +
      `🔗  <code>${link}</code>\n\n` +
      `👥  Referrals   <b>${referrals}</b>\n` +
      `💎  Earned      <b>${fmt(earned)}</b>`,
      { parse_mode: 'HTML', reply_markup: backKeyboard() }
    );
  }

  bot.onText(/\/support/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `╔ <b>SUPPORT</b>\n` +
      `╚ ${line}\n\n` +
      `We accept queries <b>24/7</b>.\n` +
      `Typical resolution: <b>12–24 hours</b>.\n\n` +
      `For deposits, withdrawals, or account help — open Support in the app.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🛡  Open Support', web_app: { url: WEBAPP_URL }, style: 'primary' }],
            [{ text: '«  Main Menu', callback_data: 'menu:home', style: 'primary' }],
          ],
        },
      }
    );
  });

  bot.onText(/\/stats/, async (msg) => { if (!isAdmin(msg.from.id)) return; await doStats(msg.chat.id); });
  bot.onText(/\/pending/, async (msg) => { if (!isAdmin(msg.from.id)) return; await doPending(msg.chat.id); });

  bot.onText(/\/broadcast (.+)/, async (msg, match) => {
    if (!isAdmin(msg.from.id)) return;
    const text = match[1].trim();
    const users = db.prepare(`SELECT telegram_id FROM users WHERE status = 'ACTIVE'`).all();
    await bot.sendMessage(msg.chat.id, `📢 Broadcasting to ${users.length} users…`);
    let sent = 0, failed = 0;
    for (const u of users) {
      try { await bot.sendMessage(u.telegram_id, `📢 <b>Announcement</b>\n\n${text}`, { parse_mode: 'HTML' }); sent++; }
      catch { failed++; }
      await new Promise((r) => setTimeout(r, 50));
    }
    await bot.sendMessage(msg.chat.id, `✅ Sent: ${sent} · Failed: ${failed}`);
  });

  bot.onText(/\/maint (on|off)/, async (msg, match) => {
    if (!isAdmin(msg.from.id)) return;
    const on = match[1] === 'on';
    db.prepare(`UPDATE game_config SET maintenance_mode = ?, updated_at = datetime('now') WHERE id = 'default'`).run(on ? 1 : 0);
    await bot.sendMessage(msg.chat.id, `🔧 Maintenance <b>${on ? 'ON' : 'OFF'}</b>`, { parse_mode: 'HTML' });
  });

  bot.onText(/\/restart/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;
    await bot.sendMessage(msg.chat.id, '🔄 Checking database…');
    try {
      const result = autoRestoreIfEmpty();
      await bot.sendMessage(msg.chat.id, result.message);
    } catch (err) {
      await bot.sendMessage(msg.chat.id, '❌ ' + err.message);
    }
  });

  bot.onText(/\/backup/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;
    await doBackup(msg.chat.id);
  });

  bot.onText(/\/admin/, async (msg) => {
    if (!isAdmin(msg.from.id)) return;
    await bot.sendMessage(msg.chat.id,
      `╔ <b>ADMIN CONTROL</b>\n` +
      `╚ ${line}\n\n` +
      `Select an action below.`,
      { parse_mode: 'HTML', reply_markup: adminKeyboard(WEBAPP_URL) }
    );
  });

  bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;
    const messageId = query.message.message_id;
    const data = query.data || '';
    const userId = String(query.from.id);

    try {
      if (data === 'menu:home') {
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `✨ <b>COLOUR TRADING</b>\n${line}\n\nChoose an option:`,
          { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: menuKeyboard(WEBAPP_URL) }
        );
        return;
      }
      if (data === 'menu:profile') { await bot.answerCallbackQuery(query.id); return sendProfile(chatId, query.from.id); }
      if (data === 'menu:wallet')  { await bot.answerCallbackQuery(query.id); return sendWallet(chatId, query.from.id); }
      if (data === 'menu:history') { await bot.answerCallbackQuery(query.id); return sendHistory(chatId, query.from.id); }
      if (data === 'menu:refer')   { await bot.answerCallbackQuery(query.id); return sendRefer(chatId, query.from.id); }
      if (data === 'menu:support') {
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(chatId,
          `🛡 Opening support…`,
          { reply_markup: { inline_keyboard: [[{ text: '🛡  Open Support', web_app: { url: WEBAPP_URL }, style: 'primary' }]] } }
        );
      }

      if (data === 'admin:home') {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        await bot.answerCallbackQuery(query.id);
        return bot.sendMessage(chatId,
          `╔ <b>ADMIN CONTROL</b>\n╚ ${line}\n\nSelect an action.`,
          { parse_mode: 'HTML', reply_markup: adminKeyboard(WEBAPP_URL) }
        );
      }

      if (data === 'admin:stats') {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        await bot.answerCallbackQuery(query.id);
        try { await doStats(chatId); }
        catch (e) { await bot.sendMessage(chatId, '❌ Stats failed: ' + (e.message || e)); }
        return;
      }
      if (data === 'admin:pending') {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        await bot.answerCallbackQuery(query.id);
        try { await doPending(chatId); }
        catch (e) { await bot.sendMessage(chatId, '❌ Pending failed: ' + (e.message || e)); }
        return;
      }
      if (data === 'admin:backup') {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        await bot.answerCallbackQuery(query.id);
        try { await doBackup(chatId); }
        catch (e) { await bot.sendMessage(chatId, '❌ Backup failed: ' + (e.message || e)); }
        return;
      }
      if (data === 'admin:maint') {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        await bot.answerCallbackQuery(query.id);
        try {
          const cfg = db.prepare(`SELECT maintenance_mode FROM game_config WHERE id = 'default'`).get();
          const next = cfg?.maintenance_mode ? 0 : 1;
          db.prepare(`UPDATE game_config SET maintenance_mode = ?, updated_at = datetime('now') WHERE id = 'default'`).run(next);
          await bot.sendMessage(chatId, `🔧 Maintenance is now <b>${next ? 'ON' : 'OFF'}</b>`, { parse_mode: 'HTML' });
        } catch (e) {
          await bot.sendMessage(chatId, '❌ ' + (e.message || e));
        }
        return;
      }

      if (data.startsWith('dep:approve:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const depId = data.split(':')[2];
        const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
        if (!dep) return bot.answerCallbackQuery(query.id, { text: 'Not found', show_alert: true });
        if (dep.status !== 'PENDING') return bot.answerCallbackQuery(query.id, { text: `Already ${dep.status}`, show_alert: true });

        setState(chatId, 'deposit_amount', { depId, claimed: dep.amount }, 30 * 60 * 1000);
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `╔ <b>CREDIT AMOUNT</b>\n` +
          `╚ ${line}\n\n` +
          `User claimed: <b>${fmt(dep.amount)}</b>\n\n` +
          `Type the <b>actual</b> amount received\n` +
          `or send <b>full</b> for exact claim.\n\n` +
          `<i>/cancel to abort</i>`,
          { chat_id: chatId, message_id: messageId, parse_mode: 'HTML' }
        );
        return;
      }

      if (data.startsWith('dep:reject:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const depId = data.split(':')[2];
        const result = db.prepare(`
          UPDATE deposit_requests SET status='REJECTED', reviewed_by=?
          WHERE id=? AND status='PENDING'
        `).run(userId, depId);
        await bot.answerCallbackQuery(query.id);
        if (result.changes === 0) {
          return bot.editMessageText(`⚠️ Already processed.`, { chat_id: chatId, message_id: messageId });
        }
        await bot.editMessageText(`❌ Deposit rejected.`, { chat_id: chatId, message_id: messageId });
        return;
      }

      if (data.startsWith('wd:approve:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const wdId = data.split(':')[2];
        const wd = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(wdId);
        if (!wd) return bot.answerCallbackQuery(query.id, { text: 'Not found', show_alert: true });
        if (wd.status !== 'PENDING') return bot.answerCallbackQuery(query.id, { text: `Already ${wd.status}`, show_alert: true });

        setState(chatId, 'withdraw_confirm', { wdId }, 30 * 60 * 1000);
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(
          `╔ <b>CONFIRM PAYMENT</b>\n` +
          `╚ ${line}\n\n` +
          `Send <b>${fmt(wd.amount)}</b> to:\n<code>${wd.address}</code>\n\n` +
          `Type <b>PAID</b> to confirm.\n<i>/cancel to abort</i>`,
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
              UPDATE withdraw_requests SET status='REJECTED', reviewed_by=?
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
          await bot.editMessageText(`❌ Withdrawal ${fmt(result.amount)} rejected · refunded.`, {
            chat_id: chatId, message_id: messageId,
          });

          const row = db.prepare('SELECT u.telegram_id FROM withdraw_requests w JOIN users u ON u.id=w.user_id WHERE w.id=?').get(wdId);
          if (row) bot.sendMessage(row.telegram_id, `❌ Withdrawal of ${fmt(result.amount)} was rejected. Amount refunded to wallet.`).catch(() => {});
        } catch (e) {
          await bot.answerCallbackQuery(query.id, { text: e.message === 'ALREADY_PROCESSED' ? 'Already processed' : 'Error', show_alert: true });
        }
        return;
      }

      if (data.startsWith('dep:do:')) {
        if (!isAdmin(query.from.id)) return bot.answerCallbackQuery(query.id, { text: 'Admin only', show_alert: true });
        const parts = data.split(':');
        const depId = parts[2];
        const creditAmount = Number(parts[3]);
        if (!depId || isNaN(creditAmount) || creditAmount <= 0) {
          return bot.answerCallbackQuery(query.id, { text: 'Invalid data', show_alert: true });
        }
        try {
          const result = db.transaction(() => {
            const claim = db.prepare(`
              UPDATE deposit_requests SET status='APPROVED', reviewed_by=?
              WHERE id=? AND status='PENDING'
            `).run(userId, depId);
            if (claim.changes === 0) throw new Error('ALREADY_PROCESSED');
            const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
            const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dep.user_id);
            const newBalance = +(u.balance + creditAmount).toFixed(2);
            db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(newBalance, u.id);
            db.prepare('UPDATE deposit_requests SET amount = ? WHERE id = ?').run(creditAmount, depId);
            db.prepare(`
              INSERT INTO transactions (id, user_id, type, amount, balance_after, ref_id, idempotency_key, meta)
              VALUES (?, ?, 'DEPOSIT', ?, ?, ?, ?, ?)
            `).run(generateId(), u.id, creditAmount, newBalance, depId, 'dep-' + depId,
              JSON.stringify({ by: userId, source: 'bot' }));
            return { u, creditAmount };
          })();

          await bot.answerCallbackQuery(query.id, { text: 'Approved ✅' });
          await bot.editMessageText(
            `✅ <b>Credited ${fmt(creditAmount)}</b>\nto @${result.u.username || result.u.telegram_id}`,
            { chat_id: chatId, message_id: messageId, parse_mode: 'HTML' }
          );
          bot.sendMessage(result.u.telegram_id, `✅ Deposit of <b>${fmt(creditAmount)}</b> approved. Balance updated.`, { parse_mode: 'HTML' }).catch(() => {});
        } catch (e) {
          console.error('[Bot] dep:do error:', e);
          const msg = e.message === 'ALREADY_PROCESSED' ? 'Already processed' : String(e.message || e).slice(0, 180);
          await bot.answerCallbackQuery(query.id, { text: msg, show_alert: true });
        }
        return;
      }

      if (data === 'dep:cancel') {
        clearState(chatId);
        await bot.answerCallbackQuery(query.id);
        await bot.editMessageText(`Cancelled.`, { chat_id: chatId, message_id: messageId });
        return;
      }

      await bot.answerCallbackQuery(query.id);
    } catch (e) {
      console.error('[Bot] callback error:', e.message);
      try { await bot.answerCallbackQuery(query.id, { text: 'Error occurred' }); } catch {}
    }
  });

  bot.on('message', async (msg) => {
    if (msg.text && msg.text.startsWith('/')) return;

    const chatId = msg.chat.id;
    const state = getState(chatId);
    if (!state) return;
    if (!isAdmin(msg.from.id)) { clearState(chatId); return; }

    const text = (msg.text || '').trim();
    const adminUserId = String(msg.from.id);

    if (text === '/cancel') {
      clearState(chatId);
      return bot.sendMessage(chatId, 'Cancelled.');
    }

    if (state.type === 'deposit_amount') {
      const { depId, claimed } = state.data;
      let creditAmount = claimed;

      if (text.toLowerCase() !== 'full') {
        const parsed = Number(text);
        if (isNaN(parsed) || parsed <= 0) {
          return bot.sendMessage(chatId, '⚠️ Send a valid amount or <b>full</b>.\n/cancel to abort.', { parse_mode: 'HTML' });
        }
        creditAmount = parsed;
      }

      clearState(chatId);

      const dep = db.prepare('SELECT * FROM deposit_requests WHERE id = ?').get(depId);
      if (!dep || dep.status !== 'PENDING') {
        return bot.sendMessage(chatId, '⚠️ Deposit already processed or not found.');
      }

      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dep.user_id);

      return bot.sendMessage(chatId,
        `╔ <b>CONFIRM CREDIT</b>\n` +
        `╚ ${line}\n\n` +
        `Credit <b>${fmt(creditAmount)}</b>\nto @${u.username || u.telegram_id}?\n\n` +
        `<i>Claimed was ${fmt(claimed)}</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              {
                text: `✅  Confirm ${fmt(creditAmount)}`,
                callback_data: `dep:do:${depId}:${creditAmount}`,
                style: 'success',
              },
              { text: '❌  Cancel', callback_data: 'dep:cancel', style: 'danger' },
            ]],
          },
        }
      );
    }

    if (state.type === 'withdraw_confirm') {
      if (text.toUpperCase() !== 'PAID') {
        return bot.sendMessage(chatId, '⚠️ Type <b>PAID</b> in caps to confirm.\n/cancel to abort.', { parse_mode: 'HTML' });
      }
      const { wdId } = state.data;
      clearState(chatId);

      try {
        const result = db.prepare(`
          UPDATE withdraw_requests SET status='PAID', reviewed_by=?
          WHERE id=? AND status='PENDING'
        `).run(adminUserId, wdId);

        if (result.changes === 0) return bot.sendMessage(chatId, '⚠️ Already processed.');

        const w = db.prepare('SELECT * FROM withdraw_requests WHERE id = ?').get(wdId);
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(w.user_id);
        await bot.sendMessage(chatId, `✅ Withdrawal ${fmt(w.amount)} marked <b>PAID</b>.`, { parse_mode: 'HTML' });
        bot.sendMessage(u.telegram_id, `✅ Your withdrawal of <b>${fmt(w.amount)}</b> has been paid.`, { parse_mode: 'HTML' }).catch(() => {});
      } catch (e) {
        await bot.sendMessage(chatId, '❌ Error: ' + e.message);
      }
    }
  });

  bot.on('polling_error', (err) => console.error('[Bot] Polling error:', err.message));
  console.log('[Bot] Professional UI bot started');
  return bot;
}

function getBot() { return bot; }

module.exports = { startBot, getBot, notifyAdminNewDeposit, notifyAdminNewWithdrawal };
