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
PRICE_USDT_PER_LINK = 0.75
BSCSCAN_API_KEY = "SVXUC72AUHYUAHVUXXWD1SMB3YXJFWPN3N"

# 👑 SECRET ADMIN CODE (Now Case-Insensitive)
SECRET_ADMIN_PASS = "owner2026"  

bot = telebot.TeleBot(BOT_TOKEN)

# ==========================================
# 🗄️ ADVANCED SQLITE DATABASE
# ==========================================
def init_db():
    conn = sqlite3.connect('store.db', check_same_thread=False)
    c = conn.cursor()
    # Inventory Table
    c.execute('''CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY, link TEXT, status TEXT)''')
    # Used TxIDs Table
    c.execute('''CREATE TABLE IF NOT EXISTS used_txids (txid TEXT PRIMARY KEY)''')
    # Users Profile & Wallet Table
    c.execute('''CREATE TABLE IF NOT EXISTS users (
                 user_id INTEGER PRIMARY KEY, 
                 custom_id TEXT, 
                 name TEXT, 
                 username TEXT, 
                 balance REAL DEFAULT 0.0, 
                 spent REAL DEFAULT 0.0)''')
    # User Orders Log
    c.execute('''CREATE TABLE IF NOT EXISTS orders (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 user_id INTEGER,
                 item TEXT,
                 date TIMESTAMP DEFAULT CURRENT_TIMESTAMP)''')
    conn.commit()
    return conn, c

conn, c = init_db()

# Helper: Get or Create User Profile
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

# ==========================================
# 🛒 BEAUTIFUL UI MENUS
# ==========================================
MENU_PRODUCTS = "🏪 Products"
MENU_WALLET = "👛 Wallet"
MENU_ORDERS = "🧾 Orders"
MENU_SUPPORT = "📇 Support"
MENU_PROFILE = "📟 Profile"

def main_menu():
    markup = types.ReplyKeyboardMarkup(resize_keyboard=True, row_width=2)
    markup.add(
        types.KeyboardButton(MENU_PRODUCTS), types.KeyboardButton(MENU_WALLET),
        types.KeyboardButton(MENU_ORDERS), types.KeyboardButton(MENU_SUPPORT),
        types.KeyboardButton(MENU_PROFILE)
    )
    return markup

@bot.message_handler(commands=['start'])
def send_welcome(message):
    get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    welcome_text = (
        "✨ *Welcome to the AI Subscriptions Store*\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "Premium AI Accounts via Direct Link.\n\n"
        "Use the menu below to navigate."
    )
    bot.send_message(message.chat.id, welcome_text, parse_mode="Markdown", reply_markup=main_menu())

# ==========================================
# 👑 ADMIN BACKDOOR (FIXED CASE SENSITIVITY)
# ==========================================
@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_ADMIN_PASS)
def trigger_admin(message):
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    available = c.fetchone()[0]
    
    msg_text = (f"👑 *Admin Mode Unlocked*\n\n"
                f"📦 Current Unsold Links: `{available}`\n\n"
                f"👇 *Paste your Gemini Links below*\n"
                f"(Paste as many as you want, separate by new lines). Type `Done` when finished.")
    msg = bot.send_message(message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_add_link)

def process_add_link(message):
    text = message.text.strip()
    if text.lower() == 'done' or text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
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
        msg = bot.send_message(message.chat.id, f"✅ *{added} Links added to Database!* \nPaste more or type `Done`.", parse_mode="Markdown")
    else:
        msg = bot.send_message(message.chat.id, "❌ No valid links found. (Must start with 'http'). Try again or type `Done`.")
    bot.register_next_step_handler(msg, process_add_link)

