import os
import time
import sqlite3
import threading
import logging
import traceback
from decimal import Decimal, InvalidOperation
import telebot
from telebot import types
from functools import wraps
from http.server import BaseHTTPRequestHandler, HTTPServer

# ============================================================
# ⚙️ CONFIGURATION & SECRETS
# ============================================================
BOT_TOKEN = os.getenv("BOT_TOKEN", "8996622386:AAGbtmPyuubsiNkV0V7n9xtnspElusHLSWQ")

# 🔐 USERNAME-BASED ADMIN AUTHENTICATION
OWNER_USERNAME_AUTH = "smtxbotsell"
OWNER_PASSWORD_AUTH = "9211122448"

ADMIN_USERNAME_AUTH = "xoyxw"
ADMIN_PASSWORD_AUTH = "428163264128"

ADMIN_SESSION_TIMEOUT = 15 * 60  # 15 minutes

# Display Information
SUPPORT_USERNAME = os.getenv("SUPPORT_USERNAME", "@SMTxbotsell / @XOYxW")
USDT_BEP20_ADDRESS = os.getenv("USDT_BEP20_ADDRESS", "0x2F056615CfEd569ee217B3FcE1E4271d4c3Fdbd6")
BINANCE_ID = os.getenv("BINANCE_ID", "1089715550")

DATABASE_PATH = "store.db"

# Initialize logging
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")

# Initialize Bot & Lock
bot = telebot.TeleBot(BOT_TOKEN, parse_mode="HTML")
db_lock = threading.RLock()

# ============================================================
# 💰 FINANCIAL HELPERS (Integer Cents)
# ============================================================
def to_cents(amount_str):
    """Safely converts a string amount to integer cents using Decimal."""
    try:
        clean_str = str(amount_str).replace('$', '').replace(',', '').strip()
        d = Decimal(clean_str)
        if d < 0:
            raise ValueError("Amount cannot be negative.")
        return int(d * 100)
    except (InvalidOperation, ValueError):
        raise ValueError("Invalid amount format.")

def to_dollars(cents):
    """Converts integer cents to a formatted dollar string."""
    return f"{cents / 100:.2f}"

def safe_html(text):
    """Escapes HTML to prevent injection in Telegram messages."""
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

