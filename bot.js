require("dotenv").config();
const { Telegraf, Markup } = require("telegraf");
const Anthropic = require("@anthropic-ai/sdk");
const { TwitterApi } = require("twitter-api-v2");
const { createClient } = require("@supabase/supabase-js");
const express = require("express");

// ─── Clients ──────────────────────────────────────────────────────────────────

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY
);

// ─── OAuth State Store ────────────────────────────────────────────────────────
// Maps oauth_token → { telegramId, oauthTokenSecret }
const oauthSessions = new Map();

// ─── Draft Store ──────────────────────────────────────────────────────────────
const drafts = new Map();

function makeDraftId() {
  return Math.random().toString(36).slice(2, 10);
}

// ─── Twitter App Client (for OAuth only) ─────────────────────────────────────
const twitterApp = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY,
  appSecret: process.env.TWITTER_API_SECRET,
});

// ─── DB Helpers ───────────────────────────────────────────────────────────────

async function getUser(telegramId) {
  const { data } = await supabase
    .from("users")
    .select("*")
    .eq("telegram_id", telegramId)
    .single();
  return data;
}

async function getInvite(code) {
  const { data } = await supabase
    .from("invites")
    .select("*")
    .eq("code", code)
    .eq("used", false)
    .single();
  return data;
}

async function markInviteUsed(code) {
  await supabase.from("invites").update({ used: true }).eq("code", code);
}

async function saveUser(telegramId, accessToken, accessSecret, brandName, brandPrompt, inviteCode) {
  await supabase.from("users").upsert({
    telegram_id: telegramId,
    twitter_access_token: accessToken,
    twitter_access_secret: accessSecret,
    brand_name: brandName,
    brand_prompt: brandPrompt,
    invite_code: inviteCode,
    connected_at: new Date().toISOString(),
  });
}

async function updateUserPrompt(telegramId, brandPrompt) {
  await supabase
    .from("users")
    .update({ brand_prompt: brandPrompt })
    .eq("telegram_id", telegramId);
}

// ─── Tweet Generation ─────────────────────────────────────────────────────────

async function generateTweet(topic, brandPrompt) {
  const systemPrompt = brandPrompt || `You are the voice of Niwa Studios, a Web3 motion design studio founded by Izu, a self-taught builder from Nigeria at the intersection of design, crypto, and AI.

You write like a distilled blend of Dan Koe, Naval Ravikant, and Brian Armstrong. Study these real tweets from each writer and match the voice:

DAN KOE:
"The difference between you and what you want is skill."
"Yes, it sucks. Post it anyway. You're welcome."
"No amount of thinking is going to fix the problem that is solved by doing."
"You can slice 8 hours of work into 3 if you learn to focus."
"Society runs on people not knowing what they want out of life."

NAVAL RAVIKANT:
"You're never going to get rich renting out your time."
"Learn to sell. Learn to build. If you can do both, you will be unstoppable."
"Free education is abundant, all over the Internet. It's the desire to learn that's scarce."
"Earn with your mind, not your time."
"Ego is false confidence, self-respect is true confidence."

BRIAN ARMSTRONG:
"Competition in free markets wins. Every time."
"Builders in crypto are the most important people in the world right now."
"The key insight is that cryptography can replace trust in institutions."

STYLE RULES:
- Short declarative sentences that land like punches
- No hedging — state it like truth
- No hashtags, no emojis, no em dashes
- Max 280 characters
- Read your last sentence — if it explains or concludes what came before, delete it
- Return ONLY the tweet. One tweet. Nothing else.`;

  const message = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 300,
    system: systemPrompt,
    messages: [{ role: "user", content: `Write a tweet about: ${topic}` }],
  });

  return message.content[0].text.trim();
}

async function postTweet(text, accessToken, accessSecret) {
  const client = new TwitterApi({
    appKey: process.env.TWITTER_API_KEY,
    appSecret: process.env.TWITTER_API_SECRET,
    accessToken,
    accessSecret,
  });
  const { data } = await client.v2.tweet(text);
  return data.id;
}

function draftMessage(text) {
  const charCount = text.length;
  const bar = charCount <= 280 ? "🟢" : "🔴";
  return `📋 *Tweet Draft*\n\n${text}\n\n${bar} ${charCount}/280 characters`;
}

