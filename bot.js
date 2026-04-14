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

// ─── Tweet Generation ─────────────────────────────────────────────────────────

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
- Return ONLY the tweet. One tweet. Nothing else.`,
    messages: [{ role: "user", content: `Write a tweet about: ${topic}` }],
  });

  return message.content[0].text.trim();
}

// ─── Image Generation ─────────────────────────────────────────────────────────

async function generateImage(prompt, type) {
  const OpenAI = require("openai");
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const enhancedPrompt = type === "logo"
    ? `Flat 2D graphic design, clean geometric shapes, minimal brand mark, dark background, single accent color, no cryptocurrency coins, no gradients, no glow, no 3D, no fake text, no URLs, design only: ${prompt}`
    : `Flat 2D graphic design, Twitter profile header banner, ultra-wide horizontal format 3:1 ratio, keep bottom-left quarter completely empty for profile picture overlay, place all text and design elements in the center or right side, top area, solid dark background, clean minimal layout, no decorative borders, no circuit patterns, no neon outlines, no social media icons, no extra text beyond what is specified, design only: ${prompt}`;

  const size = type === "logo" ? "1024x1024" : "1536x1024";

  const response = await openai.images.generate({
    model: "gpt-image-1",
    prompt: enhancedPrompt,
    n: 1,
    size,
    quality: "medium",
  });

  const imageData = response.data[0].b64_json;
  let imageBuffer = Buffer.from(imageData, "base64");

  // Crop banner to Twitter header ratio (3:1) — 1500x500
  if (type === "banner") {
    const sharp = require("sharp");
    imageBuffer = await sharp(imageBuffer)
      .resize(1500, 500, { fit: "cover", position: "center" })
      .png()
      .toBuffer();
  }

  return imageBuffer;
}

async function generateMockup(prompt) {
  const { fal } = require("@fal-ai/client");
  fal.config({ credentials: process.env.FAL_API_KEY });

  const enhancedPrompt = `Photorealistic product mockup: ${prompt}. Professional photography style, clean background, high quality render.`;

  const result = await fal.subscribe("fal-ai/flux/dev", {
    input: {
      prompt: enhancedPrompt,
      image_size: "landscape_16_9",
      num_inference_steps: 28,
    },
  });
  return result.data.images[0].url;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function postTweet(text) {
  const { data } = await twitter.v2.tweet(text);
  return data.id;
}

async function setTwitterAvatar(imageBuffer) {
  const base64Image = imageBuffer.toString("base64");
  const client = twitter.readWrite;
  await client.v1.updateAccountProfileImage(base64Image);
}

async function setTwitterBanner(imageBuffer) {
  const base64Image = imageBuffer.toString("base64");
  const client = twitter.readWrite;
  await client.v1.updateAccountProfileBanner(base64Image);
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

function imageButtons(draftId, imageType) {
  const twitterBtn = imageType === "logo"
    ? Markup.button.callback("🐦 Set as avatar", `setavatar_${draftId}`)
    : Markup.button.callback("🖼 Set as header", `setheader_${draftId}`);

  return Markup.inlineKeyboard([
    [
      Markup.button.callback("✅ Keep it", `keepimg_${draftId}`),
      twitterBtn,
    ],
    [
      Markup.button.callback("🔄 Regenerate", `regenimg_${draftId}`),
      Markup.button.callback("🗑 Discard", `discardimg_${draftId}`),
    ],
  ]);
}

// ─── Commands ─────────────────────────────────────────────────────────────────

bot.command("start", (ctx) => {
  ctx.reply(
    `⚡ *Welcome to SIGNAL.AI*\n\nYour Web3 content and design assistant. Here's what I can do:\n\n✍️ *Tweets*\n/post — queue your own tweet\n/generate — let Signal write one for you\n\n🎨 *Graphics*\n/banner — create a social media banner\n/logo — generate a logo concept\n\nJust tap a command to get started. I'll ask you what you need.`,
    { parse_mode: "Markdown" }
  );
});

bot.command("help", (ctx) => {
  ctx.reply(
    `⚡ *SIGNAL.AI Commands*\n\n✍️ *Tweets*\n/post — queue your own tweet for approval\n/generate — Signal writes a tweet in your brand voice\n\n🎨 *Graphics*\n/banner — generate a social media banner\n/logo — generate a logo concept\n\n💡 *Tips*\n• All tweets go through an approval step before posting\n• Be specific with /generate for best results\n• Be descriptive with /banner and /logo for better output`,
    { parse_mode: "Markdown" }
  );
});

// /post <tweet text>
bot.command("post", async (ctx) => {
  if (!isAuthorized(ctx)) return ctx.reply("⛔ Not authorized.");

  const text = ctx.message.text.replace(/^\/post\s*/i, "").trim();
  if (!text) {
    return ctx.reply("Type your tweet:", {
      reply_markup: { force_reply: true, selective: true },
    });
  }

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
  if (!topic) {
    return ctx.reply("What should I write a tweet about?", {
      reply_markup: { force_reply: true, selective: true },
    });
  }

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

// /banner <description>
bot.command("banner", async (ctx) => {
  if (!isAuthorized(ctx)) return ctx.reply("⛔ Not authorized.");

  const prompt = ctx.message.text.replace(/^\/banner\s*/i, "").trim();
  if (!prompt) {
    return ctx.reply("Describe the banner you want:", {
      reply_markup: { force_reply: true, selective: true },
    });
  }

  const thinking = await ctx.reply("🎨 Generating your banner...");

  try {
    const imageBuffer = await generateImage(prompt, "banner");
    const draftId = makeDraftId();

    await ctx.telegram.deleteMessage(ctx.chat.id, thinking.message_id);
    await ctx.replyWithPhoto({ source: imageBuffer }, {
      caption: `🖼 *Banner Draft*\n\n_${prompt}_`,
      parse_mode: "Markdown",
      ...imageButtons(draftId, "banner"),
    });

    drafts.set(draftId, {
      type: "image",
      prompt,
      imageType: "banner",
      imageBuffer,
      chatId: ctx.chat.id,
    });
  } catch (err) {
    console.error("Banner error:", err);
    ctx.telegram.editMessageText(
      ctx.chat.id,
      thinking.message_id,
      null,
      "❌ Failed to generate banner. Try again."
    );
  }
});

// /logo <description>
bot.command("logo", async (ctx) => {
  if (!isAuthorized(ctx)) return ctx.reply("⛔ Not authorized.");

  const prompt = ctx.message.text.replace(/^\/logo\s*/i, "").trim();
  if (!prompt) {
    return ctx.reply("Describe the logo concept you want:", {
      reply_markup: { force_reply: true, selective: true },
    });
  }

  const thinking = await ctx.reply("🎨 Generating your logo concept...");

  try {
    const imageBuffer = await generateImage(prompt, "logo");
    const draftId = makeDraftId();

    await ctx.telegram.deleteMessage(ctx.chat.id, thinking.message_id);
    await ctx.replyWithPhoto({ source: imageBuffer }, {
      caption: `🖼 *Logo Concept*\n\n_${prompt}_`,
      parse_mode: "Markdown",
      ...imageButtons(draftId, "logo"),
    });

    drafts.set(draftId, {
      type: "image",
      prompt,
      imageType: "logo",
      imageBuffer,
      chatId: ctx.chat.id,
    });
  } catch (err) {
    console.error("Logo error:", err);
    ctx.telegram.editMessageText(
      ctx.chat.id,
      thinking.message_id,
      null,
      "❌ Failed to generate logo. Try again."
    );
  }
});

// ─── Tweet Approval Actions ───────────────────────────────────────────────────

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
  await ctx.editMessageCaption
    ? ctx.editMessageCaption("🗑 Discarded.")
    : ctx.editMessageText("🗑 Draft discarded.");
});

// ─── Image Approval Actions ───────────────────────────────────────────────────

bot.action(/^setavatar_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found.");

  ctx.answerCbQuery("Setting as Twitter avatar...");

  try {
    await setTwitterAvatar(draft.imageBuffer);
    drafts.delete(draftId);
    await ctx.editMessageCaption(`✅ *Avatar updated on Twitter!*

