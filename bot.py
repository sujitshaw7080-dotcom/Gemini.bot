import telebot
from telebot import types
import requests
import os
import threading
import sqlite3
import random
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer

# ==========================================
# ⚙️ MASTER CONFIGURATION
# ==========================================
BOT_TOKEN = "8996622386:AAFND49fYit1IewtrDd4sa_shG6hd6ZjA8Y"
SUPPORT_USERNAME = "@SMTgranter"
USDT_ADDRESS = "0x2F056615CfEd569ee217B3FcE1E4271d4c3Fdbd6"
BINANCE_ID = "1089715550"

SECRET_ADMIN_PASS = "owner2026"
SECRET_PRICE_PASS = "price2026"

# BNB Smart Chain Direct RPC Configuration
RPC_URL = "https://bsc-dataseed.bnbchain.org"
USDT_CONTRACT = "0x55d398326f99059fF775485246999027B3197955".lower()
TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
REQUIRED_CONFIRMATIONS = 3

bot = telebot.TeleBot(BOT_TOKEN)
db_lock = threading.RLock()

# ==========================================
# 🗄️ ADVANCED SQLITE DATABASE
# ==========================================
def init_db():
    with db_lock:
        conn = sqlite3.connect('store.db', check_same_thread=False)
        c = conn.cursor()
        c.execute('''CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY, link TEXT, status TEXT)''')
        c.execute('''CREATE TABLE IF NOT EXISTS used_txids (txid TEXT PRIMARY KEY)''')
        c.execute('''CREATE TABLE IF NOT EXISTS users (
                     user_id INTEGER PRIMARY KEY, custom_id TEXT, name TEXT, username TEXT, 
                     balance REAL DEFAULT 0.0, spent REAL DEFAULT 0.0)''')
        c.execute('''CREATE TABLE IF NOT EXISTS orders (
                     id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, item TEXT, 
                     date TIMESTAMP DEFAULT CURRENT_TIMESTAMP)''')
        c.execute('''CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)''')
        c.execute("INSERT OR IGNORE INTO settings (key, value) VALUES ('price', '0.75')")
        conn.commit()
        return conn

conn = init_db()

def get_user(user_id, name, username):
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT * FROM users WHERE user_id=?", (user_id,))
        user = c.fetchone()
        if not user:
            custom_id = f"#CX-{random.randint(10000, 99999)}"
            c.execute("INSERT INTO users (user_id, custom_id, name, username) VALUES (?, ?, ?, ?)", 
                      (user_id, custom_id, name, username or "None"))
            conn.commit()
            return (user_id, custom_id, name, username, 0.0, 0.0)
        
        # Update username if it changed
        if user[3] != username:
            c.execute("UPDATE users SET username=? WHERE user_id=?", (username, user_id))
            conn.commit()
            
        return user

def update_balance(user_id, amount, spent=False):
    with db_lock:
        c = conn.cursor()
        if spent:
            c.execute("UPDATE users SET balance = balance - ?, spent = spent + ? WHERE user_id=?", (amount, amount, user_id))
        else:
            c.execute("UPDATE users SET balance = balance + ? WHERE user_id=?", (amount, user_id))
        conn.commit()

def get_price():
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT value FROM settings WHERE key='price'")
        return float(c.fetchone()[0])

def set_price(new_price):
    with db_lock:
        c = conn.cursor()
        c.execute("UPDATE settings SET value=? WHERE key='price'", (str(new_price),))
        conn.commit()

# ==========================================
# 🎨 PREMIUM UI MENUS
# ==========================================
MENU_PRODUCTS = "🛍️ Digital Store"
MENU_WALLET = "💳 My Wallet"
MENU_ORDERS = "🧾 Order History"
MENU_SUPPORT = "🎧 Live Support"
MENU_PROFILE = "👤 Account Profile"

def main_menu():
    markup = types.ReplyKeyboardMarkup(resize_keyboard=True, row_width=2)
    markup.add(types.KeyboardButton(MENU_PRODUCTS), types.KeyboardButton(MENU_WALLET))
    markup.add(types.KeyboardButton(MENU_ORDERS), types.KeyboardButton(MENU_PROFILE))
    markup.add(types.KeyboardButton(MENU_SUPPORT))
    return markup

