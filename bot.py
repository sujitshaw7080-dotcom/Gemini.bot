import telebot
from telebot import types
import requests
import os
import threading
import sqlite3
import random
from http.server import BaseHTTPRequestHandler, HTTPServer

# ==========================================
# ⚙️ MASTER CONFIGURATION
# ==========================================
BOT_TOKEN = "8996622386:AAEwYs0-r-CmIMO93tbP4YiRl2dcg87isHk"
SUPPORT_USERNAME = "@SMTgranter"
USDT_ADDRESS = "0x2F056615CfEd569ee217B3FcE1E4271d4c3Fdbd6"
BINANCE_ID = "1089715550"
BSCSCAN_API_KEY = "SVXUC72AUHYUAHVUXXWD1SMB3YXJFWPN3N"

SECRET_ADMIN_PASS = "owner2026"
SECRET_PRICE_PASS = "price2026"  # New Loophole for Price

bot = telebot.TeleBot(BOT_TOKEN)

# ==========================================
# 🗄️ ADVANCED SQLITE DATABASE
# ==========================================
def init_db():
    conn = sqlite3.connect('store.db', check_same_thread=False)
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY, link TEXT, status TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS used_txids (txid TEXT PRIMARY KEY)''')
    c.execute('''CREATE TABLE IF NOT EXISTS users (
                 user_id INTEGER PRIMARY KEY, 
                 custom_id TEXT, 
                 name TEXT, 
                 username TEXT, 
                 balance REAL DEFAULT 0.0, 
                 spent REAL DEFAULT 0.0)''')
    c.execute('''CREATE TABLE IF NOT EXISTS orders (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 user_id INTEGER,
                 item TEXT,
                 date TIMESTAMP DEFAULT CURRENT_TIMESTAMP)''')
    
    # New Settings Table for Dynamic Pricing
    c.execute('''CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)''')
    c.execute("INSERT OR IGNORE INTO settings (key, value) VALUES ('price', '0.75')")
    
    conn.commit()
    return conn, c

conn, c = init_db()

# DB Helpers
def get_user(user_id, name, username):
    c.execute("SELECT * FROM users WHERE user_id=?", (user_id,))
    user = c.fetchone()
    if not user:
        custom_id = f"#CX-{random.randint(10000, 99999)}"
        c.execute("INSERT INTO users (user_id, custom_id, name, username) VALUES (?, ?, ?, ?)", 
                  (user_id, custom_id, name, username or "None"))
        conn.commit()
        return (user_id, custom_id, name, username, 0.0, 0.0)
    return user

def update_balance(user_id, amount, spent=False):
    if spent:
        c.execute("UPDATE users SET balance = balance - ?, spent = spent + ? WHERE user_id=?", (amount, amount, user_id))
    else:
        c.execute("UPDATE users SET balance = balance + ? WHERE user_id=?", (amount, user_id))
    conn.commit()

def get_price():
    c.execute("SELECT value FROM settings WHERE key='price'")
    return float(c.fetchone()[0])

def set_price(new_price):
    c.execute("UPDATE settings SET value=? WHERE key='price'", (str(new_price),))
    conn.commit()

# ==========================================
# 🛒 PREMIUM UI MENUS
# ==========================================
MENU_START = "✨ Start"
MENU_PRODUCTS = "🏪 Products"
MENU_WALLET = "👛 Wallet"
MENU_ORDERS = "🧾 Orders"
MENU_SUPPORT = "📇 Support"
MENU_PROFILE = "📟 Profile"

def main_menu():
    markup = types.ReplyKeyboardMarkup(resize_keyboard=True, row_width=2)
    markup.add(types.KeyboardButton(MENU_START))
    markup.add(types.KeyboardButton(MENU_PRODUCTS), types.KeyboardButton(MENU_WALLET))
    markup.add(types.KeyboardButton(MENU_ORDERS), types.KeyboardButton(MENU_SUPPORT))
    markup.add(types.KeyboardButton(MENU_PROFILE))
    return markup

@bot.message_handler(commands=['start'])
@bot.message_handler(func=lambda msg: msg.text == MENU_START)
def send_welcome(message):
    get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    welcome_text = (
        "👋 *Welcome to ALEX AI STORE*\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "✨ *Premium AI Accounts via Direct Link.*\n\n"
        "🔹 Fast & Automated Delivery\n"
        "🔹 Secure Crypto Payments\n\n"
        "👇 *Use the menu below to navigate.*"
    )
    bot.send_message(message.chat.id, welcome_text, parse_mode="Markdown", reply_markup=main_menu())

# ==========================================
# 👑 ADMIN BACKDOORS (INVENTORY & PRICING)
# ==========================================
# 1. Inventory Admin
@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_ADMIN_PASS)
def trigger_admin(message):
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    available = c.fetchone()[0]
    msg_text = (f"👑 *Admin Panel (Inventory)*\n"
                f"━━━━━━━━━━━━━━━━━━\n"
                f"📦 Current Stock: `{available}`\n\n"
                f"👇 *Paste your Gemini Links below*\n"
                f"(Paste multiple links by separating them with new lines). Type `Done` to exit.")
    msg = bot.send_message(message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_add_link)

def process_add_link(message):
    text = message.text.strip()
    if text.lower() == 'done' or text in [MENU_START, MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        bot.send_message(message.chat.id, "🚪 Exited Admin Mode.", reply_markup=main_menu())
        return

    links = text.split('\n')
    added = 0
    for link in links:
        link = link.strip()
        if link.startswith("http"):
            c.execute("INSERT INTO links (link, status) VALUES (?, ?)", (link, "available"))
            added += 1
    
    if added > 0:
        conn.commit()
        msg = bot.send_message(message.chat.id, f"✅ *{added} Links added!* \nPaste more or type `Done`.", parse_mode="Markdown")
    else:
        msg = bot.send_message(message.chat.id, "❌ No valid links found. Try again or type `Done`.")
    bot.register_next_step_handler(msg, process_add_link)

# 2. Pricing Admin
@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_PRICE_PASS)
def trigger_price_admin(message):
    current_price = get_price()
    msg_text = (f"👑 *Admin Panel (Pricing)*\n"
                f"━━━━━━━━━━━━━━━━━━\n"
                f"💰 Current Price: `${current_price}`\n\n"
                f"👇 *Type the new price below (e.g., 0.85)*\n"
                f"Or type `Cancel` to exit.")
    msg = bot.send_message(message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_new_price)

def process_new_price(message):
    text = message.text.strip()
    if text.lower() == 'cancel' or text in [MENU_START, MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        bot.send_message(message.chat.id, "🚪 Exited Pricing Mode.", reply_markup=main_menu())
        return
    
    try:
        new_price = float(text)
        if new_price < 0:
            raise ValueError
        set_price(new_price)
        bot.send_message(message.chat.id, f"✅ *Success!* The price has been permanently updated to `${new_price}`", parse_mode="Markdown", reply_markup=main_menu())
    except ValueError:
        msg = bot.send_message(message.chat.id, "❌ Invalid amount. Please type a valid number (e.g., 0.85) or type `Cancel`.")
        bot.register_next_step_handler(msg, process_new_price)

# ==========================================
# 📱 MENU HANDLERS
# ==========================================
@bot.message_handler(func=lambda msg: msg.text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE])
def handle_menu(message):
    user_data = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    uid, cid, name, username, balance, spent = user_data

    if message.text == MENU_PROFILE:
        profile_text = (
            f"🟢 *Profile Overview*\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"👤 *Name:* {name}\n"
            f"🏷️ *Username:* @{username}\n"
            f"🆔 *ID:* `{cid}`\n\n"
            f"💰 *Wallet Balance:* `${balance:.3f}`\n"
            f"🧾 *Total Spent:* `${spent:.3f}`\n"
        )
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("🟢 Add Funds", callback_data="add_funds"))
        bot.send_message(message.chat.id, profile_text, parse_mode="Markdown", reply_markup=markup)

    elif message.text == MENU_WALLET:
        wallet_text = (
            f"👛 *Your Wallet*\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"💰 *Balance:* `${balance:.3f}`\n"
            f"🆔 *Customer ID:* `{cid}`\n\n"
            f"📌 *Tap 'Add Funds' to top up your balance.*\n\n"
            f"✅ *Accepted:* Binance Pay, USDT (BEP20)\n"
        )
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("💳 Add Funds", callback_data="add_funds"))
        bot.send_message(message.chat.id, wallet_text, parse_mode="Markdown", reply_markup=markup)

    elif message.text == MENU_PRODUCTS:
        show_products(message)

    elif message.text == MENU_ORDERS:
        c.execute("SELECT item, date FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 5", (uid,))
        orders = c.fetchall()
        if not orders:
            bot.send_message(message.chat.id, "🧾 *Recent Orders*\n━━━━━━━━━━━━━━━━━━\n\n• No orders found yet.", parse_mode="Markdown")
        else:
            txt = "🧾 *Recent Orders*\n━━━━━━━━━━━━━━━━━━\n"
            for o in orders:
                txt += f"📦 {o[0]} \n📅 {o[1][:10]}\n\n"
            bot.send_message(message.chat.id, txt, parse_mode="Markdown")

    elif message.text == MENU_SUPPORT:
        bot.send_message(message.chat.id, f"📇 *Customer Support*\n━━━━━━━━━━━━━━━━━━\n\n💬 Need help or want to pay via Binance Pay?\n\n👉 Contact: {SUPPORT_USERNAME}", parse_mode="Markdown")

def show_products(message):
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    stock = c.fetchone()[0]
    current_price = get_price()
    
    prod_text = (
        f"🤖 *Gemini Advanced Access Link*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"💰 *Price:* `${current_price}`\n"
        f"📦 *In Stock:* `{stock}`\n\n"
        f"✅ Premium personal access link."
    )
    markup = types.InlineKeyboardMarkup()
    markup.add(types.InlineKeyboardButton(f"🛒 Buy Gemini (${current_price})", callback_data="buy_gemini"))
    bot.send_message(message.chat.id, prod_text, parse_mode="Markdown", reply_markup=markup)

# ==========================================
# 💳 ADD FUNDS (TOP-UP SYSTEM)
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'add_funds')
def handle_add_funds(call):
    msg_text = (
        f"💳 *Add Funds to Wallet*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔹 *Auto-Deposit (USDT BEP20)*\n"
        f"Send USDT to the address below:\n\n"
        f"`{USDT_ADDRESS}`\n"
        f"*(Network: BEP20 Only)*\n\n"
        f"👇 *Paste your TxID Hash below to verify:*\n\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🔹 *Manual Binance Pay*\n"
        f"Send to Binance ID: `{BINANCE_ID}`\n"
        f"*(Message {SUPPORT_USERNAME} to add funds manually)*"
    )
    msg = bot.send_message(call.message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_txid)

def process_txid(message):
    txid = message.text.strip()
    if txid in [MENU_START, MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        handle_menu(message)
        return

    if not txid.startswith("0x") or len(txid) != 66:
        bot.send_message(message.chat.id, "❌ *Invalid TxID.* Please send a valid BEP20 TxHash.", parse_mode="Markdown")
        return

    bot.send_message(message.chat.id, "🔄 *Scanning Blockchain...*")
    try:
        c.execute("SELECT txid FROM used_txids WHERE txid=?", (txid,))
        if c.fetchone():
            bot.send_message(message.chat.id, "❌ *Error:* This TxID has already been claimed!")
            return

        url = f"https://api.etherscan.io/v2/api?chainid=56&module=account&action=tokentx&address={USDT_ADDRESS}&page=1&offset=50&sort=desc&apikey={BSCSCAN_API_KEY}"
        response = requests.get(url).json()
        
        deposit_amount = 0.0
        if response.get('status') == '1':
            for tx in response['result']:
                if tx['hash'].lower() == txid.lower() and tx['to'].lower() == USDT_ADDRESS.lower() and tx['tokenSymbol'].upper() == 'USDT':
                    deposit_amount = int(tx['value']) / (10 ** int(tx['tokenDecimal']))
                    break

        if deposit_amount <= 0:
            bot.send_message(message.chat.id, "❌ *Deposit Not Found.* Wait for network confirmation and try again.")
            return

        c.execute("INSERT INTO used_txids (txid) VALUES (?)", (txid,))
        update_balance(message.chat.id, deposit_amount, spent=False)
        
        bot.send_message(message.chat.id, f"✅ *Success!* `${deposit_amount:.3f}` added to your wallet.", parse_mode="Markdown")

    except Exception as e:
        bot.send_message(message.chat.id, f"⚠️ Network error. Please try again later.")

# ==========================================
# 🛒 SMART BUYING LOGIC
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'buy_gemini')
def handle_buy(call):
    msg = bot.send_message(call.message.chat.id, "🔢 *How many links do you want to buy?* (Type a number)", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_purchase)

def process_purchase(message):
    text = message.text.strip()
    if text in [MENU_START, MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        handle_menu(message)
        return
    if not text.isdigit() or int(text) < 1: 
        return
    
    qty = int(text)
    current_price = get_price()
    total_cost = qty * current_price
    
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    stock = c.fetchone()[0]

    if qty > stock:
        bot.send_message(message.chat.id, f"❌ *Insufficient Stock*\n\nYou requested: `{qty}`\nAvailable Stock: `{stock}`\n\nPlease enter a lower amount.", parse_mode="Markdown")
        return

    user_data = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    balance = user_data[4]

    if balance < total_cost:
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("🟢 Add Funds", callback_data="add_funds"))
        bot.send_message(message.chat.id, f"❌ *Insufficient Balance*\n\nCost: `${total_cost}`\nYour Balance: `${balance:.3f}`\n\nPlease top up your wallet to proceed.", parse_mode="Markdown", reply_markup=markup)
        return

    update_balance(message.chat.id, total_cost, spent=True)
    
    c.execute("SELECT id, link FROM links WHERE status='available' LIMIT ?", (qty,))
    rows = c.fetchall()

    dispensed = []
    for row in rows:
        link_id, link_url = row[0], row[1]
        dispensed.append(link_url)
        c.execute("UPDATE links SET status='sold' WHERE id=?", (link_id,))
    
    c.execute("INSERT INTO orders (user_id, item) VALUES (?, ?)", (message.chat.id, f"{qty}x Gemini Advanced"))
    conn.commit()

    txt = "\n\n".join([f"🔗 {l}" for l in dispensed])
    bot.send_message(message.chat.id, f"✅ *Purchase Successful!*\n`${total_cost}` deducted from wallet.\n\nHere are your links:\n\n{txt}", parse_mode="Markdown")

# ==========================================
# 🌐 KEEP-ALIVE SERVER
# ==========================================
class Dummy(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"Bot is Awake & Wallet System Online!")

threading.Thread(target=lambda: HTTPServer(("0.0.0.0", int(os.environ.get("PORT", 8080))), Dummy).serve_forever(), daemon=True).start()
bot.infinity_polling()
