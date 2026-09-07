import telebot
from telebot import types
import requests
import os
import threading
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer

# ==========================================
# ⚙️ CONFIGURATION (YOUR MASTER SETTINGS)
# ==========================================
BOT_TOKEN = "8996622386:AAEwYs0-r-CmIMO93tbP4YiRl2dcg87isHk"
SUPPORT_USERNAME = "@SMTgranter"
USDT_ADDRESS = "0x2F056615CfEd569ee217B3FcE1E4271d4c3Fdbd6"
PRICE_USDT_PER_LINK = 0.75

BSCSCAN_API_KEY = "SVXUC72AUHYUAHVUXXWD1SMB3YXJFWPN3N"
SECRET_ADMIN_PASS = "OWNER2026"  

# ==========================================
# 🗄️ PURE PYTHON DATABASE (SQLITE)
# ==========================================
def init_db():
    conn = sqlite3.connect('store.db', check_same_thread=False)
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY, link TEXT, status TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS used_txids (txid TEXT PRIMARY KEY)''')
    conn.commit()
    return conn, c

conn, c = init_db()
bot = telebot.TeleBot(BOT_TOKEN)
MENU_OPTIONS = ["Start", "🤖 AI Subscriptions", "👛 Wallet / Pay", "💬 Support"]

# ==========================================
# 👑 SECRET ADMIN BACKDOOR
# ==========================================
@bot.message_handler(func=lambda msg: msg.text == SECRET_ADMIN_PASS)
def trigger_admin(message):
    c.execute("SELECT COUNT(*) FROM links WHERE status='available'")
    available = c.fetchone()[0]
    
    msg_text = (f"👑 *Admin Mode Unlocked*\n\n"
                f"📦 Current Unsold Links: `{available}`\n\n"
                f"👇 *Paste your Gemini Links below*\n"
                f"(Ek baar mein kitne bhi links bhej sakte ho, line badal kar). Kaam ho jaye toh `Done` likh dena.")
    msg = bot.send_message(message.chat.id, msg_text, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_add_link)

def process_add_link(message):
    text = message.text.strip()
    if text.lower() == 'done' or text in MENU_OPTIONS:
        bot.send_message(message.chat.id, "🚪 Exited Admin Mode.")
        send_welcome(message)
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
        msg = bot.send_message(message.chat.id, f"✅ *{added} Links Database mein add ho gaye!* \nAur add karne hai toh paste karo, warna `Done` likho.", parse_mode="Markdown")
    else:
        msg = bot.send_message(message.chat.id, "❌ Valid link nahi mila. (Link 'http' se start hona chahiye). Wapas paste karo ya `Done` likho.")
    
    bot.register_next_step_handler(msg, process_add_link)

# ==========================================
# 🛒 MENUS & CHECKOUT
# ==========================================
def main_menu():
    markup = types.ReplyKeyboardMarkup(resize_keyboard=True, row_width=2)
    markup.add(*[types.KeyboardButton(m) for m in MENU_OPTIONS])
    return markup

@bot.message_handler(commands=['start'])
@bot.message_handler(func=lambda msg: msg.text == "Start")
def send_welcome(message):
    bot.send_message(message.chat.id, "🤖 *AI Subscriptions Store*\n━━━━━━━━━━━━━━━━━━\nPremium AI Accounts via Direct Link.", parse_mode="Markdown", reply_markup=main_menu())

@bot.message_handler(func=lambda msg: True)
def handle_menu(message):
    text = message.text
    if text == "🤖 AI Subscriptions":
        markup = types.InlineKeyboardMarkup()
        markup.add(types.InlineKeyboardButton(f"🛒 Buy Gemini ({PRICE_USDT_PER_LINK} USDT)", callback_data="buy_gemini"))
        bot.send_message(message.chat.id, "🤖 *Available AI Subscriptions:*", parse_mode="Markdown", reply_markup=markup)
    elif text == "👛 Wallet / Pay":
        bot.send_message(message.chat.id, f"💳 *Wallet*\nUSDT BEP20: `{USDT_ADDRESS}`", parse_mode="Markdown")
    elif text == "💬 Support":
        bot.send_message(message.chat.id, f"💬 Contact {SUPPORT_USERNAME}")

@bot.callback_query_handler(func=lambda call: call.data == 'buy_gemini')
def handle_buy(call):
    msg = bot.send_message(call.message.chat.id, "🔢 *How many links do you want to buy?* (Type a number)", parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_qty)

def process_qty(message):
    text = message.text.strip()
    if text in MENU_OPTIONS: return handle_menu(message)
    if not text.isdigit() or int(text) < 1: return
    
    qty = int(text)
    total = qty * PRICE_USDT_PER_LINK
    msg = bot.send_message(message.chat.id, f"💰 *Total:* `{total} USDT`\nSend to `{USDT_ADDRESS}` (BEP20)\n\n👇 *Paste TxID here:*", parse_mode="Markdown")
    bot.register_next_step_handler(msg, verify_and_deliver, qty, total)

# ==========================================
# 🛡️ BSCSCAN VERIFICATION & DELIVERY
# ==========================================
def verify_and_deliver(message, quantity, total_price):
    txid = message.text.strip()
    if txid in MENU_OPTIONS: return handle_menu(message)
    if not txid.startswith("0x") or len(txid) != 66:
        bot.send_message(message.chat.id, "❌ *Invalid TxID format.*", parse_mode="Markdown")
        return

    bot.send_message(message.chat.id, "🔄 *Scanning Blockchain...*")
    try:
        # 1. Double-Spend Check (Local DB)
        c.execute("SELECT txid FROM used_txids WHERE txid=?", (txid,))
        if c.fetchone():
            bot.send_message(message.chat.id, "❌ *Error:* TxID already redeemed!")
            return

        # 2. Etherscan V2 API Verification
        url = f"https://api.etherscan.io/v2/api?chainid=56&module=account&action=tokentx&address={USDT_ADDRESS}&page=1&offset=50&sort=desc&apikey={BSCSCAN_API_KEY}"
        response = requests.get(url).json()
        
        is_valid = False
        if response.get('status') == '1':
            for tx in response['result']:
                if tx['hash'].lower() == txid.lower() and tx['to'].lower() == USDT_ADDRESS.lower() and tx['tokenSymbol'].upper() == 'USDT':
                    paid = int(tx['value']) / (10 ** int(tx['tokenDecimal']))
                    if paid >= total_price:
                        is_valid = True
                        break

        if not is_valid:
            bot.send_message(message.chat.id, "❌ *Payment Not Found or Amount Invalid.*")
            return

        # 3. Fulfillment from SQLite Database
        c.execute("SELECT id, link FROM links WHERE status='available' LIMIT ?", (quantity,))
        rows = c.fetchall()

        if len(rows) < quantity:
            bot.send_message(message.chat.id, "❌ *Out of Stock.* Contact Admin.")
            return

        # 4. Mark Sold and Log TxID
        dispensed = []
        for row in rows:
            link_id, link_url = row[0], row[1]
            dispensed.append(link_url)
            c.execute("UPDATE links SET status='sold' WHERE id=?", (link_id,))
        
        c.execute("INSERT INTO used_txids (txid) VALUES (?)", (txid,))
        conn.commit()

        # 5. Deliver to User
        txt = "\n\n".join([f"🔗 {l}" for l in dispensed])
        bot.send_message(message.chat.id, f"✅ *Payment Verified!*\n\n{txt}")

    except Exception as e:
        bot.send_message(message.chat.id, f"⚠️ Error: System overloaded, try again.")

# ==========================================
# 🌐 RENDER DUMMY SERVER (Keeps bot awake)
# ==========================================
class Dummy(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"Bot Database is Alive!")

threading.Thread(target=lambda: HTTPServer(("0.0.0.0", int(os.environ.get("PORT", 8080))), Dummy).serve_forever(), daemon=True).start()
bot.infinity_polling()

