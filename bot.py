import telebot
from telebot import types
import json
import os
import uuid
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

# ==========================================
# ⚙️ BOT CONFIGURATION
# ==========================================
BOT_TOKEN = "PASTE_YOUR_BOT_TOKEN_HERE"
SUPPORT_USERNAME = "@SMTgranter"
SECRET_TRIGGER = "admincontrolnps"

bot = telebot.TeleBot(BOT_TOKEN, parse_mode="Markdown")

# ==========================================
# 🗄️ JSON STORAGE SYSTEM
# ==========================================
# File paths
F_PRODUCTS = 'products.json'
F_STOCK = 'stock.json'
F_ADMINS = 'admins.json'
F_USERS = 'users.json'
F_ORDERS = 'orders.json'

def load_json(filepath, default_value):
    if not os.path.exists(filepath):
        save_json(filepath, default_value)
        return default_value
    try:
        with open(filepath, 'r') as f:
            return json.load(f)
    except:
        return default_value

def save_json(filepath, data):
    with open(filepath, 'w') as f:
        json.dump(data, f, indent=4)

# Initialize files
admins_list = load_json(F_ADMINS, [])
products_db = load_json(F_PRODUCTS, [])
stock_db = load_json(F_STOCK, {})
users_db = load_json(F_USERS, {})
orders_db = load_json(F_ORDERS, [])

# Temporary state storage for admin multi-step processes
admin_states = {}

# ==========================================
# 🔐 SECRET ADMIN AUTHENTICATION FLOW
# ==========================================
@bot.message_handler(func=lambda msg: msg.text and msg.text.strip().lower() == SECRET_TRIGGER)
def trigger_admin_auth(message):
    markup = types.InlineKeyboardMarkup(row_width=2)
    markup.add(
        types.InlineKeyboardButton("👤 Sumit", callback_data="auth_sumit"),
        types.InlineKeyboardButton("👩 Suman", callback_data="auth_suman")
    )
    bot.send_message(
        message.chat.id, 
        "🔐 *Admin Verification*\n━━━━━━━━━━━━━━━━━━\nPlease select your identity to proceed:", 
        reply_markup=markup
    )
    # Delete the trigger message so users don't see it in chat history
    try: bot.delete_message(message.chat.id, message.message_id)
    except: pass

@bot.callback_query_handler(func=lambda call: call.data.startswith('auth_'))
def handle_identity_selection(call):
    markup = types.InlineKeyboardMarkup(row_width=2)
    
    if call.data == "auth_sumit":
        markup.add(
            types.InlineKeyboardButton("Son", callback_data="ans_sumit_wrong"),
            types.InlineKeyboardButton("Bro", callback_data="ans_sumit_wrong"),
            types.InlineKeyboardButton("Sis", callback_data="ans_sumit_wrong"),
            types.InlineKeyboardButton("Gandu", callback_data="ans_sumit_correct") # Correct
        )
        bot.edit_message_text("👤 *Sumit*, Who is Ayush?", call.message.chat.id, call.message.message_id, reply_markup=markup)
        
    elif call.data == "auth_suman":
        markup.add(
            types.InlineKeyboardButton("Son", callback_data="ans_suman_correct"), # Correct
            types.InlineKeyboardButton("Bro", callback_data="ans_suman_wrong"),
            types.InlineKeyboardButton("Daughter", callback_data="ans_suman_wrong"),
            types.InlineKeyboardButton("Paglu", callback_data="ans_suman_wrong")
        )
        bot.edit_message_text("👩 *Suman*, Who is Priyanshu?", call.message.chat.id, call.message.message_id, reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data.startswith('ans_'))
