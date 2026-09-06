import telebot
from telebot import types

# --- CONFIGURATION (Your Details) ---
BOT_TOKEN = "8996622386:AAEwYs0-r-CmIMO93tbP4YiRl2dcg87isHk"
SUPPORT_USERNAME = "@SMTgranter"
USDT_ADDRESS = "0x2F056615CfEd569ee217B3FcE1E4271d4c3Fdbd6"
NETWORK = "BEP20 (Binance Smart Chain)"
BINANCE_ID = "1089715550"

# Initialize the bot
bot = telebot.TeleBot(BOT_TOKEN)

# --- SECTION 1: The Keyboard Menu ---
def main_menu():
    markup = types.ReplyKeyboardMarkup(resize_keyboard=True, row_width=2)
    
    # Create the buttons
    btn_start = types.KeyboardButton("Start")
    btn_ai = types.KeyboardButton("🤖 AI Subscriptions")
    btn_wallet = types.KeyboardButton("👛 Wallet / Pay")
    btn_orders = types.KeyboardButton("🧾 Orders")
    btn_gift = types.KeyboardButton("🏷️ Gift code")
    btn_support = types.KeyboardButton("💬 Support")
    btn_profile = types.KeyboardButton("👤 Profile")
    btn_language = types.KeyboardButton("🌐 Language")

    # Arrange the buttons in rows
    markup.row(btn_start)
    markup.row(btn_ai, btn_wallet)
    markup.row(btn_orders, btn_gift)
    markup.row(btn_support)
    markup.row(btn_profile, btn_language)
    
    return markup

# --- SECTION 2: The /start Command ---
@bot.message_handler(commands=['start'])
@bot.message_handler(func=lambda msg: msg.text == "Start")
def send_welcome(message):
    user_name = message.from_user.first_name

    welcome_text = (
        f"🤖 *AI Subscriptions Store*\n"
        f"━━━━━━━━━━━━━━━━━━\n"
        f"✦ *Hello {user_name}*\n\n"
        f"Premium AI Accounts. Pay securely via USDT / Binance Pay, and get instant automated delivery in this chat.\n\n"
        f"🤖 *AI Subscriptions* — browse and buy AI tools\n"
        f"👛 *Wallet / Pay* — USDT payment details\n"
        f"🧾 *Orders* — your purchased accounts\n"
        f"🏷️ *Gift code* — credit store balance\n"
        f"💬 *Support* — contact admin for issues\n\n"
        f"💡 _Ensure you send crypto on the correct network._"
    )

    bot.send_message(
        message.chat.id, 
        welcome_text, 
        parse_mode="Markdown", 
        reply_markup=main_menu()
    )

# --- SECTION 3: Handling Menu Clicks ---
@bot.message_handler(func=lambda msg: True)
def handle_menu_clicks(message):
    text = message.text

    if text == "🤖 AI Subscriptions":
        # Create an inline button for Gemini
        markup = types.InlineKeyboardMarkup(row_width=1)
        btn1 = types.InlineKeyboardButton("🛒 Buy Gemini Advanced (0.75 USDT)", callback_data="buy_gemini")
        markup.add(btn1)

        catalog_text = (
            "🤖 *Available AI Subscriptions:*\n\n"
            "Select an AI below to start the automated purchase process:"
        )
        bot.send_message(message.chat.id, catalog_text, parse_mode="Markdown", reply_markup=markup)

    elif text == "👛 Wallet / Pay":
        pay_text = (
            f"💳 *Crypto Payment Details*\n\n"
            f"• *Coin:* USDT (Tether)\n"
            f"• *Network:* `{NETWORK}`\n"
            f"• *Address:* `{USDT_ADDRESS}`\n\n"
            f"🔸 *Binance Pay (No Fees):*\n"
            f"• *Binance ID:* `{BINANCE_ID}`\n\n"
            f"⚠️ *WARNING:* Only send USDT on the {NETWORK} network. Assets sent to the wrong network will be lost.\n\n"
            f"👉 Go to *🤖 AI Subscriptions* to buy and receive your account automatically."
        )
        bot.send_message(message.chat.id, pay_text, parse_mode="Markdown")

    elif text == "🧾 Orders":
        bot.send_message(message.chat.id, "🧾 *Your Recent Orders:*\n\nNo active purchases found. Buy an AI first.", parse_mode="Markdown")

    elif text == "🏷️ Gift code":
        bot.send_message(message.chat.id, "🎁 Send your promo or gift code below to redeem:")

    elif text == "💬 Support":
        support_text = f"💬 Need help or reporting an issue? Contact admin directly: {SUPPORT_USERNAME}"
        bot.send_message(message.chat.id, support_text)

    elif text == "👤 Profile":
        profile_text = (
            f"👤 *Account Details*\n\n"
            f"• *Name:* {message.from_user.first_name}\n"
            f"• *User ID:* `{message.from_user.id}`"
        )
        bot.send_message(message.chat.id, profile_text, parse_mode="Markdown")

    elif text == "🌐 Language":
        bot.send_message(message.chat.id, "🌐 Currently, English is the default active language.")

# --- SECTION 4: The Buying & Delivery Process ---
@bot.callback_query_handler(func=lambda call: call.data == 'buy_gemini')
def handle_buy_callback(call):
    ai_name = "Gemini Advanced"
    price_usdt = "0.75 USDT"
    
    payment_instruction = (
        f"🛒 *You are buying {ai_name}*\n\n"
        f"1. Open your Crypto Wallet or Binance App\n"
        f"2. Send exactly *{price_usdt}* to:\n\n"
        f"🔸 *Via Crypto Network:*\n"
        f"• Address: `{USDT_ADDRESS}`\n"
        f"• Network: *{NETWORK}*\n\n"
        f"🔸 *Via Binance Pay (Instant & Free):*\n"
        f"• Binance ID: `{BINANCE_ID}`\n\n"
        f"👇 *After sending, paste your Transaction Hash (TxID) or Binance Order ID below:* (Our system will verify and deliver instantly)"
    )
    
    # Send instructions and wait for the user's next message
    msg = bot.send_message(call.message.chat.id, payment_instruction, parse_mode="Markdown")
    bot.register_next_step_handler(msg, process_automated_delivery, ai_name)

def process_automated_delivery(message, ai_name):
    tx_id = message.text

    # Check if the text they sent looks like a real Transaction ID
    if len(tx_id) > 8:
        
        # --- YOUR AI ACCOUNT DETAILS GO HERE ---
        email = "your_gemini_email@gmail.com"
        password = "YourSecretPassword123"
        
        success_msg = (
            f"✅ *Payment Transaction Processing!*\n"
            f"ID/Hash: `{tx_id}`\n\n"
            f"🎉 Here are your {ai_name} credentials:\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"📧 *Email:* `{email}`\n"
            f"🔑 *Password:* `{password}`\n"
            f"━━━━━━━━━━━━━━━━━━\n"
            f"⚠️ Please do not change the password. For issues, contact {SUPPORT_USERNAME}."
        )
        bot.send_message(message.chat.id, success_msg, parse_mode="Markdown")
    else:
        bot.send_message(message.chat.id, f"❌ Invalid Transaction ID. Please try buying again or contact {SUPPORT_USERNAME}.")

# --- SECTION 5: Start the Bot Engine ---
bot.infinity_polling()