@bot.message_handler(commands=['start'])
def send_welcome(message):
    get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    welcome_text = (
        "🚀 *Welcome to ALEX AI STORE*\n"
        "━━━━━━━━━━━━━━━━━━━━━━\n"
        "Step into the future with our premium digital access passes. "
        "Experience automated, lightning-fast fulfillment directly to your device.\n\n"
        "💎 *Why Choose Us?*\n"
        "• Instant Direct Blockchain Verification\n"
        "• Automated One-Click Delivery\n"
        "• 100% Genuine Access Links\n\n"
        "👇 *Select an option from the menu below to begin.*"
    )
    bot.send_message(message.chat.id, welcome_text, parse_mode="Markdown", reply_markup=main_menu())

# ==========================================
# 📱 INTERACTIVE DASHBOARDS
# ==========================================
@bot.message_handler(func=lambda msg: msg.text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE])
def handle_menu(message):
    uid, cid, name, username, balance, spent = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)

    if message.text == MENU_PROFILE:
        profile_text = (
            f"🟢 *ACCOUNT DASHBOARD* 🟢\n"
            f"━━━━━━━━━━━━━━━━━━━━━━\n"
            f"Welcome back, *{name}*! Here are your account details:\n\n"
            f"🆔 *Customer ID:* `{cid}`\n"
            f"👤 *Username:* @{username}\n\n"
            f"💰 *Available Funds:* `${balance:.3f}`\n"
            f"📈 *Total Invested:* `${spent:.3f}`\n\n"
            f"💡 *Tip:* Keep your wallet topped up for instant 1-click purchases."
        )
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("🟢 Top Up Wallet", callback_data="add_funds"))
        bot.send_message(message.chat.id, profile_text, parse_mode="Markdown", reply_markup=markup)

    elif message.text == MENU_WALLET:
        wallet_text = (
            f"💳 *SECURE DIGITAL WALLET*\n"
            f"━━━━━━━━━━━━━━━━━━━━━━\n"
            f"Status: 🟢 *Active*\n"
            f"Current Balance: *${balance:.3f}*\n\n"
            f"Your funds are ready for instant checkout. Top up your balance below:\n\n"
            f"🔐 *Supported Networks:*\n"
            f"• USDT (BEP20 BNB Smart Chain)\n"
            f"• Binance Pay (Internal)"
        )
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("🟢 Add Funds", callback_data="add_funds"))
        bot.send_message(message.chat.id, wallet_text, parse_mode="Markdown", reply_markup=markup)

    elif message.text == MENU_PRODUCTS:
        show_products(message)

    elif message.text == MENU_ORDERS:
        with db_lock:
            c = conn.cursor()
            c.execute("SELECT item, date FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 5", (uid,))
            orders = c.fetchall()
        
        if not orders:
            bot.send_message(message.chat.id, "🧾 *ORDER HISTORY*\n━━━━━━━━━━━━━━━━━━━━━━\n\n📭 Your inventory is currently empty. Visit the Digital Store to make your first purchase!", parse_mode="Markdown")
        else:
            txt = "🧾 *RECENT TRANSACTIONS*\n━━━━━━━━━━━━━━━━━━━━━━\n"
            for o in orders:
                txt += f"🎁 *Item:* {o[0]}\n🕒 *Date:* {o[1][:19]}\n\n"
            bot.send_message(message.chat.id, txt, parse_mode="Markdown")

    elif message.text == MENU_SUPPORT:
        bot.send_message(message.chat.id, f"🎧 *LIVE CUSTOMER SUPPORT*\n━━━━━━━━━━━━━━━━━━━━━━\n\nNeed assistance or wish to pay manually via Binance Pay?\n\n💬 Our support channel is open.\n👉 *Contact:* {SUPPORT_USERNAME}", parse_mode="Markdown")

def show_products(message):
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
        stock = c.fetchone()[0]
    
    current_price = get_price()
    
    prod_text = (
        f"💎 *GEMINI ADVANCED ACCESS*\n"
        f"━━━━━━━━━━━━━━━━━━━━━━\n"
        f"Unlock peak AI capabilities with verified, direct access links.\n\n"
        f"🏷️ *Market Price:* `${current_price:.2f}`\n"
        f"📦 *Live Inventory:* `{stock} units available`\n\n"
        f"⚡ *Delivery:* Instant (Automated)"
    )
    markup = types.InlineKeyboardMarkup()
    markup.add(types.InlineKeyboardButton(f"🔵 Purchase Now (${current_price:.2f})", callback_data="buy_gemini"))
    bot.send_message(message.chat.id, prod_text, parse_mode="Markdown", reply_markup=markup)