# ============================================================
# 🗃️ DATABASE ARCHITECTURE
# ============================================================
def get_db():
    conn = sqlite3.connect(DATABASE_PATH, timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn

def init_db():
    with db_lock, get_db() as conn:
        conn.executescript('''
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tg_id INTEGER UNIQUE NOT NULL,
                custom_id TEXT UNIQUE NOT NULL,
                first_name TEXT,
                username TEXT,
                balance INTEGER DEFAULT 0,
                total_spent INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT,
                price INTEGER NOT NULL,
                delivery_type TEXT NOT NULL,
                is_active INTEGER DEFAULT 1,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            
            CREATE TABLE IF NOT EXISTS inventory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id INTEGER NOT NULL,
                data TEXT NOT NULL,
                status TEXT DEFAULT 'AVAILABLE',
                order_id INTEGER,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                sold_at TIMESTAMP,
                FOREIGN KEY(product_id) REFERENCES products(id)
            );
            
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                total_amount INTEGER NOT NULL,
                status TEXT DEFAULT 'COMPLETED',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            
            CREATE TABLE IF NOT EXISTS order_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL,
                product_id INTEGER NOT NULL,
                inventory_id INTEGER NOT NULL,
                price INTEGER NOT NULL,
                FOREIGN KEY(order_id) REFERENCES orders(id),
                FOREIGN KEY(product_id) REFERENCES products(id),
                FOREIGN KEY(inventory_id) REFERENCES inventory(id)
            );
            
            CREATE TABLE IF NOT EXISTS topup_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                topup_id TEXT UNIQUE NOT NULL,
                user_id INTEGER NOT NULL,
                claimed_amount INTEGER NOT NULL,
                approved_amount INTEGER,
                payment_method TEXT NOT NULL,
                reference TEXT,
                status TEXT DEFAULT 'PENDING',
                admin_id INTEGER,
                reason TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                processed_at TIMESTAMP,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            
            CREATE TABLE IF NOT EXISTS wallet_transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                tx_type TEXT NOT NULL,
                amount INTEGER NOT NULL,
                balance_before INTEGER NOT NULL,
                balance_after INTEGER NOT NULL,
                reference TEXT,
                admin_id INTEGER,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(user_id) REFERENCES users(id)
            );
            
            CREATE TABLE IF NOT EXISTS admin_sessions (
                tg_id INTEGER PRIMARY KEY,
                session_id TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );
            
            CREATE TABLE IF NOT EXISTS wizard_states (
                tg_id INTEGER PRIMARY KEY,
                state TEXT NOT NULL,
                data TEXT
            );
            
            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                admin_id INTEGER NOT NULL,
                action TEXT NOT NULL,
                target TEXT,
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        ''')
        conn.execute("CREATE INDEX IF NOT EXISTS idx_inv_prod_status ON inventory(product_id, status);")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_topup_status ON topup_requests(status);")
        conn.commit()

init_db()

# ============================================================
# 🛡️ SECURITY & SESSION MANAGEMENT
# ============================================================
def log_audit(admin_id, action, target):
    try:
        with get_db() as conn:
            conn.execute("INSERT INTO audit_logs (admin_id, action, target) VALUES (?, ?, ?)", 
                         (admin_id, action, str(target)))
            conn.commit()
    except Exception as e:
        logging.error(f"Failed to write audit log: {e}")

def get_or_create_user(tg_user):
    with db_lock, get_db() as conn:
        user = conn.execute("SELECT * FROM users WHERE tg_id=?", (tg_user.id,)).fetchone()
        if not user:
            custom_id = f"#CX-{int(time.time()) % 1000000}"
            conn.execute("INSERT INTO users (tg_id, custom_id, first_name, username) VALUES (?, ?, ?, ?)",
                         (tg_user.id, custom_id, tg_user.first_name, tg_user.username))
            conn.commit()
            user = conn.execute("SELECT * FROM users WHERE tg_id=?", (tg_user.id,)).fetchone()
        else:
            if user['username'] != tg_user.username or user['first_name'] != tg_user.first_name:
                conn.execute("UPDATE users SET username=?, first_name=? WHERE tg_id=?", 
                             (tg_user.username, tg_user.first_name, tg_user.id))
                conn.commit()
        return dict(user)

def set_wizard(tg_id, state, data=None):
    with get_db() as conn:
        if state is None:
            conn.execute("DELETE FROM wizard_states WHERE tg_id=?", (tg_id,))
        else:
            conn.execute("INSERT OR REPLACE INTO wizard_states (tg_id, state, data) VALUES (?, ?, ?)",
                         (tg_id, state, str(data) if data else None))
        conn.commit()

def get_wizard(tg_id):
    with get_db() as conn:
        row = conn.execute("SELECT state, data FROM wizard_states WHERE tg_id=?", (tg_id,)).fetchone()
        return dict(row) if row else None

def create_admin_session(tg_id):
    session_id = os.urandom(16).hex()
    expires = int(time.time()) + ADMIN_SESSION_TIMEOUT
    with get_db() as conn:
        conn.execute("INSERT OR REPLACE INTO admin_sessions (tg_id, session_id, expires_at) VALUES (?, ?, ?)",
                     (tg_id, session_id, expires))
        conn.commit()
    return session_id

def is_admin_session_valid(tg_id):
    with get_db() as conn:
        session = conn.execute("SELECT expires_at FROM admin_sessions WHERE tg_id=?", (tg_id,)).fetchone()
        if session and session['expires_at'] > int(time.time()):
            conn.execute("UPDATE admin_sessions SET expires_at=? WHERE tg_id=?", 
                         (int(time.time()) + ADMIN_SESSION_TIMEOUT, tg_id))
            conn.commit()
            return True
        return False

def destroy_admin_session(tg_id):
    with get_db() as conn:
        conn.execute("DELETE FROM admin_sessions WHERE tg_id=?", (tg_id,))
        conn.commit()

def admin_required(func):
    @wraps(func)
    def wrapper(call, *args, **kwargs):
        if not is_admin_session_valid(call.from_user.id):
            bot.answer_callback_query(call.id, "⛔ Session expired or access denied.", show_alert=True)
            return
        return func(call, *args, **kwargs)
    return wrapper

# ============================================================
# 🚨 GLOBAL ERROR HANDLING
# ============================================================
def safe_edit(message, text, reply_markup=None):
    try:
        bot.edit_message_text(text, message.chat.id, message.message_id, reply_markup=reply_markup, parse_mode="HTML")
    except telebot.apihelper.ApiTelegramException as e:
        if "message is not modified" not in str(e):
            logging.error(f"Telegram API Error: {e}")

# ============================================================
# 🖥️ CUSTOMER USER INTERFACE
# ============================================================
def ui_customer_main():
    markup = types.InlineKeyboardMarkup(row_width=2)
    markup.add(
        types.InlineKeyboardButton("🛍️ Browse Store", callback_data="cus_store"),
        types.InlineKeyboardButton("💳 My Wallet", callback_data="cus_wallet"),
        types.InlineKeyboardButton("🧾 My Orders", callback_data="cus_orders"),
        types.InlineKeyboardButton("👤 My Account", callback_data="cus_account")
    )
    markup.add(types.InlineKeyboardButton("🎧 Support", callback_data="cus_support"))
    return markup

@bot.message_handler(commands=['start'])
def cmd_start(message):
    set_wizard(message.from_user.id, None) 
    user = get_or_create_user(message.from_user)
    text = (
        f"🏪 <b>ALEX AI STORE</b>\n\n"
        f"Welcome, {safe_html(user['first_name'])}!\n\n"
        f"💰 <b>Wallet Balance:</b> ${to_dollars(user['balance'])}\n\n"
        f"Select an option from the menu below:"
    )
    bot.send_message(message.chat.id, text, reply_markup=ui_customer_main())

@bot.callback_query_handler(func=lambda call: call.data == "cus_main")
def call_cus_main(call):
    set_wizard(call.from_user.id, None)
    user = get_or_create_user(call.from_user)
    text = f"🏪 <b>ALEX AI STORE</b>\n\nWelcome, {safe_html(user['first_name'])}!\n\n💰 <b>Wallet Balance:</b> ${to_dollars(user['balance'])}\n\nSelect an option below:"
    safe_edit(call.message, text, reply_markup=ui_customer_main())

@bot.callback_query_handler(func=lambda call: call.data == "cus_support")
def call_cus_support(call):
    bot.answer_callback_query(call.id, f"Contact our support team: {SUPPORT_USERNAME}", show_alert=True)

# 🛍️ STOREFRONT
@bot.callback_query_handler(func=lambda call: call.data == "cus_store")
def call_cus_store(call):
    with get_db() as conn:
        products = conn.execute("SELECT id, name, price FROM products WHERE is_active=1 ORDER BY id DESC").fetchall()
    
    markup = types.InlineKeyboardMarkup(row_width=1)
    if not products:
        markup.add(types.InlineKeyboardButton("⬅️ Back", callback_data="cus_main"))
        return safe_edit(call.message, "📭 <b>Store is currently empty.</b>\nPlease check back later.", markup)

    for p in products:
        markup.add(types.InlineKeyboardButton(f"💎 {safe_html(p['name'])} - ${to_dollars(p['price'])}", callback_data=f"cus_prod_{p['id']}"))
    markup.add(types.InlineKeyboardButton("⬅️ Back", callback_data="cus_main"))
    
    safe_edit(call.message, "🏪 <b>DIGITAL MARKETPLACE</b>\n\nSelect a product to view details:", markup)

@bot.callback_query_handler(func=lambda call: call.data.startswith("cus_prod_"))
def call_cus_prod(call):
    prod_id = int(call.data.split('_')[2])
    with get_db() as conn:
        prod = conn.execute("SELECT * FROM products WHERE id=? AND is_active=1", (prod_id,)).fetchone()
        stock = conn.execute("SELECT COUNT(*) FROM inventory WHERE product_id=? AND status='AVAILABLE'", (prod_id,)).fetchone()[0]
        
    if not prod:
        return bot.answer_callback_query(call.id, "Product unavailable.", show_alert=True)

    status_indicator = "🟢 In Stock" if stock > 0 else "🔴 Out of Stock"
    text = (
        f"📦 <b>{safe_html(prod['name'])}</b>\n\n"
        f"📝 <b>Description:</b>\n{safe_html(prod['description'])}\n\n"
        f"💵 <b>Price:</b> ${to_dollars(prod['price'])}\n"
        f"📊 <b>Status:</b> {status_indicator} ({stock} units)\n"
        f"⚡ <b>Format:</b> {prod['delivery_type']}"
    )
    markup = types.InlineKeyboardMarkup(row_width=1)
    if stock > 0:
        markup.add(types.InlineKeyboardButton(f"🛒 Buy Now (${to_dollars(prod['price'])})", callback_data=f"cus_buy_{prod['id']}"))
    markup.add(types.InlineKeyboardButton("⬅️ Back to Store", callback_data="cus_store"))
    
    safe_edit(call.message, text, markup)

# 🛒 ATOMIC PURCHASE SYSTEM
@bot.callback_query_handler(func=lambda call: call.data.startswith("cus_buy_"))
def call_cus_buy(call):
    prod_id = int(call.data.split('_')[2])
    set_wizard(call.from_user.id, f"CHECKOUT_{prod_id}")
    markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("❌ Cancel", callback_data="cus_store"))
    safe_edit(call.message, "🛒 <b>CHECKOUT</b>\n\nPlease reply with the <b>quantity</b> you wish to purchase (1-10):", markup)