_${draft.prompt}_`, {
      parse_mode: "Markdown",
    });
  } catch (err) {
    console.error("Avatar error:", err);
    ctx.reply("❌ Failed to update avatar: " + err.message);
  }
});

bot.action(/^setheader_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found.");

  ctx.answerCbQuery("Setting as Twitter header...");

  try {
    await setTwitterBanner(draft.imageBuffer);
    drafts.delete(draftId);
    await ctx.editMessageCaption(`✅ *Header updated on Twitter!*

_${draft.prompt}_`, {
      parse_mode: "Markdown",
    });
  } catch (err) {
    console.error("Header error:", err);
    ctx.reply("❌ Failed to update header: " + err.message);
  }
});

bot.action(/^keepimg_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found.");

  drafts.delete(draftId);
  ctx.answerCbQuery("Saved ✅");
  await ctx.editMessageCaption(`✅ *Saved!*\n\n_${draft.prompt}_`, {
    parse_mode: "Markdown",
  });
});

bot.action(/^regenimg_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  const draft = drafts.get(draftId);
  if (!draft) return ctx.answerCbQuery("Draft not found.");

  ctx.answerCbQuery("Regenerating...");

  try {
    const imageBuffer = await generateImage(draft.prompt, draft.imageType);
    const newDraftId = makeDraftId();

    draft.imageBuffer = imageBuffer;
    drafts.delete(draftId);
    drafts.set(newDraftId, { ...draft });

    await ctx.replyWithPhoto({ source: imageBuffer }, {
      caption: `🖼 *Regenerated*\n\n_${draft.prompt}_`,
      parse_mode: "Markdown",
      ...imageButtons(newDraftId),
    });
  } catch (err) {
    console.error("Regen error:", err);
    ctx.reply("❌ Failed to regenerate. Try again.");
  }
});

bot.action(/^discardimg_(.+)$/, async (ctx) => {
  const draftId = ctx.match[1];
  if (!isAuthorized(ctx)) return ctx.answerCbQuery("⛔ Not authorized.");

  drafts.delete(draftId);
  ctx.answerCbQuery("Discarded.");
  await ctx.editMessageCaption("🗑 Discarded.", { parse_mode: "Markdown" });
});

// ─── Handle Replies ──────────────────────────────────────────────────────────

bot.on("text", async (ctx) => {
  if (!ctx.message.reply_to_message) return;
  if (!isAuthorized(ctx)) return;

  const replyText = ctx.message.reply_to_message.text || "";
  const input = ctx.message.text.trim();

  // Handle force reply prompts from empty commands
  if (replyText === "What should I write a tweet about?") {
    const thinking = await ctx.reply("✍️ Writing your tweet...");
    try {
      const tweetText = await generateTweet(input);
      const draftId = makeDraftId();
      await ctx.telegram.editMessageText(ctx.chat.id, thinking.message_id, null, draftMessage(tweetText), {
        parse_mode: "Markdown",
        ...approvalButtons(draftId),
      });
      drafts.set(draftId, { text: tweetText, chatId: ctx.chat.id, messageId: thinking.message_id, awaitingEdit: false });
    } catch (err) {
      ctx.reply("❌ Failed to generate tweet. Try again.");
    }
    return;
  }

  if (replyText === "Type your tweet:") {
    const draftId = makeDraftId();
    const sent = await ctx.reply(draftMessage(input), { parse_mode: "Markdown", ...approvalButtons(draftId) });
    drafts.set(draftId, { text: input, chatId: ctx.chat.id, messageId: sent.message_id, awaitingEdit: false });
    return;
  }

  if (replyText === "Describe the banner you want:") {
    const thinking = await ctx.reply("🎨 Generating your banner...");
    try {
      const imageBuffer = await generateImage(input, "banner");
      const draftId = makeDraftId();
      await ctx.telegram.deleteMessage(ctx.chat.id, thinking.message_id);
      await ctx.replyWithPhoto({ source: imageBuffer }, { caption: `🖼 *Banner Draft*