# ==========================================
# 📱 MENU HANDLERS (PROFILE, WALLET, STORE)
# ==========================================
@bot.message_handler(func=lambda msg: msg.text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE])
def handle_menu(message):
    user_data = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    uid, cid, name, username, balance, spent = user_data

    if message.text == MENU_PROFILE:
        profile_text = (
            f"📟 *Profile*\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"✨ *Name:* {name}\n"
            f"🏷️ *Username:* @{username}\n"
            f"🆔 *ID:* `{cid}`\n"
            f"💰 *Wallet:* `${balance:.3f}`\n"
            f"🧾 *Spent:* `${spent:.3f}`\n"
        )
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("💳 Add Funds", callback_data="add_funds"),
                   types.InlineKeyboardButton("🏪 Products", callback_data="show_products"))
        bot.send_message(message.chat.id, profile_text, parse_mode="Markdown", reply_markup=markup)

    elif message.text == MENU_WALLET:
        wallet_text = (
            f"👛 *Wallet*\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"💰 *Balance:* `${balance:.3f}`\n"
            f"🆔 *Customer ID:* `{cid}`\n\n"
            f"📌 *Tap Add funds to top up your balance.*\n"
            f"✅ *Accepted:* USDT (BEP20), Binance Pay\n"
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
            bot.send_message(message.chat.id, "🧾 *Recent Orders*\n\nNo orders found yet.", parse_mode="Markdown")
        else:
            txt = "🧾 *Recent Orders*\n━━━━━━━━━━━━━━━━━━\n"
            for o in orders:
                txt += f"📦 {o[0]} \n📅 {o[1][:10]}\n\n"
            bot.send_message(message.chat.id, txt, parse_mode="Markdown")

    elif message.text == MENU_SUPPORT:
        bot.send_message(message.chat.id, f"📇 *Support*\n\nIf you need help or want to pay via Binance Pay, contact {SUPPORT_USERNAME}", parse_mode="Markdown")

def show_products(message):
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    stock = c.fetchone()[0]
    
    prod_text = (
        f"🏪 *Products Store*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"🤖 *Gemini Advanced Access Link*\n"
        f"💰 *Price:* `${PRICE_USDT_PER_LINK}`\n"
        f"📦 *In Stock:* `{stock}`"
    )
    markup = types.InlineKeyboardMarkup()
    markup.add(types.InlineKeyboardButton(f"🛒 Buy Gemini (${PRICE_USDT_PER_LINK})", callback_data="buy_gemini"))
    bot.send_message(message.chat.id, prod_text, parse_mode="Markdown", reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data == 'show_products')
def callback_show_products(call):
    show_products(call.message)

# ==========================================
# 💳 ADD FUNDS (TOP-UP SYSTEM)
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'add_funds')
def handle_add_funds(call):
    msg_text = (
        f"💳 *Add Funds to Wallet*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"To automatically top up, send *USDT* to our BEP20 address below:\n\n"
        f"`{USDT_ADDRESS}`\n"
        f"*(Network: BEP20)*\n\n"
        f"👇 *Paste your 66-character TxID Hash below to verify:*\n\n"
        f"*(To pay via Binance Pay ID `{BINANCE_ID}`, please contact {SUPPORT_USERNAME} manually)*"
    )
    msg = bot.send_message(call.message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_txid)

def process_txid(message):
    txid = message.text.strip()
    if txid in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        handle_menu(message)
        return

    if not txid.startswith("0x") or len(txid) != 66:
        bot.send_message(message.chat.id, "❌ *Invalid TxID.* Please send a valid BEP20 TxID.", parse_mode="Markdown")
        return

    bot.send_message(message.chat.id, "🔄 *Scanning Blockchain for your deposit...*")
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
            bot.send_message(message.chat.id, "❌ *Deposit Not Found.* Make sure the transaction is confirmed.")
            return

        c.execute("INSERT INTO used_txids (txid) VALUES (?)", (txid,))
        update_balance(message.chat.id, deposit_amount, spent=False)
        
        bot.send_message(message.chat.id, f"✅ *Success!* `${deposit_amount:.3f}` has been added to your wallet.", parse_mode="Markdown")

    except Exception as e:
        bot.send_message(message.chat.id, f"⚠️ Network error. Please try again later.")

# ==========================================
# 🛒 BUY FROM WALLET BALANCE
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == 'buy_gemini')
def handle_buy(call):
    msg = bot.send_message(call.message.chat.id, "🔢 *How many links do you want to buy?* (Type a number)", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_purchase)

def process_purchase(message):
    text = message.text.strip()
    if text in [MENU_PRODUCTS, MENU_WALLET, MENU_ORDERS, MENU_SUPPORT, MENU_PROFILE]:
        handle_menu(message)
        return
    if not text.isdigit() or int(text) < 1: 
        return
    
    qty = int(text)
    total_cost = qty * PRICE_USDT_PER_LINK
    
    user_data = get_user(message.chat.id, message.from_user.first_name, message.from_user.username)
    balance = user_data[4]

    if balance < total_cost:
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton("💳 Add Funds", callback_data="add_funds"))
        bot.send_message(message.chat.id, f"❌ *Insufficient Balance*\n\nCost: `${total_cost}`\nYour Balance: `${balance:.3f}`\n\nPlease top up your wallet.", parse_mode="Markdown", reply_markup=markup)
        return

    # Check Stock
    c.execute("SELECT id, link FROM links WHERE status='available' LIMIT ?", (qty,))
    rows = c.fetchall()

    if len(rows) < qty:
        bot.send_message(message.chat.id, "❌ *Out of Stock.* Please contact Admin.", parse_mode="Markdown")
        return

    # Deduct Balance & Update DB
    update_balance(message.chat.id, total_cost, spent=True)
    
    dispensed = []
    for row in rows:
        link_id, link_url = row[0], row[1]
        dispensed.append(link_url)
        c.execute("UPDATE links SET status='sold' WHERE id=?", (link_id,))
    
    # Log Order
    c.execute("INSERT INTO orders (user_id, item) VALUES (?, ?)", (message.chat.id, f"{qty}x Gemini Advanced"))
    conn.commit()

    # Deliver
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