# 💳 WALLET TOP-UP FLOW
@bot.callback_query_handler(func=lambda call: call.data == "cus_wallet")
def call_cus_wallet(call):
    user = get_or_create_user(call.from_user)
    text = (
        f"💳 <b>MY WALLET</b>\n\n"
        f"Current Balance: <b>${to_dollars(user['balance'])}</b>\n\n"
        f"<i>Add funds to enable instant 1-click purchases.</i>"
    )
    markup = types.InlineKeyboardMarkup(row_width=1)
    markup.add(
        types.InlineKeyboardButton("➕ Add Funds", callback_data="cus_topup_start"),
        types.InlineKeyboardButton("📜 Recent Transactions", callback_data="cus_tx_hist"),
        types.InlineKeyboardButton("⬅️ Back", callback_data="cus_main")
    )
    safe_edit(call.message, text, markup)

@bot.callback_query_handler(func=lambda call: call.data == "cus_topup_start")
def call_cus_topup_start(call):
    set_wizard(call.from_user.id, "TOPUP_AMOUNT")
    markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("❌ Cancel", callback_data="cus_wallet"))
    safe_edit(call.message, "💰 <b>ADD FUNDS</b>\n\nEnter the amount you intend to send (e.g., 10.00):", markup)

@bot.callback_query_handler(func=lambda call: call.data.startswith("cus_paymeth_"))
def call_cus_paymeth(call):
    wizard = get_wizard(call.from_user.id)
    if not wizard or wizard['state'] != "TOPUP_METHOD":
        return bot.answer_callback_query(call.id, "Session expired.", show_alert=True)
    
    amount_cents = int(wizard['data'])
    method = "USDT BEP20" if call.data == "cus_paymeth_usdt" else "Binance Pay"
    set_wizard(call.from_user.id, f"TOPUP_REF_{method}_{amount_cents}")
    
    if method == "USDT BEP20":
        instructions = f"Network: <b>BNB Smart Chain (BEP20)</b>\nAddress:\n<code>{USDT_BEP20_ADDRESS}</code>"
    else:
        instructions = f"Binance Pay ID:\n<code>{BINANCE_ID}</code>"
        
    text = (
        f"🏦 <b>PAYMENT INSTRUCTIONS</b>\n\n"
        f"Amount: <b>${to_dollars(amount_cents)}</b>\n"
        f"Method: <b>{method}</b>\n\n"
        f"{instructions}\n\n"
        f"👇 <b>After sending, reply to this message with your Transaction Hash (TxID) or Payment Reference:</b>"
    )
    markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("❌ Cancel", callback_data="cus_wallet"))
    safe_edit(call.message, text, markup)

