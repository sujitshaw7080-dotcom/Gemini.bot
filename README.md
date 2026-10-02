# Colour Prediction – Self-Contained Telegram Mini App

Fully self-contained colour & number prediction game.  
**No external databases, no Redis, no third-party APIs.**  
Only Telegram + your own Node.js process + SQLite file.

## Features

- Telegram Mini App login (initData HMAC validation)
- Colour mode (Red/Green, 1.96x) & Number mode (0-6, 6.45x)
- 60-second rounds, lowest-stake-wins settlement
- Provably fair seed hash / reveal
- Wallet: deposit requests + withdrawals (manual admin approval)
- Real-time updates via Socket.IO
- Admin panel (dashboard, approve deposits/withdrawals, backup)
- Built-in JSON backup & restore (for Render ephemeral disk)
- Telegram bot commands: `/start`, `/restart`, `/backup`, `/stats`

## Tech

- Node.js + Express
- better-sqlite3 (single file DB)
- Socket.IO
- node-telegram-bot-api
- Vanilla frontend + Tailwind CDN (no build step)

## Quick Start (Local)

```bash
cp .env.example .env
# Edit .env → put your BOT_TOKEN and ADMIN_TELEGRAM_ID

npm install
npm start
```

Open http://localhost:3000

> For full Telegram login you must open the app **inside Telegram** (Mini App).

### Create Telegram Bot

1. Talk to @BotFather → `/newbot`
2. Copy the token into `.env` as `BOT_TOKEN`
3. Set your Telegram user ID as `ADMIN_TELEGRAM_ID` (get it from @userinfobot)
4. Optional: set Menu Button / Web App URL to your deployed URL

## Deploy Free on Render

1. Push this repo to GitHub
2. Create a new **Web Service** on Render
3. Environment:
   - `BOT_TOKEN`
   - `ADMIN_TELEGRAM_ID`
   - `JWT_SECRET` (long random string)
   - `WEBAPP_URL` = your Render URL (https://xxx.onrender.com)
   - `NODE_ENV=production`
4. Build command: `npm install`
5. Start command: `npm start`

### Important – Backup before every deploy

Render free tier has **ephemeral filesystem**. SQLite is wiped on redeploy.

**Before deploying:**
1. Open Admin panel in the app → **Download Backup**
2. Keep `backup.json` safe

**After deploying:**
1. Upload the backup via Admin → Restore  
   **OR**
2. Send `/restart` to your bot – it auto-restores if the DB is empty and `backup.json` exists in the project root.

You can also place a `backup.json` in the project root so `/restart` finds it automatically.

## Bot Commands (Admin only)

| Command    | Description                                      |
|------------|--------------------------------------------------|
| `/start`   | Welcome + open Mini App button                   |
| `/restart` | If DB empty → restore from backup.json           |
| `/backup`  | Save current DB to local backup.json             |
| `/stats`   | Quick user / pending counts                      |

## Game Rules (built-in)

- Round = 60 s (45 s betting + 15 s lock/settle)
- Winner = outcome with the **lowest total stake**
- Tie → seeded pseudo-random from pre-committed seed
- Only one side has bets → full refund
- Zero bets → round cancelled
- Colour payout 1.96x · Number payout 6.45x (configurable in admin)

## Folder Structure

```
├── public/           # Frontend (HTML/CSS/JS)
├── src/
│   ├── server.js     # Entry point
│   ├── routes/       # auth, game, wallet, admin
│   ├── services/     # gameEngine, roundWorker, backup, telegramBot
│   ├── middleware/   # auth
│   └── utils/        # db, helpers, telegramAuth
├── data/             # SQLite file (created at runtime)
├── uploads/          # Deposit proof images
├── backup.json       # Optional local backup
├── .env.example
└── package.json
```

## Security Notes

- Telegram `initData` is validated with HMAC-SHA256 (constant-time)
- Auth date must be < 5 minutes old
- JWT in httpOnly cookie
- All balance changes use SQLite transactions
- Idempotency keys on bets
- Rate limiting on API
- Admin routes require matching `ADMIN_TELEGRAM_ID`

## License

MIT – use at your own risk. This is a real-money style game; comply with local laws and add proper responsible-gaming notices for production.
