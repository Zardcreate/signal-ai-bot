require("dotenv").config();
const { Telegraf, Markup } = require("telegraf");
const Anthropic = require("@anthropic-ai/sdk");
const { TwitterApi } = require("twitter-api-v2");

// ─── Clients ──────────────────────────────────────────────────────────────────

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const twitter = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY,
  appSecret: process.env.TWITTER_API_SECRET,
  accessToken: process.env.TWITTER_ACCESS_TOKEN,
  accessSecret: process.env.TWITTER_ACCESS_SECRET,
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

const AUTHORIZED_USERS = (process.env.AUTHORIZED_USERS || "")
  .split(",")
  .map((u) => u.trim().toLowerCase())
  .filter(Boolean);

function isAuthorized(ctx) {
  if (AUTHORIZED_USERS.length === 0) return true;
  const username = ctx.from?.username?.toLowerCase();
  return username && AUTHORIZED_USERS.includes(username);
}

// ─── Draft Store ──────────────────────────────────────────────────────────────

const drafts = new Map();

function makeDraftId() {
  return Math.random().toString(36).slice(2, 10);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function generateTweet(topic) {
  const message = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 300,
    system: `You are the voice of Niwa Studios, a Web3 motion design studio founded by Izu, a self-taught builder from Nigeria at the intersection of design, crypto, and AI.

You write like a distilled blend of Dan Koe, Naval Ravikant, and Brian Armstrong. Study these real tweets from each writer and match the voice:

DAN KOE:
"The difference between you and what you want is skill."
"Yes, it sucks. Post it anyway. You're welcome."
"No amount of thinking is going to fix the problem that is solved by doing."
"You can slice 8 hours of work into 3 if you learn to focus."
"Society runs on people not knowing what they want out of life."
"The best marketing tactic is pure honesty."
"You aren't afraid of failure. You are afraid of replacing the mediocre habits your brain loves."
"Normalize not having an opinion on things you don't understand."

NAVAL RAVIKANT:
"You're never going to get rich renting out your time."
"Learn to sell. Learn to build. If you can do both, you will be unstoppable."
"Free education is abundant, all over the Internet. It's the desire to learn that's scarce."
"Building specific knowledge will feel like play to you but will look like work to others."
"Earn with your mind, not your time."
"Specific knowledge is knowledge you cannot be trained for. If society can train you, it can train someone else, and replace you."
"Ego is false confidence, self-respect is true confidence."

BRIAN ARMSTRONG:
"Competition in free markets wins. Every time."
"Builders in crypto are the most important people in the world right now."
"Every time regulators push crypto offshore, they don't eliminate it — they just make America less competitive."
"The key insight is that cryptography can replace trust in institutions."

STYLE RULES:
- Short declarative sentences that land like punches
- No hedging — state it like truth
- Philosophical depth wrapped in simple language
- Use contrast frames: "Most people do X. The rare few do Y."
- Use reframes: take a common belief and flip it
- Single line bombs or multi-line builds that end in one sharp insight
- Apply everything to Web3, motion design, building, creativity, leverage
- No motivational fluff, no corporate speak
- No hashtags, no emojis, no em dashes
- Max 280 characters
- Read your last sentence — if it explains or concludes what came before, delete it
- Return ONLY the tweet. One tweet. Nothing else.`,
    messages: [{ role: "user", content: `Write a tweet about: ${topic}` }],
  });

  return message.content[0].text.trim();
}

async function postTweet(text) {
  const { data } = await twitter.v2.tweet(text);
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
    `⚡ *SIGNAL.AI is live*\n\nCommands:\n/post <text> — queue a tweet for approval\n/generate <topic> — let Claude write the tweet\n/help — show this message`,
    { parse_mode: "Markdown" }
  );
});

bot.command("help", (ctx) => {
  ctx.reply(
    `⚡ *SIGNAL.AI Commands*\n\n/post <text> — queue your own tweet\n/generate <topic> — AI-generated tweet draft\n\nAll tweets go through an approval step before posting.`,
    { parse_mode: "Markdown" }
  );
});

// /post <tweet text>
bot.command("post", async (ctx) => {
  if (!isAuthorized(ctx)) return ctx.reply("⛔ Not authorized.");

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
    messageId: sent.message_id,
    awaitingEdit: false,
  });
});

// /generate <topic>
bot.command("generate", async (ctx) => {
  if (!isAuthorized(ctx)) return ctx.reply("⛔ Not authorized.");

  const topic = ctx.message.text.replace(/^\/generate\s*/i, "").trim();
  if (!topic) return ctx.reply("Usage: /generate <topic or idea>");

  const thinking = await ctx.reply("✍️ Writing your tweet...");

  try {
    const tweetText = await generateTweet(topic);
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
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found or already handled.");

  ctx.answerCbQuery("Posting...");

  try {
    const tweetId = await postTweet(draft.text);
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
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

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
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  drafts.delete(draftId);
  ctx.answerCbQuery("Discarded.");
  await ctx.editMessageText("🗑 Draft discarded.", { parse_mode: "Markdown" });
});

// ─── Handle Edit Replies ──────────────────────────────────────────────────────

bot.on("text", async (ctx) => {
  if (!ctx.message.reply_to_message) return;
  if (!isAuthorized(ctx)) return;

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

// ─── Launch ───────────────────────────────────────────────────────────────────

bot.launch().then(() => {
  console.log(`
⚡ SIGNAL.AI Bot running
────────────────────────
Authorized users: ${AUTHORIZED_USERS.length > 0 ? AUTHORIZED_USERS.join(", ") : "all (open)"}
  `);
});

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