# 🧾 ORDERS & PROFILE
@bot.callback_query_handler(func=lambda call: call.data == "cus_orders")
def call_cus_orders(call):
    with get_db() as conn:
        user = conn.execute("SELECT id FROM users WHERE tg_id=?", (call.from_user.id,)).fetchone()
        orders = conn.execute("""
            SELECT o.id, o.total_amount, o.created_at, COUNT(oi.id) as qty, p.name 
            FROM orders o 
            JOIN order_items oi ON o.id = oi.order_id 
            JOIN products p ON oi.product_id = p.id
            WHERE o.user_id=? GROUP BY o.id ORDER BY o.id DESC LIMIT 5
        """, (user['id'],)).fetchall()
        
    if not orders:
        return bot.answer_callback_query(call.id, "No orders found.", show_alert=True)
        
    text = "🧾 <b>ORDER HISTORY</b>\n\n"
    for o in orders:
        text += f"🔹 <b>Order #{o['id']}</b>\nItem: {o['qty']}x {safe_html(o['name'])}\nTotal: ${to_dollars(o['total_amount'])}\nDate: {o['created_at'][:16]}\n\n"
        
    markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("⬅️ Back", callback_data="cus_main"))
    safe_edit(call.message, text, markup)

@bot.callback_query_handler(func=lambda call: call.data == "cus_account")
def call_cus_account(call):
    user = get_or_create_user(call.from_user)
    with get_db() as conn:
        order_count = conn.execute("SELECT COUNT(*) FROM orders WHERE user_id=?", (user['id'],)).fetchone()[0]
        
    text = (
        f"👤 <b>MY ACCOUNT</b>\n━━━━━━━━━━━━━━━━\n"
        f"🆔 <b>Customer ID:</b> {user['custom_id']}\n"
        f"🏷️ <b>Username:</b> @{user['username']}\n"
        f"💰 <b>Wallet Balance:</b> ${to_dollars(user['balance'])}\n"
        f"📈 <b>Total Spent:</b> ${to_dollars(user['total_spent'])}\n"
        f"🧾 <b>Total Orders:</b> {order_count}\n"
        f"📅 <b>Joined:</b> {user['created_at'][:10]}"
    )
    markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("⬅️ Back", callback_data="cus_main"))
    safe_edit(call.message, text, markup)


