# ⚡ SIGNAL.AI — Telegram to Twitter Bot

Send tweets directly from Telegram. Type your own or let Claude write it. Review and approve before anything goes live.

---

## Commands

| Command | What it does |
|---|---|
| `/post <text>` | Queue your own tweet for approval |
| `/generate <topic>` | Claude writes a tweet draft |
| `/help` | Show available commands |

## Flow

1. Send `/post` or `/generate` in your Telegram bot chat
2. A draft appears with three buttons: **✅ Post it**, **✏️ Edit**, **🗑 Discard**
3. Hit **Post it** → tweet goes live instantly
4. Hit **Edit** → reply with new text → new draft appears
5. Hit **Discard** → draft is deleted

---

## Setup

### 1. Create Telegram bot
- Open Telegram → search **@BotFather**
- Send `/newbot`, follow prompts, copy the token
- Send `/setprivacy` → select your bot → set to **Disabled** (so it reads group messages)

### 2. Get Twitter API keys
- Go to [developer.twitter.com](https://developer.twitter.com)
- Create a project + app
- Set **App permissions** to **Read and Write**
- Generate **API Key & Secret** and **Access Token & Secret**
- Free tier is enough for posting tweets

### 3. Configure environment
```bash
cp .env.example .env
# Fill in all values in .env
```

### 4. Install and run locally
```bash
npm install
npm start
```

---

## Deploy on Railway

1. Push this folder to a GitHub repo
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub
3. Add all environment variables from `.env` in the Railway dashboard
4. Railway auto-detects `npm start` — no config needed
5. Bot stays live 24/7 (~$5/month on Hobby plan)

---

## Notes

- `AUTHORIZED_USERS` is a comma-separated list of Telegram usernames (without `@`) that can use the bot
- Leave it empty to allow all users
- The Claude system prompt is configured for **Niwa Studios** brand voice — edit it in `bot.js` under `generateTweet()` to match your brand