def handle_security_answer(call):
    user_id = call.from_user.id
    
    if call.data.endswith('_correct'):
        # Add to admins if not already there
        global admins_list
        if user_id not in admins_list:
            admins_list.append(user_id)
            save_json(F_ADMINS, admins_list)
            
        bot.edit_message_text("✅ *Verification Successful!*\nWelcome back, Admin 👑", call.message.chat.id, call.message.message_id)
        show_admin_panel(call.message.chat.id)
    else:
        bot.edit_message_text("❌ *Wrong Answer! Access Denied 🚫*", call.message.chat.id, call.message.message_id)

# ==========================================
# 👑 SUPER COLOURFUL ADMIN PANEL
# ==========================================
def show_admin_panel(chat_id):
    markup = types.InlineKeyboardMarkup(row_width=1)
    markup.add(
        types.InlineKeyboardButton("➕ Add New Product", callback_data="admin_add_prod"),
        types.InlineKeyboardButton("💰 Change Price", callback_data="admin_change_price"),
        types.InlineKeyboardButton("📦 Stock Up Product", callback_data="admin_stock_up"),
        types.InlineKeyboardButton("🚪 Exit Admin Panel", callback_data="admin_exit")
    )
    
    panel_text = (
        "👑 *ADMIN CONTROL PANEL* 👑\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "Welcome to the master dashboard. What would you like to do today?"
    )
    bot.send_message(chat_id, panel_text, reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data == "admin_exit")
def admin_exit(call):
    bot.edit_message_text("🚪 *Exited Admin Panel.* Back to user mode.", call.message.chat.id, call.message.message_id)

# ==========================================
# A) ➕ ADD NEW PRODUCT FLOW
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data == "admin_add_prod")
def add_product_start(call):
    if call.from_user.id not in admins_list: return
    admin_states[call.from_user.id] = {'step': 'add_prod_name'}
    msg = bot.send_message(call.message.chat.id, "📝 *Enter Product Name*\n(e.g., Gemini AI, ChatGPT, Spotify)")
    bot.register_next_step_handler(msg, process_add_prod_name)

def process_add_prod_name(message):
    user_id = message.from_user.id
    if user_id not in admin_states: return
    admin_states[user_id]['name'] = message.text.strip()
    admin_states[user_id]['step'] = 'add_prod_desc'
    msg = bot.send_message(message.chat.id, "📄 *Enter Product Description*")
    bot.register_next_step_handler(msg, process_add_prod_desc)

def process_add_prod_desc(message):
    user_id = message.from_user.id
    admin_states[user_id]['desc'] = message.text.strip()
    admin_states[user_id]['step'] = 'add_prod_price'
    msg = bot.send_message(message.chat.id, "💵 *Enter Product Price*\n(e.g., 199 or 2.5$)")
    bot.register_next_step_handler(msg, process_add_prod_price)

def process_add_prod_price(message):
    user_id = message.from_user.id
    admin_states[user_id]['price'] = message.text.strip()
    admin_states[user_id]['step'] = 'add_prod_stock'
    msg = bot.send_message(message.chat.id, "📦 *Enter Initial Stock*\n(Paste items, each in a new line. Links, emails, codes are all accepted.)")
    bot.register_next_step_handler(msg, process_add_prod_stock)

def process_add_prod_stock(message):
    user_id = message.from_user.id
    raw_stock = message.text.strip().split('\n')
    valid_stock = [item.strip() for item in raw_stock if item.strip()]
    
    prod_id = str(uuid.uuid4())[:8] # Generate a unique 8-char ID
    prod_data = admin_states[user_id]
    
    # Save Stock
    global stock_db, products_db
    stock_db[prod_id] = valid_stock
    save_json(F_STOCK, stock_db)
    
    # Save Product Meta
    new_product = {
        "id": prod_id,
        "name": prod_data['name'],
        "desc": prod_data['desc'],
        "price": prod_data['price'],
        "stock_count": len(valid_stock)
    }
    products_db.append(new_product)
    save_json(F_PRODUCTS, products_db)
    
    bot.send_message(message.chat.id, f"✅ *Product '{prod_data['name']}' Added Successfully!*\n📦 Initial Stock: `{len(valid_stock)}`")
    del admin_states[user_id] # Clear state
    show_admin_panel(message.chat.id)