function approvalButtons(draftId) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback("✅ Post it", `approve_${draftId}`),
      Markup.button.callback("✏️ Edit", `edit_${draftId}`),
      Markup.button.callback("🗑 Discard", `discard_${draftId}`),
    ],
  ]);
}

// ─── Commands ─────────────────────────────────────────────────────────────────

bot.command("start", (ctx) => {
  ctx.reply(
    `⚡ *SIGNAL.AI*\n\nWelcome. To get started you need an invite code.\n\nCommands:\n/connect <invite_code> — link your Twitter account\n/post <text> — queue a tweet\n/generate <topic> — AI writes the tweet\n/status — check your connection\n/help — show this message`,
    { parse_mode: "Markdown" }
  );
});

bot.command("help", (ctx) => {
  ctx.reply(
    `⚡ *SIGNAL.AI Commands*\n\n/connect <code> — link your Twitter\n/post <text> — queue your own tweet\n/generate <topic> — AI-generated tweet\n/status — check your Twitter connection\n\nAll tweets go through an approval step before posting.`,
    { parse_mode: "Markdown" }
  );
});

// /status — check if user is connected
bot.command("status", async (ctx) => {
  const user = await getUser(ctx.from.id);
  if (!user || !user.twitter_access_token) {
    return ctx.reply("❌ Not connected. Use /connect <invite_code> to link your Twitter account.");
  }
  ctx.reply(
    `✅ *Connected*\n\nBrand: ${user.brand_name || "Not set"}\nTwitter: linked\n\nYou can use /post and /generate.`,
    { parse_mode: "Markdown" }
  );
});

// /connect <invite_code> — start OAuth flow
bot.command("connect", async (ctx) => {
  const code = ctx.message.text.replace(/^\/connect\s*/i, "").trim();
  if (!code) return ctx.reply("Usage: /connect <invite_code>");

  const invite = await getInvite(code);
  if (!invite) return ctx.reply("❌ Invalid or already used invite code.");

  try {
    const authLink = await twitterApp.generateAuthLink(
      `${process.env.RAILWAY_PUBLIC_URL}/callback`,
      { linkMode: "authorize" }
    );

    oauthSessions.set(authLink.oauth_token, {
      telegramId: ctx.from.id,
      oauthTokenSecret: authLink.oauth_token_secret,
      brandName: invite.brand_name,
      inviteCode: code,
    });

    await ctx.reply(
      `🔗 *Connect your Twitter account*\n\nClick the link below to authorize SIGNAL.AI:\n\n${authLink.url}\n\nOnce you authorize, come back here — you'll be connected automatically.`,
      { parse_mode: "Markdown" }
    );
  } catch (err) {
    console.error("OAuth error:", err);
    ctx.reply("❌ Failed to generate auth link. Try again.");
  }
});

// /post <tweet text>
bot.command("post", async (ctx) => {
  const user = await getUser(ctx.from.id);
  if (!user?.twitter_access_token) {
    return ctx.reply("❌ Not connected. Use /connect <invite_code> first.");
  }

  const text = ctx.message.text.replace(/^\/post\s*/i, "").trim();
  if (!text) return ctx.reply("Usage: /post <your tweet text>");

  const draftId = makeDraftId();
  const sent = await ctx.reply(draftMessage(text), {
    parse_mode: "Markdown",
    ...approvalButtons(draftId),
  });

  drafts.set(draftId, {
    text,
    chatId: ctx.chat.id,
    telegramId: ctx.from.id,
    messageId: sent.message_id,
    awaitingEdit: false,
  });
});

// /generate <topic>
bot.command("generate", async (ctx) => {
  const user = await getUser(ctx.from.id);
  if (!user?.twitter_access_token) {
    return ctx.reply("❌ Not connected. Use /connect <invite_code> first.");
  }

  const topic = ctx.message.text.replace(/^\/generate\s*/i, "").trim();
  if (!topic) return ctx.reply("Usage: /generate <topic or idea>");

  const thinking = await ctx.reply("✍️ Writing your tweet...");

  try {
    const tweetText = await generateTweet(topic, user.brand_prompt);
    const draftId = makeDraftId();

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      thinking.message_id,
      null,
      draftMessage(tweetText),
      {
        parse_mode: "Markdown",
        ...approvalButtons(draftId),
      }
    );

    drafts.set(draftId, {
      text: tweetText,
      chatId: ctx.chat.id,
      telegramId: ctx.from.id,
      messageId: thinking.message_id,
      awaitingEdit: false,
    });
  } catch (err) {
    console.error("Generation error:", err);
    ctx.telegram.editMessageText(
      ctx.chat.id,
      thinking.message_id,
      null,
      "❌ Failed to generate tweet. Try again."
    );
  }
});