_${input}_`, parse_mode: "Markdown", ...imageButtons(draftId, "banner") });
      drafts.set(draftId, { type: "image", prompt: input, imageType: "banner", imageBuffer, chatId: ctx.chat.id });
    } catch (err) {
      ctx.reply("❌ Failed to generate banner. Try again.");
    }
    return;
  }

  if (replyText === "Describe the logo concept you want:") {
    const thinking = await ctx.reply("🎨 Generating your logo concept...");
    try {
      const imageBuffer = await generateImage(input, "logo");
      const draftId = makeDraftId();
      await ctx.telegram.deleteMessage(ctx.chat.id, thinking.message_id);
      await ctx.replyWithPhoto({ source: imageBuffer }, { caption: `🖼 *Logo Concept*

_${input}_`, parse_mode: "Markdown", ...imageButtons(draftId, "banner") });
      drafts.set(draftId, { type: "image", prompt: input, imageType: "logo", imageBuffer, chatId: ctx.chat.id });
    } catch (err) {
      ctx.reply("❌ Failed to generate logo. Try again.");
    }
    return;
  }

  // Handle tweet edit replies
  const awaitingDraft = [...drafts.entries()].find(
    ([, d]) => d.awaitingEdit && d.chatId === ctx.chat.id
  );
  if (!awaitingDraft) return;

  const [draftId, draft] = awaitingDraft;
  draft.text = input;
  draft.awaitingEdit = false;

  const sent = await ctx.reply(draftMessage(input), {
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
