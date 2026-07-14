const redis = require('../../config/redis');
const logger = require('../../config/logger');

const REDIS_TIMEOUT_MS = 3000;

function withTimeout(promise, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), REDIS_TIMEOUT_MS)),
  ]).catch((err) => {
    logger.error(`[captcha] redis error, failing open: ${err.message}`);
    return fallback;
  });
}

/**
 * Lightweight math captcha shown once per new Telegram user before they can
 * use the bot. Answer is cached in Redis for 5 minutes; verified flag is
 * cached for 30 days so returning users aren't asked again.
 *
 * If Redis is slow/unreachable, this fails OPEN (treats the user as already
 * verified) rather than permanently blocking everyone from using the bot.
 */
async function needsCaptcha(telegramId) {
  const verified = await withTimeout(redis.get(`captcha:verified:${telegramId}`), '1');
  return !verified;
}

async function issueCaptcha(ctx) {
  const a = Math.floor(Math.random() * 8) + 1;
  const b = Math.floor(Math.random() * 8) + 1;
  const answer = a + b;

  await withTimeout(redis.set(`captcha:pending:${ctx.from.id}`, answer, 'EX', 300), null);
  await ctx.reply(`🔐 Quick check — what is ${a} + ${b}?`);
}

async function checkCaptchaAnswer(ctx) {
  const pending = await withTimeout(redis.get(`captcha:pending:${ctx.from.id}`), null);
  if (!pending) return false;

  const text = ctx.message?.text?.trim();
  if (text === pending) {
    await withTimeout(redis.del(`captcha:pending:${ctx.from.id}`), null);
    await withTimeout(redis.set(`captcha:verified:${ctx.from.id}`, '1', 'EX', 60 * 60 * 24 * 30), null);
    return true;
  }
  return false;
}

module.exports = { needsCaptcha, issueCaptcha, checkCaptchaAnswer };