# ==========================================
# 💳 ADD FUNDS (AUTO-RPC)
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'add_funds')
def handle_add_funds(call):
    msg_text = (
        f"🏦 *DEPOSIT INSTRUCTIONS*\n"
        f"━━━━━━━━━━━━━━━━━━━━━━\n"
        f"🔹 *Auto-Deposit (USDT BEP20)*\n"
        f"Send USDT to the address below:\n`{USDT_ADDRESS}`\n"
        f"*(Send via BNB Smart Chain BEP20 ONLY)*\n"
        f"👉 *Paste your 66-character TxID Hash below to verify automatically:*\n\n"
        f"━━━━━━━━━━━━━━━━━━━━━━\n"
        f"🔹 *Manual Deposit (Binance Pay)*\n"
        f"Binance ID: `{BINANCE_ID}`\n"
        f"Please send payment and contact {SUPPORT_USERNAME} to add funds manually."
    )
    msg = bot.send_message(call.message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_txid)

def process_txid(message):
    txid = message.text.strip().lower()
    if txid in [m.lower() for m in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]]:
        return handle_menu(message)

    if not txid.startswith("0x") or len(txid) != 66:
        return bot.send_message(message.chat.id, "❌ *Format Error:* Please provide a valid 66-character transaction hash starting with '0x'.", parse_mode="Markdown")

    with db_lock:
        c = conn.cursor()
        c.execute("SELECT txid FROM used_txids WHERE txid=?", (txid,))
        if c.fetchone():
            return bot.send_message(message.chat.id, "⚠️ *Alert:* This transaction hash has already been credited.", parse_mode="Markdown")

    bot.send_message(message.chat.id, "🔄 *Scanning BNB Smart Chain Node...*\nDirectly querying block logs.", parse_mode="Markdown")
    threading.Thread(target=verify_rpc, args=(message.chat.id, txid), daemon=True).start()

def verify_rpc(user_id, txid):
    try:
        resp_receipt = requests.post(RPC_URL, json={"jsonrpc": "2.0", "method": "eth_getTransactionReceipt", "params": [txid], "id": 1}, timeout=10).json()
        receipt = resp_receipt.get("result")

        if not receipt:
            return bot.send_message(user_id, "⏳ *Transaction Pending:* The block is not mined yet. Please wait a few seconds and paste the TxID again.", parse_mode="Markdown")
        if receipt.get("status") != "0x1":
            return bot.send_message(user_id, "❌ *Transaction Reverted:* The blockchain marked this transaction as failed.", parse_mode="Markdown")

        tx_block = int(receipt["blockNumber"], 16)
        
        resp_block = requests.post(RPC_URL, json={"jsonrpc": "2.0", "method": "eth_blockNumber", "params": [], "id": 2}, timeout=10).json()
        latest_block = int(resp_block.get("result", "0x0"), 16)

        if (latest_block - tx_block) + 1 < REQUIRED_CONFIRMATIONS:
            return bot.send_message(user_id, "🛡️ *Confirming:* Transaction is valid, waiting for 3 confirmations. Try verifying again in 10 seconds.", parse_mode="Markdown")

        merchant_padded = "0x000000000000000000000000" + USDT_ADDRESS.lower()[2:]
        deposit_wei = 0

        for log in receipt.get("logs", []):
            if log.get("address", "").lower() == USDT_CONTRACT and len(log.get("topics", [])) >= 3:
                if log["topics"][0] == TRANSFER_TOPIC and log["topics"][2].lower() == merchant_padded:
                    deposit_wei += int(log.get("data", "0x0"), 16)

        if deposit_wei == 0:
            return bot.send_message(user_id, "❌ *Verification Failed:* No valid USDT transfer directed to our merchant address was found in this TxID.", parse_mode="Markdown")

        deposit_amount = float(Decimal(deposit_wei) / Decimal(10**18))

        with db_lock:
            c = conn.cursor()
            c.execute("SELECT txid FROM used_txids WHERE txid=?", (txid,))
            if c.fetchone(): 
                return
            c.execute("INSERT INTO used_txids (txid) VALUES (?)", (txid,))
            conn.commit()
            
        update_balance(user_id, deposit_amount, spent=False)
        bot.send_message(user_id, f"🎉 *FUNDS SECURED!*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ `${deposit_amount:.3f}` USDT verified directly via RPC and added to your balance.", parse_mode="Markdown")

    except Exception:
        bot.send_message(user_id, "⚠️ *Node Communication Error:* Node busy or timed out. Please try again in 10 seconds.", parse_mode="Markdown")