# ============================================================
# 🚨 MASTER MESSAGE ROUTER
# ============================================================
@bot.message_handler(func=lambda msg: get_wizard(msg.from_user.id) is not None)
def handle_wizard_input(message):
    try:
        wizard = get_wizard(message.from_user.id)
        state = wizard['state']
        
        # --- CUSTOMER WIZARDS ---
        if state.startswith("CHECKOUT_"):
            prod_id = int(state.split('_')[1])
            set_wizard(message.from_user.id, None)
            
                            try:
                    qty = int(message.text.strip())
                    if qty < 1 or qty > 10: raise ValueError
                except ValueError:
                    return bot.send_message(message.chat.id, "❌ Invalid quantity. Must be between 1 and 10.")
                    
                # ATOMIC PURCHASE
                with db_lock, get_db() as conn:
                    try:
                        conn.execute("BEGIN IMMEDIATE")
                        
                        user = conn.execute("SELECT * FROM users WHERE tg_id=?", (message.from_user.id,)).fetchone()
                        prod = conn.execute("SELECT * FROM products WHERE id=? AND is_active=1", (prod_id,)).fetchone()
                        
                        if not prod:
                            conn.execute("ROLLBACK")
                            return bot.send_message(message.chat.id, "❌ Product unavailable.")
                            
                        total_cents = prod['price'] * qty
                        if user['balance'] < total_cents:
                            conn.execute("ROLLBACK")
                            markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("💳 Add Funds", callback_data="cus_wallet"))
                            return bot.send_message(message.chat.id, f"❌ <b>Insufficient Balance</b>\nNeed: ${to_dollars(total_cents)}\nHave: ${to_dollars(user['balance'])}", reply_markup=markup)
                            
                        inv_items = conn.execute("SELECT id, data FROM inventory WHERE product_id=? AND status='AVAILABLE' LIMIT ?", (prod_id, qty)).fetchall()
                        if len(inv_items) < qty:
                            conn.execute("ROLLBACK")
                            return bot.send_message(message.chat.id, f"❌ Not enough stock. Only {len(inv_items)} available.")
                            
                        # Financials
                        new_balance = user['balance'] - total_cents
                        new_spent = user['total_spent'] + total_cents
                        conn.execute("UPDATE users SET balance=?, total_spent=? WHERE id=?", (new_balance, new_spent, user['id']))
                        
                        # Ledger
                        conn.execute("INSERT INTO wallet_transactions (user_id, tx_type, amount, balance_before, balance_after, reference) VALUES (?, 'PURCHASE', ?, ?, ?, ?)",
                                     (user['id'], -total_cents, user['balance'], new_balance, f"Purchased {qty}x {prod['name']}"))
                                     
                        # Order
                        conn.execute("INSERT INTO orders (user_id, total_amount) VALUES (?, ?)", (user['id'], total_cents))
                        order_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
                        
                        # Delivery & Inventory update
                        delivered = []
                        for item in inv_items:
                            res = conn.execute("UPDATE inventory SET status='SOLD', order_id=?, sold_at=CURRENT_TIMESTAMP WHERE id=? AND status='AVAILABLE'", (order_id, item['id']))
                            if res.rowcount != 1:
                                raise Exception("Concurrency conflict on inventory.")
                            conn.execute("INSERT INTO order_items (order_id, product_id, inventory_id, price) VALUES (?, ?, ?, ?)",
                                         (order_id, prod_id, item['id'], prod['price']))
                            delivered.append(item['data'])
                            
                        conn.commit()
                        
                        receipt = (
                            f"✅ <b>PURCHASE SUCCESSFUL</b>\n\n"
                            f"🧾 Order ID: #{order_id}\n"
                            f"🛍️ Product: {qty}x {safe_html(prod['name'])}\n"
                            f"💰 Total Deducted: ${to_dollars(total_cents)}\n\n"
                            f"📦 <b>YOUR DELIVERY:</b>\n" + "━"*20 + "\n"
                        )
                        for d in delivered:
                            receipt += f"<code>{safe_html(d)}</code>\n\n"
                        receipt += "━"*20 + "\nThank you for your purchase!"
                        
                        bot.send_message(message.chat.id, receipt, reply_markup=ui_customer_main())
                        
                    except Exception as e:
                        conn.execute("ROLLBACK")
                        logging.error(f"Purchase Error: {traceback.format_exc()}")
                        bot.send_message(message.chat.id, "⚠️ A safe transaction failure occurred. No funds were deducted. Please try again.")

            elif state == "TOPUP_AMOUNT":
                try:
                    amount_cents = to_cents(message.text)
                    if amount_cents < 100: raise ValueError
                except ValueError:
                    return bot.send_message(message.chat.id, "❌ Invalid amount. Minimum is $1.00 (enter as 1.00). Try again:")
                
                set_wizard(message.from_user.id, "TOPUP_METHOD", amount_cents)
                markup = types.InlineKeyboardMarkup(row_width=2)
                markup.add(
                    types.InlineKeyboardButton("💎 USDT BEP20", callback_data="cus_paymeth_usdt"),
                    types.InlineKeyboardButton("🟡 Binance Pay", callback_data="cus_paymeth_binance")
                )
                markup.add(types.InlineKeyboardButton("❌ Cancel", callback_data="cus_wallet"))
                bot.send_message(message.chat.id, f"💵 <b>Amount:</b> ${to_dollars(amount_cents)}\n\nSelect your payment method:", reply_markup=markup)

            elif state.startswith("TOPUP_REF_"):
                parts = state.split('_')
                method = parts[2]
                amount_cents = int(parts[3])
                reference = message.text.strip()
                set_wizard(message.from_user.id, None)
                
                user = get_or_create_user(message.from_user)
                topup_id = f"#TOPUP-{str(uuid.uuid4().int)[:8]}"
                
                with get_db() as conn:
                    conn.execute("INSERT INTO topup_requests (topup_id, user_id, claimed_amount, payment_method, reference) VALUES (?, ?, ?, ?, ?)",
                                 (topup_id, user['id'], amount_cents, method, reference))
                    conn.commit()
                    
                text = (
                    f"✅ <b>PAYMENT SUBMITTED</b>\n\n"
                    f"<b>Top-up ID:</b> {topup_id}\n"
                    f"<b>Claimed Amount:</b> ${to_dollars(amount_cents)}\n"
                    f"<b>Status:</b> 🟡 PENDING\n\n"
                    f"⚡ <b>FAST VERIFICATION:</b>\n"
                    f"After submitting, contact admin with your Top-up ID for verification.\n\n"
                    f"For the fastest balance addition, contact:\n{SUPPORT_USERNAME}"
                )
                bot.send_message(message.chat.id, text, reply_markup=ui_customer_main())

            # --- ADMIN WIZARDS ---
            elif state == "ADMIN_LOGIN":
                set_wizard(message.from_user.id, None)
                username = message.from_user.username.lower() if message.from_user.username else ""
                password_input = message.text.strip()
                
                is_valid = False
                if username == OWNER_USERNAME_AUTH and password_input == OWNER_PASSWORD_AUTH:
                    is_valid = True
                elif username == ADMIN_USERNAME_AUTH and password_input == ADMIN_PASSWORD_AUTH:
                    is_valid = True
                    
                if is_valid:
                    create_admin_session(message.from_user.id)
                    log_audit(message.from_user.id, "LOGIN_SUCCESS", f"Admin authenticated via username @{username}")
                    show_admin_panel(message.chat.id, message.from_user.id)
                else:
                    log_audit(message.from_user.id, "LOGIN_FAILED", "Incorrect Password")
                    bot.send_message(message.chat.id, "⛔ Access Denied.")

            elif state == "ADM_ADD_PROD_NAME":
                name = safe_html(message.text.strip())
                set_wizard(message.from_user.id, "ADM_ADD_PROD_DESC", name)
                bot.send_message(message.chat.id, "📝 Enter Product Description:")

            elif state == "ADM_ADD_PROD_DESC":
                desc = safe_html(message.text.strip())
                data = f"{wizard['data']}|||{desc}"
                set_wizard(message.from_user.id, "ADM_ADD_PROD_PRICE", data)
                bot.send_message(message.chat.id, "💵 Enter Price (e.g., 5.00):")

            elif state == "ADM_ADD_PROD_PRICE":
                try:
                    price = to_cents(message.text.strip())
                    if price <= 0: raise ValueError
                except ValueError:
                    return bot.send_message(message.chat.id, "❌ Invalid price. Try again (e.g., 5.00):")
                
                data = f"{wizard['data']}|||{price}"
                markup = types.InlineKeyboardMarkup(row_width=2)
                markup.add(
                    types.InlineKeyboardButton("🔗 LINK", callback_data=f"adm_add_dt_LINK"),
                    types.InlineKeyboardButton("📧 EMAIL+PASS", callback_data=f"adm_add_dt_EMAIL_PASSWORD"),
                    types.InlineKeyboardButton("📝 TEXT/CODE", callback_data=f"adm_add_dt_TEXT")
                )
                set_wizard(message.from_user.id, "ADM_ADD_PROD_DELIVERY", data)
                bot.send_message(message.chat.id, "📦 Select the Delivery Type format for this product:", reply_markup=markup)

            elif state.startswith("ADM_EDIT_PRICE_"):
                prod_id = int(state.split('_')[3])
                try:
                    new_price = to_cents(message.text.strip())
                    if new_price <= 0: raise ValueError
                except ValueError:
                    return bot.send_message(message.chat.id, "❌ Invalid price format. Try again:")
                    
                with get_db() as conn:
                    old_prod = conn.execute("SELECT price FROM products WHERE id=?", (prod_id,)).fetchone()
                    conn.execute("UPDATE products SET price=? WHERE id=?", (new_price, prod_id))
                    conn.commit()
                    
                log_audit(message.from_user.id, "EDIT_PRICE", f"Prod: {prod_id}, Old: {old_prod['price']}, New: {new_price}")
                set_wizard(message.from_user.id, None)
                bot.send_message(message.chat.id, f"✅ Price successfully updated to ${to_dollars(new_price)}.", reply_markup=ui_admin_dashboard())

            elif state.startswith("ADM_ADD_STOCK_"):
                prod_id = int(state.split('_')[3])
                lines = [line.strip() for line in message.text.strip().split('\n') if line.strip()]
                
                with db_lock, get_db() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    for line in lines:
                        conn.execute("INSERT INTO inventory (product_id, data) VALUES (?, ?)", (prod_id, line))
                    conn.commit()
                    
                log_audit(message.from_user.id, "ADD_STOCK", f"Added {len(lines)} units to Prod: {prod_id}")
                set_wizard(message.from_user.id, None)
                bot.send_message(message.chat.id, f"✅ Safely injected {len(lines)} units into inventory.", reply_markup=ui_admin_dashboard())
                
            elif state == "ADM_PAY_SEARCH":
                query = message.text.strip()
                set_wizard(message.from_user.id, None)
                
                with get_db() as conn:
                    if query.startswith('@'):
                        user = conn.execute("SELECT * FROM users WHERE LOWER(username)=LOWER(?)", (query[1:],)).fetchone()
                    elif query.startswith('#CX-'):
                        user = conn.execute("SELECT * FROM users WHERE custom_id=?", (query.upper(),)).fetchone()
                    else:
                        try:
                            uid = int(query)
                            user = conn.execute("SELECT * FROM users WHERE tg_id=?", (uid,)).fetchone()
                        except:
                            user = None
                            
                if not user:
                    return bot.send_message(message.chat.id, f"❌ Customer `{safe_html(query)}` not found in registered users.", reply_markup=ui_admin_dashboard())
                    
                with get_db() as conn:
                    reqs = conn.execute("SELECT * FROM topup_requests WHERE user_id=? ORDER BY id DESC LIMIT 5", (user['id'],)).fetchall()
                    
                text = (
                    f"👤 <b>CUSTOMER SEARCH RESULT</b>\n"
                    f"<b>Name:</b> {safe_html(user['first_name'])}\n"
                    f"<b>Username:</b> @{user['username']}\n"
                    f"<b>Telegram ID:</b> <code>{user['tg_id']}</code>\n"
                    f"<b>Balance:</b> ${to_dollars(user['balance'])}\n\n"
                    f"<b>Recent Top-ups:</b>\n"
                )
                markup = types.InlineKeyboardMarkup(row_width=1)
                for r in reqs:
                    status_emoji = "⏳" if r['status'] == 'PENDING' else ("✅" if 'APPROVED' in r['status'] else "❌")
                    text += f"{status_emoji} {r['topup_id']} | ${to_dollars(r['claimed_amount'])} | {r['status']}\n"
                    if r['status'] == 'PENDING':
                        markup.add(types.InlineKeyboardButton(f"Verify {r['topup_id']}", callback_data=f"adm_payv_{r['id']}"))
                markup.add(types.InlineKeyboardButton("⬅️ Back to Dashboard", callback_data="adm_dash"))
                bot.send_message(message.chat.id, text, reply_markup=markup)

            elif state.startswith("ADM_PAY_PARTIAL_"):
                req_id = int(state.split('_')[3])
                try:
                    actual_cents = to_cents(message.text.strip())
                    if actual_cents <= 0: raise ValueError
                except ValueError:
                    return bot.send_message(message.chat.id, "❌ Invalid amount. Try again:")
                    
                set_wizard(message.from_user.id, None)
                
                with get_db() as conn:
                    req = conn.execute("SELECT t.*, u.username FROM topup_requests t JOIN users u ON t.user_id = u.id WHERE t.id=?", (req_id,)).fetchone()
                
                if not req or req['status'] != 'PENDING':
                    return bot.send_message(message.chat.id, "⚠️ This payment has already been processed.", reply_markup=ui_admin_dashboard())
                    
                uname = f"@{req['username']}" if req['username'] else "Unknown"
                text = (
                    f"⚠️ <b>PARTIAL PAYMENT CONFIRMATION</b>\n\n"
                    f"Customer: {safe_html(uname)}\n"
                    f"Claimed: ${to_dollars(req['claimed_amount'])}\n"
                    f"Actually Received: ${to_dollars(actual_cents)}\n\n"
                    f"Amount to Credit: ${to_dollars(actual_cents)}"
                )
                markup = types.InlineKeyboardMarkup(row_width=1)
                markup.add(
                    types.InlineKeyboardButton(f"✅ CONFIRM & CREDIT ${to_dollars(actual_cents)}", callback_data=f"adm_payex_part_{req_id}_{actual_cents}"),
                    types.InlineKeyboardButton("❌ CANCEL", callback_data=f"adm_payv_{req_id}")
                )
                bot.send_message(message.chat.id, text, reply_markup=markup)

        except Exception as e:
            logging.error(f"Wizard Error: {traceback.format_exc()}")
            set_wizard(message.from_user.id, None)
            bot.send_message(message.chat.id, "⚠️ An error occurred. State reset.")


    # ============================================================
    # 👑 SECURE ADMIN CONTROL CENTER
    # ============================================================
    @bot.message_handler(func=lambda msg: msg.text and msg.text.strip().upper() == 'ADMIN')
    def cmd_admin_login(message):
        username = message.from_user.username
        if not username or username.lower() not in [OWNER_USERNAME_AUTH, ADMIN_USERNAME_AUTH]:
            return bot.send_message(message.chat.id, "⛔ Access Denied.")
        
        if is_admin_session_valid(message.from_user.id):
            show_admin_panel(message.chat.id, message.from_user.id)
        else:
            set_wizard(message.from_user.id, "ADMIN_LOGIN")
            bot.send_message(message.chat.id, "🔐 <b>Admin Login:</b>\nEnter Administrator Password:", reply_markup=types.ForceReply())

    def ui_admin_dashboard():
        markup = types.InlineKeyboardMarkup(row_width=2)
        markup.add(
            types.InlineKeyboardButton("💳 Payment Verification", callback_data="adm_pay_dash"),
            types.InlineKeyboardButton("📦 Product Management", callback_data="adm_prod_dash"),
            types.InlineKeyboardButton("📊 Statistics", callback_data="adm_stats"),
            types.InlineKeyboardButton("🔒 Lock Panel", callback_data="adm_lock")
        )
        return markup

    def show_admin_panel(chat_id, tg_id, message_id=None):
        text = (
            "🔐 <b>ADMIN CONTROL CENTER</b>\n━━━━━━━━━━━━━━━━━━━━━━\n"
            f"👤 Logged in Admin ID: <code>{tg_id}</code>\n"
            f"🟢 Authentication: VERIFIED\n"
            f"⏱ Session: ACTIVE"
        )
        if message_id:
            safe_edit(types.Message(message_id, None, None, types.Chat(chat_id, 'private'), None, None, None), text, ui_admin_dashboard())
        else:
            bot.send_message(chat_id, text, reply_markup=ui_admin_dashboard())

    @bot.callback_query_handler(func=lambda call: call.data == "adm_dash")
    @admin_required
    def call_adm_dash(call):
        show_admin_panel(call.message.chat.id, call.from_user.id, call.message.message_id)

    @bot.callback_query_handler(func=lambda call: call.data == "adm_lock")
    def call_adm_lock(call):
        destroy_admin_session(call.from_user.id)
        safe_edit(call.message, "🔒 Admin panel securely locked.")

    # 💳 ADMIN: PAYMENT VERIFICATION
    @bot.callback_query_handler(func=lambda call: call.data == "adm_pay_dash")
    @admin_required
    def call_adm_pay_dash(call):
        with get_db() as conn:
            pending = conn.execute("SELECT COUNT(*) FROM topup_requests WHERE status='PENDING'").fetchone()[0]
            
        markup = types.InlineKeyboardMarkup(row_width=1)
        markup.add(
            types.InlineKeyboardButton(f"🔴 Pending Requests ({pending})", callback_data="adm_pay_pending"),
            types.InlineKeyboardButton("🔎 Search Customer/Payment", callback_data="adm_pay_search"),
            types.InlineKeyboardButton("⬅️ Back", callback_data="adm_dash")
        )
        safe_edit(call.message, "💳 <b>PAYMENT VERIFICATION HUB</b>", markup)

    @bot.callback_query_handler(func=lambda call: call.data == "adm_pay_search")
    @admin_required
    def call_adm_pay_search(call):
        set_wizard(call.from_user.id, "ADM_PAY_SEARCH")
        markup = types.InlineKeyboardMarkup().add(types.InlineKeyboardButton("❌ Cancel", callback_data="adm_pay_dash"))
        safe_edit(call.message, "🔎 <b>SEARCH CUSTOMER</b>\n\nEnter Telegram @username, #CX- ID, or numeric Telegram ID:", markup)

    @bot.callback_query_handler(func=lambda call: call.data == "adm_pay_pending")
    @admin_required
    def call_adm_pay_pending(call):
        with get_db() as conn:
            reqs = conn.execute("""
                SELECT t.id, t.topup_id, t.claimed_amount, t.created_at, u.username, u.