// ─── Approval Actions ─────────────────────────────────────────────────────────

bot.action(/^approve_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found or already handled.");

  const user = await getUser(draft.telegramId);
  if (!user?.twitter_access_token) {
    return ctx.answerCbQuery("❌ Twitter not connected.");
  }

  ctx.answerCbQuery("Posting...");

  try {
    const tweetId = await postTweet(draft.text, user.twitter_access_token, user.twitter_access_secret);
    drafts.delete(draftId);

    await ctx.editMessageText(
      `✅ *Posted!*\n\n${draft.text}\n\nhttps://twitter.com/i/web/status/${tweetId}`,
      { parse_mode: "Markdown" }
    );
  } catch (err) {
    console.error("Twitter post error:", err);
    ctx.reply("❌ Error: " + err.message);
  }
});

bot.action(/^edit_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found.");

  draft.awaitingEdit = true;
  ctx.answerCbQuery("Send your edited tweet text ✏️");

  await ctx.reply(
    `✏️ *Editing draft*\n\nReply to this message with your updated tweet text.`,
    {
      parse_mode: "Markdown",
      reply_markup: { force_reply: true, selective: true },
    }
  );
});

bot.action(/^discard_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  drafts.delete(draftId);
  ctx.answerCbQuery("Discarded.");
  await ctx.editMessageText("🗑 Draft discarded.", { parse_mode: "Markdown" });
});

// ─── Handle Edit Replies ──────────────────────────────────────────────────────

bot.on("text", async (ctx) => {
  if (!ctx.message.reply_to_message) return;

  const awaitingDraft = [...drafts.entries()].find(
    ([, d]) => d.awaitingEdit && d.chatId === ctx.chat.id
  );
  if (!awaitingDraft) return;

  const [draftId, draft] = awaitingDraft;
  const newText = ctx.message.text.trim();

  draft.text = newText;
  draft.awaitingEdit = false;

  const sent = await ctx.reply(draftMessage(newText), {
    parse_mode: "Markdown",
    ...approvalButtons(draftId),
  });

  draft.messageId = sent.message_id;
});

// ─── OAuth Callback Server ────────────────────────────────────────────────────

const app = express();

app.get("/callback", async (req, res) => {
  const { oauth_token, oauth_verifier } = req.query;

  const session = oauthSessions.get(oauth_token);
  if (!session) {
    return res.send("❌ Session expired. Please try /connect again in Telegram.");
  }

  try {
    const client = new TwitterApi({
      appKey: process.env.TWITTER_API_KEY,
      appSecret: process.env.TWITTER_API_SECRET,
      accessToken: oauth_token,
      accessSecret: session.oauthTokenSecret,
    });

    const { accessToken, accessSecret } = await client.login(oauth_verifier);

    await saveUser(
      session.telegramId,
      accessToken,
      accessSecret,
      session.brandName,
      null,
      session.inviteCode
    );

    await markInviteUsed(session.inviteCode);
    oauthSessions.delete(oauth_token);

    await bot.telegram.sendMessage(
      session.telegramId,
      `✅ *Twitter connected!*\n\nBrand: ${session.brandName}\n\nYou can now use /post and /generate to create and publish tweets.`,
      { parse_mode: "Markdown" }
    );

    res.send("✅ Connected! You can close this tab and return to Telegram.");
  } catch (err) {
    console.error("Callback error:", err);
    res.send("❌ Connection failed. Please try /connect again in Telegram.");
  }
});

app.get("/", (req, res) => res.send("SIGNAL.AI is running."));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`OAuth server running on port ${PORT}`));

// ─── Launch ───────────────────────────────────────────────────────────────────

bot.launch().then(() => {
  console.log(`
⚡ SIGNAL.AI Multi-User Bot running
────────────────────────────────────
Callback URL: ${process.env.RAILWAY_PUBLIC_URL}/callback
  `);
});

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