# ==========================================
# 🛒 SMART CHECKOUT LOGIC
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'buy_gemini')
def handle_buy(call):
    msg = bot.send_message(call.message.chat.id, "🛒 *CHECKOUT*\n━━━━━━━━━━━━━━━━━━━━━━\nHow many links do you want to purchase? (Send a number):", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_purchase)

def process_purchase(message):
    text = message.text.strip()
    if text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        return handle_menu(message)
    if not text.isdigit() or int(text) < 1: 
        return bot.send_message(message.chat.id, "❌ Please reply with a valid positive number.")
    
    qty = int(text)
    current_price = get_price()
    total_cost = qty * current_price
    
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
        stock = c.fetchone()[0]

    if qty > stock:
        return bot.send_message(message.chat.id, f"⚠️ *INSUFFICIENT INVENTORY*\n━━━━━━━━━━━━━━━━━━━━━━\nWe only have `{stock}` links in stock. Please enter a lower number.", parse_mode="Markdown")

    user_data = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    balance = user_data[4]

    if balance < total_cost:
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("🟢 Top Up Wallet", callback_data="add_funds"))
        return bot.send_message(message.chat.id, f"❌ *INSUFFICIENT BALANCE*\n━━━━━━━━━━━━━━━━━━━━━━\nTotal: `${total_cost:.3f}`\nBalance: `${balance:.3f}`\n\nPlease add funds to proceed.", parse_mode="Markdown", reply_markup=markup)

    update_balance(message.chat.id, total_cost, spent=True)
    
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT id, link FROM links WHERE status='available' LIMIT ?", (qty,))
        rows = c.fetchall()
        dispensed = []
        for row in rows:
            dispensed.append(row[1])
            c.execute("UPDATE links SET status='sold' WHERE id=?", (row[0],))
        c.execute("INSERT INTO orders (user_id, item) VALUES (?, ?)", (message.chat.id, f"{qty}x Gemini Advanced"))
        conn.commit()

    txt = "\n\n".join([f"🔗 `{l}`" for l in dispensed])
    bot.send_message(message.chat.id, f"✅ *TRANSACTION COMPLETE*\n━━━━━━━━━━━━━━━━━━━━━━\n`${total_cost:.3f}` deducted.\n\nHere are your access links:\n\n{txt}", parse_mode="Markdown")

# ==========================================
# 👑 ADMIN COMMANDS (`owner2026`, `price2026`)
# ==========================================
@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_ADMIN_PASS)
def trigger_admin(message):
    with db_lock:
        c = conn.cursor()
        c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
        stock = c.fetchone()[0]
    msg = bot.send_message(message.chat.id, f"⚙️ *ADMIN (Inventory)*\n━━━━━━━━━━━━━━━━━━━━━━\n📦 Current Stock: `{stock}`\n\nPaste your new links below (separate with new lines). Type `Done` to finish.", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_add_links)

def process_add_links(message):
    text = message.text.strip()
    if text.lower() == 'done' or text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        return bot.send_message(message.chat.id, "🚪 Admin panel closed.", reply_markup=main_menu())

    added = 0
    with db_lock:
        c = conn.cursor()
        for link in text.split('\n'):
            clean_link = link.strip()
            if clean_link.startswith("http"):
                c.execute("INSERT INTO links (link, status) VALUES (?, ?)", (clean_link, "available"))
                added += 1
        conn.commit()

    if added > 0:
        msg = bot.send_message(message.chat.id, f"✅ *{added} Links added!* Paste more or type `Done` to exit.")
        bot.register_next_step_handler(msg, process_add_links)
    else:
        msg = bot.send_message(message.chat.id, "❌ No valid links starting with 'http' found. Try again or type `Done`.")
        bot.register_next_step_handler(msg, process_add_links)

@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_PRICE_PASS)
def trigger_price_admin(message):
    msg = bot.send_message(message.chat.id, f"⚙️ *ADMIN (Pricing)*\n━━━━━━━━━━━━━━━━━━━━━━\n💰 Active Price: `${get_price():.2f}`\n\nEnter the new price (must be greater than 0, e.g., 0.55), or type `Cancel`:", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_price_change)