# ==========================================
# B & C) 💰 CHANGE PRICE & 📦 STOCK UP
# ==========================================
@bot.callback_query_handler(func=lambda call: call.data in ["admin_change_price", "admin_stock_up"])
def list_products_for_admin(call):
    if call.from_user.id not in admins_list: return
    if not products_db:
        return bot.answer_callback_query(call.id, "⚠️ No products exist yet!", show_alert=True)
        
    action = "editprice" if call.data == "admin_change_price" else "addstock"
    
    markup = types.InlineKeyboardMarkup(row_width=1)
    for prod in products_db:
        btn_text = f"{prod['name']} - Current: {prod['price']} | Stock: {prod['stock_count']}"
        markup.add(types.InlineKeyboardButton(btn_text, callback_data=f"{action}_{prod['id']}"))
        
    bot.edit_message_text(f"📝 *Select a product to {'update price' if action == 'editprice' else 'add stock'}:*", call.message.chat.id, call.message.message_id, reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data.startswith("editprice_") or call.data.startswith("addstock_"))
def handle_admin_prod_action(call):
    if call.from_user.id not in admins_list: return
    
    action, prod_id = call.data.split('_', 1)
    prod = next((p for p in products_db if p['id'] == prod_id), None)
    if not prod: return bot.answer_callback_query(call.id, "⚠️ Product not found!")

    if action == "editprice":
        admin_states[call.from_user.id] = {'step': 'change_price', 'prod_id': prod_id, 'name': prod['name']}
        msg = bot.send_message(call.message.chat.id, f"💰 *Enter New Price for {prod['name']}*:")
        bot.register_next_step_handler(msg, process_new_price)
        
    elif action == "addstock":
        admin_states[call.from_user.id] = {'step': 'add_stock', 'prod_id': prod_id, 'name': prod['name']}
        msg = bot.send_message(call.message.chat.id, f"📦 *Send new stock for {prod['name']}*.\n(Current Stock: `{prod['stock_count']}`)\n\nPaste multiple lines, each line = 1 stock.")
        bot.register_next_step_handler(msg, process_new_stock)

def process_new_price(message):
    user_id = message.from_user.id
    if user_id not in admin_states or admin_states[user_id]['step'] != 'change_price': return
    
    new_price = message.text.strip()
    prod_id = admin_states[user_id]['prod_id']
    prod_name = admin_states[user_id]['name']
    
    global products_db
    for p in products_db:
        if p['id'] == prod_id:
            p['price'] = new_price
            break
            
    save_json(F_PRODUCTS, products_db)
    bot.send_message(message.chat.id, f"✅ *Price Updated!*\n{prod_name} is now `{new_price}`")
    del admin_states[user_id]
    show_admin_panel(message.chat.id)

def process_new_stock(message):
    user_id = message.from_user.id
    if user_id not in admin_states or admin_states[user_id]['step'] != 'add_stock': return
    
    new_items = [item.strip() for item in message.text.strip().split('\n') if item.strip()]
    prod_id = admin_states[user_id]['prod_id']
    prod_name = admin_states[user_id]['name']
    
    global stock_db, products_db
    # Append to stock
    if prod_id not in stock_db: stock_db[prod_id] = []
    stock_db[prod_id].extend(new_items)
    save_json(F_STOCK, stock_db)
    
    # Update count in products DB
    total_stock = len(stock_db[prod_id])
    for p in products_db:
        if p['id'] == prod_id:
            p['stock_count'] = total_stock
            break
    save_json(F_PRODUCTS, products_db)
    
    bot.send_message(message.chat.id, f"✅ *Added {len(new_items)} new stock!*\nTotal Stock for {prod_name}: `{total_stock}`")
    del admin_states[user_id]
    show_admin_panel(message.chat.id)


