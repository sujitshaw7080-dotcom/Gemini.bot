const TelegramBot = require('node-telegram-bot-api');
const { autoRestoreIfEmpty, saveBackupToDisk, isDatabaseEmpty } = require('./backup');
const db = require('../utils/db');

let bot = null;

function startBot() {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    console.warn('[Bot] BOT_TOKEN not set – Telegram bot disabled');
    return null;
  }

  bot = new TelegramBot(token, { polling: true });
  const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || '');

  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const webAppUrl = process.env.WEBAPP_URL || 'https://t.me';

    bot.sendMessage(chatId, 
      `🎮 *Colour Prediction*\n\nWelcome! Open the Mini App to play.\n\nPredict Red/Green or Numbers and win instantly.`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[
            { text: '🚀 Open App', web_app: { url: webAppUrl } }
          ]]
        }
      }
    );
  });

  bot.onText(/\/restart/, async (msg) => {
    if (String(msg.from.id) !== ADMIN_ID) {
      return bot.sendMessage(msg.chat.id, '⛔ Admin only');
    }

    bot.sendMessage(msg.chat.id, '🔄 Checking database...');

    try {
      const result = autoRestoreIfEmpty();
      bot.sendMessage(msg.chat.id, result.message);
    } catch (err) {
      bot.sendMessage(msg.chat.id, '❌ Error: ' + err.message);
    }
  });

  bot.onText(/\/backup/, async (msg) => {
    if (String(msg.from.id) !== ADMIN_ID) {
      return bot.sendMessage(msg.chat.id, '⛔ Admin only');
    }

    try {
      const info = saveBackupToDisk();
      bot.sendMessage(msg.chat.id, `✅ Backup saved locally.\nUsers: ${info.users}\nFile: backup.json\n\nAlso use the Admin Panel → Download Backup before deploying.`);
    } catch (err) {
      bot.sendMessage(msg.chat.id, '❌ ' + err.message);
    }
  });

  bot.onText(/\/stats/, (msg) => {
    if (String(msg.from.id) !== ADMIN_ID) return;

    const users = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
    const rounds = db.prepare(`SELECT COUNT(*) as c FROM rounds WHERE status = 'SETTLED'`).get().c;
    const pendingD = db.prepare(`SELECT COUNT(*) as c FROM deposit_requests WHERE status = 'PENDING'`).get().c;
    const pendingW = db.prepare(`SELECT COUNT(*) as c FROM withdraw_requests WHERE status = 'PENDING'`).get().c;

    bot.sendMessage(msg.chat.id,
      `📊 *Stats*\nUsers: ${users}\nSettled rounds: ${rounds}\nPending deposits: ${pendingD}\nPending withdrawals: ${pendingW}`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.on('polling_error', (err) => {
    console.error('[Bot] Polling error:', err.message);
  });

  console.log('[Bot] Telegram bot started');
  return bot;
}

function getBot() {
  return bot;
}

module.exports = { startBot, getBot };
