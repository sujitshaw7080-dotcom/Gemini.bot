const crypto = require('crypto');
const { constantTimeEqual } = require('./helpers');

/**
 * Validate Telegram WebApp initData
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function validateInitData(initData, botToken) {
  if (!initData || !botToken) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;

  params.delete('hash');

  // Sort keys alphabetically and create data-check-string
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const calculatedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  if (!constantTimeEqual(calculatedHash, hash)) {
    return null;
  }

  // Check auth_date freshness (5 minutes)
  const authDate = parseInt(params.get('auth_date') || '0', 10);
  const now = Math.floor(Date.now() / 1000);
  if (now - authDate > 300) {
    return null; // expired
  }

  // Parse user
  let user = null;
  try {
    user = JSON.parse(params.get('user') || '{}');
  } catch {
    return null;
  }

  if (!user.id) return null;

  return {
    telegramId: String(user.id),
    username: user.username || null,
    firstName: user.first_name || null,
    lastName: user.last_name || null,
    avatarUrl: user.photo_url || null,
    authDate
  };
}

/**
 * Validate Telegram Login Widget payload
 */
function validateLoginWidget(payload, botToken) {
  if (!payload || !botToken) return null;

  const { hash, ...data } = payload;
  if (!hash) return null;

  const checkString = Object.keys(data)
    .sort()
    .map(k => `${k}=${data[k]}`)
    .join('\n');

  const secretKey = crypto.createHash('sha256').update(botToken).digest();
  const calculatedHash = crypto
    .createHmac('sha256', secretKey)
    .update(checkString)
    .digest('hex');

  if (!constantTimeEqual(calculatedHash, hash)) return null;

  const authDate = parseInt(data.auth_date || '0', 10);
  const now = Math.floor(Date.now() / 1000);
  if (now - authDate > 86400) return null; // 24h for widget

  return {
    telegramId: String(data.id),
    username: data.username || null,
    firstName: data.first_name || null,
    lastName: data.last_name || null,
    avatarUrl: data.photo_url || null,
    authDate
  };
}

module.exports = { validateInitData, validateLoginWidget };