def process_price_change(message):
    text = message.text.strip()
    if text.lower() == 'cancel' or text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        return bot.send_message(message.chat.id, "🚪 Price update cancelled.", reply_markup=main_menu())

    try:
        new_val = float(text)
        if new_val <= 0:
            msg = bot.send_message(message.chat.id, "❌ *Invalid Price:* The price must be strictly greater than 0 (e.g., 0.50). Try again or type `Cancel`:")
            return bot.register_next_step_handler(msg, process_price_change)
        
        set_price(new_val)
        bot.send_message(message.chat.id, f"✅ *Success!* Global link price updated to `${new_val:.2f}`.", reply_markup=main_menu())
    except ValueError:
        msg = bot.send_message(message.chat.id, "❌ Please enter a valid numerical value (e.g. 0.85) or type `Cancel`:")
        bot.register_next_step_handler(msg, process_price_change)

# ==========================================
# 💸 SECRET MANUAL OVERRIDE (`/paytmverification`)
# ==========================================
@bot.message_handler(commands=['paytmverification'])
def trigger_manual_override(message):
    msg = bot.send_message(message.chat.id, "🔐 *ADMIN SECURE OVERRIDE*\n━━━━━━━━━━━━━━━━━━━━━━\nThis command allows you to manually bypass blockchain verification and credit user accounts.\n\n*Please enter your Admin Password* (`owner2026`) *to proceed:*", parse_mode="Markdown")
    bot.register_next_step_handler(msg, verify_admin_for_override)

def verify_admin_for_override(message):
    if message.text.strip().lower() != SECRET_ADMIN_PASS:
        return bot.send_message(message.chat.id, "❌ *Unauthorized.* Incorrect password. Portal closed.", parse_mode="Markdown")
    
    msg_text = (
        "✅ *Access Granted.*\n"
        "━━━━━━━━━━━━━━━━━━━━━━\n"
        "Enter the customer's *Telegram Username* OR *Customer ID* and the *Amount*, separated by a space.\n\n"
        "👉 *Example 1:* `@johndoe 2.50`\n"
        "👉 *Example 2:* `#CX-12345 5.00`\n\n"
        "Type `Cancel` to exit."
    )
    msg = bot.send_message(message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_manual_funds)

def pdef process_manual_funds(message):
    text = message.text.strip()
    if text.lower() == 'cancel' or text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        return bot.send_message(message.chat.id, "🚪 Manual override cancelled.", reply_markup=main_menu())

    try:
        parts = text.split()
        if len(parts) != 2:
            raise ValueError("Invalid format")
        
        query = parts[0]
        amount_to_add = float(parts[1])

        if amount_to_add <= 0:
            msg = bot.send_message(message.chat.id, "❌ Amount must be greater than 0. Try again:")
            return bot.register_next_step_handler(msg, process_manual_funds)

        with db_lock:
            c = conn.cursor()
            if query.startswith('#CX-'):
                c.execute("SELECT user_id, username FROM users WHERE custom_id = ?", (query.upper(),))
            else:
                clean_username = query.replace('@', '')
                c.execute("SELECT user_id, username FROM users WHERE LOWER(username) = LOWER(?)", (clean_username,))
            row = c.fetchone()
        
        if not row:
            msg = bot.send_message(message.chat.id, f"❌ User `{query}` not found in the database. Ensure they have started the bot at least once. Try again or type `Cancel`:", parse_mode="Markdown")
            return bot.register_next_step_handler(msg, process_manual_funds)

        target_user_id = row[0]
        update_balance(target_user_id, amount_to_add, spent=False)

        # Notify Admin
        bot.send_message(message.chat.id, f"✅ *SUCCESS*\nBypassed verification and added `${amount_to_add:.3f}` to `{query}`'s digital wallet.", parse_mode="Markdown", reply_markup=main_menu())
        
        # Notify Customer automatically
        try:
            bot.send_message(target_user_id, f"🎉 *FUNDS SECURED (ADMIN CREDIT)*\n━━━━━━━━━━━━━━━━━━━━━━\n✅ `${amount_to_add:.3f}` has been credited to your wallet by the Admin. You are now ready to shop!", parse_mode="Markdown")
        except Exception:
            pass # Fails silently if the user blocked the bot

    except ValueError:
        msg = bot.send_message(message.chat.id, "❌ Invalid format. Please enter exactly like: `@username 5.50`\nOr type `Cancel`:")
        bot.register_next_step_handler(msg, process_manual_funds)
        