# ==========================================
# 🛍️ COLOURFUL USER INTERFACE
# ==========================================
@bot.message_handler(commands=['start'])
def send_user_welcome(message):
    markup = types.InlineKeyboardMarkup(row_width=2)
    markup.add(
        types.InlineKeyboardButton("🛒 View Products", callback_data="view_products"),
        types.InlineKeyboardButton("📞 Support", callback_data="support_info")
    )
    welcome_text = (
        "✨ *Welcome to Premium Store* ✨\n"
        "━━━━━━━━━━━━━━━━━━\n"
        "🛍️ *Best Place to Buy AI Tools at Cheapest Price* 🚀\n\n"
        "✅ Instant Automated Delivery\n"
        "✅ 100% Genuine Accounts & Links\n"
        "✅ 24/7 Live Support\n\n"
        "👇 *Tap below to explore our inventory!*"
    )
    bot.send_message(message.chat.id, welcome_text, reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data == "view_products")
def display_storefront(call):
    if not products_db:
        return bot.edit_message_text("📭 *Store is currently empty.*\nPlease check back later!", call.message.chat.id, call.message.message_id)

    markup = types.InlineKeyboardMarkup(row_width=1)
    for prod in products_db:
        # Format: 🤖 Gemini AI | 💰 ₹199 | 📦 Stock: 12
        btn_txt = f"💎 {prod['name']} | 💰 {prod['price']} | 📦 Stock: {prod['stock_count']}"
        markup.add(types.InlineKeyboardButton(btn_txt, callback_data=f"viewprod_{prod['id']}"))
    
    markup.add(types.InlineKeyboardButton("🔙 Back to Main Menu", callback_data="main_menu"))
    
    bot.edit_message_text(
        "🏪 *LIVE DIGITAL STOREFRONT*\n━━━━━━━━━━━━━━━━━━\nTap on any product below to view details and purchase:", 
        call.message.chat.id, 
        call.message.message_id, 
        reply_markup=markup
    )

@bot.callback_query_handler(func=lambda call: call.data.startswith("viewprod_"))
def show_product_card(call):
    prod_id = call.data.split('_')[1]
    prod = next((p for p in products_db if p['id'] == prod_id), None)
    
    if not prod:
        return bot.answer_callback_query(call.id, "⚠️ Product no longer available.")
        
    card_text = (
        f"🏷️ *{prod['name']}*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"📝 *Description:*\n_{prod['desc']}_\n\n"
        f"💵 *Price:* `{prod['price']}`\n"
        f"📦 *Current Stock:* `{prod['stock_count']}`\n\n"
        f"⚡ *Delivery:* Instant via Bot"
    )
    
    markup = types.InlineKeyboardMarkup(row_width=1)
    # Placeholder for the actual buy logic you will integrate later
    markup.add(
        types.InlineKeyboardButton(f"🛒 Buy Now ({prod['price']})", callback_data=f"checkout_{prod['id']}"),
        types.InlineKeyboardButton("🔙 Back to Store", callback_data="view_products")
    )
    
    bot.edit_message_text(card_text, call.message.chat.id, call.message.message_id, reply_markup=markup)

@bot.callback_query_handler(func=lambda call: call.data == "support_info")
def support_info(call):
    bot.answer_callback_query(call.id, f"Contact {SUPPORT_USERNAME} for help!", show_alert=True)

@bot.callback_query_handler(func=lambda call: call.data == "main_menu")
def back_to_main(call):
    send_user_welcome(call.message)

# ==========================================
# 🌐 KEEP-ALIVE HTTP SERVER
# ==========================================
class Dummy(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"Bot is Awake & UI is Online!")

threading.Thread(target=lambda: HTTPServer(("0.0.0.0", int(os.environ.get("PORT", 8080))), Dummy).serve_forever(), daemon=True).start()
bot.infinity_polling(timeout=10, long_polling_timeout=5)
